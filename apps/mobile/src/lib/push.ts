import type { RemotePushKey } from '@ari/contracts/remote'

/**
 * Notifications from the paired computer, by Web Push.
 *
 * Opt-in per phone and per computer: the browser makes a subscription against
 * the computer's own key, and the computer is told where to send. The payload
 * is encrypted to this browser; the push service in between sees only that
 * something was sent. Nothing here stores more than the subscription's address,
 * which is how a later visit tells whether this computer still has it.
 *
 * A browser keeps one subscription per installed app. Computers reached
 * through one hosted address therefore share it, and turning notifications on
 * for one of them moves it there.
 */

/** The part of a connection this needs; `MobileSession` is one. */
export interface PushSession {
  readonly deviceId: string | null
  supports(operation: string): boolean
  query<T>(op: string, params?: Record<string, unknown>): Promise<T>
  send<T extends { op: string }>(envelope: T): Promise<unknown>
}

interface PushSubscriptionLike {
  endpoint: string
  options?: { applicationServerKey?: ArrayBuffer | null }
  toJSON(): { endpoint?: string; keys?: Record<string, string> }
  unsubscribe(): Promise<boolean>
}

interface PushRegistration {
  pushManager: {
    getSubscription(): Promise<PushSubscriptionLike | null>
    subscribe(options: {
      userVisibleOnly: boolean
      applicationServerKey: Uint8Array<ArrayBuffer>
    }): Promise<PushSubscriptionLike>
  }
}

/** Everything read from the browser, so the rules can be tested without one. */
export interface PushEnvironment {
  /** An iPhone or iPad, including an iPad that says it is a Mac. */
  ios: boolean
  /** Opened from the home screen rather than in a browser tab. */
  standalone: boolean
  /** Service workers, the Push API and notifications all exist here. */
  supported: boolean
  permission(): NotificationPermission
  requestPermission(): Promise<NotificationPermission>
  /** The installed worker, or null when there is none (a dev server has none). */
  registration(): Promise<PushRegistration | null>
  storage: Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>
}

const REGISTRATION_WAIT_MS = 4000

export function browserPushEnvironment(): PushEnvironment {
  const supported =
    typeof navigator !== 'undefined' &&
    typeof window !== 'undefined' &&
    'serviceWorker' in navigator &&
    'PushManager' in window &&
    'Notification' in window
  return {
    ios:
      /iPhone|iPad|iPod/.test(navigator.userAgent) ||
      (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1),
    standalone:
      (navigator as Navigator & { standalone?: boolean }).standalone === true ||
      window.matchMedia?.('(display-mode: standalone)').matches === true,
    supported,
    permission: () => (supported ? Notification.permission : 'denied'),
    requestPermission: () => Notification.requestPermission(),
    registration: async () => {
      if (!supported) return null
      const existing = await navigator.serviceWorker.getRegistration()
      if (existing === undefined) return null
      // Installed but still activating: subscribing needs an active worker.
      return Promise.race([
        navigator.serviceWorker.ready as Promise<PushRegistration>,
        new Promise<null>((resolve) => setTimeout(() => resolve(null), REGISTRATION_WAIT_MS)),
      ])
    },
    storage: localStorage,
  }
}

/**
 * Why notifications cannot be turned on here, in words for the settings card,
 * or null when they can. The order is the order a person can act on: install
 * first, then the browser, then the computer, then the permission.
 */
export function pushUnavailableReason(
  session: PushSession | null,
  env: PushEnvironment = browserPushEnvironment(),
): string | null {
  // On iOS the Push API only exists inside the installed app.
  if (env.ios && !env.standalone) return 'Add Ari to your home screen first'
  if (!env.supported) return 'This browser cannot show notifications'
  if (session === null || session.deviceId === null) return 'Connect to your computer first'
  if (!session.supports('push.subscribe') || !session.supports('push.key'))
    return 'Update Ari on your computer'
  if (env.permission() === 'denied') return 'Blocked in browser settings'
  return null
}

const storageKey = (origin: string, deviceId: string): string =>
  `ari.push.v1:${origin}:${deviceId}`

function remembered(env: PushEnvironment, origin: string, deviceId: string): string | null {
  try {
    const raw = env.storage.getItem(storageKey(origin, deviceId))
    if (raw === null) return null
    const saved = JSON.parse(raw) as { endpoint?: unknown }
    return typeof saved.endpoint === 'string' ? saved.endpoint : null
  } catch {
    return null
  }
}

function forget(env: PushEnvironment, origin: string, deviceId: string): void {
  try {
    env.storage.removeItem(storageKey(origin, deviceId))
  } catch {
    // Private browsing: nothing was remembered to begin with.
  }
}

const toBase64Url = (text: string): string =>
  text.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')

function bytesToBase64Url(bytes: ArrayBuffer): string {
  let binary = ''
  for (const byte of new Uint8Array(bytes)) binary += String.fromCharCode(byte)
  return toBase64Url(btoa(binary))
}

function base64UrlToBytes(text: string): Uint8Array<ArrayBuffer> {
  const binary = atob(text.replace(/-/g, '+').replace(/_/g, '/'))
  const bytes = new Uint8Array(new ArrayBuffer(binary.length))
  for (let index = 0; index < binary.length; index++) bytes[index] = binary.charCodeAt(index)
  return bytes
}

/** Whether this computer currently holds this browser's live subscription. */
export async function pushEnabled(
  origin: string,
  session: PushSession | null,
  env: PushEnvironment = browserPushEnvironment(),
): Promise<boolean> {
  const deviceId = session?.deviceId ?? null
  if (deviceId === null || !env.supported || env.permission() !== 'granted') return false
  const endpoint = remembered(env, origin, deviceId)
  if (endpoint === null) return false
  const live = await (await env.registration())?.pushManager.getSubscription()
  return live?.endpoint === endpoint
}

/** Subscribes against the computer's key and hands it the result. Permission is already granted. */
async function subscribe(origin: string, session: PushSession, env: PushEnvironment): Promise<void> {
  const deviceId = session.deviceId
  if (deviceId === null) throw new Error('Connect to your computer first')
  const registration = await env.registration()
  if (registration === null) throw new Error('Ari is still installing. Try again in a moment.')
  const key = await session.query<RemotePushKey | null>('push.key')
  if (key === null) throw new Error('Update Ari on your computer')
  let subscription = await registration.pushManager.getSubscription()
  const madeFor = subscription?.options?.applicationServerKey
  // A subscription belongs to the key it was made against. One made for
  // another computer cannot be reused, and a browser holds only one.
  if (
    subscription !== null &&
    (madeFor == null || bytesToBase64Url(madeFor) !== key.publicKey)
  ) {
    await subscription.unsubscribe()
    subscription = null
  }
  subscription ??= await registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(key.publicKey),
  })
  const json = subscription.toJSON()
  const p256dh = json.keys?.['p256dh']
  const auth = json.keys?.['auth']
  if (p256dh === undefined || auth === undefined)
    throw new Error('This browser did not provide a usable subscription')
  await session.send({
    op: 'push.subscribe',
    endpoint: subscription.endpoint,
    keys: { p256dh: toBase64Url(p256dh), auth: toBase64Url(auth) },
  })
  try {
    env.storage.setItem(
      storageKey(origin, deviceId),
      JSON.stringify({ endpoint: subscription.endpoint }),
    )
  } catch {
    // Without storage the switch reads off next time; the computer still has it.
  }
}

/**
 * Turns notifications on. Call it straight from the tap: browsers only show
 * the permission prompt in answer to one. Throws with a sentence for the card.
 */
export async function enablePush(
  origin: string,
  session: PushSession,
  env: PushEnvironment = browserPushEnvironment(),
): Promise<void> {
  const unavailable = pushUnavailableReason(session, env)
  if (unavailable !== null) throw new Error(unavailable)
  const permission = env.permission() === 'granted' ? 'granted' : await env.requestPermission()
  if (permission === 'denied') throw new Error('Blocked in browser settings')
  if (permission !== 'granted') throw new Error('Notifications were not allowed')
  await subscribe(origin, session, env)
}

/**
 * Turns notifications off. Never fails for want of a connection: the browser
 * subscription is dropped regardless, and a computer that was not told finds
 * out the first time it tries to send.
 */
export async function disablePush(
  origin: string,
  session: PushSession | null,
  env: PushEnvironment = browserPushEnvironment(),
): Promise<void> {
  const deviceId = session?.deviceId ?? null
  const mine = deviceId !== null && remembered(env, origin, deviceId) !== null
  if (session !== null && session.supports('push.unsubscribe')) {
    try {
      await session.send({ op: 'push.unsubscribe' })
    } catch (error) {
      console.warn('Ari could not tell the computer to stop notifications', error)
    }
  }
  if (deviceId !== null) forget(env, origin, deviceId)
  // Only this computer's: another computer sharing the address keeps its own.
  if (!mine) return
  try {
    await (await (await env.registration())?.pushManager.getSubscription())?.unsubscribe()
  } catch (error) {
    console.warn('Ari could not drop the browser subscription', error)
  }
}

/**
 * Keeps a phone that already opted in subscribed: browsers rotate
 * subscriptions, and the computer files one with what the phone could reach
 * at the time. Quiet, and never asks for permission.
 */
export async function syncPush(
  origin: string,
  session: PushSession | null,
  env: PushEnvironment = browserPushEnvironment(),
): Promise<void> {
  const deviceId = session?.deviceId ?? null
  if (session === null || deviceId === null) return
  if (remembered(env, origin, deviceId) === null) return
  if (pushUnavailableReason(session, env) !== null || env.permission() !== 'granted') return
  try {
    await subscribe(origin, session, env)
  } catch (error) {
    console.warn('Ari could not refresh notifications', error)
  }
}

/** Clears the icon badge a notification set; call when the app comes to the front. */
export function clearPushBadge(): void {
  const browser = navigator as Navigator & { clearAppBadge?: () => Promise<void> }
  void browser.clearAppBadge?.().catch(() => undefined)
}
