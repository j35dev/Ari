import { execFile } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { access, chmod, mkdir, readdir, rename, rm, writeFile } from 'node:fs/promises'
import { basename, dirname, join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { x } from 'tar'
import { createLogger } from '@ari/shared/logger'
import { readJson, writeAtomic } from '../marketplace/files'

const log = createLogger('desktop:ccusage')

const REGISTRY = 'https://registry.npmjs.org'
/** The hosts ccusage publishes a native program for. */
const TARGETS = ['win32', 'darwin', 'linux'].flatMap((os) => [`${os}-x64`, `${os}-arm64`])
const RELEASE_CHECK_MS = 12 * 60 * 60_000
/** How long reports go through npx after a download that failed, rather than wait on it again. */
const INSTALL_RETRY_MS = 60 * 60_000
const LOOKUP_TIMEOUT_MS = 15_000
const DOWNLOAD_TIMEOUT_MS = 90_000

interface Installed {
  version: string
  checkedAt: number
}

export interface CcusageToolOptions {
  /** Directory Ari owns; each version gets its own folder inside. */
  dir: string
  platform?: string
  arch?: string
  fetch?: typeof fetch
  now?: () => number
  /** Proves a downloaded program starts on this machine; rejects when it does not. */
  tryRun?: (binary: string) => Promise<unknown>
}

/**
 * The native ccusage program, kept by Ari. `npx ccusage@latest` spends most of
 * its time in npm, so Ari downloads the same published package itself, checks
 * it against the registry's hash, and starts the program inside directly.
 */
export class CcusageTool {
  readonly #dir: string
  readonly #target: string
  readonly #program: string
  readonly #fetch: typeof fetch
  readonly #now: () => number
  readonly #tryRun: (binary: string) => Promise<unknown>
  #installing: Promise<string> | null = null
  #failedAt: number | null = null

  constructor(options: CcusageToolOptions) {
    const platform = options.platform ?? process.platform
    this.#dir = options.dir
    this.#target = `${platform}-${options.arch ?? process.arch}`
    this.#program = platform === 'win32' ? 'ccusage.exe' : 'ccusage'
    this.#fetch = options.fetch ?? globalThis.fetch
    this.#now = options.now ?? Date.now
    this.#tryRun = options.tryRun ?? printVersion
  }

  /** The installed program, downloading it when there is none. Null when Ari cannot get one. */
  async ensure(): Promise<string | null> {
    const installed = await this.#installed()
    if (installed !== null) return this.#path(installed.version)
    if (!TARGETS.includes(this.#target)) return null
    const failedFor = this.#failedAt === null ? Infinity : this.#now() - this.#failedAt
    if (failedFor >= 0 && failedFor < INSTALL_RETRY_MS) return null
    try {
      return await this.#install()
    } catch (error) {
      this.#failedAt = this.#now()
      log.warn('could not install ccusage', { error: String(error) })
      return null
    }
  }

  /** Moves to the newest release for the next report. Keeps the current one on any failure. */
  async update(): Promise<void> {
    const installed = await this.#installed()
    if (installed === null) return
    const age = this.#now() - installed.checkedAt
    if (age >= 0 && age < RELEASE_CHECK_MS) return
    try {
      await this.#install()
    } catch (error) {
      log.warn('could not update ccusage', { error: String(error) })
    }
  }

  /** Forgets a program that would not start, so the next report downloads it again. */
  async discard(): Promise<void> {
    await rm(this.#stamp(), { force: true })
  }

  #stamp(): string {
    return join(this.#dir, 'installed.json')
  }

  #path(version: string): string {
    return join(this.#dir, version, this.#program)
  }

  async #installed(): Promise<Installed | null> {
    const stamp = (await readJson(this.#stamp())) as Partial<Installed> | null
    if (!isVersion(stamp?.version) || typeof stamp?.checkedAt !== 'number') return null
    try {
      await access(this.#path(stamp.version))
      return { version: stamp.version, checkedAt: stamp.checkedAt }
    } catch {
      return null
    }
  }

  #install(): Promise<string> {
    this.#installing ??= this.#installLatest().finally(() => {
      this.#installing = null
    })
    return this.#installing
  }

  async #installLatest(): Promise<string> {
    const name = `ccusage-${this.#target}`
    const base = `${REGISTRY}/@ccusage/${name}`
    const release = (await (await this.#get(`${base}/latest`, LOOKUP_TIMEOUT_MS)).json()) as {
      version?: unknown
      dist?: { integrity?: unknown }
    } | null
    const version = release?.version
    const integrity = release?.dist?.integrity
    if (!isVersion(version) || typeof integrity !== 'string' || !integrity.startsWith('sha512-'))
      throw new Error('unexpected registry answer')

    const installed = await this.#installed()
    if (installed?.version !== version) {
      const download = await this.#get(`${base}/-/${name}-${version}.tgz`, DOWNLOAD_TIMEOUT_MS)
      const archive = Buffer.from(await download.arrayBuffer())
      if (`sha512-${createHash('sha512').update(archive).digest('base64')}` !== integrity)
        throw new Error('checksum mismatch')
      await this.#unpack(archive, version, installed?.version)
      log.info('ccusage installed', { version })
    }
    await writeAtomic(this.#stamp(), JSON.stringify({ version, checkedAt: this.#now() }))
    return this.#path(version)
  }

  async #get(url: string, timeoutMs: number): Promise<Response> {
    const response = await this.#fetch(url, { signal: AbortSignal.timeout(timeoutMs) })
    if (!response.ok) throw new Error(`HTTP ${response.status}`)
    return response
  }

  /** Puts the program in place only once it has started successfully. */
  async #unpack(archive: Buffer, version: string, keep: string | undefined): Promise<void> {
    // The version in use stays until the update after this one: a report may be running from it.
    for (const entry of await readdir(this.#dir).catch(() => [])) {
      if (entry !== keep && entry !== 'installed.json')
        await rm(join(this.#dir, entry), { recursive: true, force: true }).catch(() => undefined)
    }
    const staging = join(this.#dir, `.staging-${randomUUID()}`)
    try {
      await mkdir(staging, { recursive: true })
      const file = join(staging, 'package.tgz')
      await writeFile(file, archive)
      const wanted = `package/bin/${this.#program}`
      await x({ file, cwd: staging, strict: true, filter: (path) => path === wanted })
      const binary = join(staging, wanted)
      await chmod(binary, 0o755)
      await this.#tryRun(binary)
      await moveInto(join(staging, 'package', 'bin'), join(this.#dir, version))
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => undefined)
    }
  }
}

/**
 * Windows checks a program it has not seen before the call that starts it
 * returns, which held up Ari for most of a second. `cmd` takes that wait instead.
 */
async function printVersion(binary: string): Promise<void> {
  const [file, args] =
    process.platform === 'win32'
      ? ['cmd.exe', ['/d', '/c', `.\\${basename(binary)}`, '--version']]
      : [binary, ['--version']]
  await promisify(execFile)(file, args, {
    cwd: dirname(binary),
    timeout: 15_000,
    windowsHide: true,
  })
}

/** Windows can hold a program for a moment after it ran, which refuses the move. */
async function moveInto(from: string, to: string): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to)
    } catch (error) {
      if (attempt === 6) throw error
      await delay(100 * attempt)
    }
  }
}

function isVersion(value: unknown): value is string {
  return typeof value === 'string' && /^\d+\.\d+\.\d+(-[\w.]+)?$/.test(value)
}
