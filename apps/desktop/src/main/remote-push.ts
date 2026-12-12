import {
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
} from 'node:crypto'
import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { JournalEvent } from '@ari/contracts/events'
import { HELM_NAME, HELM_PROJECT_ID } from '@ari/contracts/helm'
import { isBotProjectId } from '@ari/contracts/bots'
import { isQuietReply } from '@ari/engine/bot-routines'
import { finalAssistantText } from '@ari/engine/delegation-state'
import {
  remotePushSubscriptionSchema,
  type RemotePushPayload,
  type RemotePushSubscription,
} from '@ari/contracts/remote'
import type { SessionStore } from '@ari/engine/session-store'
import { createLogger } from '@ari/shared/logger'
import { remoteReaches } from './remote-host'

/**
 * Web Push from the desktop to a paired phone, with nothing between them but
 * the phone browser's own push service.
 *
 * The desktop is the application server: it holds a VAPID key (RFC 8292) that
 * names it to the push service, and encrypts every payload to the phone's
 * subscription keys (RFC 8291, `aes128gcm`), so the push service relays bytes
 * it cannot read. What it does see is that this desktop sent something to that
 * subscription, and when.
 */

const log = createLogger('desktop:remote-push')

/** A fixed project address: the contact a push service is given is never the user's. */
const VAPID_SUBJECT = 'https://github.com/j35dev/ari'
const VAPID_TTL_SECONDS = 12 * 60 * 60
const RECORD_SIZE = 4096
const BODY_CHARS = 140
const TITLE_CHARS = 120
/** A turn shorter than this ended while its prompt was still on screen. */
const QUICK_TURN_MS = 20_000
/** Imports and replays publish old events; nobody wants news from last week. */
const STALE_EVENT_MS = 2 * 60_000
const SEND_TIMEOUT_MS = 10_000
const REMEMBERED_ITEMS = 2000

const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')
const fromB64url = (text: string): Buffer => Buffer.from(text, 'base64url')

export interface VapidKeys {
  /** The uncompressed P-256 point, base64url: the browser's `applicationServerKey`. */
  publicKey: string
  /** The 32-byte private scalar, base64url. */
  privateKey: string
}

export function generateVapidKeys(): VapidKeys {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const scalar = ecdh.getPrivateKey()
  // A scalar with leading zero bytes comes back short.
  const privateKey = Buffer.concat([Buffer.alloc(32 - scalar.length), scalar])
  return { publicKey: b64url(ecdh.getPublicKey()), privateKey: b64url(privateKey) }
}

/** The `Authorization` header that names this desktop to one push service (RFC 8292). */
export function vapidAuthorization(endpoint: string, keys: VapidKeys, nowMs: number): string {
  const point = fromB64url(keys.publicKey)
  const key = createPrivateKey({
    format: 'jwk',
    key: {
      kty: 'EC',
      crv: 'P-256',
      d: keys.privateKey,
      x: b64url(point.subarray(1, 33)),
      y: b64url(point.subarray(33, 65)),
    },
  })
  const encode = (value: unknown): string => b64url(Buffer.from(JSON.stringify(value)))
  const unsigned = `${encode({ typ: 'JWT', alg: 'ES256' })}.${encode({
    aud: new URL(endpoint).origin,
    exp: Math.floor(nowMs / 1000) + VAPID_TTL_SECONDS,
    sub: VAPID_SUBJECT,
  })}`
  const signature = sign('sha256', Buffer.from(unsigned), { key, dsaEncoding: 'ieee-p1363' })
  return `vapid t=${unsigned}.${b64url(signature)}, k=${keys.publicKey}`
}

/**
 * One `aes128gcm` record holding `plaintext`, encrypted to a subscription
 * (RFC 8291 over RFC 8188). The sender key and salt are fresh for every
 * message; they are parameters only so the RFC's own example can be checked.
 */
export function encryptPushPayload(
  plaintext: Uint8Array,
  keys: RemotePushSubscription['keys'],
  fixed: { salt?: Uint8Array; senderPrivateKey?: Uint8Array } = {},
): Buffer {
  const receiverPublic = fromB64url(keys.p256dh)
  const authSecret = fromB64url(keys.auth)
  const sender = createECDH('prime256v1')
  if (fixed.senderPrivateKey === undefined) sender.generateKeys()
  else sender.setPrivateKey(Buffer.from(fixed.senderPrivateKey))
  const senderPublic = sender.getPublicKey()
  const salt = Buffer.from(fixed.salt ?? randomBytes(16))
  // One record, and push services cap a whole message near 4 KB.
  if (plaintext.length > 3000) throw new Error('push payload too large')

  const derive = (ikm: Uint8Array, saltBytes: Uint8Array, info: Uint8Array, length: number) =>
    Buffer.from(hkdfSync('sha256', ikm, saltBytes, info, length))
  const ikm = derive(
    sender.computeSecret(receiverPublic),
    authSecret,
    Buffer.concat([Buffer.from('WebPush: info\0'), receiverPublic, senderPublic]),
    32,
  )
  const contentKey = derive(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16)
  const nonce = derive(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12)

  const cipher = createCipheriv('aes-128-gcm', contentKey, nonce)
  // 0x02 marks the last (here the only) record.
  const sealed = Buffer.concat([
    cipher.update(Buffer.concat([plaintext, Buffer.from([2])])),
    cipher.final(),
    cipher.getAuthTag(),
  ])
  const header = Buffer.alloc(21)
  salt.copy(header, 0)
  header.writeUInt32BE(RECORD_SIZE, 16)
  header.writeUInt8(senderPublic.length, 20)
  return Buffer.concat([header, senderPublic, sealed])
}

// These are the push services used by the supported mobile browsers.
const PUSH_HOSTS = new Set([
  'fcm.googleapis.com',
  'updates.push.services.mozilla.com',
  'push.services.mozilla.com',
  'web.push.apple.com',
])

/** A paired device can register an endpoint on a supported browser push service. */
export function isPushEndpoint(endpoint: string): boolean {
  let url: URL
  try {
    url = new URL(endpoint)
  } catch {
    return false
  }
  return (
    url.protocol === 'https:' &&
    url.port === '' &&
    url.username === '' &&
    url.password === '' &&
    PUSH_HOSTS.has(url.hostname)
  )
}

/** The projects a device can reach, as the remote host reads a caller. */
export interface PushScope {
  allProjects: boolean
  projectIds: readonly string[]
}

export interface PushDevice extends PushScope {
  deviceId: string
}

const scopeSchema = z.object({ allProjects: z.boolean(), projectIds: z.array(z.string()) }).strict()

const persistedSchema = z
  .object({
    vapid: z
      .object({
        publicKey: z.string().regex(/^[A-Za-z0-9_-]{87}$/),
        privateKey: z.string().regex(/^[A-Za-z0-9_-]{43}$/),
      })
      .strict(),
    subscriptions: z.array(
      z
        .object({
          deviceId: z.string().min(1),
          subscription: remotePushSubscriptionSchema,
          scope: scopeSchema,
        })
        .strict(),
    ),
  })
  .strict()

interface StoredSubscription {
  subscription: RemotePushSubscription
  /** Send only within both this scope and the device's current pairing approval. */
  scope: PushScope
}

export interface PushStorage {
  read(): string | undefined
  write(contents: string): void
}

/** `push.json` beside the other remote records, replaced atomically. */
export function filePushStorage(dir: string): PushStorage {
  const path = join(dir, 'push.json')
  return {
    read() {
      try {
        return readFileSync(path, 'utf8')
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
        throw error
      }
    },
    write(contents) {
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.tmp`
      writeFileSync(tmp, contents, { encoding: 'utf8', mode: 0o600, flush: true })
      renameSync(tmp, path)
    },
  }
}

export interface RemotePushDeps {
  storage: PushStorage
  store: Pick<SessionStore, 'load'>
  /**
   * The paired devices that may be told anything right now, with their
   * current approval. Empty while remote access is off.
   */
  devices: () => readonly PushDevice[]
  /** Whether Aria is on; her sessions are announced only while she is. */
  ariaEnabled: () => boolean
  /** Whether phones can open bots; a bot's chat is announced only then. */
  botsOpen?: () => boolean
  fetch?: typeof fetch
  now?: () => number
}

function oneLine(text: string, limit: number): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > limit ? `${flat.slice(0, limit - 1)}…` : flat
}

/** What kind of thing is being asked for, never the thing itself. */
function approvalLine(toolName: string): string {
  if (/bash|shell|exec|command|terminal/i.test(toolName)) return 'Wants to run a command'
  if (/edit|write|patch|create|delete|move|rename/i.test(toolName)) return 'Wants to change a file'
  return 'Needs your approval'
}

/**
 * What an event is worth telling a phone, before deciding which phones. Only
 * a pending approval, a question, and the end of a top-level turn qualify.
 */
export function pushPayloadFor(
  event: JournalEvent,
  session: { id: string; title: string; projectId: string; parentSessionId?: string | null },
): RemotePushPayload | null {
  const base = {
    sessionId: session.id,
    title: session.projectId === HELM_PROJECT_ID ? HELM_NAME : oneLine(session.title, TITLE_CHARS),
  }
  switch (event.type) {
    case 'approval.requested':
      return { ...base, kind: 'needs-you', body: approvalLine(event.toolName) }
    case 'input.requested':
      return {
        ...base,
        kind: 'needs-you',
        body: oneLine(event.prompt, BODY_CHARS) || 'Has a question',
      }
    case 'turn.settled':
      // A child reports to its parent, which is the session the user follows.
      if (session.parentSessionId) return null
      if (event.stopReason === 'completed') return { ...base, kind: 'finished', body: 'Finished' }
      if (event.stopReason === 'error')
        return { ...base, kind: 'failed', body: 'Stopped with an error' }
      return null
    default:
      return null
  }
}

export class RemotePush {
  readonly #deps: RemotePushDeps
  readonly #fetch: typeof fetch
  readonly #now: () => number
  #vapid: VapidKeys | null = null
  #subscriptions = new Map<string, StoredSubscription>()
  #loaded = false
  /** When each session's running turn began, to tell a quick one from real work. */
  readonly #turnStarted = new Map<string, number>()
  /** Pending items already announced, so one approval is one notification. */
  readonly #announced = new Set<string>()

  constructor(deps: RemotePushDeps) {
    this.#deps = deps
    this.#fetch = deps.fetch ?? ((...args) => fetch(...args))
    this.#now = deps.now ?? Date.now
  }

  /** The application server key a browser subscribes against. Created on first use. */
  publicKey(): string {
    return this.#keys().publicKey
  }

  /**
   * Records `deviceId`'s subscription, replacing any it had. False for an
   * address that cannot be a push service.
   */
  subscribe(deviceId: string, subscription: RemotePushSubscription, scope: PushScope): boolean {
    const parsed = remotePushSubscriptionSchema.safeParse(subscription)
    if (!parsed.success || !isPushEndpoint(parsed.data.endpoint)) return false
    this.#keys()
    this.#subscriptions.set(deviceId, {
      subscription: parsed.data,
      scope: { allProjects: scope.allProjects, projectIds: [...scope.projectIds] },
    })
    this.#save()
    return true
  }

  unsubscribe(deviceId: string): void {
    this.#load()
    if (this.#subscriptions.delete(deviceId)) this.#save()
  }

  /** Forgets every subscription whose device is no longer paired. */
  retain(deviceIds: Iterable<string>): void {
    this.#load()
    const paired = new Set(deviceIds)
    let dropped = false
    for (const deviceId of this.#subscriptions.keys())
      if (!paired.has(deviceId)) dropped = this.#subscriptions.delete(deviceId) || dropped
    if (dropped) this.#save()
  }

  subscribed(deviceId: string): boolean {
    this.#load()
    return this.#subscriptions.has(deviceId)
  }

  /**
   * Called from inside the engine's event publication, so it never throws and
   * its promise never rejects: a push service being slow, down or wrong must
   * not reach a journal append. Callers do not wait on it.
   */
  observe(sessionId: string, event: JournalEvent): Promise<void> {
    try {
      if (event.type === 'turn.started') {
        this.#turnStarted.set(sessionId, event.at)
        return Promise.resolve()
      }
      if (
        event.type !== 'turn.settled' &&
        event.type !== 'approval.requested' &&
        event.type !== 'input.requested'
      )
        return Promise.resolve()
      const startedAt = this.#turnStarted.get(sessionId)
      if (event.type === 'turn.settled') this.#turnStarted.delete(sessionId)
      if (this.#now() - event.at > STALE_EVENT_MS) return Promise.resolve()
      if (
        event.type === 'turn.settled' &&
        event.stopReason === 'completed' &&
        startedAt !== undefined &&
        event.at - startedAt < QUICK_TURN_MS
      )
        return Promise.resolve()
      if (event.type !== 'turn.settled') {
        const item = `${sessionId}\0${event.type === 'approval.requested' ? event.approvalId : event.inputId}`
        if (this.#announced.has(item)) return Promise.resolve()
        this.#announced.add(item)
        if (this.#announced.size > REMEMBERED_ITEMS)
          this.#announced.delete(this.#announced.values().next().value!)
      }
      this.#load()
      if (this.#subscriptions.size === 0) return Promise.resolve()
      return this.#notify(sessionId, event).catch((error: unknown) => {
        log.warn('push notification failed', { error: String(error) })
      })
    } catch (error) {
      log.warn('push notification skipped', { error: String(error) })
      return Promise.resolve()
    }
  }

  async #notify(sessionId: string, event: JournalEvent): Promise<void> {
    const model = await this.#deps.store.load(sessionId)
    const { session } = model
    if (!session) return
    const payload = pushPayloadFor(event, session)
    if (payload === null) return
    const ariaEnabled = this.#deps.ariaEnabled()
    const botsOpen = this.#deps.botsOpen?.() === true
    // A routine run that found nothing ends in a quiet reply: nothing to tell.
    if (
      isBotProjectId(session.projectId) &&
      event.type === 'turn.settled' &&
      isQuietReply(finalAssistantText(model, event.turnId, 2000).text)
    )
      return
    const body = Buffer.from(JSON.stringify(payload))
    const sends: Promise<void>[] = []
    for (const device of this.#deps.devices()) {
      const stored = this.#subscriptions.get(device.deviceId)
      if (
        stored === undefined ||
        !remoteReaches(device, session.projectId, ariaEnabled, botsOpen) ||
        !remoteReaches(stored.scope, session.projectId, ariaEnabled, botsOpen)
      )
        continue
      sends.push(this.#send(device.deviceId, stored.subscription, payload.kind, body))
    }
    await Promise.all(sends)
  }

  async #send(
    deviceId: string,
    subscription: RemotePushSubscription,
    kind: RemotePushPayload['kind'],
    body: Buffer,
  ): Promise<void> {
    // Checked again at the door: the file may have been edited by hand.
    if (!isPushEndpoint(subscription.endpoint)) return
    try {
      const response = await this.#fetch(subscription.endpoint, {
        method: 'POST',
        headers: {
          TTL: kind === 'needs-you' ? '3600' : '14400',
          Urgency: kind === 'needs-you' ? 'high' : 'normal',
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          Authorization: vapidAuthorization(subscription.endpoint, this.#keys(), this.#now()),
        },
        body: new Uint8Array(encryptPushPayload(body, subscription.keys)),
        redirect: 'error',
        signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      })
      if (response.status === 404 || response.status === 410) {
        // The browser dropped the subscription; only if it is still the one we posted to.
        if (this.#subscriptions.get(deviceId)?.subscription === subscription) {
          this.#subscriptions.delete(deviceId)
          this.#save()
        }
        log.info('push subscription expired', { deviceId })
      } else if (!response.ok) {
        log.warn('push service refused a notification', { deviceId, status: response.status })
      }
    } catch (error) {
      log.warn('push service unreachable', { deviceId, error: String(error) })
    }
  }

  #keys(): VapidKeys {
    this.#load()
    if (this.#vapid === null) {
      this.#vapid = generateVapidKeys()
      this.#save()
    }
    return this.#vapid
  }

  #load(): void {
    if (this.#loaded) return
    this.#loaded = true
    try {
      const raw = this.#deps.storage.read()
      if (raw === undefined) return
      const saved = persistedSchema.parse(JSON.parse(raw))
      this.#vapid = saved.vapid
      for (const row of saved.subscriptions)
        this.#subscriptions.set(row.deviceId, { subscription: row.subscription, scope: row.scope })
    } catch (error) {
      // A subscription is bound to the key it was made against, so losing the
      // key loses them all; each phone turns notifications on again.
      log.warn('push records unreadable; starting over', { error: String(error) })
      this.#vapid = null
      this.#subscriptions.clear()
    }
  }

  #save(): void {
    if (this.#vapid === null) return
    try {
      this.#deps.storage.write(
        JSON.stringify(
          {
            vapid: this.#vapid,
            subscriptions: [...this.#subscriptions].map(([deviceId, stored]) => ({
              deviceId,
              ...stored,
            })),
          },
          null,
          2,
        ),
      )
    } catch (error) {
      log.error('could not save push records', { error: String(error) })
    }
  }
}
