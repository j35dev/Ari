import type {
  SshCheck,
  SshSetupFailure,
  SshSetupProgress,
  SshSetupStep,
} from '@ari/contracts/machines'
import { REMOTE_ROOT, sshAddressOf, type SshAddress } from './ssh-address'
import {
  approveScript,
  CHECK_SCRIPT,
  HOST_SERVICE,
  setupScript,
  WAKE_SCRIPT,
  type SetupOptions,
} from './ssh-scripts'
import { retryRefused } from './ssh-retry'
import { SshError, type SshTunnels } from './ssh-tunnel'

const RELEASES = 'https://github.com/j35dev/Ari/releases/download'
const RELEASE_TIMEOUT_MS = 15_000
const CHECK_TIMEOUT_MS = 60_000
/** A download may be slow; the script gives up by itself when nothing arrives. */
const SETUP_TIMEOUT_MS = 60 * 60_000
/** The first Ari with `ari host`. */
const FIRST_HOST = '0.5.0'

/** A setup step that did not work, and the one thing to do about it. */
export class SshSetupError extends Error {
  constructor(
    readonly step: SshSetupStep,
    message: string,
    readonly command: string | null = null,
    readonly sandbox = false,
  ) {
    super(message)
  }
}

/** What crosses to the window. Anything unexpected stays unnamed: it can hold paths. */
export function setupFailure(error: unknown, step: SshSetupStep = 'check'): SshSetupFailure {
  if (error instanceof SshSetupError)
    return {
      step: error.step,
      message: error.message,
      command: error.command,
      sandbox: error.sandbox,
    }
  if (error instanceof SshError)
    return { step: 'connect', message: error.message, command: error.command, sandbox: false }
  return {
    step,
    message: 'Something unexpected went wrong. Try again.',
    command: null,
    sandbox: false,
  }
}

interface Asset {
  url: string
  /** Hexadecimal, as `sha512sum` prints it. */
  sha512: string
  bytes: number
}
export interface AriRelease {
  version: string
  appImage: Asset
  deb: Asset
}

const VERSION = /^(\d+)\.(\d+)\.(\d+)$/

/** True when `version` comes before `other`. Anything but three numbers is not compared. */
export function isOlder(version: string | null | undefined, other: string): boolean {
  const a = VERSION.exec(version ?? '')
    ?.slice(1)
    .map(Number)
  const b = VERSION.exec(other)?.slice(1).map(Number)
  if (a === undefined || b === undefined) return false
  const at = a.findIndex((part, index) => part !== b[index])
  return at !== -1 && a[at]! < b[at]!
}

/** The Linux files of exactly this version, with the checksums published beside them. */
export async function findRelease(
  version: string,
  fetchImpl: typeof fetch = fetch,
): Promise<AriRelease> {
  const missing = new SshSetupError(
    'release',
    `This is Ari ${version}, which has no published release to install there. Use a released Ari on this computer, or start a host there by hand.`,
  )
  if (!VERSION.test(version)) throw missing
  let text: string
  try {
    const response = await fetchImpl(`${RELEASES}/v${version}/latest-linux.yml`, {
      signal: AbortSignal.timeout(RELEASE_TIMEOUT_MS),
    })
    if (response.status === 404) throw missing
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    text = await response.text()
  } catch (error) {
    if (error === missing) throw missing
    throw new SshSetupError(
      'release',
      `This computer could not read the checksums of Ari ${version} from github.com. Check its internet connection, then try again.`,
    )
  }
  const asset = (name: string): Asset => {
    const at = text.split(/^\s*- url:\s*/m).find((part) => part.startsWith(`${name}\n`)) ?? ''
    const sha512 = /^\s*sha512:\s*([A-Za-z0-9+/]{86}==)\s*$/m.exec(at)?.[1]
    const bytes = Number(/^\s*size:\s*(\d{1,12})\s*$/m.exec(at)?.[1])
    if (sha512 === undefined || !(bytes > 0)) throw missing
    return {
      url: `${RELEASES}/v${version}/${name}`,
      sha512: Buffer.from(sha512, 'base64').toString('hex'),
      bytes,
    }
  }
  text = text.replaceAll('\r\n', '\n')
  return {
    version,
    appImage: asset(`Ari-${version}.AppImage`),
    deb: asset(`Ari-${version}.deb`),
  }
}

/** What the server prints is only ever compared, counted or matched against these. */
const PACKAGES: Record<string, { name: string; packages: (t64: boolean) => string }> = {
  xvfb: { name: 'Xvfb', packages: () => 'xvfb' },
  'libgtk-3.so.0': { name: 'GTK 3', packages: () => 'libgtk-3-0' },
  'libnss3.so': { name: 'NSS', packages: () => 'libnss3' },
  'libgbm.so.1': { name: 'GBM', packages: () => 'libgbm1' },
  'libasound.so.2': {
    name: 'ALSA',
    packages: (t64) => (t64 ? 'libasound2t64' : 'libasound2'),
  },
  curl: { name: 'curl', packages: () => 'curl ca-certificates' },
}
/** Ari's own folder goes into a file that root writes, so nothing unusual may be in it. */
const PLAIN_HOME = /^\/[A-Za-z0-9._@+/-]{1,200}$/

function profileCommand(home: string, sudo: string): string {
  const rule = `profile ari-host "${home}/${REMOTE_ROOT}/*/ari" flags=(unconfined) { userns, }`
  return `printf '%s\\n' 'abi <abi/4.0>,' '${rule}' | ${sudo}tee /etc/apparmor.d/ari-host >/dev/null && ${sudo}apparmor_parser -r /etc/apparmor.d/ari-host`
}

interface Report {
  values: Map<string, string>
  missing: string[]
}

function readReport(stdout: string): Report {
  const report: Report = { values: new Map(), missing: [] }
  for (const line of stdout.split('\n')) {
    const [, name, value] = /^ari:([a-z]+)=(.*)$/.exec(line.trimEnd()) ?? []
    if (name === 'missing' && value! in PACKAGES) report.missing.push(value!)
    else if (name !== undefined) report.values.set(name, value!.slice(0, 2000))
  }
  return report
}

function hostStatus(text: string | undefined): {
  version?: unknown
  working?: unknown
  waiting?: unknown
} | null {
  try {
    const reply = JSON.parse(text ?? '') as { ok?: unknown; result?: object } | null
    return reply?.ok === true ? (reply.result ?? {}) : null
  } catch {
    return null
  }
}
const count = (value: unknown): number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : 0
const plainVersion = (value: unknown): string | null =>
  typeof value === 'string' && /^[0-9A-Za-z.+~-]{1,40}$/.test(value) ? value : null

export interface SshSetupDeps {
  /** This Ari's version, the only one it installs. */
  version: string
  tunnels: Pick<SshTunnels, 'run'>
  release?: (version: string) => Promise<AriRelease>
}

/** Looks at a Linux computer over SSH, and installs and starts Ari there when asked to. */
export class SshSetup {
  readonly #deps: SshSetupDeps
  readonly #progress = new Map<string, SshSetupProgress>()
  readonly #reaching = new Map<string, AbortController>()
  #release: Promise<AriRelease> | null = null

  constructor(deps: SshSetupDeps) {
    this.#deps = deps
  }

  progress(origin: string): SshSetupProgress | null {
    return this.#progress.get(origin) ?? null
  }
  report(origin: string, progress: SshSetupProgress | null): void {
    if (progress === null) this.#progress.delete(origin)
    else this.#progress.set(origin, progress)
  }

  /** Ends a check or the wait before a setup. A script that may change something is never cut off. */
  cancel(origin: string): boolean {
    const reaching = this.#reaching.get(origin)
    reaching?.abort(new SshSetupError('connect', 'Cancelled.'))
    return reaching !== undefined
  }
  /** Runs a script that changes nothing, again and again while the computer may be waking up. */
  async #reach(origin: string, script: string): Promise<{ stdout: string }> {
    const reaching = new AbortController()
    const { signal } = reaching
    this.#reaching.set(origin, reaching)
    try {
      return await retryRefused(
        () => this.#deps.tunnels.run(origin, script, { timeoutMs: CHECK_TIMEOUT_MS, signal }),
        {
          signal,
          onRefused: () => this.report(origin, { step: 'connect', percent: null, waking: true }),
        },
      )
    } finally {
      if (this.#reaching.get(origin) === reaching) {
        this.#reaching.delete(origin)
        this.report(origin, null)
      }
    }
  }

  #findRelease(): Promise<AriRelease> {
    this.#release ??= (this.#deps.release ?? findRelease)(this.#deps.version).catch(
      (error: unknown) => {
        this.#release = null
        throw error
      },
    )
    return this.#release
  }

  async check(typed: string): Promise<SshCheck> {
    const address = addressOf(typed)
    const { origin } = address
    const { stdout } = await this.#reach(origin, CHECK_SCRIPT)
    const { values, missing } = readReport(stdout)
    const target = origin.slice('ssh://'.length)
    const system = values.get('system') ?? ''
    if (system !== 'Linux x86_64' || values.has('musl'))
      throw new SshSetupError(
        'check',
        /^[\w .-]{1,60}$/.test(system)
          ? `${target} runs ${values.has('musl') ? 'a Linux without glibc' : system}. Ari can run on 64-bit x86 Linux with glibc only, such as Ubuntu or Debian.`
          : `${target} did not run a shell command. Ari needs a Linux computer with an ordinary shell.`,
      )
    if (!values.has('done'))
      throw new SshSetupError('check', `The check of ${target} stopped half way. Try again.`)

    const status = hostStatus(values.get('status'))
    const running = status !== null
    if (!running && values.has('foreign')) throw foreign(target)
    const by = values.get('by')
    const installed: SshCheck['installed'] =
      by === 'system' || by === 'ari'
        ? {
            by,
            version: plainVersion(running ? status.version : values.get('version')),
          }
        : null
    const usable = installed !== null && !isOlder(installed.version, FIRST_HOST)
    const root = values.get('uid') === '0'
    const sudo = root ? '' : 'sudo '

    let install: SshCheck['install'] = null
    if (installed === null || isOlder(installed.version, this.#deps.version)) {
      try {
        const release = await this.#findRelease()
        const own = installed?.by !== 'system'
        install = {
          version: release.version,
          bytes: (own ? release.appImage : release.deb).bytes,
          command:
            own || (values.has('service') && values.has('sudo'))
              ? null
              : packageCommand(release, sudo, values.has('service')),
        }
      } catch (error) {
        // An older Ari still connects, so only a computer that needs the release stops here.
        if (!usable) throw error
      }
    }

    const installing = installed === null
    const sandbox = values.get('sandbox')
    // The system package brings its own sandbox profile.
    const profile = sandbox === 'profile' && installed?.by !== 'system'
    const wanted = running ? [] : missing.filter((item) => item !== 'curl' || installing)
    const needed = wanted.length > 0 || (profile && !running)
    const home = values.get('home') ?? ''
    if (needed && profile && !PLAIN_HOME.test(home))
      throw new SshSetupError(
        'check',
        `The home folder on ${target} has an unusual name, so Ari cannot be set up there by itself. Sign in as another user.`,
      )
    const [id = '', release = ''] = (values.get('distro') ?? '').split(' ')
    const t64 = Number.parseInt(release, 10) >= (id === 'debian' ? 13 : 24)
    const commands = [
      ...(wanted.length === 0
        ? []
        : [
            `${sudo}apt-get update`,
            `${sudo}apt-get install -y --no-install-recommends ${wanted.map((item) => PACKAGES[item]!.packages(t64)).join(' ')}`,
          ]),
      ...(profile && !running ? [profileCommand(home, sudo)] : []),
    ]
    const name = values.get('name') ?? ''
    return {
      address: origin,
      system: /^[\w .,()/+-]{1,80}$/.test(name) ? name : 'Linux',
      installed,
      usable,
      running,
      sessions: count(status?.working) + count(status?.waiting),
      install,
      needs: needed
        ? {
            names: [
              ...wanted.map((item) => PACKAGES[item]!.name),
              ...(profile ? ['a sandbox permission'] : []),
            ],
            command: wanted.length > 0 && !values.has('apt') ? null : commands.join(' && '),
          }
        : null,
      sandbox:
        running || installed?.by === 'system' || (sandbox !== 'blocked' && sandbox !== 'root')
          ? 'ok'
          : sandbox,
    }
  }

  /** Waits until the computer lets SSH in, since a setup script is only ever sent once. */
  async wake(origin: string): Promise<void> {
    await this.#reach(origin, WAKE_SCRIPT)
  }

  /**
   * Leaves a ready host there. With `install`, this Ari's version replaces an
   * older one first. Only ever called for a click.
   */
  async prepare(
    origin: string,
    options: Omit<SetupOptions, 'install'> & { install: boolean },
  ): Promise<void> {
    const address = addressOf(origin)
    const release = options.install ? await this.#findRelease() : null
    let step: SshSetupStep = 'connect'
    let size = release?.appImage.bytes ?? 0
    const { stdout } = await this.#deps.tunnels.run(
      address.origin,
      setupScript({ ...options, install: release }),
      {
        timeoutMs: SETUP_TIMEOUT_MS,
        onLine: (line) => {
          const [, name, value] = /^ari:(step|bytes|by)=(\w+)\s*$/.exec(line) ?? []
          if (name === 'by' && value === 'system') size = release?.deb.bytes ?? 0
          else if (name === 'step' && isRemoteStep(value)) {
            step = value
            this.report(address.origin, { step, percent: step === 'download' ? 0 : null })
          } else if (name === 'bytes' && step === 'download' && size > 0)
            this.report(address.origin, {
              step,
              percent: Math.min(100, Math.floor((Number(value) / size) * 100) || 0),
            })
        },
      },
    )
    const { values } = readReport(stdout)
    if (values.has('fail')) throw this.#failed(values, step, address, release)
    if (!values.has('done'))
      throw new SshSetupError(
        step,
        `The SSH connection to ${nameOf(address)} ended before Ari was ready. Try again.`,
      )
  }

  /** The user who signs in over SSH owns that host, so their own request needs no second person. */
  async approve(
    origin: string,
    request: { invitationId: string; code: string; allowTerminal: boolean },
  ): Promise<void> {
    const { stdout } = await this.#deps.tunnels.run(origin, approveScript(request))
    const approved = stdout.split('\n').some((line) => {
      try {
        return (JSON.parse(line) as { ok?: unknown } | null)?.ok === true
      } catch {
        return false
      }
    })
    if (!approved)
      throw new SshSetupError(
        'pair',
        `The Ari host on ${nameOf(addressOf(origin))} did not accept this computer. Try again.`,
      )
  }

  #failed(
    values: Map<string, string>,
    step: SshSetupStep,
    address: SshAddress,
    release: AriRelease | null,
  ): SshSetupError {
    const target = nameOf(address)
    const code = values.get('fail') ?? ''
    const home = values.get('home') ?? ''
    const log = `Its log is ~/${REMOTE_ROOT}/host.log there.`
    const fail = (
      at: SshSetupStep,
      message: string,
      command: string | null = null,
      sandbox = false,
    ): SshSetupError => new SshSetupError(at, message, command, sandbox)
    switch (code) {
      case 'disk':
        return fail(
          step,
          `The disk of ${target} is full. Free at least 900 MB there, then try again.`,
        )
      case 'downloader':
        return fail(
          'download',
          `${target} has neither curl nor wget. Install one there, then try again.`,
          'sudo apt-get install -y curl ca-certificates',
        )
      case 'download':
        return fail(
          'download',
          `${target} could not download Ari from github.com. Check its internet connection, then try again.`,
        )
      case 'checksum':
        return fail(
          'verify',
          'The download does not match the checksum published with the release, so it was deleted and not run. Try again.',
        )
      case 'unpack':
        return fail(
          'unpack',
          `Ari was downloaded but could not be unpacked on ${target}. Check that programs may run from that disk, then try again.`,
        )
      case 'folder':
        return fail(
          step,
          `Ari could not write to ~/${REMOTE_ROOT} on ${target}. Check who owns that folder.`,
        )
      case 'libraries':
        return fail(
          step === 'connect' ? 'check' : step,
          `System packages that Ari needs are missing on ${target}. Check again to see which.`,
        )
      case 'busy':
        return fail(
          'stop',
          `Sessions are working on ${target}, so nothing was stopped. Check again when they are done.`,
        )
      case 'stop':
        return fail(
          'stop',
          `The Ari that runs on ${target} could not be stopped. Stop it there, then try again.`,
        )
      case 'foreign':
        return foreign(target)
      case 'package':
        return fail(
          'check',
          `The Ari on ${target} is a system package you installed, so it was left alone. Update it there, then check again.`,
          release === null ? null : packageCommand(release, 'sudo ', false),
        )
      case 'sudo':
        return fail(
          release === null ? 'start' : 'stop',
          `Ari runs as the system service ${HOST_SERVICE} on ${target}, and sudo is not available there without a password. Run this there, then check again.`,
          release === null
            ? `sudo systemctl start ${HOST_SERVICE}`
            : packageCommand(release, 'sudo ', true),
        )
      case 'sandbox-profile':
        return fail(
          'start',
          `${target} does not let Ari start its browser sandbox. Run this there once, then check again.`,
          PLAIN_HOME.test(home) ? profileCommand(home, 'sudo ') : null,
        )
      case 'sandbox-root':
        return fail(
          'start',
          `Ari's browser sandbox does not work for root. Sign in to ${target} as an ordinary user, or run Ari without the sandbox.`,
          null,
          true,
        )
      case 'sandbox-blocked':
      case 'sandbox-ok':
        return fail(
          'start',
          `${target} is a container that does not allow Ari's browser sandbox. You can run Ari without it.`,
          null,
          true,
        )
      case 'missing':
        return fail('start', `Ari is not installed on ${target}. Check again to install it.`)
      default:
        return fail('start', `Ari did not start on ${target}. ${log}`)
    }
  }
}

const nameOf = (address: SshAddress): string => address.origin.slice('ssh://'.length)

function addressOf(typed: string): SshAddress {
  try {
    return sshAddressOf(typed)
  } catch (error) {
    throw new SshSetupError('connect', (error as Error).message)
  }
}

function foreign(target: string): SshSetupError {
  return new SshSetupError(
    'check',
    `An Ari host already runs on ${target}, but for another user. Sign in as the user who runs it.`,
  )
}

/** For a system package that Ari may not replace by itself. */
function packageCommand(release: AriRelease, sudo: string, service: boolean): string {
  return `curl -fLO ${release.deb.url} && ${sudo}apt-get install -y ./Ari-${release.version}.deb${service ? ` && ${sudo}systemctl restart ${HOST_SERVICE}` : ''}`
}

const REMOTE_STEPS = ['download', 'verify', 'unpack', 'stop', 'start'] as const
function isRemoteStep(value: string | undefined): value is (typeof REMOTE_STEPS)[number] {
  return REMOTE_STEPS.some((step) => step === value)
}
