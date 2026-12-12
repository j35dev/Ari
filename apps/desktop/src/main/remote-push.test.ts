import { createDecipheriv, createECDH, createPublicKey, hkdfSync, verify } from 'node:crypto'
import { describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import { remotePushPayloadSchema, type RemotePushSubscription } from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import {
  encryptPushPayload,
  generateVapidKeys,
  isPushEndpoint,
  RemotePush,
  vapidAuthorization,
  type PushDevice,
  type PushStorage,
} from './remote-push'

const b64 = (text: string): Buffer => Buffer.from(text, 'base64url')

/** A phone's side of a subscription: the keys it publishes and the one it keeps. */
function phone(endpoint = 'https://fcm.googleapis.com/fcm/send/abc') {
  const ecdh = createECDH('prime256v1')
  ecdh.generateKeys()
  const auth = Buffer.alloc(16, 7)
  const subscription: RemotePushSubscription = {
    endpoint,
    keys: { p256dh: ecdh.getPublicKey().toString('base64url'), auth: auth.toString('base64url') },
  }
  /** What the browser does with a delivered message (RFC 8291 section 3.4). */
  function open(body: Uint8Array): string {
    const message = Buffer.from(body)
    const salt = message.subarray(0, 16)
    const idLength = message.readUInt8(20)
    const senderPublic = message.subarray(21, 21 + idLength)
    const sealed = message.subarray(21 + idLength)
    const derive = (ikm: Uint8Array, s: Uint8Array, info: Uint8Array, length: number) =>
      Buffer.from(hkdfSync('sha256', ikm, s, info, length))
    const ikm = derive(
      ecdh.computeSecret(senderPublic),
      auth,
      Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), senderPublic]),
      32,
    )
    const decipher = createDecipheriv(
      'aes-128-gcm',
      derive(ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0'), 16),
      derive(ikm, salt, Buffer.from('Content-Encoding: nonce\0'), 12),
    )
    decipher.setAuthTag(sealed.subarray(sealed.length - 16))
    const plain = Buffer.concat([
      decipher.update(sealed.subarray(0, sealed.length - 16)),
      decipher.final(),
    ])
    expect(plain.at(-1)).toBe(2)
    return plain.subarray(0, -1).toString('utf8')
  }
  return { subscription, open }
}

describe('Web Push encryption', () => {
  it('reproduces the RFC 8291 example message byte for byte', () => {
    // RFC 8291, section 5 and Appendix A.
    const message = encryptPushPayload(
      Buffer.from('When I grow up, I want to be a watermelon'),
      {
        p256dh:
          'BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4',
        auth: 'BTBZMqHH6r4Tts7J_aSIgg',
      },
      {
        salt: b64('DGv6ra1nlYgDCS1FRnbzlw'),
        senderPrivateKey: b64('yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw'),
      },
    )
    expect(message.toString('base64url')).toBe(
      'DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN',
    )
  })

  it('uses a fresh sender key and salt for every message, which the phone can still open', () => {
    const { subscription, open } = phone()
    const first = encryptPushPayload(Buffer.from('hello'), subscription.keys)
    const second = encryptPushPayload(Buffer.from('hello'), subscription.keys)
    expect(first.equals(second)).toBe(false)
    expect(open(first)).toBe('hello')
    expect(open(second)).toBe('hello')
  })
})

describe('VAPID', () => {
  it('signs a short-lived token for the push service origin, naming no person', () => {
    const keys = generateVapidKeys()
    const now = 1_800_000_000_000
    const header = vapidAuthorization('https://push.example.net/send/abc?x=1', keys, now)
    const match = /^vapid t=([^.]+)\.([^.]+)\.([^,]+), k=(.+)$/.exec(header)!
    expect(match[4]).toBe(keys.publicKey)
    expect(JSON.parse(b64(match[1]!).toString())).toEqual({ typ: 'JWT', alg: 'ES256' })
    const claims = JSON.parse(b64(match[2]!).toString()) as Record<string, unknown>
    expect(claims).toEqual({
      aud: 'https://push.example.net',
      exp: now / 1000 + 12 * 60 * 60,
      sub: 'https://github.com/j35dev/ari',
    })
    const point = b64(keys.publicKey)
    expect(point).toHaveLength(65)
    expect(b64(keys.privateKey)).toHaveLength(32)
    const publicKey = createPublicKey({
      format: 'jwk',
      key: {
        kty: 'EC',
        crv: 'P-256',
        x: point.subarray(1, 33).toString('base64url'),
        y: point.subarray(33).toString('base64url'),
      },
    })
    expect(
      verify(
        'sha256',
        Buffer.from(`${match[1]}.${match[2]}`),
        { key: publicKey, dsaEncoding: 'ieee-p1363' },
        b64(match[3]!),
      ),
    ).toBe(true)
  })
})

describe('push endpoints', () => {
  it('accepts HTTPS endpoints from supported browser push services', () => {
    expect(isPushEndpoint('https://fcm.googleapis.com/fcm/send/abc')).toBe(true)
    expect(isPushEndpoint('https://web.push.apple.com/QGx')).toBe(true)
    expect(isPushEndpoint('https://updates.push.services.mozilla.com/wpush/v2/abc')).toBe(true)
    for (const endpoint of [
      'http://fcm.googleapis.com/fcm/send/abc',
      'https://localhost/push',
      'https://127.0.0.1/push',
      'https://[::1]/push',
      'https://192.168.1.10/push',
      'https://printer.local/push',
      'https://nas/push',
      'https://push.example.net/send',
      'https://fcm.googleapis.com.example.net/send',
      'https://fcm.googleapis.com:8443/send',
      'https://user:pass@fcm.googleapis.com/send',
      'not a url',
    ])
      expect(isPushEndpoint(endpoint), endpoint).toBe(false)
  })
})

const NOW = 1_800_000_000_000

function session(id: string, fields: Partial<Session> = {}): Session {
  return {
    id,
    projectId: 'proj_1',
    title: `Fix the ${id} build`,
    driverKind: 'claude',
    modelId: null,
    permissionMode: 'ask',
    status: 'running',
    createdAt: 1,
    updatedAt: 1,
    ...fields,
  }
}

const base = (sessionId: string, at = NOW) => ({ seq: 1, at, sessionId })
const approval = (sessionId: string, approvalId = 'ap_1', at = NOW): JournalEvent => ({
  ...base(sessionId, at),
  type: 'approval.requested',
  approvalId,
  toolName: 'Bash',
  summaryJson: JSON.stringify({ command: 'rm -rf ./secret-dir' }),
  options: [],
})
const question = (sessionId: string, prompt: string): JournalEvent => ({
  ...base(sessionId),
  type: 'input.requested',
  inputId: 'in_1',
  prompt,
  choicesJson: null,
})
const started = (sessionId: string, at: number): JournalEvent => ({
  ...base(sessionId, at),
  type: 'turn.started',
  turnId: 't1',
})
const settled = (
  sessionId: string,
  stopReason: 'completed' | 'interrupted' | 'error',
  at = NOW,
): JournalEvent => ({
  ...base(sessionId, at),
  type: 'turn.settled',
  turnId: 't1',
  stopReason,
  errorMessage: stopReason === 'error' ? 'ENOENT: C:\\Users\\someone\\secret.txt' : null,
})

function harness(
  options: {
    sessions?: Session[]
    devices?: PushDevice[]
    aria?: boolean
    bots?: boolean
    /** The last assistant reply in each session, as its read model holds it. */
    replies?: Record<string, string>
    status?: number
    saved?: string
  } = {},
) {
  const sessions = new Map((options.sessions ?? [session('s1')]).map((row) => [row.id, row]))
  let devices: PushDevice[] = options.devices ?? [
    { deviceId: 'dev_phone', allProjects: true, projectIds: [] },
  ]
  let saved = options.saved
  const storage: PushStorage = {
    read: () => saved,
    write: (contents) => {
      saved = contents
    },
  }
  const phones = new Map<string, ReturnType<typeof phone>>()
  const sent: { url: string; init: RequestInit; device: string; payload: unknown }[] = []
  const fetchFake = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input)
    const entry = [...phones].find(([, value]) => value.subscription.endpoint === url)!
    sent.push({
      url,
      init: init!,
      device: entry[0],
      payload: JSON.parse(entry[1].open(init!.body as Uint8Array)),
    })
    return new Response(null, { status: options.status ?? 201 })
  })
  const push = new RemotePush({
    storage,
    store: {
      load: async (id: string) => ({
        session: sessions.get(id) ?? null,
        messages:
          options.replies?.[id] === undefined
            ? []
            : [
                {
                  id: 'm1',
                  role: 'assistant',
                  turnId: 't1',
                  parts: [{ type: 'text', text: options.replies[id] }],
                },
              ],
      }),
    } as never,
    devices: () => devices,
    ariaEnabled: () => options.aria ?? true,
    botsOpen: () => options.bots ?? false,
    fetch: fetchFake as unknown as typeof fetch,
    now: () => NOW,
  })
  function subscribe(
    deviceId: string,
    scope: { allProjects: boolean; projectIds: string[] } = { allProjects: true, projectIds: [] },
  ): boolean {
    const device = phone(`https://fcm.googleapis.com/fcm/send/${deviceId}`)
    phones.set(deviceId, device)
    return push.subscribe(deviceId, device.subscription, scope)
  }
  return {
    push,
    sent,
    fetchFake,
    subscribe,
    storage,
    saved: () => saved,
    setDevices: (next: PushDevice[]) => {
      devices = next
    },
  }
}

describe('what a phone is told', () => {
  it('announces a pending approval once, with headers a push service needs and no detail', async () => {
    const h = harness()
    h.subscribe('dev_phone')
    await h.push.observe('s1', approval('s1'))
    await h.push.observe('s1', approval('s1'))
    expect(h.sent).toHaveLength(1)
    const { init, payload, url } = h.sent[0]!
    expect(url).toBe('https://fcm.googleapis.com/fcm/send/dev_phone')
    expect(payload).toEqual({
      kind: 'needs-you',
      sessionId: 's1',
      title: 'Fix the s1 build',
      body: 'Wants to run a command',
    })
    expect(remotePushPayloadSchema.safeParse(payload).success).toBe(true)
    expect(JSON.stringify(payload)).not.toContain('secret')
    const headers = init.headers as Record<string, string>
    expect(init.method).toBe('POST')
    expect(headers['Content-Encoding']).toBe('aes128gcm')
    expect(headers['TTL']).toBe('3600')
    expect(headers['Urgency']).toBe('high')
    expect(headers['Authorization']).toMatch(new RegExp(`^vapid t=.+, k=${h.push.publicKey()}$`))
    // A second approval in the same session is a new thing to answer.
    await h.push.observe('s1', approval('s1', 'ap_2'))
    expect(h.sent).toHaveLength(2)
  })

  it('carries a question as one short line', async () => {
    const h = harness()
    h.subscribe('dev_phone')
    await h.push.observe('s1', question('s1', `Which  database\nshould I use? ${'x'.repeat(300)}`))
    const body = (h.sent[0]!.payload as { body: string }).body
    expect(body.startsWith('Which database should I use? xxx')).toBe(true)
    expect(body).toHaveLength(140)
    expect(body.endsWith('…')).toBe(true)
  })

  it('reports the end of real work, and stays quiet about a quick turn or a stop', async () => {
    const h = harness({ sessions: [session('s1'), session('s2'), session('s3')] })
    h.subscribe('dev_phone')
    await h.push.observe('s1', started('s1', NOW - 60_000))
    await h.push.observe('s1', settled('s1', 'completed'))
    await h.push.observe('s2', started('s2', NOW - 5_000))
    await h.push.observe('s2', settled('s2', 'completed'))
    await h.push.observe('s3', started('s3', NOW - 60_000))
    await h.push.observe('s3', settled('s3', 'interrupted'))
    expect(h.sent.map((entry) => entry.payload)).toEqual([
      { kind: 'finished', sessionId: 's1', title: 'Fix the s1 build', body: 'Finished' },
    ])
    expect((h.sent[0]!.init.headers as Record<string, string>)['Urgency']).toBe('normal')
  })

  it('reports a failure even when it came quickly, without the error text', async () => {
    const h = harness()
    h.subscribe('dev_phone')
    await h.push.observe('s1', started('s1', NOW - 2_000))
    await h.push.observe('s1', settled('s1', 'error'))
    expect(h.sent.map((entry) => entry.payload)).toEqual([
      { kind: 'failed', sessionId: 's1', title: 'Fix the s1 build', body: 'Stopped with an error' },
    ])
  })

  it('leaves a delegated child’s finish to its parent but still asks for its approvals', async () => {
    const h = harness({ sessions: [session('child', { parentSessionId: 's1' })] })
    h.subscribe('dev_phone')
    await h.push.observe('child', settled('child', 'completed'))
    await h.push.observe('child', settled('child', 'error'))
    expect(h.sent).toHaveLength(0)
    await h.push.observe('child', approval('child'))
    expect(h.sent).toHaveLength(1)
  })

  it('ignores old events republished by an import or a replay', async () => {
    const h = harness()
    h.subscribe('dev_phone')
    await h.push.observe('s1', settled('s1', 'completed', NOW - 10 * 60_000))
    await h.push.observe('s1', approval('s1', 'ap_old', NOW - 10 * 60_000))
    expect(h.sent).toHaveLength(0)
  })
})

describe('who is told', () => {
  it('keeps bot notifications on the desktop while phones cannot open bots', async () => {
    const h = harness({
      sessions: [session('bot-chat', { projectId: 'bot_helper01' })],
      devices: [{ deviceId: 'dev_all', allProjects: true, projectIds: [] }],
    })
    h.subscribe('dev_all')
    await h.push.observe('bot-chat', question('bot-chat', 'Which project?'))
    expect(h.sent).toHaveLength(0)
  })

  it('tells an all-project phone what a bot said, but not a quiet routine run', async () => {
    const devices = [
      { deviceId: 'dev_all', allProjects: true, projectIds: [] },
      { deviceId: 'dev_some', allProjects: false, projectIds: ['proj_1'] },
    ]
    const loud = harness({
      sessions: [session('bot-chat', { projectId: 'bot_helper01' })],
      devices,
      bots: true,
      replies: { 'bot-chat': 'Three drafts are ready.' },
    })
    loud.subscribe('dev_all')
    loud.subscribe('dev_some', { allProjects: false, projectIds: ['proj_1'] })
    await loud.push.observe('bot-chat', settled('bot-chat', 'completed'))
    expect(loud.sent.map((entry) => entry.device)).toEqual(['dev_all'])
    const quiet = harness({
      sessions: [session('bot-chat', { projectId: 'bot_helper01' })],
      devices,
      bots: true,
      replies: { 'bot-chat': '[quiet]' },
    })
    quiet.subscribe('dev_all')
    await quiet.push.observe('bot-chat', settled('bot-chat', 'completed'))
    expect(quiet.sent).toHaveLength(0)
  })

  it('tells only devices that can reach the session’s project', async () => {
    const h = harness({
      sessions: [session('s1', { projectId: 'proj_2' })],
      devices: [
        { deviceId: 'dev_all', allProjects: true, projectIds: [] },
        { deviceId: 'dev_two', allProjects: false, projectIds: ['proj_2'] },
        { deviceId: 'dev_one', allProjects: false, projectIds: ['proj_1'] },
        { deviceId: 'dev_quiet', allProjects: true, projectIds: [] },
      ],
    })
    h.subscribe('dev_all')
    h.subscribe('dev_two', { allProjects: false, projectIds: ['proj_2'] })
    h.subscribe('dev_one', { allProjects: false, projectIds: ['proj_1'] })
    await h.push.observe('s1', approval('s1'))
    expect(h.sent.map((entry) => entry.device).sort()).toEqual(['dev_all', 'dev_two'])
  })

  it('goes no further than what the device could reach when it subscribed', async () => {
    // A managed device: approved for everything here, but its lease named one project.
    const h = harness({ sessions: [session('s1', { projectId: 'proj_2' })] })
    h.subscribe('dev_phone', { allProjects: false, projectIds: ['proj_1'] })
    await h.push.observe('s1', approval('s1'))
    expect(h.sent).toHaveLength(0)
  })

  it('announces Aria by name, only to a device approved for every project, only while she is on', async () => {
    const aria = session('coordinator', { projectId: 'helm', title: 'Untitled chat 14' })
    const devices: PushDevice[] = [
      { deviceId: 'dev_all', allProjects: true, projectIds: [] },
      { deviceId: 'dev_some', allProjects: false, projectIds: ['helm', 'proj_1'] },
    ]
    const on = harness({ sessions: [aria], devices })
    on.subscribe('dev_all')
    on.subscribe('dev_some', { allProjects: false, projectIds: ['helm', 'proj_1'] })
    await on.push.observe('coordinator', question('coordinator', 'Which project?'))
    expect(on.sent.map((entry) => entry.device)).toEqual(['dev_all'])
    expect(on.sent[0]!.payload).toMatchObject({ title: 'Aria', body: 'Which project?' })

    const off = harness({ sessions: [aria], devices, aria: false })
    off.subscribe('dev_all')
    await off.push.observe('coordinator', question('coordinator', 'Which project?'))
    expect(off.sent).toHaveLength(0)
  })

  it('tells nobody while remote access is off, and never a device that was removed', async () => {
    const h = harness()
    h.subscribe('dev_phone')
    h.setDevices([])
    await h.push.observe('s1', approval('s1'))
    expect(h.sent).toHaveLength(0)
    h.push.retain([])
    expect(h.push.subscribed('dev_phone')).toBe(false)
    expect(JSON.parse(h.saved()!).subscriptions).toEqual([])
  })
})

describe('subscriptions', () => {
  it('keeps one key and each device’s subscription across a restart', () => {
    const h = harness()
    expect(h.subscribe('dev_phone')).toBe(true)
    const key = h.push.publicKey()
    const again = harness({ saved: h.saved()! })
    expect(again.push.publicKey()).toBe(key)
    expect(again.push.subscribed('dev_phone')).toBe(true)
    again.push.unsubscribe('dev_phone')
    expect(again.push.subscribed('dev_phone')).toBe(false)
  })

  it('refuses an address that is not a public push service', () => {
    const h = harness()
    const { subscription } = phone('https://192.168.1.20/push')
    expect(h.push.subscribe('dev_phone', subscription, { allProjects: true, projectIds: [] })).toBe(
      false,
    )
    expect(h.push.subscribed('dev_phone')).toBe(false)
  })

  it('drops a subscription the push service says is gone', async () => {
    for (const status of [404, 410]) {
      const h = harness({ status })
      h.subscribe('dev_phone')
      await h.push.observe('s1', approval('s1'))
      expect(h.fetchFake).toHaveBeenCalledTimes(1)
      expect(h.push.subscribed('dev_phone')).toBe(false)
    }
  })

  it('keeps the subscription, and the engine path, through any other failure', async () => {
    const refused = harness({ status: 500 })
    refused.subscribe('dev_phone')
    await expect(refused.push.observe('s1', approval('s1'))).resolves.toBeUndefined()
    expect(refused.push.subscribed('dev_phone')).toBe(true)

    const down = harness()
    down.subscribe('dev_phone')
    down.fetchFake.mockRejectedValueOnce(new Error('network down'))
    await expect(down.push.observe('s1', approval('s1'))).resolves.toBeUndefined()
    expect(down.push.subscribed('dev_phone')).toBe(true)

    const broken = new RemotePush({
      storage: {
        read: () => {
          throw new Error('disk gone')
        },
        write: () => {
          throw new Error('disk gone')
        },
      },
      store: {
        load: async () => {
          throw new Error('journal gone')
        },
      } as never,
      devices: () => {
        throw new Error('no devices')
      },
      ariaEnabled: () => true,
      now: () => NOW,
    })
    await expect(broken.observe('s1', approval('s1'))).resolves.toBeUndefined()
  })

  it('starts over from an unreadable record rather than sending with half of one', () => {
    const h = harness({ saved: '{"vapid":{"publicKey":"nope"}' })
    expect(h.push.subscribed('dev_phone')).toBe(false)
    expect(h.push.publicKey()).toMatch(/^[A-Za-z0-9_-]{87}$/)
  })
})
