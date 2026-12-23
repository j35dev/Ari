import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { PhoneLinkStep, TailscaleServeMapping } from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import {
  NOT_INSTALLED,
  asRecord,
  defaultRunner,
  firstSentence,
  loopbackEndpoint,
  originFor,
  parseJson,
  readServeConfig,
  rootMount,
  sameOtherMounts,
  signature,
  validPort,
  type ServeConfig,
  type TailscaleRunner,
  type TailscaleServe,
} from './tailscale'

const log = createLogger('desktop:tailscale-funnel')

/**
 * The phone link that never changes: Tailscale Funnel, which gives this
 * computer a public https address with nothing to install on the phone.
 *
 * What it relies on (Tailscale 1.104, tailscale.com/kb/1223 and /kb/1311):
 *  - a signed-in computer with a ts.net name;
 *  - the tailnet's HTTPS and the `funnel` attribute. Both show as capabilities
 *    in `tailscale status --json`, so whether they are there is known without
 *    changing anything. Where they are missing, `tailscale funnel` prints a
 *    login.tailscale.com page on which the user allows both, and waits;
 *  - port 443, 8443 or 10000, whichever the tailnet permits.
 *
 * Funnel is a property of a whole port, so making a port public publishes
 * every mount on it. Ari therefore only ever takes a port nothing is on, or
 * the one it recorded as its own, and never turns an existing mapping public.
 */

const INSTALL_URL = 'https://tailscale.com/download'
const SIGN_IN_PAGE = /https:\/\/login\.tailscale\.com\/a\/[\w-]+/
const ALLOW_PAGE = /https:\/\/login\.tailscale\.com\/f\/funnel\?[\w=&%.~-]+/
const DEFAULT_PORTS = [443, 8443, 10000]

export interface FunnelState {
  /** What the user has to do next; null when nothing is missing. */
  step: PhoneLinkStep | null
  /** Ari's address on Funnel, once Tailscale confirms it. */
  origin: string | null
  /** The page for the step, when Tailscale named one. */
  url: string | null
  error: string | null
}

interface Ownership {
  version: 1
  httpsPort: number
  origin: string
  target: string
  enabled: boolean
}

interface Node {
  dnsName: string
  allowed: boolean
  ports: (port: number) => boolean
}

const waiting = (step: PhoneLinkStep, url: string | null = null): FunnelState => ({
  step,
  origin: null,
  url,
  error: null,
})
const refused = (error: string): FunnelState => ({ step: null, origin: null, url: null, error })

export class TailscaleFunnel {
  readonly #runner: TailscaleRunner
  readonly #serve: Pick<TailscaleServe, 'exclusive'>
  readonly #dir: string
  #ownership: Ownership | null = null

  constructor(options: {
    runner?: TailscaleRunner
    serve: Pick<TailscaleServe, 'exclusive'>
    profileDir: string
  }) {
    this.#runner = options.runner ?? defaultRunner
    this.#serve = options.serve
    this.#dir = options.profileDir
  }

  /** Whether a mapping is the one this made, so the private setup does not report it as foreign. */
  owns = (mapping: TailscaleServeMapping): boolean => owns(this.#ownership, mapping)

  /** Reads what is missing. Changes nothing. */
  async check(): Promise<FunnelState> {
    await this.#read().catch(() => undefined)
    const node = await this.#node()
    if ('step' in node) return node
    return node.allowed ? { step: null, origin: null, url: null, error: null } : waiting('allow')
  }

  /**
   * Gives Ari's port a public address, or says which step is missing. Asking
   * again for a target that is already published changes nothing.
   */
  enable(port: number): Promise<FunnelState> {
    return this.#serve
      .exclusive(() => this.#enable(port))
      .catch((error: unknown) => {
        log.warn('funnel could not be turned on', { error: String(error) })
        return refused(error instanceof Error ? error.message : String(error))
      })
  }

  async #enable(port: number): Promise<FunnelState> {
    const node = await this.#node()
    if ('step' in node) return node
    await this.#read()
    const before = await readServeConfig(this.#runner, node.dnsName)
    if ('error' in before) return refused(before.error)

    const target = `http://127.0.0.1:${port}`
    const own = this.#ownership?.enabled === true ? this.#ownership : null
    const mine = own === null ? undefined : rootMount(before, own.httpsPort)
    const held = own !== null && mine !== undefined && owns(own, mine)
    const open = held && before.funnel.has(own.httpsPort)
    if (open && mine.target === target)
      return { step: null, origin: own.origin, url: null, error: null }

    // Ours but no longer public: making it public again would publish whatever
    // else has been put on the port since, so then another port is taken.
    const reuse =
      open ||
      (held &&
        before.mappings.filter((mapping) => mapping.httpsPort === own.httpsPort).length === 1)
    const httpsPort = reuse
      ? own.httpsPort
      : [...(own === null ? [] : [own.httpsPort]), ...DEFAULT_PORTS].find(
          (candidate) => !before.occupied.has(candidate) && node.ports(candidate),
        )
    if (httpsPort === undefined)
      return refused(
        'Every address Tailscale can make public is already used on this computer. Ari left them as they are.',
      )

    await mkdir(this.#dir, { recursive: true })
    // The last read before the change is a fresh one: the configuration is
    // shared with every other program on this computer.
    const now = await readServeConfig(this.#runner, node.dnsName)
    if ('error' in now) return refused(now.error)
    if (signature(now, httpsPort) !== signature(before, httpsPort))
      return refused('Tailscale’s settings changed while Ari was reading them. Try again.')

    const result = await this.#runner(
      [
        'funnel',
        '--bg',
        `--https=${httpsPort}`,
        '--set-path=/',
        ...(reuse ? ['--yes'] : []),
        target,
      ],
      { until: ALLOW_PAGE },
    )
    const page = ALLOW_PAGE.exec(`${result.stdout}\n${result.stderr}`)?.[0]
    if (page !== undefined) return waiting('allow', page)
    if (result.code !== 0) return refused(refusal(result))

    const after = await readServeConfig(this.#runner, node.dnsName)
    if ('error' in after) return refused(after.error)
    const added = rootMount(after, httpsPort)
    if (
      added?.target !== target ||
      added.kind !== 'proxy' ||
      !after.funnel.has(httpsPort) ||
      after.incompatible.has(httpsPort) ||
      !sameOtherMounts(before, after, httpsPort) ||
      !samePublicPorts(before, after, httpsPort)
    )
      return refused('Tailscale did not confirm the new link. Check Tailscale and try again.')
    await this.#save({ version: 1, httpsPort, origin: added.origin, target, enabled: true })
    return { step: null, origin: added.origin, url: null, error: null }
  }

  /** Takes Ari's own public mapping away, and nothing else. */
  disable(): Promise<string | null> {
    return this.#serve
      .exclusive(async () => {
        await this.#read()
        const own = this.#ownership
        if (own?.enabled !== true) return null
        const config = await readServeConfig(this.#runner, new URL(own.origin).hostname)
        if ('error' in config) return config.error
        const mount = rootMount(config, own.httpsPort)
        if (mount !== undefined && owns(own, mount)) {
          // `serve … off` removes one handler, and the port's public flag with
          // the last one. `funnel … off` would first ask for the permission
          // back if it had been withdrawn.
          const result = await this.#runner([
            'serve',
            '--bg',
            `--https=${own.httpsPort}`,
            '--set-path=/',
            'off',
          ])
          if (result.code !== 0) return refusal(result)
          const after = await readServeConfig(this.#runner, new URL(own.origin).hostname)
          if ('error' in after) return after.error
          if (rootMount(after, own.httpsPort) !== undefined)
            return 'Tailscale did not confirm that the link is off. Check Tailscale.'
        }
        await this.#save({ ...own, enabled: false })
        return null
      })
      .catch((error: unknown) => (error instanceof Error ? error.message : String(error)))
  }

  /**
   * The page to open for the step the user is on. Signing in is the one step
   * that has to ask Tailscale for its page, so it only happens on a click.
   */
  async page(step: PhoneLinkStep): Promise<{ url: string | null; error: string | null }> {
    if (step === 'install') return { url: INSTALL_URL, error: null }
    if (step === 'approve-computer')
      return { url: 'https://login.tailscale.com/admin/machines', error: null }
    if (step === 'sign-in' || step === 'connect') {
      const node = await this.#node()
      const ready = 'step' in node ? node.url : null
      if (ready !== null) return { url: ready, error: null }
      const result = await this.#runner(['up'], { until: SIGN_IN_PAGE })
      const url = SIGN_IN_PAGE.exec(`${result.stdout}\n${result.stderr}`)?.[0] ?? null
      if (url !== null || result.code === 0) return { url, error: null }
    }
    return { url: null, error: 'Open Tailscale on this computer and sign in there.' }
  }

  async #node(): Promise<Node | FunnelState> {
    const result = await this.#runner(['status', '--json'])
    if (result.code === NOT_INSTALLED) return waiting('install')
    const top = asRecord(parseJson(result.stdout))
    const state = top?.['BackendState']
    if (state === 'NeedsLogin' || state === 'NoState') {
      const url = SIGN_IN_PAGE.exec(typeof top?.['AuthURL'] === 'string' ? top['AuthURL'] : '')
      return waiting('sign-in', url?.[0] ?? null)
    }
    if (state === 'Stopped') return waiting('connect')
    if (state === 'NeedsMachineAuth') return waiting('approve-computer')
    if (result.code !== 0 || state !== 'Running') return waiting('open')
    const self = asRecord(top?.['Self'])
    const dnsName =
      typeof self?.['DNSName'] === 'string' ? self['DNSName'].replace(/\.$/, '').toLowerCase() : ''
    if (!/^[a-z0-9.-]+\.ts\.net$/.test(dnsName))
      return refused(
        'Tailscale has no name for this computer yet. Turn on MagicDNS in Tailscale’s settings, then try again.',
      )
    // `CapMap` since 1.50; the plain list before that.
    const capabilities = [
      ...Object.keys(asRecord(self?.['CapMap']) ?? {}),
      ...(Array.isArray(self?.['Capabilities']) ? self['Capabilities'].map(String) : []),
    ]
    const has = (name: string) =>
      capabilities.includes(name) || capabilities.includes(`https://tailscale.com/cap/${name}`)
    return {
      dnsName,
      allowed: has('https') && has('funnel'),
      ports: permittedPorts(capabilities),
    }
  }

  get #file(): string {
    return join(this.#dir, 'tailscale-funnel.json')
  }

  async #read(): Promise<void> {
    let raw: string
    try {
      raw = await readFile(this.#file, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      this.#ownership = null
      return
    }
    const value = asRecord(parseJson(raw))
    const { httpsPort, origin, target, enabled } = value ?? {}
    if (
      value?.['version'] !== 1 ||
      !validPort(httpsPort) ||
      typeof origin !== 'string' ||
      !/^https:\/\/[a-z0-9.-]+\.ts\.net(:\d+)?$/.test(origin) ||
      originFor(new URL(origin).hostname, httpsPort) !== origin ||
      typeof target !== 'string' ||
      !/^http:\/\/127\.0\.0\.1:\d+$/.test(target) ||
      loopbackEndpoint(target) === null ||
      typeof enabled !== 'boolean'
    )
      throw new Error('Ari could not read which Tailscale link is its own, so it left them alone.')
    this.#ownership = { version: 1, httpsPort, origin, target, enabled }
  }

  async #save(ownership: Ownership): Promise<void> {
    await mkdir(this.#dir, { recursive: true })
    const temporary = `${this.#file}.${randomUUID()}.tmp`
    try {
      await writeFile(temporary, JSON.stringify(ownership), { mode: 0o600, flag: 'wx' })
      await rename(temporary, this.#file)
    } finally {
      await rm(temporary, { force: true })
    }
    this.#ownership = ownership
  }
}

function owns(ownership: Ownership | null, mapping: TailscaleServeMapping): boolean {
  return (
    ownership?.enabled === true &&
    mapping.mountPath === '/' &&
    mapping.kind === 'proxy' &&
    mapping.httpsPort === ownership.httpsPort &&
    mapping.origin === ownership.origin &&
    mapping.target === ownership.target
  )
}

/** No port but ours may have become public, or stopped being so. */
function samePublicPorts(before: ServeConfig, after: ServeConfig, port: number): boolean {
  const others = (config: ServeConfig) =>
    [...config.funnel]
      .filter((entry) => entry !== port)
      .sort()
      .join()
  return others(before) === others(after)
}

/** The ports the tailnet lets Funnel use: `…/cap/funnel-ports?ports=443,8000-8100`. */
function permittedPorts(capabilities: readonly string[]): (port: number) => boolean {
  const listed = capabilities
    .map((entry) => /\/cap\/funnel-ports\?ports=([\d,-]+)$/.exec(entry)?.[1])
    .find((entry) => entry !== undefined)
  if (listed === undefined) return (port) => DEFAULT_PORTS.includes(port)
  const ranges = listed.split(',').map((part) => {
    const [from = NaN, to = from] = part.split('-').map(Number)
    return [from, to] as const
  })
  return (port) => ranges.some(([from, to]) => port >= from && port <= to)
}

function refusal(result: { stdout: string; stderr: string }): string {
  const detail = firstSentence(result.stderr) ?? firstSentence(result.stdout)
  return detail === null
    ? 'Tailscale did not turn the link on. Open Tailscale and try again.'
    : `Tailscale did not make the change: ${detail}`
}
