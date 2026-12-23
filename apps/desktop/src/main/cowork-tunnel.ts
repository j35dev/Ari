import { spawn as spawnProcess } from 'node:child_process'
import { createHash, randomUUID } from 'node:crypto'
import { createWriteStream } from 'node:fs'
import { chmod, mkdir, readdir, rename, rm, stat } from 'node:fs/promises'
import { join } from 'node:path'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('desktop:cowork-tunnel')

/**
 * The cloudflared release Ari runs, and the SHA-256 of each file it may fetch.
 * The hashes ship inside Ari, so a download is checked against values that did
 * not come from the same place as the file. They are the digests GitHub reports
 * for the release assets; for Windows and Linux they also match the checksums
 * Cloudflare lists in the release notes.
 */
export const CLOUDFLARED_VERSION = '2026.12.2'

export interface CloudflaredAsset {
  asset: string
  sha256: string
  /** A .tgz holding the binary, as Cloudflare ships it for macOS. */
  archive?: true
}

const WINDOWS_X64: CloudflaredAsset = {
  asset: 'cloudflared-windows-amd64.exe',
  sha256: '6957105acaf646bd45a85f651057bde93738a7124dc41d6324f8abfe530a7264',
}

const ASSETS: Record<string, CloudflaredAsset> = {
  'win32-x64': WINDOWS_X64,
  // There is no Arm build for Windows; Windows on Arm runs the x64 one.
  'win32-arm64': WINDOWS_X64,
  'win32-ia32': {
    asset: 'cloudflared-windows-386.exe',
    sha256: '017709a6d7e6bebb1e6691a0e856002a78ba1431531a31495ce85a04c69305b1',
  },
  'darwin-x64': {
    asset: 'cloudflared-darwin-amd64.tgz',
    sha256: 'f64432dc7b116f78f70853900cc2bb2fd8bc2d9b38acd704b23dcdce2cacfa97',
    archive: true,
  },
  'darwin-arm64': {
    asset: 'cloudflared-darwin-arm64.tgz',
    sha256: '9a01239dc2fbdb1af4b7ea7230db612069ae2e6a2ca4466ee70e18b04b7156e3',
    archive: true,
  },
  'linux-x64': {
    asset: 'cloudflared-linux-amd64',
    sha256: '758796d8fdea3c095a6899865e50a7a80b99d12d63a6e0e881ac14dcb1da51c2',
  },
  'linux-arm64': {
    asset: 'cloudflared-linux-arm64',
    sha256: '4dcab96c353485a9b7f3919c2762f2875560553469460c821a696b6f16e2d947',
  },
  'linux-arm': {
    asset: 'cloudflared-linux-arm',
    sha256: 'e175a36a85d351d0eb2078bd1f7b7b1ce65330644ab85ce30849244f4eb60010',
  },
}

export function cloudflaredAsset(platform: string, arch: string): CloudflaredAsset | null {
  return ASSETS[`${platform}-${arch}`] ?? null
}

export function cloudflaredUrl(asset: CloudflaredAsset): string {
  return `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${asset.asset}`
}

/** Bigger than any cloudflared build; a larger answer is not the file we asked for. */
const DOWNLOAD_MAX = 150 * 1024 * 1024
const DOWNLOAD_MS = 10 * 60_000

export interface CloudflaredInstall {
  /** Folder that keeps the binary, under Ari's own data. */
  dir: string
  platform?: string
  arch?: string
  fetch?: typeof fetch
  /** Unpacks a .tgz into a folder. */
  extract?: (archive: string, into: string) => Promise<void>
  /** Test seam: the file to fetch instead of the pinned one. */
  asset?: CloudflaredAsset
}

function binaryName(platform: string): string {
  return platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'
}

/** Where the pinned cloudflared lives once fetched. */
export function cloudflaredPath(dir: string, platform: string = process.platform): string {
  return join(dir, `cloudflared-${CLOUDFLARED_VERSION}`, binaryName(platform))
}

function untar(archive: string, into: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawnProcess('tar', ['-xzf', archive, '-C', into], {
      stdio: 'ignore',
      windowsHide: true,
    })
    child.once('error', reject)
    child.once('exit', (code) =>
      code === 0 ? resolve() : reject(new Error('The tunnel download could not be unpacked.')),
    )
  })
}

async function exists(path: string): Promise<boolean> {
  try {
    return (await stat(path)).isFile()
  } catch {
    return false
  }
}

/** Streams a download to `file`, hashing as it goes. */
async function download(url: string, file: string, fetcher: typeof fetch): Promise<string> {
  let res: Response
  try {
    res = await fetcher(url, { redirect: 'follow', signal: AbortSignal.timeout(DOWNLOAD_MS) })
  } catch {
    throw new Error('The tunnel could not be downloaded. Check your internet connection.')
  }
  if (!res.ok || !res.body)
    throw new Error(`The tunnel download failed (${String(res.status)}). Try again later.`)
  const hash = createHash('sha256')
  const out = createWriteStream(file, { mode: 0o700 })
  const done = new Promise<void>((resolve, reject) => {
    out.once('finish', resolve)
    out.once('error', reject)
  })
  let size = 0
  const reader = res.body.getReader()
  try {
    for (let next = await reader.read(); !next.done; next = await reader.read()) {
      size += next.value.length
      if (size > DOWNLOAD_MAX) {
        void reader.cancel()
        throw new Error('The tunnel download was larger than expected, so Ari stopped it.')
      }
      hash.update(next.value)
      if (!out.write(next.value)) await new Promise((resolve) => out.once('drain', resolve))
    }
  } finally {
    out.end()
    await done.catch(() => undefined)
  }
  return hash.digest('hex')
}

/**
 * The pinned cloudflared for this computer, downloaded from Cloudflare's GitHub
 * release the first time and checked against the SHA-256 Ari ships. A file that
 * does not match is deleted and never run.
 */
export async function ensureCloudflared(options: CloudflaredInstall): Promise<string> {
  const platform = options.platform ?? process.platform
  const arch = options.arch ?? process.arch
  const asset = options.asset ?? cloudflaredAsset(platform, arch)
  if (!asset) throw new Error('Reaching a team over the internet is not available on this system.')
  const target = cloudflaredPath(options.dir, platform)
  if (await exists(target)) return target

  const work = join(options.dir, `download-${randomUUID()}`)
  await mkdir(work, { recursive: true })
  try {
    const file = join(work, asset.archive ? 'cloudflared.tgz' : binaryName(platform))
    const sha256 = await download(cloudflaredUrl(asset), file, options.fetch ?? fetch)
    if (sha256 !== asset.sha256) {
      log.warn('cloudflared download did not match its pinned hash', { asset: asset.asset })
      throw new Error(
        'The tunnel download did not match what Cloudflare published, so Ari deleted it.',
      )
    }
    let binary = file
    if (asset.archive) {
      const unpacked = join(work, 'unpacked')
      await mkdir(unpacked)
      await (options.extract ?? untar)(file, unpacked)
      binary = join(unpacked, binaryName(platform))
      if (!(await exists(binary)))
        throw new Error('The tunnel download did not hold the expected program.')
    }
    if (platform !== 'win32') await chmod(binary, 0o755)
    await mkdir(join(options.dir, `cloudflared-${CLOUDFLARED_VERSION}`), { recursive: true })
    await rename(binary, target)
    // Older pinned versions are no longer run.
    for (const entry of await readdir(options.dir))
      if (entry.startsWith('cloudflared-') && entry !== `cloudflared-${CLOUDFLARED_VERSION}`)
        await rm(join(options.dir, entry), { recursive: true, force: true })
    return target
  } finally {
    await rm(work, { recursive: true, force: true })
  }
}

// ── Running a tunnel ──

export type CoworkTunnelConfig =
  { mode: 'quick'; port: number } | { mode: 'named'; port: number; token: string; address: string }

export interface CoworkTunnelState {
  status: 'off' | 'downloading' | 'starting' | 'online' | 'failed'
  /** The https address the tunnel serves, once known. */
  address: string | null
  error: string | null
}

/** What Ari needs of a started process; a test passes its own. */
export interface TunnelChild {
  stdout: NodeJS.ReadableStream | null
  stderr: NodeJS.ReadableStream | null
  once(event: 'exit', listener: (code: number | null) => void): unknown
  once(event: 'error', listener: (error: Error) => void): unknown
  kill(): unknown
}

export interface CoworkTunnelOptions {
  /** The cloudflared to run, fetched on first use. */
  binary: () => Promise<string>
  /** cloudflared's home, so a config the person keeps for other tunnels is never read. */
  home: string
  onChange: (state: CoworkTunnelState) => void
  spawn?: (file: string, args: string[], env: NodeJS.ProcessEnv) => TunnelChild
}

const QUICK_ADDRESS = /https:\/\/(?!api\.)[a-z0-9-]+\.trycloudflare\.com/i
const CONNECTED = /Registered tunnel connection/i
const BACKOFF_MS = [2_000, 5_000, 15_000, 30_000, 60_000]

/** The useful part of a cloudflared error line. */
function errorOf(line: string): string | null {
  if (!/\bERR\b|error=|failed/i.test(line)) return null
  if (/Unauthorized|invalid token|TunnelToken/i.test(line))
    return 'Cloudflare did not accept the tunnel token.'
  if (/quick Tunnel/i.test(line)) return 'Cloudflare could not make a tunnel right now.'
  return null
}

/**
 * One cloudflared process: a quick tunnel (a new trycloudflare.com address
 * each start) or a named tunnel run with its token. It restarts with backoff
 * when it stops on its own.
 */
export class CoworkTunnel {
  readonly #options: CoworkTunnelOptions
  #config: CoworkTunnelConfig | null = null
  #child: TunnelChild | null = null
  #retry: ReturnType<typeof setTimeout> | null = null
  #attempt = 0
  #generation = 0
  state: CoworkTunnelState = { status: 'off', address: null, error: null }

  constructor(options: CoworkTunnelOptions) {
    this.#options = options
  }

  #set(patch: Partial<CoworkTunnelState>): void {
    this.state = { ...this.state, ...patch }
    this.#options.onChange(this.state)
  }

  #spawn(file: string, args: string[], env: NodeJS.ProcessEnv): TunnelChild {
    if (this.#options.spawn) return this.#options.spawn(file, args, env)
    return spawnProcess(file, args, {
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    })
  }

  /** Starts, or restarts with a new config. The same config again changes nothing. */
  start(config: CoworkTunnelConfig): void {
    if (this.#config && JSON.stringify(this.#config) === JSON.stringify(config) && this.#child)
      return
    this.stop()
    this.#config = config
    this.#attempt = 0
    void this.#run(++this.#generation)
  }

  async #run(generation: number): Promise<void> {
    const config = this.#config
    if (!config || generation !== this.#generation) return
    let binary: string
    try {
      this.#set({ status: 'downloading', error: null })
      binary = await this.#options.binary()
    } catch (error) {
      if (generation === this.#generation)
        this.#set({
          status: 'failed',
          address: null,
          error: error instanceof Error ? error.message : 'The tunnel could not be set up.',
        })
      return
    }
    if (generation !== this.#generation) return
    this.#set({
      status: 'starting',
      address: config.mode === 'named' ? config.address : null,
      error: null,
    })
    await mkdir(this.#options.home, { recursive: true }).catch(() => undefined)
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      HOME: this.#options.home,
      USERPROFILE: this.#options.home,
    }
    const origin = `http://127.0.0.1:${String(config.port)}`
    const args =
      config.mode === 'quick'
        ? ['tunnel', '--no-autoupdate', '--url', origin]
        : ['tunnel', '--no-autoupdate', 'run']
    // The token goes in the environment, not the command line other programs can read.
    if (config.mode === 'named') env.TUNNEL_TOKEN = config.token
    let child: TunnelChild
    try {
      child = this.#spawn(binary, args, env)
    } catch (error) {
      this.#exited(
        generation,
        error instanceof Error ? error.message : 'cloudflared did not start.',
      )
      return
    }
    this.#child = child
    let lastError: string | null = null
    // A chunk can end in the middle of the line that names the address.
    const reader = () => {
      let rest = ''
      return (chunk: Buffer | string) => {
        const lines = (rest + String(chunk)).split(/\r?\n/)
        rest = (lines.pop() ?? '').slice(-4_096)
        read(lines)
      }
    }
    const read = (lines: string[]) => {
      if (generation !== this.#generation) return
      for (const line of lines) {
        if (!line.trim()) continue
        const address = config.mode === 'quick' ? QUICK_ADDRESS.exec(line)?.[0] : null
        if (address) this.#set({ address: address.toLowerCase() })
        if (CONNECTED.test(line) && this.state.status !== 'online') {
          this.#attempt = 0
          this.#set({ status: 'online', error: null })
        }
        lastError = errorOf(line) ?? lastError
      }
    }
    child.stdout?.on('data', reader())
    child.stderr?.on('data', reader())
    child.once('error', (error) => this.#exited(generation, error.message))
    child.once('exit', () => this.#exited(generation, lastError))
  }

  #exited(generation: number, error: string | null): void {
    if (generation !== this.#generation) return
    this.#child = null
    const delay = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)] ?? 60_000
    this.#attempt++
    log.warn('tunnel stopped; starting it again', { error, delay })
    this.#set({
      status: 'failed',
      address: this.#config?.mode === 'named' ? this.#config.address : null,
      error: error ?? 'The tunnel stopped. Ari is starting it again.',
    })
    this.#retry = setTimeout(() => {
      this.#retry = null
      void this.#run(generation)
    }, delay)
  }

  stop(): void {
    this.#generation++
    this.#config = null
    if (this.#retry) clearTimeout(this.#retry)
    this.#retry = null
    const child = this.#child
    this.#child = null
    child?.kill()
    if (this.state.status !== 'off') this.#set({ status: 'off', address: null, error: null })
  }
}
