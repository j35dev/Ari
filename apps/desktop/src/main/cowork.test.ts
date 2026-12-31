import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { COWORK_PROTOCOL, type CoworkSnapshot, type CoworkUpdate } from '@ari/contracts/cowork'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { CoworkService, type CoworkSocket } from './cowork'

const SERVER = 'https://team.example.com'
const TOKEN = 't'.repeat(43)
const CODE = 'c'.repeat(43)

class FakeSocket extends EventEmitter implements CoworkSocket {
  readyState = 0
  readonly sent: Record<string, unknown>[] = []
  closedWith: number | null = null

  constructor(readonly url: string) {
    super()
  }

  send(data: string): void {
    this.sent.push(JSON.parse(data) as Record<string, unknown>)
  }

  close(code = 1000): void {
    this.closedWith = code
    this.drop(code)
  }

  terminate(): void {
    this.drop(1006)
  }

  open(): void {
    this.readyState = 1
    this.emit('open')
  }

  drop(code: number): void {
    this.readyState = 3
    this.emit('close', code)
  }

  receive(frame: unknown): void {
    this.emit('message', Buffer.from(JSON.stringify(frame)))
  }

  /** Waits for the next request this socket sends; operations go out a tick after the call. */
  async request(): Promise<Record<string, unknown>> {
    const before = this.sent.filter((frame) => frame.type === 'request').length
    for (let tick = 0; tick < 50; tick++) {
      const requests = this.sent.filter((frame) => frame.type === 'request')
      if (requests.length > before) return requests[requests.length - 1] as Record<string, unknown>
      await Promise.resolve()
    }
    throw new Error('no request sent')
  }

  reply(request: Record<string, unknown>, result: unknown): void {
    this.receive({ type: 'reply', id: request.id, ok: true, result })
  }
}

function snapshot(): CoworkSnapshot {
  return {
    protocol: COWORK_PROTOCOL,
    team: { id: 'team-1', name: 'Northwind', createdAt: 1 },
    me: 'member-jay',
    members: [{ id: 'member-jay', name: 'Jay', role: 'member', color: 2, joinedAt: 1 }],
    projects: [],
    threads: [],
    tasks: [],
    runs: [],
    recap: null,
    presence: [{ memberId: 'member-jay', threadId: null, typing: false }],
  }
}

const sealer: SecretBox = {
  encrypt: (value) => `sealed:${value}`,
  decrypt: (value) => (value.startsWith('sealed:') ? value.slice(7) : null),
}

function json(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

const fakeFetch = vi.fn((input: string | URL | Request): Promise<Response> => {
  const url = String(input instanceof Request ? input.url : input)
  if (url.endsWith('/v1/health')) {
    return Promise.resolve(
      json({ service: 'ari-cowork', protocol: COWORK_PROTOCOL, signup: 'open', signIn: null }),
    )
  }
  if (url.endsWith(`/v1/invites/${CODE}`)) {
    return Promise.resolve(
      json({ teamName: 'Northwind', invitedBy: 'Maya', members: 2, expiresAt: 9e12 }),
    )
  }
  if (url.endsWith(`/v1/invites/${CODE}/join`)) {
    return Promise.resolve(
      json({ teamId: 'team-1', teamName: 'Northwind', memberId: 'member-jay', token: TOKEN }),
    )
  }
  return Promise.resolve(json({ error: 'That invite has expired.' }, 410))
})

describe('CoworkService', () => {
  let dir: string
  let sockets: FakeSocket[]
  let updates: CoworkUpdate[]

  const service = (): CoworkService =>
    new CoworkService({
      path: join(dir, 'cowork', 'teams.json'),
      secrets: () => sealer,
      onUpdate: (update) => updates.push(update),
      fetch: fakeFetch as unknown as typeof fetch,
      socket: (url) => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket
      },
    })

  /** Joins Northwind and brings the socket online. */
  async function joined(): Promise<{ cowork: CoworkService; socket: FakeSocket }> {
    const cowork = service()
    await cowork.join(`${SERVER}/join/${CODE}`, 'Jay')
    const socket = sockets.at(-1)
    if (!socket) throw new Error('no socket opened')
    socket.open()
    socket.receive({ type: 'snapshot', snapshot: snapshot() })
    return { cowork, socket }
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ari-cowork-'))
    sockets = []
    updates = []
    fakeFetch.mockClear()
  })

  afterEach(async () => {
    vi.useRealTimers()
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('reads an invite before joining', async () => {
    await expect(service().preview(`${SERVER}/join/${CODE}`)).resolves.toMatchObject({
      teamName: 'Northwind',
      invitedBy: 'Maya',
    })
    await expect(service().preview('https://team.example.com/nope')).rejects.toThrow(
      'not an Ari team invite link',
    )
  })

  it('joins a team, says hello with its pass and keeps the pass sealed on disk', async () => {
    const { cowork, socket } = await joined()
    expect(socket.url).toBe('wss://team.example.com/v1/ws')
    expect(socket.sent[0]).toEqual({
      type: 'hello',
      protocol: COWORK_PROTOCOL,
      teamId: 'team-1',
      memberId: 'member-jay',
      token: TOKEN,
    })
    expect(cowork.list()).toEqual([
      expect.objectContaining({ teamId: 'team-1', teamName: 'Northwind', status: 'online' }),
    ])
    await expect(cowork.snapshot('team-1')).resolves.toMatchObject({ me: 'member-jay' })

    const saved = await readFile(join(dir, 'cowork', 'teams.json'), 'utf8')
    expect(saved).not.toContain(`"${TOKEN}"`)
    expect(saved).toContain(`sealed:${TOKEN}`)

    // A fresh start unseals the pass and connects again.
    const again = service()
    await again.start()
    const reopened = sockets.at(-1)
    reopened?.open()
    expect(reopened?.sent[0]).toMatchObject({ type: 'hello', token: TOKEN })
    cowork.dispose()
    again.dispose()
  })

  it('sends operations and keeps the snapshot current from events', async () => {
    const { cowork, socket } = await joined()
    const asked = socket.request()
    const sent = cowork.op('team-1', { op: 'project.create', name: 'web' })
    const request = await asked
    socket.reply(request, { id: 'project-1' })
    await expect(sent).resolves.toEqual({ id: 'project-1' })
    expect(request.body).toEqual({ op: 'project.create', name: 'web' })

    socket.receive({
      type: 'event',
      event: {
        kind: 'project',
        project: {
          id: 'project-1',
          name: 'web',
          key: 'WEB',
          repo: null,
          createdBy: 'member-jay',
          createdAt: 2,
        },
      },
    })
    const current = await cowork.snapshot('team-1')
    expect(current?.projects.map((project) => project.key)).toEqual(['WEB'])
    expect(updates.some((update) => update.kind === 'event')).toBe(true)

    socket.receive({
      type: 'reply',
      id: 'stray',
      ok: false,
      error: 'ignored',
    })
    const asking = socket.request()
    const failing = cowork.op('team-1', { op: 'team.rename', name: 'South' })
    const failed = await asking
    socket.receive({ type: 'reply', id: failed.id, ok: false, error: 'Only owners can.' })
    await expect(failing).rejects.toThrow('Only owners can.')
    cowork.dispose()
  })

  it('reconnects after a dropped connection but not after its pass is refused', async () => {
    vi.useFakeTimers()
    const { cowork, socket } = await joined()
    const asked = socket.request()
    const pending = cowork.op('team-1', { op: 'project.create', name: 'web' })
    await asked
    socket.drop(1006)
    await expect(pending).rejects.toThrow('connection dropped')
    expect(cowork.list()[0]?.status).toBe('offline')

    await vi.advanceTimersByTimeAsync(1_000)
    const second = sockets.at(-1)
    expect(second).not.toBe(socket)
    second?.open()
    second?.drop(4401)
    expect(cowork.list()[0]).toMatchObject({ status: 'unauthorized' })

    const count = sockets.length
    await vi.advanceTimersByTimeAsync(60_000)
    expect(sockets).toHaveLength(count)
    cowork.dispose()
  })

  it('keeps an unreachable server offline while retrying and times out stuck dials', async () => {
    vi.useFakeTimers()
    const { cowork, socket } = await joined()
    socket.drop(1006)
    updates.length = 0

    await vi.advanceTimersByTimeAsync(1_000)
    const retry = sockets.at(-1)
    expect(retry).not.toBe(socket)
    expect(cowork.list()[0]).toMatchObject({ status: 'offline', error: null })

    // The socket opens but never sends the first snapshot.
    retry?.open()
    expect(retry?.sent[0]).toMatchObject({ type: 'hello' })
    await vi.advanceTimersByTimeAsync(10_000)
    expect(retry?.readyState).toBe(3)
    expect(cowork.list()[0]).toMatchObject({
      status: 'offline',
      error: 'The team server could not be reached.',
    })
    // Retrying never flipped the connection back to "connecting".
    expect(
      updates.some(
        (update) => update.kind === 'connections' && update.connections[0]?.status === 'connecting',
      ),
    ).toBe(false)
    cowork.dispose()
  })

  it('reads the cached snapshot without bypassing the retry backoff', async () => {
    vi.useFakeTimers()
    const { cowork, socket } = await joined()
    socket.drop(1006)
    const opened = sockets.length
    await expect(cowork.snapshot('team-1')).resolves.toMatchObject({ me: 'member-jay' })
    expect(sockets).toHaveLength(opened)
    await vi.advanceTimersByTimeAsync(1_000)
    expect(sockets).toHaveLength(opened + 1)
    cowork.dispose()
  })

  it('leaves a team: the server forgets the member and so does this Ari', async () => {
    const { cowork, socket } = await joined()
    const asked = socket.request()
    const leaving = cowork.leave('team-1')
    const request = await asked
    socket.reply(request, { ok: true })
    expect(request.body).toEqual({
      op: 'member.remove',
      memberId: 'member-jay',
    })
    await leaving
    expect(socket.closedWith).toBe(1000)
    expect(cowork.list()).toEqual([])
    const saved = JSON.parse(await readFile(join(dir, 'cowork', 'teams.json'), 'utf8')) as {
      connections: unknown[]
    }
    expect(saved.connections).toEqual([])
  })

  it('refuses to leave when this member is the last owner', async () => {
    const { cowork, socket } = await joined()
    const asked = socket.request()
    const leaving = cowork.leave('team-1')
    const request = await asked
    socket.receive({
      type: 'reply',
      id: request.id,
      ok: false,
      error: 'The last owner cannot leave the team.',
    })
    await expect(leaving).rejects.toThrow('last owner')
    expect(cowork.list()).toHaveLength(1)
    cowork.dispose()
  })
})

describe('CoworkService when a server moves', () => {
  let dir: string
  let sockets: FakeSocket[]
  const ID = 'server-0123456789abcdef'

  /** Servers by origin, each with its own id; anything else is unreachable. */
  function servers(ids: Record<string, string>) {
    const calls: string[] = []
    const fetcher = vi.fn((input: string | URL | Request, init?: RequestInit) => {
      const url = new URL(String(input instanceof Request ? input.url : input))
      calls.push(`${init?.method ?? 'GET'} ${url.origin}${url.pathname}`)
      const serverId = ids[url.origin]
      if (!serverId) return Promise.reject(new Error('unreachable'))
      if (url.pathname === '/v1/health')
        return Promise.resolve(
          json({
            service: 'ari-cowork',
            protocol: COWORK_PROTOCOL,
            signup: 'token',
            signIn: null,
            serverId,
          }),
        )
      if (url.pathname === `/v1/invites/${CODE}/join` || url.pathname === '/v1/teams')
        return Promise.resolve(
          json({ teamId: 'team-1', teamName: 'Northwind', memberId: 'member-jay', token: TOKEN }),
        )
      return Promise.resolve(json({ error: 'Not found.' }, 404))
    })
    return { calls, fetcher }
  }

  /** Sockets open once the server's id is checked, a request later. */
  async function socketTo(url: string): Promise<FakeSocket> {
    for (let i = 0; i < 200 && sockets.at(-1)?.url !== url; i++)
      await new Promise((resolve) => setTimeout(resolve, 5))
    const socket = sockets.at(-1)
    expect(socket?.url).toBe(url)
    return socket as FakeSocket
  }

  function service(fetcher: unknown): CoworkService {
    return new CoworkService({
      path: join(dir, 'teams.json'),
      secrets: () => sealer,
      onUpdate: () => undefined,
      fetch: fetcher as typeof fetch,
      socket: (url) => {
        const socket = new FakeSocket(url)
        sockets.push(socket)
        return socket
      },
    })
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ari-cowork-move-'))
    sockets = []
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('follows the same server to a new address', async () => {
    const { calls, fetcher } = servers({
      'https://old.example.com': ID,
      'https://new.example.com': ID,
    })
    const cowork = service(fetcher)
    await cowork.join(`https://old.example.com/join/${CODE}`, 'Jay')
    calls.length = 0
    const moved = await cowork.move('team-1', `https://new.example.com/join/${CODE}`)
    expect(moved.server).toBe('https://new.example.com')
    const socket = await socketTo('wss://new.example.com/v1/ws')
    // Only the new address's health was asked before the pass went there.
    expect(calls.length).toBeGreaterThan(0)
    expect(calls.every((call) => call === 'GET https://new.example.com/v1/health')).toBe(true)
    socket.open()
    expect(socket.sent[0]).toMatchObject({ type: 'hello', token: TOKEN })
    const saved = await readFile(join(dir, 'teams.json'), 'utf8')
    expect(saved).toContain('"server": "https://new.example.com"')
    expect(saved).toContain(`"serverId": "${ID}"`)
    cowork.dispose()
  })

  it('never sends the pass to a different server', async () => {
    const { calls, fetcher } = servers({
      'https://old.example.com': ID,
      'https://evil.example.com': 'server-somebody-elses-1',
    })
    const cowork = service(fetcher)
    await cowork.join(`https://old.example.com/join/${CODE}`, 'Jay')
    await socketTo('wss://old.example.com/v1/ws')
    const opened = sockets.length
    calls.length = 0
    await expect(cowork.move('team-1', 'https://evil.example.com')).rejects.toThrow(
      'different team server',
    )
    expect(calls).toEqual(['GET https://evil.example.com/v1/health'])
    expect(sockets).toHaveLength(opened)
    expect(cowork.list()[0]?.server).toBe('https://old.example.com')
    cowork.dispose()
  })

  it('refuses plain http outside the local network, before any request', async () => {
    const { calls, fetcher } = servers({ 'https://old.example.com': ID })
    const cowork = service(fetcher)
    await expect(cowork.join(`http://team.example.com/join/${CODE}`, 'Jay')).rejects.toThrow(
      'https://',
    )
    await cowork.join(`https://old.example.com/join/${CODE}`, 'Jay')
    calls.length = 0
    await expect(cowork.move('team-1', 'http://team.example.com')).rejects.toThrow('https://')
    await expect(cowork.health('http://203.0.113.9:7420')).rejects.toThrow('https://')
    expect(calls).toEqual([])
    cowork.dispose()
  })

  it('stops sending its pass when a different server answers at the old address', async () => {
    const ids: Record<string, string> = { 'https://old.example.com': ID }
    const { fetcher } = servers(ids)
    const cowork = service(fetcher)
    await cowork.join(`https://old.example.com/join/${CODE}`, 'Jay')
    const first = await socketTo('wss://old.example.com/v1/ws')
    first.open()
    first.receive({ type: 'snapshot', snapshot: snapshot() })
    // The quick tunnel's name now belongs to someone else's server.
    ids['https://old.example.com'] = 'server-somebody-elses-1'
    first.drop(1006)
    for (let i = 0; i < 100 && !cowork.list()[0]?.error?.includes('different'); i++)
      await new Promise((resolve) => setTimeout(resolve, 20))
    expect(cowork.list()[0]).toMatchObject({
      status: 'offline',
      error: expect.stringContaining('different team server') as unknown,
    })
    expect(sockets).toHaveLength(1)
    cowork.dispose()
  })

  it('learns the id of a server joined before servers had one', async () => {
    const { fetcher } = servers({ 'https://old.example.com': ID })
    await writeFile(
      join(dir, 'teams.json'),
      JSON.stringify({
        version: 1,
        connections: [
          {
            teamId: 'team-1',
            teamName: 'Northwind',
            server: 'https://old.example.com',
            memberId: 'member-jay',
            token: TOKEN,
            sealed: false,
          },
        ],
      }),
    )
    const cowork = service(fetcher)
    await cowork.start()
    await expect(cowork.move('team-1', 'https://new.example.com')).rejects.toThrow(
      'not been able to check',
    )
    const socket = sockets.at(-1)
    socket?.open()
    socket?.receive({ type: 'snapshot', snapshot: snapshot() })
    await vi.waitFor(
      async () => {
        expect(await readFile(join(dir, 'teams.json'), 'utf8')).toContain(`"serverId": "${ID}"`)
      },
      { timeout: 10_000, interval: 20 },
    )
    cowork.dispose()
  }, 15_000)

  it('reaches a server this computer hosts over loopback, and shares its new address', async () => {
    const { calls, fetcher } = servers({ 'http://127.0.0.1:7420': ID })
    const cowork = service(fetcher)
    const created = await cowork.create(
      { server: 'http://192.168.1.20:7420', team: 'Northwind', name: 'Maya', signupToken: 'x' },
      'http://127.0.0.1:7420',
    )
    expect(created.server).toBe('http://192.168.1.20:7420')
    expect(calls).toEqual([
      'GET http://127.0.0.1:7420/v1/health',
      'POST http://127.0.0.1:7420/v1/teams',
    ])
    expect(sockets.at(-1)?.url).toBe('ws://127.0.0.1:7420/v1/ws')
    const opened = sockets.length

    await cowork.hostRoute(ID, 'https://bright-otter.trycloudflare.com', 'http://127.0.0.1:7420')
    expect(cowork.list()[0]?.server).toBe('https://bright-otter.trycloudflare.com')
    // Same way in, so the live connection carries on.
    expect(sockets).toHaveLength(opened)
    expect(await readFile(join(dir, 'teams.json'), 'utf8')).toContain('trycloudflare.com')
    cowork.dispose()
  })
})
