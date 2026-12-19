import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { networkInterfaces, type NetworkInterfaceInfo } from 'node:os'
import { createSocket } from 'node:dgram'
import { join } from 'node:path'
import { z } from 'zod'
import type {
  CoworkConnectionView,
  CoworkHostInternet,
  CoworkHostView,
  coworkRpcParams,
} from '@ari/contracts/cowork'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { createLogger } from '@ari/shared/logger'
import { isPrivateHost, secureCoworkServer } from './cowork-address'
import type { CoworkHostToMain, CoworkHostToWorker } from './cowork-host-protocol'
import type { CoworkTunnelConfig, CoworkTunnelState } from './cowork-tunnel'
import type { CoworkService } from './cowork'
import type { RpcRegistry } from './rpc-registry'

const log = createLogger('desktop:cowork-host')

const DEFAULT_PORT = 7420
/** How long the server has to say it is listening. */
const READY_MS = 20_000
const RESTART_MS = [1_000, 5_000, 15_000, 60_000]
/** Network addresses change when a laptop moves; checked this often while hosting. */
const ADDRESS_CHECK_MS = 30_000

type HostSettings = z.infer<(typeof coworkRpcParams)['cowork.host.set']>

const savedSchema = z.object({
  version: z.literal(1),
  enabled: z.boolean(),
  port: z.number().int().min(1).max(65535).nullable(),
  internet: z.enum(['off', 'quick', 'named']) satisfies z.ZodType<CoworkHostInternet>,
  named: z
    .object({
      address: z.string(),
      token: z.string().nullable(),
      sealed: z.boolean(),
    })
    .nullable(),
})
type Saved = z.infer<typeof savedSchema>

const NOTHING_SAVED: Saved = {
  version: 1,
  enabled: false,
  port: null,
  internet: 'off',
  named: null,
}

/** The utility process running the server; a test passes its own. */
export interface CoworkHostWorker {
  postMessage(message: CoworkHostToWorker): void
  on(event: 'message', listener: (message: CoworkHostToMain) => void): unknown
  once(event: 'exit', listener: (code: number) => void): unknown
  kill(): unknown
}

/** What the host needs of the tunnel. */
export interface CoworkHostTunnel {
  state: CoworkTunnelState
  start(config: CoworkTunnelConfig): void
  stop(): void
}

export interface CoworkHostOptions {
  /** Folder for the host's settings, data and cloudflared. */
  dir: string
  fork: () => CoworkHostWorker
  /** Builds the tunnel; it reports changes through `changed`. */
  tunnel: (changed: () => void) => CoworkHostTunnel
  secrets: () => SecretBox | null
  service: Pick<CoworkService, 'create' | 'hostRoute'>
  onChange: (view: CoworkHostView) => void
  interfaces?: () => NodeJS.Dict<NetworkInterfaceInfo[]>
  /** The address this computer reaches the internet from; see {@link routedAddress}. */
  routed?: () => Promise<string | null>
}

/**
 * The local address the system would use to reach the internet. Virtual
 * adapters (VirtualBox calls its own "Ethernet 3") cannot be told apart by
 * name, but they never carry the default route. A UDP connect sends nothing.
 */
export function routedAddress(): Promise<string | null> {
  return new Promise((resolve) => {
    const socket = createSocket('udp4')
    const done = (address: string | null) => {
      socket.close()
      resolve(address)
    }
    socket.once('error', () => done(null))
    socket.connect(53, '1.1.1.1', () => {
      try {
        done(socket.address().address)
      } catch {
        done(null)
      }
    })
  })
}

/** Adapters other machines make for themselves: nobody else can reach this computer through them. */
const VIRTUAL = /vEthernet|WSL|Hyper-V|VirtualBox|VMware|docker|^br-|^veth|^virbr/i

/** This computer's addresses on its networks, home and office networks before VPN ones. */
export function lanAddresses(
  interfaces: NodeJS.Dict<NetworkInterfaceInfo[]>,
  port: number,
  /** The address with the default route goes first: it is the one others can reach. */
  routed: string | null = null,
): string[] {
  const found: string[] = []
  for (const [name, entries] of Object.entries(interfaces)) {
    if (VIRTUAL.test(name)) continue
    for (const entry of entries ?? []) {
      if (entry.family !== 'IPv4' || entry.internal) continue
      // 169.254 means no network handed out an address.
      if (entry.address.startsWith('169.254.') || !isPrivateHost(entry.address)) continue
      found.push(entry.address)
    }
  }
  const rank = (address: string) =>
    address === routed
      ? -1
      : address.startsWith('192.168.')
      ? 0
      : address.startsWith('10.')
        ? 1
        : address.startsWith('172.')
          ? 2
          : 3
  return [...new Set(found)]
    .sort((a, b) => rank(a) - rank(b))
    .map((address) => `http://${address}:${String(port)}`)
}

/**
 * The team server this computer hosts: a utility process running the same
 * server the Docker image runs, started with Ari while hosting is on, and an
 * optional Cloudflare tunnel for people outside the network.
 */
export class CoworkHost {
  readonly #options: CoworkHostOptions
  readonly #tunnel: CoworkHostTunnel
  #saved: Saved = NOTHING_SAVED
  #loaded: Promise<void> | null = null
  #worker: CoworkHostWorker | null = null
  #ready: Promise<{ port: number; serverId: string; signupToken: string }> | null = null
  #running: { port: number; serverId: string; signupToken: string } | null = null
  #status: CoworkHostView['status'] = 'off'
  #error: string | null = null
  #restart: ReturnType<typeof setTimeout> | null = null
  #restarts = 0
  #addressCheck: ReturnType<typeof setInterval> | null = null
  #lastRoute = ''
  /** The address carrying the default route, once known. */
  #routed: string | null = null
  #disposed = false

  constructor(options: CoworkHostOptions) {
    this.#options = options
    this.#tunnel = options.tunnel(() => {
      this.#publish()
      void this.#route()
    })
  }

  get #file(): string {
    return join(this.#options.dir, 'host.json')
  }

  start(): Promise<void> {
    this.#loaded ??= this.#load()
    return this.#loaded
  }

  async #load(): Promise<void> {
    try {
      const parsed = savedSchema.safeParse(JSON.parse(await readFile(this.#file, 'utf8')))
      if (parsed.success) this.#saved = parsed.data
    } catch {
      // Never hosted.
    }
    if (this.#saved.enabled) void this.#launch().catch(() => undefined)
  }

  async #save(): Promise<void> {
    await mkdir(this.#options.dir, { recursive: true })
    const tmp = `${this.#file}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify(this.#saved, null, 2), { mode: 0o600 })
    await rename(tmp, this.#file)
  }

  #namedToken(): string | null {
    const named = this.#saved.named
    if (!named?.token) return null
    return named.sealed ? (this.#options.secrets()?.decrypt(named.token) ?? null) : named.token
  }

  /** The address invite links carry. */
  #share(lan: string[], local: string | null): string | null {
    const internet = this.#saved.internet
    if (internet === 'named' && this.#saved.named?.address) return this.#saved.named.address
    if (
      internet === 'quick' &&
      this.#tunnel.state.status === 'online' &&
      this.#tunnel.state.address
    )
      return this.#tunnel.state.address
    return lan[0] ?? local
  }

  view(): CoworkHostView {
    const port = this.#running?.port ?? null
    const lan = port
      ? lanAddresses((this.#options.interfaces ?? networkInterfaces)(), port, this.#routed)
      : []
    const local = port ? `http://127.0.0.1:${String(port)}` : null
    const tunnel = this.#tunnel.state
    return {
      enabled: this.#saved.enabled,
      status: this.#status,
      error: this.#error,
      port,
      serverId: this.#running?.serverId ?? null,
      lan,
      share: port ? this.#share(lan, local) : null,
      internet: {
        mode: this.#saved.internet,
        status: this.#saved.internet === 'off' ? 'off' : tunnel.status,
        address:
          this.#saved.internet === 'named'
            ? (this.#saved.named?.address ?? null)
            : this.#saved.internet === 'quick'
              ? tunnel.address
              : null,
        error: this.#saved.internet === 'off' ? null : tunnel.error,
        namedAddress: this.#saved.named?.address ?? null,
        hasToken: Boolean(this.#saved.named?.token),
      },
    }
  }

  #publish(): void {
    this.#options.onChange(this.view())
  }

  /** Points this Ari's teams on the hosted server at the address to share, reached over loopback. */
  async #route(): Promise<void> {
    const routed = await (this.#options.routed ?? routedAddress)().catch(() => null)
    if (routed !== this.#routed) {
      this.#routed = routed
      this.#publish()
    }
    const view = this.view()
    if (!this.#running || !view.share) return
    const via = `http://127.0.0.1:${String(this.#running.port)}`
    const key = `${this.#running.serverId} ${view.share} ${via}`
    if (key === this.#lastRoute) return
    this.#lastRoute = key
    try {
      await this.#options.service.hostRoute(this.#running.serverId, view.share, via)
    } catch (error) {
      this.#lastRoute = ''
      log.warn('hosted teams not updated', { error: String(error) })
    }
  }

  #startTunnel(): void {
    const port = this.#running?.port
    const mode = this.#saved.internet
    if (!port || mode === 'off') {
      this.#tunnel.stop()
      return
    }
    if (mode === 'quick') {
      this.#tunnel.start({ mode: 'quick', port })
      return
    }
    const token = this.#namedToken()
    const address = this.#saved.named?.address
    if (!token || !address) {
      this.#tunnel.stop()
      return
    }
    this.#tunnel.start({ mode: 'named', port, token, address })
  }

  #launch(): Promise<{ port: number; serverId: string; signupToken: string }> {
    if (this.#ready) return this.#ready
    if (this.#restart) clearTimeout(this.#restart)
    this.#restart = null
    this.#status = 'starting'
    this.#error = null
    this.#publish()
    const worker = this.#options.fork()
    this.#worker = worker
    const ready = new Promise<{ port: number; serverId: string; signupToken: string }>(
      (resolve, reject) => {
        const timer = setTimeout(() => {
          reject(new Error('The team server did not start in time.'))
          worker.kill()
        }, READY_MS)
        worker.on('message', (message) => {
          if (this.#worker !== worker) return
          clearTimeout(timer)
          if (message.type === 'ready') {
            resolve({
              port: message.port,
              serverId: message.serverId,
              signupToken: message.signupToken,
            })
          } else reject(new Error(`The team server could not start: ${message.error}`))
        })
        worker.once('exit', (code) => {
          clearTimeout(timer)
          reject(new Error('The team server stopped.'))
          this.#exited(worker, code)
        })
      },
    )
    this.#ready = ready
    worker.postMessage({
      type: 'start',
      dataDir: join(this.#options.dir, 'data'),
      ports: [this.#saved.port ?? DEFAULT_PORT, ...portsAfter(this.#saved.port)],
    })
    ready.then(
      async (running) => {
        if (this.#worker !== worker) return
        this.#running = running
        this.#status = 'running'
        this.#restarts = 0
        if (this.#saved.port !== running.port) {
          this.#saved = { ...this.#saved, port: running.port }
          await this.#save().catch(() => undefined)
        }
        this.#addressCheck ??= setInterval(() => void this.#route(), ADDRESS_CHECK_MS)
        this.#startTunnel()
        this.#publish()
        await this.#route()
      },
      (error: unknown) => {
        if (this.#worker !== worker) return
        this.#error = error instanceof Error ? error.message : 'The team server could not start.'
        this.#status = 'failed'
        this.#publish()
      },
    )
    return ready
  }

  #exited(worker: CoworkHostWorker, code: number): void {
    if (this.#worker !== worker) return
    this.#worker = null
    this.#ready = null
    this.#running = null
    this.#lastRoute = ''
    this.#tunnel.stop()
    if (this.#disposed || !this.#saved.enabled) {
      this.#status = 'off'
      this.#publish()
      return
    }
    log.warn('team server stopped; starting it again', { code })
    this.#status = 'failed'
    this.#error ??= 'The team server stopped. Ari is starting it again.'
    this.#publish()
    const delay = RESTART_MS[Math.min(this.#restarts, RESTART_MS.length - 1)] ?? 60_000
    this.#restarts++
    this.#restart = setTimeout(() => {
      this.#restart = null
      void this.#launch().catch(() => undefined)
    }, delay)
  }

  #stopWorker(): void {
    if (this.#restart) clearTimeout(this.#restart)
    this.#restart = null
    if (this.#addressCheck) clearInterval(this.#addressCheck)
    this.#addressCheck = null
    this.#tunnel.stop()
    const worker = this.#worker
    this.#worker = null
    this.#ready = null
    this.#running = null
    this.#lastRoute = ''
    this.#status = 'off'
    this.#error = null
    if (!worker) return
    worker.postMessage({ type: 'stop' })
    // A server that will not close is ended.
    setTimeout(() => worker.kill(), 3_000).unref?.()
  }

  async get(): Promise<CoworkHostView> {
    await this.start()
    return this.view()
  }

  async set(params: HostSettings): Promise<CoworkHostView> {
    await this.start()
    let next: Saved = { ...this.#saved }
    if (params.named) {
      const address = secureCoworkServer(params.named.address)
      if (!address.startsWith('https://'))
        throw new Error('A Cloudflare tunnel address starts with https://')
      const box = this.#options.secrets()
      const token = params.named.token?.trim()
      next.named = token
        ? {
            address,
            token: box ? box.encrypt(token) : token,
            sealed: box !== null,
          }
        : { address, token: next.named?.token ?? null, sealed: next.named?.sealed ?? false }
    }
    if (params.internet) next = { ...next, internet: params.internet }
    if (next.internet === 'named' && !next.named?.token)
      throw new Error('Paste the tunnel token from Cloudflare first.')
    if (params.enabled !== undefined) next = { ...next, enabled: params.enabled }
    // Reaching the server from the internet means hosting it.
    if (params.internet && params.internet !== 'off') next = { ...next, enabled: true }
    const wasEnabled = this.#saved.enabled
    this.#saved = next
    await this.#save()
    if (!next.enabled) this.#stopWorker()
    else if (!wasEnabled || !this.#worker) void this.#launch().catch(() => undefined)
    else this.#startTunnel()
    this.#publish()
    void this.#route()
    return this.view()
  }

  /** Creates a team on the server this computer hosts, as its owner. */
  async createTeam(team: string, name: string): Promise<CoworkConnectionView> {
    await this.start()
    if (!this.#saved.enabled) {
      this.#saved = { ...this.#saved, enabled: true }
      await this.#save()
    }
    const running = await this.#launch()
    const via = `http://127.0.0.1:${String(running.port)}`
    const share = this.view().share ?? via
    return this.#options.service.create(
      { server: share, team, name, signupToken: running.signupToken },
      via,
    )
  }

  /** On quit: the server closes with Ari. Hosting stays on for the next launch. */
  dispose(): void {
    this.#disposed = true
    this.#stopWorker()
  }
}

function portsAfter(saved: number | null): number[] {
  const ports: number[] = []
  for (let port = DEFAULT_PORT; port < DEFAULT_PORT + 10; port++)
    if (port !== saved) ports.push(port)
  ports.push(0)
  return ports
}

/** Settings → Team, and creating a team hosted here. */
export function registerCoworkHostRpc(r: RpcRegistry, host: CoworkHost): void {
  r.register('cowork.host.get', () => host.get())
  r.register('cowork.host.set', (params) => host.set(params))
  r.register('cowork.host.create', (params) => host.createTeam(params.team, params.name))
}
