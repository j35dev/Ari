import { afterEach, describe, expect, it, vi } from 'vitest'
import { GatewayClient } from './gateway-client'
import { RemoteSession } from './session'
import type { DeviceCredential, LeaseAdapter } from './credential'

afterEach(() => vi.useRealTimers())
function deferred<T>(): { promise: Promise<T>; resolve: (value: T) => void } {
  let resolve!: (value: T) => void
  return {
    promise: new Promise<T>((done) => {
      resolve = done
    }),
    resolve: (value) => resolve(value),
  }
}
function keyring(paired = true): DeviceCredential {
  return {
    deviceId: paired ? 'device_fixture' : null,
    load: async () => undefined,
    publicKey: async () => ({ kty: 'EC', crv: 'P-256', x: 'fixture_x', y: 'fixture_y' }),
    sign: async () => 'fixture_signature',
    remember: vi.fn(async () => undefined),
  }
}
function success(result: unknown): Response {
  return Response.json({ ok: true, result })
}
function requestUrl(input: Parameters<typeof fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}
function requestBody(init?: RequestInit): string {
  if (typeof init?.body !== 'string') throw new Error('Expected a JSON request body.')
  return init.body
}
const info = {
  protocolVersion: 1,
  capabilities: ['session.list', 'session.prompt', 'events.subscribe'],
}
const authorized = {
  deviceId: 'device_fixture',
  token: 'fixture_token',
  projectIds: ['project'],
  allowTerminal: true,
}

describe('RemoteSession protocol and device grants', () => {
  it('refuses an incompatible pairing before resolving a code, generating a key or requesting approval', async () => {
    const request = vi.fn<typeof fetch>(async () => success({ ...info, protocolVersion: 99 }))
    const credential = keyring(false)
    const publicKey = vi.spyOn(credential, 'publicKey')
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: credential,
    })
    await expect(session.resolvePairingCode('AAAA-BBBB')).rejects.toMatchObject({
      code: 'unsupported_version',
    })
    await expect(session.pair('inv_fixture', 'Desktop')).rejects.toMatchObject({
      code: 'unsupported_version',
    })
    expect(publicKey).not.toHaveBeenCalled()
    expect(request.mock.calls.every(([url]) => requestUrl(url).endsWith('/info'))).toBe(true)
  })

  it('rechecks the protocol after host approval before redeeming a pairing', async () => {
    let approved = false
    const request = vi.fn<typeof fetch>(async (input) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success({ ...info, protocolVersion: approved ? 99 : 1 })
      if (path.endsWith('/pair/request'))
        return success({ nonce: 'nonce', confirmationCode: 'AAAA-BBBB' })
      approved = true
      return success({ status: 'approved' })
    })
    const credential = keyring(false)
    const remember = vi.spyOn(credential, 'remember')
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: credential,
    })
    await expect(session.pair('inv_fixture', 'Desktop')).rejects.toMatchObject({
      code: 'unsupported_version',
    })
    expect(request.mock.calls.some(([url]) => requestUrl(url).endsWith('/pair/redeem'))).toBe(false)
    expect(remember).not.toHaveBeenCalled()
    expect(session.usable).toBe(false)
  })

  it.each([
    [{ looseChats: true }, { projectIds: [], allProjects: true }, true],
    [{ looseChats: true }, {}, false],
    [{}, { projectIds: [], allProjects: true }, false],
  ])(
    'offers a chat without a project for %j to a device with %j: %s',
    async (extra, grant, can) => {
      const request = vi.fn<typeof fetch>(async (input) => {
        const path = requestUrl(input)
        if (path.endsWith('/info')) return success({ ...info, ...extra })
        if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
        return success({ ...authorized, ...grant })
      })
      const session = new RemoteSession({
        client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
        keyring: keyring(),
      })
      expect(session.looseChats).toBe(false)
      await session.connect()
      expect(session.looseChats).toBe(can)
    },
  )

  it.each(['query', 'send'] as const)(
    'negotiates a restarted host before %s reauthorization',
    async (operation) => {
      let restarted = false
      let mutations = 0
      const request = vi.fn<typeof fetch>(async (input) => {
        const path = requestUrl(input)
        if (path.endsWith('/info')) return success({ ...info, protocolVersion: restarted ? 99 : 1 })
        if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
        if (path.endsWith('/device/authorize')) return success(authorized)
        mutations++
        restarted = true
        return Response.json(
          { ok: false, error: { code: 'authentication_expired', message: 'host restarted' } },
          { status: 401 },
        )
      })
      const client = new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request })
      const session = new RemoteSession({ client, keyring: keyring() })
      await session.connect()
      await expect(
        operation === 'query'
          ? session.query('session.list')
          : session.send({ op: 'session.prompt', sessionId: 'same', text: 'one' }, 'receipt_same'),
      ).rejects.toMatchObject({ code: 'unsupported_version' })
      expect(mutations).toBe(1)
      expect(
        request.mock.calls.filter(([url]) => requestUrl(url).endsWith('/device/challenge')),
      ).toHaveLength(1)
      expect(session.state).toBe('version-mismatch')
      expect(session.usable).toBe(false)
      expect(session.allowTerminal).toBe(false)
      expect(session.projectIds).toEqual([])
      await expect(client.query('session.list')).rejects.toMatchObject({ code: 'unauthenticated' })
    },
  )

  it('takes terminal access only from the current authenticated grant', async () => {
    let grant: boolean | undefined = true
    const request: typeof fetch = async (input) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success({ ...info, capabilities: ['terminal.create'] })
      if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
      return success({ ...authorized, allowTerminal: grant })
    }
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: keyring(),
    })
    await session.connect()
    expect(session.supports('terminal.create')).toBe(true)
    grant = undefined
    await session.connect()
    expect(session.allowTerminal).toBe(false)
    expect(session.supports('terminal.create')).toBe(false)
  })
})

describe('RemoteSession disposal boundary', () => {
  it('discards a late connect authorization even after a fresh connection succeeds', async () => {
    const late = deferred<Response>()
    let authorizations = 0
    const request = vi.fn<typeof fetch>(async (input) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success(info)
      if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
      if (path.endsWith('/device/authorize'))
        return ++authorizations === 1
          ? late.promise
          : success({ ...authorized, token: 'fresh_token', allowTerminal: false })
      return success([])
    })
    const client = new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request })
    const session = new RemoteSession({ client, keyring: keyring() })
    const connecting = session.connect()
    const cancelled = expect(connecting).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(authorizations).toBe(1))
    session.disconnect()
    expect(await session.connect()).toBe('connected')
    late.resolve(success(authorized))
    await cancelled
    expect(session.state).toBe('connected')
    expect(session.allowTerminal).toBe(false)
    await client.query('session.list')
    expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).get('authorization')).toBe(
      'Bearer fresh_token',
    )
  })

  it.each(['query', 'send'] as const)(
    'cannot reinstall a token from delayed %s reauthorization after disconnect',
    async (operation) => {
      const late = deferred<Response>()
      let authorizations = 0
      let operations = 0
      const request = vi.fn<typeof fetch>(async (input) => {
        const path = requestUrl(input)
        if (path.endsWith('/info')) return success(info)
        if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
        if (path.endsWith('/device/authorize'))
          return ++authorizations === 1 ? success(authorized) : late.promise
        operations++
        return Response.json(
          { ok: false, error: { code: 'authentication_expired', message: 'expired' } },
          { status: 401 },
        )
      })
      const client = new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request })
      const session = new RemoteSession({ client, keyring: keyring() })
      await session.connect()
      const pending =
        operation === 'query'
          ? session.query('session.list')
          : session.send({ op: 'session.prompt', sessionId: 'same', text: 'one' }, 'receipt_same')
      const cancelled = expect(pending).rejects.toMatchObject({ name: 'AbortError' })
      await vi.waitFor(() => expect(authorizations).toBe(2))
      session.disconnect()
      late.resolve(success(authorized))
      await cancelled
      expect(session.state).toBe('unpaired')
      expect(session.usable).toBe(false)
      expect(session.allowTerminal).toBe(false)
      expect(operations).toBe(1)
      await expect(client.query('session.list')).rejects.toMatchObject({ code: 'unauthenticated' })
    },
  )

  it('cannot install a late lease or publish state after disconnect', async () => {
    const late = deferred<string>()
    let leases = 0
    const lease: LeaseAdapter = {
      token: async () => (++leases === 1 ? 'initial_lease' : late.promise),
    }
    const request = vi.fn<typeof fetch>(async (input) => {
      if (requestUrl(input).endsWith('/info')) return success(info)
      if (requestUrl(input).endsWith('/device/challenge'))
        return success({ nonce: 'fixture_nonce' })
      if (requestUrl(input).endsWith('/device/authorize')) return success(authorized)
      return success([])
    })
    const client = new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request })
    const states: string[] = []
    const session = new RemoteSession({
      client,
      keyring: keyring(),
      lease,
      onState: (state) => states.push(state),
    })
    await session.connect()
    const query = session.query('session.list')
    const cancelled = expect(query).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(leases).toBe(2))
    session.disconnect()
    const stateCount = states.length
    late.resolve('late_lease')
    await cancelled
    expect(states).toHaveLength(stateCount)
    expect(session.state).toBe('unpaired')
    await expect(client.query('session.list')).rejects.toMatchObject({ code: 'unauthenticated' })
    client.token = 'inspection_token'
    await client.query('session.list')
    expect(new Headers(request.mock.calls.at(-1)?.[1]?.headers).has('x-ari-connect-lease')).toBe(
      false,
    )
  })

  it('closes owned streams and cancels delayed stream lease renewal', async () => {
    const late = deferred<string>()
    let leases = 0
    const lease: LeaseAdapter = {
      token: async () => (++leases === 1 ? 'initial_lease' : late.promise),
    }
    const request: typeof fetch = async (input) => {
      if (requestUrl(input).endsWith('/info')) return success(info)
      if (requestUrl(input).endsWith('/device/challenge'))
        return success({ nonce: 'fixture_nonce' })
      return success(authorized)
    }
    const socket = Object.assign(new EventTarget(), { send: vi.fn(), close: vi.fn() })
    const open = vi.fn(() => socket as unknown as WebSocket)
    const session = new RemoteSession({
      client: new GatewayClient({
        origin: 'https://a.tailnet.ts.net',
        fetch: request,
        webSocket: open,
      }),
      keyring: keyring(),
      lease,
    })
    await session.connect()
    vi.useFakeTimers()
    const onFrame = vi.fn()
    const onClose = vi.fn()
    session.subscribe('same', { onFrame, onClose })
    await vi.advanceTimersByTimeAsync(45_000)
    expect(leases).toBe(2)
    session.disconnect()
    late.resolve('late_lease')
    await vi.advanceTimersByTimeAsync(0)
    socket.dispatchEvent(
      Object.assign(new Event('message'), {
        data: JSON.stringify({ type: 'events.frame', sessionId: 'same', events: [] }),
      }),
    )
    socket.dispatchEvent(Object.assign(new Event('close'), { code: 1008, reason: 'late refusal' }))
    expect(open).toHaveBeenCalledTimes(1)
    expect(socket.close).toHaveBeenCalledTimes(1)
    expect(onFrame).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(session.state).toBe('unpaired')
  })

  it('does not remember or install a late pairing redemption after removal', async () => {
    const late = deferred<Response>()
    let redeeming = false
    const request: typeof fetch = async (input) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success(info)
      if (path.endsWith('/pair/request'))
        return success({ nonce: 'nonce', confirmationCode: 'AAAA-BBBB' })
      if (path.endsWith('/pair/status')) return success({ status: 'approved' })
      if (path.endsWith('/pair/redeem')) {
        redeeming = true
        return late.promise
      }
      return success(authorized)
    }
    const credential = keyring(false)
    const remember = vi.spyOn(credential, 'remember')
    const client = new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request })
    const session = new RemoteSession({ client, keyring: credential })
    const pairing = session.pair('inv_fixture', 'Desktop')
    const cancelled = expect(pairing).rejects.toMatchObject({ name: 'AbortError' })
    await vi.waitFor(() => expect(redeeming).toBe(true))
    session.disconnect()
    late.resolve(success(authorized))
    await cancelled
    expect(remember).not.toHaveBeenCalled()
    expect(session.state).toBe('unpaired')
    expect(session.allowTerminal).toBe(false)
    await expect(client.query('session.list')).rejects.toMatchObject({ code: 'unauthenticated' })
  })
})

describe('RemoteSession and a token that runs out', () => {
  const refusal = (code: string, status: number) =>
    Response.json({ ok: false, error: { code, message: 'refused' } }, { status })
  /** Connected to a host whose answers to reads and commands the test gives. */
  async function connected(answers: (() => Response)[], signIn = () => success(authorized)) {
    let signIns = 0
    const asked: string[] = []
    const states: string[] = []
    const request: typeof fetch = async (input, init) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success(info)
      if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
      if (path.endsWith('/device/authorize'))
        return ++signIns === 1 ? success(authorized) : signIn()
      asked.push(requestBody(init))
      return answers.shift()!()
    }
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: keyring(),
      onState: (state) => states.push(state),
    })
    await session.connect()
    states.length = 0
    return { session, asked, states, signIns: () => signIns }
  }
  const command = { op: 'agent.send', clientCommandId: 'same', idempotencyKey: 'same' }

  it('reads again when a host of Ari 0.6.0 calls that revoked', async () => {
    const h = await connected([() => refusal('access_revoked', 403), () => success(['chat'])])
    expect(await h.session.query('session.list')).toEqual(['chat'])
    expect(h.signIns()).toBe(2)
    expect(h.states).toEqual([])
  })

  it('believes it when signing in is refused', async () => {
    const h = await connected([() => refusal('access_revoked', 403)], () =>
      refusal('access_revoked', 403),
    )
    await expect(h.session.query('session.list')).rejects.toMatchObject({ code: 'access_revoked' })
    expect(h.asked).toHaveLength(1)
    expect(h.states).toEqual(['revoked'])
  })

  it('believes it when the repeated read is refused too', async () => {
    const h = await connected([
      () => refusal('access_revoked', 403),
      () => refusal('access_revoked', 403),
    ])
    await expect(h.session.query('session.list')).rejects.toMatchObject({ code: 'access_revoked' })
    expect(h.asked).toHaveLength(2)
    expect(h.signIns()).toBe(2)
  })

  it('sends a command again only when it was refused before it was carried out', async () => {
    const h = await connected([() => refusal('unauthenticated', 401), () => success('done')])
    expect(await h.session.command(command)).toBe('done')
    expect(h.asked).toEqual([JSON.stringify(command), JSON.stringify(command)])
  })

  it.each([
    ['access_revoked', () => refusal('access_revoked', 403)],
    ['conflict', () => refusal('conflict', 409)],
    [
      'unreachable',
      () => {
        throw new TypeError('answer lost after execution')
      },
    ],
  ])('leaves a command that ended with %s to its receipt', async (code, answer) => {
    const h = await connected([answer])
    await expect(h.session.command(command)).rejects.toMatchObject({ code })
    expect(h.asked).toHaveLength(1)
    expect(h.signIns()).toBe(1)
  })

  it.each([
    [10_000, 1, 35_000],
    [40_000, 2, 45_000],
    [70_000, 2, 45_000],
  ])(
    'opens a stream %i ms after signing in with a token that lasts',
    async (age, signIns, lasts) => {
      vi.useFakeTimers()
      let tokens = 0
      const opened: string[] = []
      const session = new RemoteSession({
        client: new GatewayClient({
          origin: 'https://a.tailnet.ts.net',
          fetch: async () => success(info),
          webSocket: (_url, protocols) => {
            opened.push(protocols.at(-1)!)
            return Object.assign(new EventTarget(), {
              send: vi.fn(),
              close: vi.fn(),
            }) as unknown as WebSocket
          },
        }),
        keyring: keyring(),
        authorize: async () => ({ ...authorized, token: `token_${++tokens}` }),
      })
      await session.connect()
      await vi.advanceTimersByTimeAsync(age)
      const close = session.subscribe('same', { onFrame: vi.fn(), onClose: vi.fn() })
      await vi.advanceTimersByTimeAsync(0)
      expect(opened).toEqual([`bearer.token_${signIns}`])
      await vi.advanceTimersByTimeAsync(lasts - 1)
      expect(opened).toHaveLength(1)
      await vi.advanceTimersByTimeAsync(1)
      expect(opened).toHaveLength(2)
      close()
    },
  )
})

describe('RemoteSession uncertain mutation receipts', () => {
  it.each(['not_found', 'access_revoked', 'authentication_expired'] as const)(
    'never resends a mutation when receipt lookup returns %s',
    async (code) => {
      let mutations = 0
      const keys: string[] = []
      const request: typeof fetch = async (input, init) => {
        const path = requestUrl(input)
        if (path.endsWith('/info')) return success(info)
        if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
        if (path.endsWith('/device/authorize')) return success(authorized)
        const body = JSON.parse(requestBody(init)) as { idempotencyKey: string }
        keys.push(body.idempotencyKey)
        if (path.endsWith('/command')) {
          mutations++
          throw new TypeError('answer lost after execution')
        }
        return Response.json(
          { ok: false, error: { code, message: 'receipt history unavailable' } },
          { status: code === 'not_found' ? 404 : 409 },
        )
      }
      const session = new RemoteSession({
        client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
        keyring: keyring(),
      })
      await session.connect()
      const sending = session.send(
        { op: 'session.prompt', sessionId: 'same', text: 'one' },
        'original_receipt',
      )
      await expect(sending).rejects.toMatchObject({
        code: 'unreachable',
        idempotencyKey: 'original_receipt',
        retryable: false,
      })
      await expect(sending).rejects.toThrow(/may have executed/)
      expect(mutations).toBe(1)
      expect(keys).toEqual(['original_receipt', 'original_receipt'])
    },
  )
  it.each([null, {}, { ok: true }, { ok: false, error: { code: 'not_found' } }])(
    'keeps a malformed or nonauthoritative receipt uncertain: %j',
    async (receipt) => {
      let mutations = 0
      const request: typeof fetch = async (input) => {
        const path = requestUrl(input)
        if (path.endsWith('/info')) return success(info)
        if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
        if (path.endsWith('/device/authorize')) return success(authorized)
        if (path.endsWith('/command')) {
          mutations++
          throw new TypeError('answer lost after execution')
        }
        return success(receipt)
      }
      const session = new RemoteSession({
        client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
        keyring: keyring(),
      })
      await session.connect()
      await expect(
        session.send({ op: 'session.prompt', sessionId: 'same', text: 'one' }, 'original_receipt'),
      ).rejects.toMatchObject({
        code: 'unreachable',
        idempotencyKey: 'original_receipt',
        retryable: false,
      })
      expect(mutations).toBe(1)
    },
  )
  it('preserves authentication renewal only after an explicit refusal before dispatch', async () => {
    let mutations = 0
    let authorizations = 0
    const keys: string[] = []
    const request: typeof fetch = async (input, init) => {
      const path = requestUrl(input)
      if (path.endsWith('/info')) return success(info)
      if (path.endsWith('/device/challenge')) return success({ nonce: 'fixture_nonce' })
      if (path.endsWith('/device/authorize')) {
        authorizations++
        return success(authorized)
      }
      keys.push((JSON.parse(requestBody(init)) as { idempotencyKey: string }).idempotencyKey)
      return ++mutations === 1
        ? Response.json(
            {
              ok: false,
              error: { code: 'authentication_expired', message: 'refused before dispatch' },
            },
            { status: 401 },
          )
        : success({ accepted: true })
    }
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: keyring(),
    })
    await session.connect()
    await expect(
      session.send({ op: 'session.prompt', sessionId: 'same', text: 'one' }, 'original_receipt'),
    ).resolves.toEqual({ accepted: true })
    expect(keys).toEqual(['original_receipt', 'original_receipt'])
    expect(authorizations).toBe(2)
  })
})

describe('RemoteSession on a phone link', () => {
  function counting(): { request: typeof fetch; paths: string[] } {
    const paths: string[] = []
    const request: typeof fetch = async (input) => {
      const path = new URL(requestUrl(input)).pathname
      paths.push(path)
      if (path === '/info') return success(info)
      if (path === '/device/challenge') return success({ nonce: 'fixture_nonce' })
      return success(authorized)
    }
    return { request, paths }
  }

  it('resumes after a drop with one round trip, and authorizes in full if it drops again at once', async () => {
    const { request, paths } = counting()
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: keyring(),
    })
    await session.connect()
    expect(paths).toEqual(['/info', '/device/challenge', '/device/authorize'])
    paths.length = 0
    await expect(session.connect(undefined, { resume: true })).resolves.toBe('connected')
    expect(paths).toEqual(['/info'])
    expect(session.usable).toBe(true)
    // A stream refused right after a resume must not loop on the same token.
    paths.length = 0
    await session.connect(undefined, { resume: true })
    expect(paths).toEqual(['/info', '/device/challenge', '/device/authorize'])
  })

  it('never resumes without a token it obtained itself', async () => {
    const { request, paths } = counting()
    const session = new RemoteSession({
      client: new GatewayClient({ origin: 'https://a.tailnet.ts.net', fetch: request }),
      keyring: keyring(),
    })
    await session.connect(undefined, { resume: true })
    expect(paths).toEqual(['/info', '/device/challenge', '/device/authorize'])
  })

  it('gives up on a request the network swallowed instead of waiting for the OS', async () => {
    vi.useFakeTimers()
    const hang: typeof fetch = (_input, init) =>
      new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () =>
          reject(new DOMException('aborted', 'TimeoutError')),
        )
      })
    const client = new GatewayClient({
      origin: 'https://a.tailnet.ts.net',
      fetch: hang,
      requestTimeoutMs: 5000,
    })
    const pending = client.info()
    const settled = expect(pending).rejects.toMatchObject({
      code: 'unreachable',
      message: 'Your computer did not answer in time.',
    })
    await vi.advanceTimersByTimeAsync(5001)
    await settled
  })

  it('names an unreachable computer in words a person can use', async () => {
    const client = new GatewayClient({
      origin: 'https://a.tailnet.ts.net',
      fetch: async () => {
        throw new TypeError('Failed to fetch')
      },
    })
    await expect(client.info()).rejects.toMatchObject({
      code: 'unreachable',
      message: 'Could not reach your computer.',
    })
  })

  it('pings an open stream and closes one that stopped answering', async () => {
    vi.useFakeTimers()
    const socket = Object.assign(new EventTarget(), { send: vi.fn(), close: vi.fn() })
    const client = new GatewayClient({
      origin: 'https://a.tailnet.ts.net',
      webSocket: () => socket as unknown as WebSocket,
      heartbeatMs: 1000,
    })
    client.token = 'fixture_token'
    const onFrame = vi.fn()
    const onClose = vi.fn()
    client.subscribe('same', { onFrame, onClose })
    socket.dispatchEvent(new Event('open'))
    await vi.advanceTimersByTimeAsync(1000)
    expect(socket.send).toHaveBeenLastCalledWith(JSON.stringify({ type: 'events.ping' }))
    // An answer keeps it alive, and is not a frame the screen sees.
    socket.dispatchEvent(
      Object.assign(new Event('message'), { data: JSON.stringify({ type: 'events.pong' }) }),
    )
    await vi.advanceTimersByTimeAsync(1500)
    expect(onClose).not.toHaveBeenCalled()
    expect(onFrame).not.toHaveBeenCalled()
    // Silence across two beats: the socket is dead even if the OS says open.
    await vi.advanceTimersByTimeAsync(2000)
    expect(onClose).toHaveBeenCalledWith({
      code: 4000,
      reason: 'The event stream stopped answering.',
    })
    expect(socket.close).toHaveBeenCalledTimes(1)
    const sent = socket.send.mock.calls.length
    await vi.advanceTimersByTimeAsync(5000)
    expect(socket.send.mock.calls.length).toBe(sent)
  })
})
