// @vitest-environment node
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoworkTunnelConfig, CoworkTunnelState } from './cowork-tunnel'
import { PhoneLink, type PhoneLinkDeps } from './phone-link'
import type { FunnelState } from './tailscale-funnel'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
const STABLE = 'https://studio.tail1234.ts.net'
const realTimeout = setTimeout
const quick = (name: string) => `https://${name}.trycloudflare.com`

class FakeTunnel {
  state: CoworkTunnelState = { status: 'off', address: null, error: null }
  configs: CoworkTunnelConfig[] = []
  stopped = 0
  constructor(readonly changed: (state: CoworkTunnelState) => void) {}
  start(config: CoworkTunnelConfig): void {
    this.configs.push(config)
    this.say({ status: 'starting' })
  }
  stop(): void {
    this.stopped++
  }
  say(patch: Partial<CoworkTunnelState>): void {
    this.state = { ...this.state, ...patch }
    this.changed(this.state)
  }
  up(address: string): void {
    this.say({ status: 'online', address })
  }
}

let file: string
beforeEach(async () => {
  file = join(await tempDir('ari-link-'), 'remote', 'phone-link.json')
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
})
afterEach(() => vi.useRealTimers())

function setup() {
  const tunnels: FakeTunnel[] = []
  const up = new Set<string>()
  let funnelState: FunnelState = { step: null, origin: null, url: null, error: null }
  const devices: { deviceId: string; displayName: string }[] = []
  let seen: (deviceId: string, origin: string) => void = () => undefined
  const deps = {
    file,
    listen: vi.fn(async (options: Parameters<PhoneLinkDeps['listen']>[0]) => {
      seen = options.onDevice
      return options.port
    }),
    unlisten: vi.fn(async () => undefined),
    tunnel: (changed: (state: CoworkTunnelState) => void) => {
      const tunnel = new FakeTunnel(changed)
      tunnels.push(tunnel)
      return tunnel
    },
    funnel: {
      check: vi.fn(async () => funnelState),
      enable: vi.fn(async () =>
        funnelState.step === null ? { ...funnelState, origin: STABLE } : funnelState,
      ),
      disable: vi.fn(async () => null),
      page: vi.fn(async () => ({ url: 'https://tailscale.com/download', error: null })),
    },
    probe: vi.fn(async (origin: string) => (up.has(origin) ? ('up' as const) : ('down' as const))),
    secrets: (): ReturnType<PhoneLinkDeps['secrets']> => null,
    remember: vi.fn(async () => undefined),
    devices: () => devices,
    forget: vi.fn((deviceId: string) => {
      devices.splice(
        devices.findIndex((device) => device.deviceId === deviceId),
        1,
      )
    }),
    openExternal: vi.fn(async () => undefined),
    onChange: vi.fn(),
  } satisfies PhoneLinkDeps
  return {
    link: new PhoneLink(deps),
    deps,
    tunnels,
    up,
    devices,
    seen: (deviceId: string, origin: string) => seen(deviceId, origin),
    step: (step: FunnelState['step']) => (funnelState = { ...funnelState, step }),
  }
}

/** Lets timers and the file writes between them run. */
async function pass(ms: number): Promise<void> {
  await vi.advanceTimersByTimeAsync(ms)
  await new Promise((resolve) => realTimeout(resolve, 25))
}

async function quickUp(s: ReturnType<typeof setup>, name: string, tunnel = 0): Promise<void> {
  s.up.add(quick(name))
  s.tunnels[tunnel]!.up(quick(name))
  await pass(8_000)
}

describe('phone link', () => {
  it('offers a quick address only once it answers from the internet', async () => {
    const s = setup()
    await s.link.use('quick')
    s.tunnels[0]!.up(quick('one'))
    expect(s.link.state().current).toMatchObject({ status: 'checking', address: quick('one') })
    expect(s.link.origin()).toBeNull()
    // Not asked for at once: a name looked up too early is remembered as missing.
    await pass(5_000)
    expect(s.deps.probe).not.toHaveBeenCalled()
    await pass(3_000)
    expect(s.link.origin()).toBeNull()
    s.up.add(quick('one'))
    await pass(5_000)
    expect(s.link.origin()).toBe(quick('one'))
    expect(s.link.allowedOrigins()).toEqual([quick('one')])
    expect(s.deps.remember).toHaveBeenCalledWith('quick')
  })

  it('does not restart a link that is already in use', async () => {
    const s = setup()
    await s.link.use('quick')
    await quickUp(s, 'one')
    await s.link.use('quick')
    await s.link.check()
    expect(s.tunnels).toHaveLength(1)
    expect(s.tunnels[0]!.configs).toHaveLength(1)
    expect(s.tunnels[0]!.stopped).toBe(0)
  })

  it('drops the old address when the tunnel comes back with another, and marks its phones', async () => {
    const s = setup()
    await s.link.use('quick')
    await quickUp(s, 'one')
    s.devices.push({ deviceId: 'dev_1', displayName: 'My iPhone' })
    s.seen('dev_1', quick('one'))
    expect(s.link.isOld('dev_1')).toBe(false)

    s.tunnels[0]!.say({ status: 'failed', address: null })
    expect(s.link.allowedOrigins()).toEqual([])
    expect(s.link.state().current?.status).toBe('starting')
    await quickUp(s, 'two')
    expect(s.link.allowedOrigins()).toEqual([quick('two')])
    expect(s.link.isOld('dev_1')).toBe(true)

    // The same phone, scanned again, replaces its dead record. Others stay.
    s.devices.push({ deviceId: 'dev_2', displayName: 'My iPhone' })
    s.seen('dev_2', quick('two'))
    expect(s.deps.forget).toHaveBeenCalledExactlyOnceWith('dev_1')
    expect(s.link.isOld('dev_2')).toBe(false)
  })

  it('keeps the old link until its replacement answers', async () => {
    const s = setup()
    await s.link.use('quick')
    await quickUp(s, 'one')
    await s.link.use('stable')
    expect(s.link.state().next).toMatchObject({ kind: 'stable', status: 'checking' })
    expect(s.link.origin()).toBe(quick('one'))
    expect(s.link.allowedOrigins()).toEqual([quick('one'), STABLE])
    await pass(1_000)
    expect(s.tunnels[0]!.stopped).toBe(0)
    s.up.add(STABLE)
    await pass(5_000)
    // The address is written to disk before it takes over, however long that takes.
    await vi.waitFor(() => expect(s.link.origin()).toBe(STABLE))
    expect(s.link.state().next).toBeNull()
    await vi.waitFor(() => expect(s.tunnels[0]!.stopped).toBeGreaterThan(0))
    expect(s.link.allowedOrigins()).toEqual([STABLE])
  })

  it('leaves the link in use alone when its replacement is given up', async () => {
    const s = setup()
    await s.link.use('quick')
    await quickUp(s, 'one')
    s.step('install')
    await s.link.use('stable')
    expect(s.link.state().next).toMatchObject({ status: 'waiting', step: 'install' })
    await s.link.cancel()
    expect(s.link.state().next).toBeNull()
    expect(s.link.origin()).toBe(quick('one'))
    expect(s.deps.unlisten).not.toHaveBeenCalled()
  })

  it('walks the fixed link through its steps by looking again', async () => {
    const s = setup()
    s.step('install')
    await s.link.use('stable')
    expect(s.link.state().current?.step).toBe('install')
    expect(s.deps.funnel.enable).not.toHaveBeenCalled()
    await s.link.continue()
    expect(s.deps.openExternal).toHaveBeenCalledWith('https://tailscale.com/download')
    s.step('sign-in')
    await s.link.check()
    expect(s.link.state().current?.step).toBe('sign-in')
    s.step(null)
    await s.link.check()
    expect(s.link.state().current).toMatchObject({ status: 'checking', address: STABLE })
  })

  it('comes back at the same fixed address before Tailscale answers', async () => {
    const first = setup()
    first.up.add(STABLE)
    await first.link.use('stable')
    await pass(1_000)
    expect(first.link.origin()).toBe(STABLE)
    await first.link.stop()
    // Quitting leaves the address phones have saved in place.
    expect(first.deps.funnel.disable).not.toHaveBeenCalled()

    const second = setup()
    second.step('open')
    await second.link.resume('stable')
    expect(second.link.allowedOrigins()).toEqual([STABLE])
    second.step(null)
    await pass(15_000)
    expect(second.link.origin()).toBe(STABLE)
    expect(second.deps.probe).not.toHaveBeenCalled()
  })

  it('stops asking Cloudflare after it refuses a few times', async () => {
    const s = setup()
    await s.link.use('quick')
    for (let i = 0; i < 3; i++) s.tunnels[0]!.say({ status: 'failed', error: 'refused' })
    expect(s.link.state().current).toMatchObject({ status: 'failed', address: null })
    expect(s.link.state().current?.error).toMatch(/^Cloudflare could not make a quick link/)
    expect(s.tunnels[0]!.stopped).toBe(1)
  })

  it('replaces a quick address that never answers, once', async () => {
    const s = setup()
    await s.link.use('quick')
    s.tunnels[0]!.up(quick('dead'))
    await pass(120_000)
    expect(s.tunnels[0]!.configs).toHaveLength(2)
    s.tunnels[0]!.up(quick('dead-too'))
    await pass(120_000)
    expect(s.link.state().current?.status).toBe('failed')
  })

  it('takes the next free port, but never for an address that names it', async () => {
    const taken = Object.assign(new Error('in use'), { code: 'EADDRINUSE' })
    const s = setup()
    s.deps.listen.mockRejectedValueOnce(taken)
    await s.link.use('quick')
    expect(s.link.state().port).toBe(8791)
    await s.link.stop()

    s.deps.listen.mockRejectedValueOnce(taken)
    await s.link.setCustom('https://ari.example.com', 'token')
    expect(s.link.state().current).toMatchObject({ kind: 'custom', status: 'failed' })
    expect(s.link.state().current?.error).toMatch(/port 8791/)
  })

  it('runs the user’s own address with a sealed token and keeps it out of the state', async () => {
    const box = { encrypt: (v: string) => `sealed:${v}`, decrypt: (v: string) => v.slice(7) }
    const s = setup()
    s.deps.secrets = () => box
    await expect(s.link.setCustom('http://ari.example.com', 't')).rejects.toThrow(/https/)
    await expect(s.link.setCustom('https://ari.example.com', '')).rejects.toThrow(/token/)
    await s.link.setCustom('https://ari.example.com/app', 'secret-token')
    expect(s.tunnels[0]!.configs[0]).toEqual({
      mode: 'named',
      port: 8790,
      token: 'secret-token',
      address: 'https://ari.example.com',
    })
    expect(JSON.stringify(s.link.state())).not.toContain('secret-token')
    const saved = await readFile(file, 'utf8')
    expect(saved).toContain('sealed:secret-token')
    expect(saved).not.toContain('"secret-token"')
  })
})
