import { describe, expect, it, vi } from 'vitest'
import { remoteCommandEnvelopeSchema } from '@ari/contracts/remote'
import {
  disablePush,
  enablePush,
  pushEnabled,
  pushUnavailableReason,
  syncPush,
  type PushEnvironment,
  type PushSession,
} from './push'

const ORIGIN = 'https://desk.tailnet.example'
const b64url = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64url')
const KEY_A = b64url(new Uint8Array(65).fill(4))
const KEY_B = b64url(new Uint8Array(65).fill(9))

function browser(options: { permission?: NotificationPermission; ask?: NotificationPermission } = {}) {
  let permission = options.permission ?? 'default'
  const stored = new Map<string, string>()
  let live: {
    endpoint: string
    options: { applicationServerKey: ArrayBuffer }
    toJSON: () => { endpoint: string; keys: Record<string, string> }
    unsubscribe: () => Promise<boolean>
  } | null = null
  let made = 0
  const pushManager = {
    getSubscription: vi.fn(async () => live),
    subscribe: vi.fn(
      async (request: { userVisibleOnly: boolean; applicationServerKey: Uint8Array<ArrayBuffer> }) => {
        const endpoint = `https://push.example.net/send/${++made}`
        const subscription = {
          endpoint,
          options: { applicationServerKey: request.applicationServerKey.buffer },
          // Chrome's keys arrive base64url; padded base64 is tolerated too.
          toJSON: () => ({
            endpoint,
            keys: {
              p256dh: Buffer.from(new Uint8Array(65).fill(4)).toString('base64'),
              auth: `${b64url(new Uint8Array(16).fill(1))}==`,
            },
          }),
          unsubscribe: vi.fn(async () => {
            if (live === subscription) live = null
            return true
          }),
        }
        live = subscription
        return subscription
      },
    ),
  }
  const requestPermission = vi.fn(async () => {
    permission = options.ask ?? 'granted'
    return permission
  })
  const env: PushEnvironment = {
    ios: false,
    standalone: false,
    supported: true,
    permission: () => permission,
    requestPermission,
    registration: async () => ({ pushManager }),
    storage: {
      getItem: (key) => stored.get(key) ?? null,
      setItem: (key, value) => void stored.set(key, value),
      removeItem: (key) => void stored.delete(key),
    },
  }
  return { env, pushManager, requestPermission, stored, live: () => live }
}

function desktop(publicKey = KEY_A, supports = true) {
  const sent: { op: string }[] = []
  const query = vi.fn(async (_op: string) => ({ publicKey }))
  const send = vi.fn(async (envelope: { op: string }) => {
    sent.push(envelope)
    return { accepted: true }
  })
  const session: PushSession = {
    deviceId: 'dev_phone',
    supports: () => supports,
    query: query as PushSession['query'],
    send,
  }
  return { session, sent, query, send }
}

describe('why notifications are unavailable', () => {
  const { session } = desktop()
  const base = browser({ permission: 'default' }).env
  it('names the one thing standing in the way, in the order a person can fix it', () => {
    expect(pushUnavailableReason(session, base)).toBeNull()
    // iOS Safari in a tab has no Push API at all; installing is what fixes it.
    expect(pushUnavailableReason(session, { ...base, ios: true, supported: false })).toBe(
      'Add Ari to your home screen first',
    )
    expect(pushUnavailableReason(session, { ...base, ios: true, standalone: true })).toBeNull()
    expect(pushUnavailableReason(session, { ...base, supported: false })).toBe(
      'This browser cannot show notifications',
    )
    expect(pushUnavailableReason(null, base)).toBe('Connect to your computer first')
    expect(pushUnavailableReason(desktop(KEY_A, false).session, base)).toBe(
      'This connection does not support notifications',
    )
    expect(pushUnavailableReason(session, browser({ permission: 'denied' }).env)).toBe(
      'Blocked in browser settings',
    )
  })
})

describe('turning notifications on and off', () => {
  it('asks permission, subscribes against the computer’s key and hands it the subscription', async () => {
    const { env, pushManager, requestPermission } = browser()
    const { session, sent, query } = desktop()
    expect(await pushEnabled(ORIGIN, session, env)).toBe(false)
    await enablePush(ORIGIN, session, env)
    expect(requestPermission).toHaveBeenCalledTimes(1)
    expect(query).toHaveBeenCalledWith('push.key')
    const request = pushManager.subscribe.mock.calls[0]![0]
    expect(request.userVisibleOnly).toBe(true)
    expect(b64url(request.applicationServerKey)).toBe(KEY_A)
    expect(sent).toEqual([
      {
        op: 'push.subscribe',
        endpoint: 'https://push.example.net/send/1',
        keys: {
          p256dh: b64url(new Uint8Array(65).fill(4)),
          auth: b64url(new Uint8Array(16).fill(1)),
        },
      },
    ])
    // Exactly what the desktop's contract accepts, with no device id to forge.
    expect(
      remoteCommandEnvelopeSchema.safeParse({
        ...sent[0],
        clientCommandId: 'c-1',
        idempotencyKey: 'key-00000001',
      }).success,
    ).toBe(true)
    expect(await pushEnabled(ORIGIN, session, env)).toBe(true)
    // Another computer at another address has not been asked.
    expect(await pushEnabled('https://other.example', session, env)).toBe(false)
  })

  it('does not subscribe when the person says no', async () => {
    for (const ask of ['denied', 'default'] as const) {
      const { env, pushManager } = browser({ ask })
      const { session, sent } = desktop()
      await expect(enablePush(ORIGIN, session, env)).rejects.toThrow(
        ask === 'denied' ? 'Blocked in browser settings' : 'Notifications were not allowed',
      )
      expect(pushManager.subscribe).not.toHaveBeenCalled()
      expect(sent).toEqual([])
    }
  })

  it('stays off when the computer refuses the subscription', async () => {
    const { env } = browser({ permission: 'granted' })
    const { session, send } = desktop()
    send.mockRejectedValueOnce(new Error('This desktop refused.'))
    await expect(enablePush(ORIGIN, session, env)).rejects.toThrow('This desktop refused.')
    expect(await pushEnabled(ORIGIN, session, env)).toBe(false)
  })

  it('replaces a subscription made for another computer, since a browser holds only one', async () => {
    const { env, pushManager, live } = browser({ permission: 'granted' })
    const first = desktop(KEY_A)
    await enablePush(ORIGIN, first.session, env)
    const old = live()!
    const second = desktop(KEY_B)
    await enablePush('https://second.example', second.session, env)
    expect(old.unsubscribe).toHaveBeenCalledTimes(1)
    expect(pushManager.subscribe).toHaveBeenCalledTimes(2)
    expect(await pushEnabled('https://second.example', second.session, env)).toBe(true)
    // The first computer's switch reads off again: its subscription is gone.
    expect(await pushEnabled(ORIGIN, first.session, env)).toBe(false)
  })

  it('turns off on the computer and in the browser, even when the computer cannot be told', async () => {
    const { env, live } = browser({ permission: 'granted' })
    const { session, sent, send } = desktop()
    await enablePush(ORIGIN, session, env)
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    send.mockRejectedValueOnce(new Error('offline'))
    await disablePush(ORIGIN, session, env)
    expect(sent.map((entry) => entry.op)).toEqual(['push.subscribe'])
    expect(live()).toBeNull()
    expect(await pushEnabled(ORIGIN, session, env)).toBe(false)
    vi.restoreAllMocks()
  })

  it('leaves another computer’s subscription alone when this one was never on', async () => {
    const { env, live } = browser({ permission: 'granted' })
    await enablePush(ORIGIN, desktop(KEY_A).session, env)
    const other = desktop(KEY_B)
    await disablePush('https://second.example', other.session, env)
    expect(other.sent).toEqual([{ op: 'push.unsubscribe' }])
    expect(live()).not.toBeNull()
  })
})

describe('keeping an opted-in phone subscribed', () => {
  it('re-files the subscription quietly, and does nothing for a phone that never opted in', async () => {
    const { env, pushManager, requestPermission } = browser({ permission: 'granted' })
    const { session, sent } = desktop()
    await syncPush(ORIGIN, session, env)
    expect(sent).toEqual([])
    expect(pushManager.subscribe).not.toHaveBeenCalled()

    await enablePush(ORIGIN, session, env)
    await syncPush(ORIGIN, session, env)
    expect(sent.map((entry) => entry.op)).toEqual(['push.subscribe', 'push.subscribe'])
    // The same browser subscription, not a new one.
    expect(pushManager.subscribe).toHaveBeenCalledTimes(1)
    expect(requestPermission).not.toHaveBeenCalled()
  })

  it('subscribes again after the browser dropped it, and never throws', async () => {
    const { env, pushManager, live } = browser({ permission: 'granted' })
    const { session, sent, send } = desktop()
    await enablePush(ORIGIN, session, env)
    await live()!.unsubscribe()
    await syncPush(ORIGIN, session, env)
    expect(pushManager.subscribe).toHaveBeenCalledTimes(2)
    expect(sent.at(-1)).toMatchObject({ endpoint: 'https://push.example.net/send/2' })
    vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    send.mockRejectedValueOnce(new Error('offline'))
    await expect(syncPush(ORIGIN, session, env)).resolves.toBeUndefined()
    vi.restoreAllMocks()
  })
})
