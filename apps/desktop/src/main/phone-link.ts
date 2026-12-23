import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import type {
  PhoneLinkKind,
  PhoneLinkRoute,
  PhoneLinkState,
  PhoneLinkStep,
} from '@ari/contracts/rpc'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { createLogger } from '@ari/shared/logger'
import type { CoworkTunnelConfig, CoworkTunnelState } from './cowork-tunnel'
import { namedTunnelToken, saveNamedTunnel } from './named-tunnel'
import type { LinkProbe } from './phone-link-probe'
import type { FunnelState } from './tailscale-funnel'

const log = createLogger('desktop:phone-link')

/**
 * The address phones reach this computer at over the internet.
 *
 * The address is the identity of the app on the phone: the browser keeps the
 * device key, the home-screen icon and the notification permission under it.
 * So a link is only called ready once it has answered from outside, a link in
 * use is kept until its replacement has, and a tunnel is left to reconnect by
 * itself rather than being restarted into a new address.
 */

/** Below every system's range for outgoing ports, so another program is not handed it by chance. */
export const DEFAULT_LINK_PORT = 8790
const PORT_TRIES = 10
/** A name asked for before it exists is remembered as missing, by us and by the phone. */
const FIRST_CHECK_MS: Record<PhoneLinkKind, number> = { stable: 1_000, quick: 8_000, custom: 1_000 }
const CHECK_EVERY_MS = 5_000
/** After this long the wait is Tailscale's DNS, which can take ten minutes the first time. */
const SLOW_AFTER_MS = 60_000
const CHECK_SLOWLY_MS = 15_000
/** A quick address that has not answered by now is replaced; a second one is not tried for ever. */
const QUICK_GIVE_UP_MS = 90_000
const QUICK_TRIES = 2
/** Refusals in a row before Ari stops asking Cloudflare, which limits how often it may. */
const QUICK_REFUSALS = 3
/** Tailscale may still be starting when Ari opens with the computer. */
const RESUME_AGAIN_MS = 15_000
const NO_QUICK_LINK =
  'Cloudflare could not make a quick link right now. Try again in a few minutes, or use a link that stays the same.'

const savedSchema = z.object({
  version: z.literal(1),
  port: z.number().int().min(1).max(65535),
  custom: z
    .object({ address: z.string(), token: z.string().nullable(), sealed: z.boolean() })
    .nullable(),
  /** The fixed address that has answered before, so a restart need not prove it again. */
  proven: z.string().nullable(),
  /** The link each device last connected through. */
  devices: z.record(
    z.string(),
    z.object({ origin: z.string(), kind: z.enum(['stable', 'quick', 'custom']) }),
  ),
})
type Saved = z.infer<typeof savedSchema>

export interface PhoneLinkTunnel {
  state: CoworkTunnelState
  start(config: CoworkTunnelConfig): void
  stop(): void
}

export interface PhoneLinkFunnel {
  check(): Promise<FunnelState>
  enable(port: number): Promise<FunnelState>
  disable(): Promise<string | null>
  page(step: PhoneLinkStep): Promise<{ url: string | null; error: string | null }>
}

export interface PhoneLinkDeps {
  /** Where the link's own records are kept. */
  file: string
  /** Opens the listener a link points at, on this port, and says which port it got. */
  listen: (options: {
    port: number
    allowedOrigins: () => readonly string[]
    onDevice: (deviceId: string, origin: string) => void
  }) => Promise<number>
  unlisten: () => Promise<void>
  tunnel: (changed: (state: CoworkTunnelState) => void) => PhoneLinkTunnel
  funnel: PhoneLinkFunnel
  probe: LinkProbe
  secrets: () => SecretBox | null
  /** Remembers which kind of link worked, or that there is none. */
  remember: (kind: PhoneLinkKind | null) => Promise<void>
  devices: () => readonly { deviceId: string; displayName: string }[]
  /** Removes a device whose link is gone, once the same phone has connected again. */
  forget: (deviceId: string) => void
  openExternal: (url: string) => Promise<unknown>
  onChange: () => void
}

interface Route {
  view: PhoneLinkRoute
  tunnel: PhoneLinkTunnel | null
  timer: ReturnType<typeof setTimeout> | null
  /** When the address being checked was first asked for. */
  since: number
  tries: number
  refusals: number
  /** Brought back at launch: nobody may be looking, so Ari looks again by itself. */
  resumed: boolean
  /** Phones count on it, so Ari keeps trying however long the network is away. */
  lasting: boolean
  closed: boolean
}

export class PhoneLink {
  readonly #deps: PhoneLinkDeps
  #saved: Saved = {
    version: 1,
    port: DEFAULT_LINK_PORT,
    custom: null,
    proven: null,
    devices: {},
  }
  #loading: Promise<void> | null = null
  #writes: Promise<void> = Promise.resolve()
  #current: Route | null = null
  #next: Route | null = null
  #listening: Promise<number> | null = null
  /** Mutations run one at a time; a second click must not start a second tunnel. */
  #work: Promise<unknown> = Promise.resolve()

  constructor(deps: PhoneLinkDeps) {
    this.#deps = deps
  }

  state(): PhoneLinkState {
    return {
      current: this.#current === null ? null : { ...this.#current.view },
      next: this.#next === null ? null : { ...this.#next.view },
      port: this.#saved.port,
      custom: {
        address: this.#saved.custom?.address ?? null,
        hasToken: Boolean(this.#saved.custom?.token),
      },
    }
  }

  /** The address to put in a pairing code: only one that has answered from outside. */
  origin(): string | null {
    const view = this.#current?.view
    return view?.status === 'online' ? view.address : null
  }

  /** The exact addresses in use at this moment. One that was replaced is not among them. */
  allowedOrigins(): readonly string[] {
    return [this.#current, this.#next].flatMap((route) =>
      route === null || route.view.address === null ? [] : [route.view.address],
    )
  }

  /** Whether a device last came through a link that no longer exists. */
  isOld(deviceId: string): boolean {
    const used = this.#saved.devices[deviceId]
    return (
      used !== undefined && this.origin() !== null && !this.allowedOrigins().includes(used.origin)
    )
  }

  load(): Promise<void> {
    this.#loading ??= (async () => {
      try {
        const parsed = savedSchema.safeParse(JSON.parse(await readFile(this.#deps.file, 'utf8')))
        if (parsed.success) this.#saved = parsed.data
      } catch {
        // No link was ever made here.
      }
    })()
    return this.#loading
  }

  /** Brings back the link that was in use when Ari closed. */
  resume(kind: PhoneLinkKind): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#current === null) await this.#begin(kind, true)
    })
  }

  /** Makes a link of this kind, beside the one in use if there is one. */
  use(kind: PhoneLinkKind): Promise<void> {
    return this.#exclusive(async () => {
      if (kind === 'custom' && !this.#saved.custom?.token)
        throw new Error('Paste the tunnel token from Cloudflare first.')
      // Visiting settings, or asking twice, must not cost anyone their address.
      if (this.#current?.view.kind === kind && this.#current.view.status !== 'failed') {
        if (this.#next !== null) await this.#close(this.#next)
        return
      }
      if (this.#next?.view.kind === kind && this.#next.view.status !== 'failed') return
      await this.#begin(kind)
    })
  }

  /** Looks again at what the fixed link is waiting for, and goes on once it is there. */
  check(): Promise<void> {
    return this.#exclusive(async () => {
      const route = this.#waiting()
      if (route === null) return
      const state = await this.#deps.funnel.check()
      if (route.closed) return
      if (state.step === null && state.error === null) await this.#enableFunnel(route)
      else this.#set(route, { step: state.step ?? route.view.step, error: state.error })
    })
  }

  /** Opens the page for the step the fixed link is waiting for. */
  continue(): Promise<void> {
    return this.#exclusive(async () => {
      const route = this.#waiting()
      const step = route?.view.step
      if (route === null || step === null || step === undefined) return
      let page: { url: string | null; error: string | null }
      if (step === 'allow') {
        // Tailscale names the page when it is asked to turn the link on.
        const state = await this.#deps.funnel.enable(await this.#listen())
        if (state.step === null) return this.#funnelAnswered(route, state)
        page = { url: state.url, error: state.error }
      } else page = await this.#deps.funnel.page(step)
      if (page.url !== null) await this.#deps.openExternal(page.url)
      this.#set(route, { error: page.error })
    })
  }

  /** Gives up on a replacement, or on a first link that is not up yet. */
  cancel(): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#next !== null) await this.#close(this.#next)
      else if (this.#current !== null && this.#current.view.status !== 'online')
        await this.#close(this.#current)
      await this.#rest()
    })
  }

  setCustom(address: string, token: string | undefined): Promise<void> {
    return this.#exclusive(async () => {
      const custom = saveNamedTunnel(
        customAddress(address),
        token,
        this.#saved.custom,
        this.#deps.secrets(),
      )
      if (!custom.token) throw new Error('Paste the tunnel token from Cloudflare first.')
      this.#saved = { ...this.#saved, custom }
      await this.#save()
      // The details in use changed, so the same kind has to be made again.
      if (this.#current?.view.kind === 'custom') await this.#close(this.#current)
      if (this.#next?.view.kind === 'custom') await this.#close(this.#next)
      await this.#begin('custom')
    })
  }

  /** Takes the link down and stops using one. */
  off(): Promise<void> {
    return this.#exclusive(async () => {
      if (this.#next !== null) await this.#close(this.#next)
      if (this.#current !== null) await this.#close(this.#current)
      await this.#deps.remember(null)
      await this.#rest()
    })
  }

  /**
   * Ends what runs, for quitting. A Tailscale link is left in place: it is
   * the address phones have saved, and it leads nowhere while Ari is closed.
   */
  stop(options: { withdraw?: boolean } = {}): Promise<void> {
    return this.#exclusive(async () => {
      for (const route of [this.#next, this.#current])
        if (route !== null) await this.#close(route, options.withdraw === true)
      await this.#rest()
      await this.#writes
    })
  }

  // ── Making a link ──

  #exclusive<T>(task: () => Promise<T>): Promise<T> {
    const done = this.#work.then(async () => {
      await this.load()
      return task()
    })
    this.#work = done.catch(() => undefined)
    return done
  }

  #waiting(): Route | null {
    return [this.#next, this.#current].find((route) => route?.view.status === 'waiting') ?? null
  }

  async #begin(kind: PhoneLinkKind, resumed = false): Promise<void> {
    if (this.#next !== null) await this.#close(this.#next)
    // One that failed has nothing to keep working.
    if (this.#current !== null && this.#current.view.status !== 'online')
      await this.#close(this.#current)
    const route: Route = {
      view: { kind, status: 'starting', step: null, address: null, error: null },
      tunnel: null,
      timer: null,
      since: 0,
      tries: 0,
      refusals: 0,
      resumed,
      lasting: resumed,
      closed: false,
    }
    if (this.#current === null) this.#current = route
    else this.#next = route
    this.#deps.onChange()
    if (kind === 'stable') {
      if (resumed && this.#saved.proven?.endsWith('.ts.net') === true) {
        // Tailscale kept the link while Ari was closed: it works as soon as
        // Ari listens, whether or not Tailscale answers questions yet.
        await this.#listen().catch(() => undefined)
        this.#addressKnown(route, this.#saved.proven)
      }
      return this.#enableFunnel(route)
    }
    let port: number
    try {
      port = await this.#listen(kind === 'custom')
    } catch (error) {
      return this.#set(route, { status: 'failed', error: messageOf(error) })
    }
    const tunnel = this.#deps.tunnel((state) => this.#tunnelChanged(route, state))
    route.tunnel = tunnel
    if (kind === 'quick') return tunnel.start({ mode: 'quick', port })
    const token = namedTunnelToken(this.#saved.custom, this.#deps.secrets)
    const address = this.#saved.custom?.address
    if (token === null || address === undefined)
      return this.#set(route, {
        status: 'failed',
        error: 'The saved tunnel token could not be read. Paste it again.',
      })
    tunnel.start({ mode: 'named', port, token, address })
  }

  async #enableFunnel(route: Route): Promise<void> {
    // Read first: with a step missing there is nothing to open a port for.
    const ready = await this.#deps.funnel.check()
    if (ready.step !== null || ready.error !== null) return this.#funnelAnswered(route, ready)
    try {
      this.#funnelAnswered(route, await this.#deps.funnel.enable(await this.#listen()))
    } catch (error) {
      this.#set(route, { status: 'failed', error: messageOf(error) })
    }
  }

  #funnelAnswered(route: Route, state: FunnelState): void {
    if (route.closed) return
    if (state.origin !== null) return this.#addressKnown(route, state.origin)
    this.#stopChecking(route)
    if (state.step !== null) this.#set(route, { status: 'waiting', step: state.step, error: null })
    else this.#set(route, { status: 'failed', step: null, error: state.error })
    if (!route.resumed) return
    route.timer = setTimeout(() => {
      route.timer = null
      void this.#exclusive(async () => {
        if (!route.closed) await this.#enableFunnel(route)
      })
    }, RESUME_AGAIN_MS)
    route.timer.unref?.()
  }

  /** The port stays the same from one start to the next; a custom address names it. */
  #listen(fixed = false): Promise<number> {
    this.#listening ??= (async () => {
      const wanted = this.#saved.port
      for (let port = wanted; ; port++) {
        try {
          const bound = await this.#deps.listen({
            port,
            allowedOrigins: () => this.allowedOrigins(),
            onDevice: (deviceId, origin) => this.#seen(deviceId, origin),
          })
          if (bound !== wanted) {
            this.#saved = { ...this.#saved, port: bound }
            await this.#save()
          }
          return bound
        } catch (error) {
          if ((error as NodeJS.ErrnoException).code !== 'EADDRINUSE') throw error
          if (fixed)
            throw new Error(
              `Another program is using port ${port}, where your Cloudflare address points. Close it, then try again.`,
              { cause: error },
            )
          if (port >= wanted + PORT_TRIES)
            throw new Error(
              'Ari could not open a port on this computer. Restart Ari and try again.',
              { cause: error },
            )
        }
      }
    })().catch((error: unknown) => {
      this.#listening = null
      throw error
    })
    return this.#listening
  }

  #tunnelChanged(route: Route, state: CoworkTunnelState): void {
    if (route.closed) return
    if (state.status === 'online' && state.address !== null)
      return this.#addressKnown(route, state.address)
    if (state.status === 'off') return
    this.#stopChecking(route)
    if (state.status === 'failed' && route.view.kind === 'quick') {
      const downloading = route.view.status === 'downloading'
      if (!downloading && (route.lasting || ++route.refusals < QUICK_REFUSALS))
        // The tunnel is already asking again; that is a wait, not a failure.
        return this.#set(route, { status: 'starting', address: null, error: null })
      route.tunnel?.stop()
      // The tunnel says it is trying again; it no longer is.
      if (!downloading)
        return this.#set(route, { status: 'failed', address: null, error: NO_QUICK_LINK })
    }
    this.#set(route, {
      status: state.status === 'online' ? 'starting' : state.status,
      // A quick address belongs to one run of the tunnel; its successor is unknown yet.
      address: route.view.kind === 'custom' ? state.address : null,
      error: state.error,
    })
  }

  // ── Checking it from outside ──

  #addressKnown(route: Route, address: string): void {
    if (route.view.address === address && ['checking', 'online'].includes(route.view.status)) return
    this.#stopChecking(route)
    route.since = Date.now()
    this.#set(route, { status: 'checking', step: null, address, error: null })
    if (route.view.kind !== 'quick' && this.#saved.proven === address)
      return void this.#answered(route)
    this.#checkIn(route, FIRST_CHECK_MS[route.view.kind])
  }

  #checkIn(route: Route, delay: number): void {
    route.timer = setTimeout(() => {
      route.timer = null
      void this.#ask(route)
    }, delay)
    route.timer.unref?.()
  }

  async #ask(route: Route): Promise<void> {
    const address = route.view.address
    if (address === null) return
    const answer = await this.#deps.probe(address).catch(() => 'down' as const)
    if (route.closed || route.view.address !== address || route.view.status !== 'checking') return
    const waited = Date.now() - route.since
    // A network that hides the answer from us would otherwise never get a link.
    if (answer === 'up' || (answer === 'unknown' && waited > SLOW_AFTER_MS))
      return this.#answered(route)
    if (route.view.kind === 'quick' && waited > QUICK_GIVE_UP_MS) return this.#retryQuick(route)
    this.#checkIn(route, waited > SLOW_AFTER_MS ? CHECK_SLOWLY_MS : CHECK_EVERY_MS)
  }

  #retryQuick(route: Route): void {
    route.tries++
    route.tunnel?.stop()
    if (route.tries < QUICK_TRIES) {
      log.warn('quick link never answered; asking for another')
      this.#set(route, { status: 'starting', address: null })
      route.tunnel?.start({ mode: 'quick', port: this.#saved.port })
      return
    }
    this.#set(route, {
      status: 'failed',
      address: null,
      error: NO_QUICK_LINK,
    })
  }

  async #answered(route: Route): Promise<void> {
    route.lasting = true
    this.#set(route, { status: 'online', error: null })
    const { kind, address } = route.view
    if (kind !== 'quick' && this.#saved.proven !== address) {
      this.#saved = { ...this.#saved, proven: address }
      await this.#save()
    }
    if (this.#next === route) {
      // Only now does the old link end. Phones on it have to connect once more.
      const old = this.#current
      this.#current = route
      this.#next = null
      if (old !== null) await this.#close(old)
    }
    await this.#deps
      .remember(kind)
      .catch((error: unknown) => log.warn('link choice not saved', { error: String(error) }))
    this.#deps.onChange()
  }

  #stopChecking(route: Route): void {
    if (route.timer !== null) clearTimeout(route.timer)
    route.timer = null
  }

  async #close(route: Route, withdraw = true): Promise<void> {
    route.closed = true
    this.#stopChecking(route)
    route.tunnel?.stop()
    if (this.#current === route) this.#current = null
    if (this.#next === route) this.#next = null
    if (route.view.kind === 'stable' && withdraw && route.view.address !== null) {
      const error = await this.#deps.funnel.disable()
      // Taken away and given back, its name has to spread again.
      this.#saved = { ...this.#saved, proven: null }
      await this.#save()
      if (error !== null) log.warn('Tailscale link not taken down', { error })
    }
    this.#deps.onChange()
  }

  /** With no link left, nothing listens for one. */
  async #rest(): Promise<void> {
    if (this.#current !== null || this.#next !== null || this.#listening === null) return
    this.#listening = null
    await this.#deps.unlisten()
  }

  #set(route: Route, patch: Partial<PhoneLinkRoute>): void {
    if (route.closed) return
    route.view = { ...route.view, ...patch }
    this.#deps.onChange()
  }

  // ── Which phone uses which link ──

  #seen(deviceId: string, origin: string): void {
    const known = this.#saved.devices[deviceId]
    if (known?.origin === origin) return
    const route = [this.#current, this.#next].find((entry) => entry?.view.address === origin)
    if (route === undefined || route === null) return
    const devices = { ...this.#saved.devices, [deviceId]: { origin, kind: route.view.kind } }
    const present = this.#deps.devices()
    const name = present.find((device) => device.deviceId === deviceId)?.displayName
    for (const device of present) {
      const used = this.#saved.devices[device.deviceId]
      // The same phone at a new address is a new device. Its old record can
      // never be used again, so it goes instead of piling up in the list.
      if (
        device.deviceId !== deviceId &&
        device.displayName === name &&
        used !== undefined &&
        !this.allowedOrigins().includes(used.origin)
      )
        this.#deps.forget(device.deviceId)
    }
    const left = new Set(this.#deps.devices().map((device) => device.deviceId))
    this.#saved = {
      ...this.#saved,
      devices: Object.fromEntries(Object.entries(devices).filter(([id]) => left.has(id))),
    }
    void this.#save()
    this.#deps.onChange()
  }

  #save(): Promise<void> {
    this.#writes = this.#writes.then(async () => {
      const temporary = `${this.#deps.file}.${randomUUID()}.tmp`
      try {
        await mkdir(dirname(this.#deps.file), { recursive: true })
        await writeFile(temporary, JSON.stringify(this.#saved, null, 2), { mode: 0o600 })
        await rename(temporary, this.#deps.file)
      } catch (error) {
        log.warn('phone link records not saved', { error: String(error) })
        await rm(temporary, { force: true }).catch(() => undefined)
      }
    })
    return this.#writes
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** A phone's app lives at the root of an address, so a path has no meaning here. */
function customAddress(input: string): string {
  let url: URL
  try {
    url = new URL(input.trim())
  } catch {
    throw new Error('That is not a web address. It starts with https://')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.hostname.includes('*'))
    throw new Error('A Cloudflare tunnel address starts with https://')
  return url.origin
}
