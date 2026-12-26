import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir, type NetworkInterfaceInfo } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoworkHostView } from '@ari/contracts/cowork'
import type { SecretBox } from '@ari/ari-core/endpoints'
import {
  CoworkHost,
  lanAddresses,
  type CoworkHostTunnel,
  type CoworkHostWorker,
} from './cowork-host'
import type { CoworkHostToMain, CoworkHostToWorker } from './cowork-host-protocol'
import type { CoworkTunnelConfig, CoworkTunnelState } from './cowork-tunnel'

const ID = 'server-0123456789abcdef'

class FakeWorker extends EventEmitter implements CoworkHostWorker {
  readonly received: CoworkHostToWorker[] = []
  killed = false
  postMessage(message: CoworkHostToWorker): void {
    this.received.push(message)
  }
  answer(message: CoworkHostToMain): void {
    this.emit('message', message)
  }
  kill(): void {
    this.killed = true
    this.emit('exit', 0)
  }
}

class FakeTunnel implements CoworkHostTunnel {
  state: CoworkTunnelState = { status: 'off', address: null, error: null }
  config: CoworkTunnelConfig | null = null
  constructor(readonly changed: () => void) {}
  start(config: CoworkTunnelConfig): void {
    this.config = config
    this.state = { status: 'starting', address: null, error: null }
    this.changed()
  }
  stop(): void {
    this.config = null
    this.state = { status: 'off', address: null, error: null }
    this.changed()
  }
  online(address: string): void {
    this.state = { status: 'online', address, error: null }
    this.changed()
  }
}

const sealer: SecretBox = {
  encrypt: (value) => `sealed:${value}`,
  decrypt: (value) => (value.startsWith('sealed:') ? value.slice(7) : null),
}

const NETWORK = {
  lo: [{ address: '127.0.0.1', family: 'IPv4', internal: true }],
  'vEthernet (WSL)': [{ address: '172.20.48.1', family: 'IPv4', internal: false }],
  'Wi-Fi': [
    { address: '192.168.1.20', family: 'IPv4', internal: false },
    { address: 'fe80::1', family: 'IPv6', internal: false },
  ],
  Tailscale: [{ address: '100.101.102.103', family: 'IPv4', internal: false }],
} as unknown as NodeJS.Dict<NetworkInterfaceInfo[]>

async function until(check: () => boolean): Promise<void> {
  for (let i = 0; i < 200 && !check(); i++) await new Promise((resolve) => setTimeout(resolve, 5))
  expect(check()).toBe(true)
}

describe('CoworkHost', () => {
  let dir: string
  let workers: FakeWorker[]
  let tunnel: FakeTunnel | null
  let views: CoworkHostView[]
  let service: { create: ReturnType<typeof vi.fn>; hostRoute: ReturnType<typeof vi.fn> }

  function host(): CoworkHost {
    return new CoworkHost({
      dir,
      fork: () => {
        const worker = new FakeWorker()
        workers.push(worker)
        return worker
      },
      tunnel: (changed) => (tunnel = new FakeTunnel(changed)),
      secrets: () => sealer,
      service: service as never,
      onChange: (view) => views.push(view),
      interfaces: () => NETWORK,
      routed: () => Promise.resolve(null),
    })
  }

  /** The newest worker says it is listening. */
  async function ready(port = 7420): Promise<FakeWorker> {
    await until(() => workers.length > 0)
    const worker = workers.at(-1) as FakeWorker
    worker.answer({ type: 'ready', port, serverId: ID, signupToken: 'signup-secret' })
    await until(() => views.at(-1)?.status === 'running')
    return worker
  }

  beforeEach(async () => {
    dir = await mkdtemp(join(tmpdir(), 'ari-cowork-host-'))
    workers = []
    tunnel = null
    views = []
    service = {
      create: vi.fn(() => Promise.resolve({ teamId: 'team-1' })),
      hostRoute: vi.fn(() => Promise.resolve()),
    }
  })
  afterEach(async () => {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
  })

  it('lists network addresses teammates can use, skipping virtual adapters', () => {
    expect(lanAddresses(NETWORK, 7420)).toEqual([
      'http://192.168.1.20:7420',
      'http://100.101.102.103:7420',
    ])
  })

  it('puts the address that reaches the internet first, whatever its adapter is called', () => {
    // VirtualBox names its adapter like a real one ("Ethernet 3") and takes 192.168.56.1.
    const network = {
      'Ethernet 3': [{ address: '192.168.56.1', family: 'IPv4', internal: false }],
      'Wi-Fi': [{ address: '192.168.100.237', family: 'IPv4', internal: false }],
    } as unknown as typeof NETWORK
    expect(lanAddresses(network, 7420, '192.168.100.237')).toEqual([
      'http://192.168.100.237:7420',
      'http://192.168.56.1:7420',
    ])
  })

  it('stays off until asked', async () => {
    const h = host()
    await h.start()
    expect(workers).toHaveLength(0)
    expect(h.view()).toMatchObject({ enabled: false, status: 'off', share: null })
  })

  it('creates a team on the server it starts, as its owner, over loopback', async () => {
    const h = host()
    const created = h.createTeam('Northwind', 'Maya')
    const worker = await ready()
    expect(worker.received[0]).toMatchObject({
      type: 'start',
      dataDir: join(dir, 'data'),
      ports: expect.arrayContaining([7420, 0]) as unknown,
    })
    await created
    expect(service.create).toHaveBeenCalledWith(
      {
        server: 'http://192.168.1.20:7420',
        team: 'Northwind',
        name: 'Maya',
        signupToken: 'signup-secret',
      },
      'http://127.0.0.1:7420',
    )
    expect(service.hostRoute).toHaveBeenCalledWith(
      ID,
      'http://192.168.1.20:7420',
      'http://127.0.0.1:7420',
    )
    // Hosting is remembered, so the next launch starts the server again.
    expect(JSON.parse(await readFile(join(dir, 'host.json'), 'utf8'))).toMatchObject({
      enabled: true,
      port: 7420,
    })
    const next = host()
    await next.start()
    await until(() => workers.length === 2)
    h.dispose()
    next.dispose()
  })

  it('keeps the port it found when the usual one was taken', async () => {
    const h = host()
    await h.set({ enabled: true })
    await ready(7423)
    expect(h.view()).toMatchObject({
      port: 7423,
      lan: ['http://192.168.1.20:7423', expect.any(String)],
    })
    expect(JSON.parse(await readFile(join(dir, 'host.json'), 'utf8'))).toMatchObject({ port: 7423 })
    h.dispose()
    const again = host()
    await again.start()
    await until(() => workers.length === 2)
    const start = workers[1]?.received[0] as { ports: number[] }
    expect(start.ports.slice(0, 5)).toEqual([7423, 7420, 7421, 7422, 7424])
    again.dispose()
  })

  it('shares the quick tunnel address once it is online, and follows it when it changes', async () => {
    const h = host()
    await h.set({ enabled: true })
    await ready()
    await h.set({ internet: 'quick' })
    expect(tunnel?.config).toEqual({ mode: 'quick', port: 7420 })
    tunnel?.online('https://first-one.trycloudflare.com')
    await until(() =>
      service.hostRoute.mock.calls.some(
        (call) => call[1] === 'https://first-one.trycloudflare.com',
      ),
    )
    expect(h.view()).toMatchObject({
      share: 'https://first-one.trycloudflare.com',
      internet: { mode: 'quick', status: 'online' },
    })
    tunnel?.online('https://second-one.trycloudflare.com')
    await until(() =>
      service.hostRoute.mock.calls.some(
        (call) => call[1] === 'https://second-one.trycloudflare.com',
      ),
    )
    await h.set({ internet: 'off' })
    expect(tunnel?.config).toBeNull()
    expect(h.view().share).toBe('http://192.168.1.20:7420')
    h.dispose()
  })

  it('keeps a named tunnel token sealed and never shows it', async () => {
    const h = host()
    await expect(h.set({ internet: 'named' })).rejects.toThrow('tunnel token')
    const token = 'eyJ'.padEnd(100, 'x')
    const view = await h.set({
      internet: 'named',
      named: { token, address: 'https://team.example.com' },
    })
    expect(JSON.stringify(view)).not.toContain(token)
    expect(view.internet).toMatchObject({
      hasToken: true,
      namedAddress: 'https://team.example.com',
    })
    const saved = await readFile(join(dir, 'host.json'), 'utf8')
    expect(saved).toContain(`sealed:${token}`)
    await ready()
    expect(tunnel?.config).toEqual({
      mode: 'named',
      port: 7420,
      token,
      address: 'https://team.example.com',
    })
    expect(h.view().share).toBe('https://team.example.com')
    await expect(h.set({ named: { address: 'http://team.example.com' } })).rejects.toThrow(
      'https://',
    )
    h.dispose()
  })

  it('starts the server again when it stops on its own, and stops when turned off', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'setInterval'] })
    try {
      const h = host()
      await h.set({ enabled: true })
      const first = workers[0] as FakeWorker
      first.answer({ type: 'ready', port: 7420, serverId: ID, signupToken: 's' })
      await vi.advanceTimersByTimeAsync(0)
      first.emit('exit', 1)
      expect(h.view().status).toBe('failed')
      await vi.advanceTimersByTimeAsync(1_000)
      expect(workers).toHaveLength(2)
      await h.set({ enabled: false })
      expect(workers[1]?.received.at(-1)).toEqual({ type: 'stop' })
      expect(h.view()).toMatchObject({ enabled: false, status: 'off' })
    } finally {
      vi.useRealTimers()
    }
  })
})
