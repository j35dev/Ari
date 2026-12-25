import type { GatewayInfo, PairingStatus, RemoteErrorCode } from '@ari/contracts/remote'
import type { RemoteClientMessage, RemoteServerMessage } from '@ari/contracts/remote'
import { remoteServerMessageSchema } from '@ari/contracts/remote'
import type {
  SignedHostRouteManifest,
  SignedRouteProof,
  SignedRouteChallenge,
} from '@ari/contracts/route-auth'
import type { DeviceAuthorization } from './route-auth'

/**
 * The client half of the remote protocol.
 *
 * Deliberately thin: it turns the gateway's JSON envelopes into values and
 * named failures, and does nothing else. Every decision about *when* to retry,
 * re-authorize, or ask the user belongs to the session layer above it, which
 * is the part that has to reason about a phone that was asleep for an hour.
 *
 * The wire shapes come from `@ari/contracts/remote` — the same module the
 * gateway validates with — so a protocol change breaks this at compile time
 * rather than at the user's expense.
 */

/**
 * A failure the gateway named, or one this client has to name itself.
 *
 * `unreachable` is the transport's: nothing answered, so nothing is known.
 * `pairing_denied` is the user's: the desktop said no, which is a decision
 * rather than an error worth retrying.
 */
export type RemoteFailure = RemoteErrorCode | 'unreachable' | 'pairing_denied'

/** A failure with a name, so the UI can say what happened, not merely that it failed. */
export class RemoteError extends Error {
  readonly code: RemoteFailure
  readonly status: number
  /** Present for a mutation whose outcome needs explicit inspection. Never a bearer credential. */
  readonly idempotencyKey: string | undefined

  constructor(code: RemoteFailure, message: string, status = 0, idempotencyKey?: string) {
    super(message)
    this.name = 'RemoteError'
    this.code = code
    this.status = status
    this.idempotencyKey = idempotencyKey
  }

  /** Whether asking again could work: the request never reached a decision. */
  get retryable(): boolean {
    if (this.idempotencyKey !== undefined) return false
    return (
      this.code === 'unreachable' || this.code === 'internal_error' || this.code === 'rate_limited'
    )
  }
}

export interface GatewayClientOptions {
  /** Origin the gateway is reached at, e.g. `https://ari.tailnet.ts.net`. */
  origin: string
  /** Injected for tests; defaults to the platform fetch. */
  fetch?: typeof fetch
  /** Injected for tests; defaults to the platform WebSocket. */
  webSocket?: (url: string, protocols: string[]) => WebSocket
  /**
   * How long one request may go unanswered before it counts as unreachable.
   * A phone that wakes on a dead tailnet path otherwise waits for the OS TCP
   * timeout, which on iOS is over a minute of a spinner.
   */
  requestTimeoutMs?: number
  /** How often an open event stream proves it is alive; tests shorten it. */
  heartbeatMs?: number
}

const REQUEST_TIMEOUT_MS = 20_000
/** Spending a reset waits on the provider, which may need asking more than once. */
const REDEEM_TIMEOUT_MS = 75_000
const HEARTBEAT_MS = 10_000
/** Close code for a stream that stopped answering; reconnecting is expected. */
export const STALE_STREAM_CODE = 4000

interface Envelope<T> {
  ok: boolean
  result?: T
  error?: { code: RemoteErrorCode; message: string }
}

const WIRE_PROTOCOL = 'ari-remote.v1'

export class GatewayClient {
  readonly #origin: string
  readonly #fetch: typeof fetch
  readonly #webSocket: (url: string, protocols: string[]) => WebSocket
  /** Held in memory only: the device key, not this, is the durable credential. */
  #token: string | null = null
  #lease: string | null = null
  readonly #requestTimeoutMs: number
  readonly #heartbeatMs: number

  constructor(options: GatewayClientOptions) {
    this.#origin = options.origin.replace(/\/+$/, '')
    this.#requestTimeoutMs = options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS
    this.#heartbeatMs = options.heartbeatMs ?? HEARTBEAT_MS
    this.#fetch = options.fetch ?? ((input, init) => fetch(input, init))
    this.#webSocket =
      options.webSocket ??
      ((url, protocols) => {
        // The credential rides in the subprotocol list because a browser
        // cannot set headers on a WebSocket handshake, and the managed tunnel
        // in front of the gateway logs request URLs.
        return new WebSocket(url, protocols)
      })
  }

  get origin(): string {
    return this.#origin
  }

  /**
   * The operational token, set by the session layer. Deliberately a property
   * rather than a constructor argument: it changes over the life of a phone
   * session, and a getter captured at startup would keep sending the first one.
   */
  set token(value: string | null) {
    this.#token = value
  }

  /** Managed access requires both the paired-device token and this short-lived lease. */
  set lease(value: string | null) {
    this.#lease = value
  }

  /** Unauthenticated and content-free: what protocol is this, what can it do. */
  async info(): Promise<GatewayInfo> {
    return this.#post<GatewayInfo>('/info', {})
  }

  async routeManifest(): Promise<SignedHostRouteManifest> {
    return this.#post('/routes/manifest', {}, true)
  }
  async routeProof(nonce: string): Promise<SignedRouteProof> {
    return this.#post('/routes/proof', { audience: this.origin, nonce })
  }
  async routeChallenge(deviceId: string, clientNonce: string): Promise<SignedRouteChallenge> {
    return this.#post('/routes/challenge', { audience: this.origin, deviceId, clientNonce })
  }
  async routeAuthorize(
    deviceId: string,
    nonce: string,
    signature: string,
  ): Promise<DeviceAuthorization> {
    return this.#post('/routes/authorize', { audience: this.origin, deviceId, nonce, signature })
  }

  async pairRequest(
    invitationId: string,
    displayName: string,
    publicKey: { kty: 'EC'; crv: 'P-256'; x: string; y: string },
  ): Promise<{ confirmationCode: string; nonce: string }> {
    return this.#post('/pair/request', { invitationId, displayName, publicKey })
  }

  /** The invitation behind a code the user typed because the app cannot scan a QR. */
  async pairResolve(code: string): Promise<string> {
    const { invitationId } = await this.#post<{ invitationId: string }>('/pair/resolve', { code })
    return invitationId
  }

  async pairStatus(invitationId: string): Promise<PairingStatus> {
    const { status } = await this.#post<{ status: PairingStatus }>('/pair/status', { invitationId })
    return status
  }

  async pairRedeem(
    invitationId: string,
    proof: { nonce: string; signature: string },
  ): Promise<{ deviceId: string; token: string }> {
    return this.#post('/pair/redeem', { invitationId, ...proof })
  }

  /** A nonce for a remembered device to sign. Issued whether or not it exists. */
  async deviceChallenge(deviceId: string): Promise<{ nonce: string }> {
    return this.#post('/device/challenge', { deviceId })
  }

  async deviceAuthorize(
    deviceId: string,
    proof: { nonce: string; signature: string },
  ): Promise<DeviceAuthorization> {
    return this.#post('/device/authorize', { deviceId, ...proof })
  }

  /** A read. Carries no idempotency key, because it changes nothing. */
  async query<T>(op: string, params: Record<string, unknown> = {}): Promise<T> {
    return this.#post<T>('/query', { op, ...params }, true)
  }

  /** A mutation. The envelope carries the key that makes a retry safe. */
  async command<T>(envelope: {
    op: string
    clientCommandId: string
    idempotencyKey: string
    [key: string]: unknown
  }): Promise<T> {
    const timeoutMs =
      envelope.op === 'usage.redeem'
        ? Math.max(REDEEM_TIMEOUT_MS, this.#requestTimeoutMs)
        : this.#requestTimeoutMs
    return this.#post<T>('/command', envelope, true, timeoutMs)
  }

  /**
   * Opens the event stream for one session. Returns a close function.
   *
   * `fromSeq` is the resume point: the snapshot the caller took carries the
   * sequence it was taken at, so subscribing from it shows neither a gap nor a
   * duplicate. The caller handles reconnection; this only reports what
   * arrived, including the server saying the client has fallen too far behind.
   */
  subscribe(
    sessionId: string,
    options: {
      fromSeq?: number
      desktop?: true
      onFrame: (message: RemoteServerMessage) => void
      onClose?: (event: { code: number; reason: string }) => void
    },
  ): () => void {
    const token = this.#token
    const protocols = token === null ? [WIRE_PROTOCOL] : [WIRE_PROTOCOL, `bearer.${token}`]
    if (this.#lease !== null) protocols.push(`lease.${this.#lease}`)
    const url = `${this.#origin.replace(/^http/, 'ws')}/events`
    const socket = this.#webSocket(url, protocols)
    let closed = false
    let heard = Date.now()
    let heartbeat: ReturnType<typeof setInterval> | null = null
    const stopHeartbeat = (): void => {
      if (heartbeat !== null) clearInterval(heartbeat)
      heartbeat = null
    }

    socket.addEventListener('open', () => {
      if (closed) return
      const subscribe: RemoteClientMessage = {
        type: options.desktop === true ? 'events.desktop.subscribe' : 'events.subscribe',
        sessionId,
        ...(options.fromSeq === undefined ? {} : { fromSeq: options.fromSeq }),
      }
      socket.send(JSON.stringify(subscribe))
      heard = Date.now()
      // A socket iOS froze in the background still reports OPEN; only an
      // answer proves the path works. Two missed beats close it so the session
      // layer reconnects instead of showing a conversation that stopped.
      heartbeat = setInterval(() => {
        if (closed) return stopHeartbeat()
        if (Date.now() - heard > this.#heartbeatMs * 2) {
          closed = true
          stopHeartbeat()
          socket.close()
          options.onClose?.({
            code: STALE_STREAM_CODE,
            reason: 'The event stream stopped answering.',
          })
          return
        }
        const ping: RemoteClientMessage = { type: 'events.ping' }
        try {
          socket.send(JSON.stringify(ping))
        } catch {
          // A send on a socket that is already going away; the close event follows.
        }
      }, this.#heartbeatMs)
    })
    socket.addEventListener('message', (event) => {
      if (closed) return
      heard = Date.now()
      const data = typeof event.data === 'string' ? event.data : ''
      try {
        const parsed = remoteServerMessageSchema.safeParse(JSON.parse(data))
        if (!parsed.success || ('sessionId' in parsed.data && parsed.data.sessionId !== sessionId))
          return
        const message = parsed.data
        const events =
          message.type === 'events.frame'
            ? message.events
            : message.type === 'events.desktop.frame' && message.frame.kind === 'chunk'
              ? message.frame.events
              : message.type === 'events.desktop.frame' && message.frame.kind === 'live'
                ? [message.frame.event]
                : []
        if (events.some((entry) => 'sessionId' in entry && entry.sessionId !== sessionId)) return
        options.onFrame(message)
      } catch (error) {
        console.warn('Ari received an unreadable activity frame', error)
      }
    })
    socket.addEventListener('close', (event) => {
      stopHeartbeat()
      if (closed) return
      options.onClose?.({ code: event.code, reason: event.reason })
    })

    return () => {
      closed = true
      stopHeartbeat()
      socket.close()
    }
  }

  async #post<T>(
    path: string,
    body: unknown,
    authenticated = false,
    timeoutMs = this.#requestTimeoutMs,
  ): Promise<T> {
    const headers: Record<string, string> = { 'content-type': 'application/json' }
    if (authenticated) {
      const token = this.#token
      if (token === null) throw new RemoteError('unauthenticated', 'this device has no session yet')
      headers['authorization'] = `Bearer ${token}`
      if (this.#lease !== null) headers['x-ari-connect-lease'] = this.#lease
    }

    let response: Response
    const timeout = new AbortController()
    const timer = setTimeout(() => timeout.abort(), timeoutMs)
    try {
      response = await this.#fetch(`${this.#origin}${path}`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        redirect: 'error',
        signal: timeout.signal,
      })
    } catch (error) {
      // No response at all: the phone cannot tell a sleeping desktop from a
      // dropped connection, and the caller is the one that knows how long it
      // has been trying.
      throw new RemoteError(
        'unreachable',
        timeout.signal.aborted
          ? 'Your computer did not answer in time.'
          : error instanceof TypeError
            ? // The browser's own words ("Failed to fetch", "Load failed") say nothing useful.
              'Could not reach your computer.'
            : error instanceof Error
              ? error.message
              : 'unreachable',
      )
    } finally {
      // Once the computer has answered, a large body may take its time.
      clearTimeout(timer)
    }

    const envelope = (await response.json().catch(() => null)) as Envelope<T> | null
    if (envelope === null) {
      throw new RemoteError('internal_error', 'the gateway sent nothing readable', response.status)
    }
    if (envelope.ok) return envelope.result as T

    const code = envelope.error?.code ?? 'internal_error'
    throw new RemoteError(code, envelope.error?.message ?? 'the gateway refused', response.status)
  }
}
