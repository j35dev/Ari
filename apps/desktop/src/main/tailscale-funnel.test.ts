// @vitest-environment node
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { TailscaleServe, type TailscaleRunner } from './tailscale'
import { TailscaleFunnel } from './tailscale-funnel'
import { useTempDirs } from './testing/temp-dirs'

const tempDir = useTempDirs()
const HOST = 'studio.tail1234.ts.net'
const PORT = 8790
const TARGET = `http://127.0.0.1:${PORT}`
const ALLOWED = {
  https: null,
  funnel: null,
  'https://tailscale.com/cap/funnel-ports?ports=443,8443,10000': null,
}

/** A `tailscale` that keeps a serve configuration the way the real one does. */
function fake(
  options: {
    state?: string
    installed?: boolean
    authUrl?: string
    caps?: Record<string, null>
    web?: Record<string, Record<string, string>>
    funnel?: number[]
    onRead?: (count: number) => void
  } = {},
) {
  const world = {
    state: options.state ?? 'Running',
    installed: options.installed ?? true,
    caps: options.caps ?? ALLOWED,
    web: structuredClone(options.web ?? {}),
    funnel: new Set(options.funnel ?? []),
  }
  const calls: string[] = []
  let reads = 0
  const ok = (stdout = '') => ({ code: 0, stdout, stderr: '' })
  const runner: TailscaleRunner = async (args, run) => {
    calls.push(args.join(' '))
    if (!world.installed) return { code: 127, stdout: '', stderr: '' }
    if (args[0] === 'status')
      return ok(
        JSON.stringify({
          BackendState: world.state,
          AuthURL: options.authUrl ?? '',
          Self: { DNSName: `${HOST}.`, CapMap: world.caps },
        }),
      )
    if (args.join(' ') === 'serve status --json') {
      options.onRead?.(++reads)
      return ok(
        JSON.stringify({
          TCP: Object.fromEntries(Object.keys(world.web).map((port) => [port, { HTTPS: true }])),
          Web: Object.fromEntries(
            Object.entries(world.web).map(([port, mounts]) => [
              `${HOST}:${port}`,
              {
                Handlers: Object.fromEntries(
                  Object.entries(mounts).map(([path, Proxy]) => [path, { Proxy }]),
                ),
              },
            ]),
          ),
          AllowFunnel: Object.fromEntries(
            [...world.funnel].map((port) => [`${HOST}:${port}`, true]),
          ),
        }),
      )
    }
    if (args[0] === 'up')
      return { code: 1, stdout: '', stderr: 'https://login.tailscale.com/a/abc123' }
    const port = args.find((arg) => arg.startsWith('--https='))!.slice(8)
    if (args.at(-1) === 'off') {
      delete world.web[port]!['/']
      if (Object.keys(world.web[port]!).length === 0) {
        delete world.web[port]
        world.funnel.delete(Number(port))
      }
      return ok()
    }
    if (args[0] === 'funnel') {
      if (!('funnel' in world.caps)) {
        expect(run?.until).toBeDefined()
        return {
          code: 1,
          stdout:
            'Funnel is not enabled on your tailnet.\nTo enable, visit:\n\n   https://login.tailscale.com/f/funnel?node=nAbC123\n',
          stderr: '',
        }
      }
      world.web[port] = { ...world.web[port], '/': args.at(-1)! }
      world.funnel.add(Number(port))
      return ok()
    }
    throw new Error(`unexpected: ${args.join(' ')}`)
  }
  return { runner, calls, world }
}

function funnel(runner: TailscaleRunner, dir: string) {
  const serve: TailscaleServe = new TailscaleServe({
    runner,
    port: () => 8787,
    profileDir: dir,
    listening: async () => true,
    ours: (mapping) => made.owns(mapping),
  })
  const made: TailscaleFunnel = new TailscaleFunnel({ runner, serve, profileDir: dir })
  return { made, serve }
}
const changes = (calls: string[]) =>
  calls.filter((call) => !call.endsWith('status --json') && call !== 'serve status')

describe('Tailscale Funnel', () => {
  it.each([
    [{ installed: false }, 'install'],
    [{ state: 'NeedsLogin' }, 'sign-in'],
    [{ state: 'Stopped' }, 'connect'],
    [{ state: 'NeedsMachineAuth' }, 'approve-computer'],
    [{ state: 'Starting' }, 'open'],
    [{ caps: { https: null } }, 'allow'],
  ] as const)('names the missing step for %j and changes nothing', async (options, step) => {
    const { runner, calls } = fake(options)
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect(await made.check()).toMatchObject({ step, origin: null })
    expect(changes(calls)).toEqual([])
  })

  it('publishes Ari on 443 and confirms it', async () => {
    const { runner, world } = fake()
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect(await made.enable(PORT)).toEqual({
      step: null,
      origin: `https://${HOST}`,
      url: null,
      error: null,
    })
    expect(world.web).toEqual({ '443': { '/': TARGET } })
    expect([...world.funnel]).toEqual([443])
  })

  it('never makes a port public that something else is on', async () => {
    const mine = {
      '443': { '/': 'http://127.0.0.1:3773' },
      '8443': { '/docs': 'http://127.0.0.1:1' },
    }
    const { runner, world } = fake({ web: mine })
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect((await made.enable(PORT)).origin).toBe(`https://${HOST}:10000`)
    expect(world.web).toEqual({ ...mine, '10000': { '/': TARGET } })
    expect([...world.funnel]).toEqual([10000])
  })

  it('says so when no port is left, and leaves them all alone', async () => {
    const web = Object.fromEntries(
      ['443', '8443', '10000'].map((p) => [p, { '/': 'http://127.0.0.1:1' }]),
    )
    const { runner, calls } = fake({ web })
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect((await made.enable(PORT)).error).toMatch(/already used/)
    expect(changes(calls)).toEqual([])
  })

  it('stops when the configuration moves between its two reads', async () => {
    const { runner, calls, world } = fake({
      onRead: (count) => {
        if (count === 2) world.web['443'] = { '/': 'http://127.0.0.1:5' }
      },
    })
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect((await made.enable(PORT)).error).toMatch(/changed/)
    expect(changes(calls)).toEqual([])
  })

  it('hands over the page on which the user allows it, then goes on once allowed', async () => {
    const { runner, world } = fake({ caps: { https: null } })
    const { made } = funnel(runner, await tempDir('ari-link-'))
    expect(await made.enable(PORT)).toEqual({
      step: 'allow',
      origin: null,
      url: 'https://login.tailscale.com/f/funnel?node=nAbC123',
      error: null,
    })
    world.caps = ALLOWED
    expect((await made.enable(PORT)).origin).toBe(`https://${HOST}`)
  })

  it('keeps its address across a restart and follows a new local port', async () => {
    const { runner, calls, world } = fake()
    const dir = await tempDir('ari-link-')
    await funnel(runner, dir).made.enable(PORT)
    const before = calls.length
    const again = funnel(runner, dir).made
    expect((await again.enable(PORT)).origin).toBe(`https://${HOST}`)
    expect(changes(calls.slice(before))).toEqual([])
    expect((await again.enable(8791)).origin).toBe(`https://${HOST}`)
    expect(world.web['443']).toEqual({ '/': 'http://127.0.0.1:8791' })
  })

  it('takes away only its own mapping', async () => {
    const { runner, world } = fake({ web: { '8443': { '/': 'http://127.0.0.1:1' } } })
    const { made } = funnel(runner, await tempDir('ari-link-'))
    await made.enable(PORT)
    expect(await made.disable()).toBeNull()
    expect(world.web).toEqual({ '8443': { '/': 'http://127.0.0.1:1' } })
    expect([...world.funnel]).toEqual([])
  })

  it('leaves a mapping alone that replaced its own', async () => {
    const { runner, world, calls } = fake()
    const { made } = funnel(runner, await tempDir('ari-link-'))
    await made.enable(PORT)
    world.web['443'] = { '/': 'http://127.0.0.1:5' }
    const before = calls.length
    await made.disable()
    expect(changes(calls.slice(before))).toEqual([])
  })

  it('is not listed as a conflict by the private setup', async () => {
    const { runner } = fake()
    const { made, serve } = funnel(runner, await tempDir('ari-link-'))
    await made.enable(PORT)
    expect((await serve.status()).conflicts).toEqual([])
  })

  it('refuses a record of ownership it cannot read', async () => {
    const { runner, calls } = fake()
    const dir = await tempDir('ari-link-')
    await writeFile(
      join(dir, 'tailscale-funnel.json'),
      '{"version":1,"origin":"https://evil.example"}',
    )
    expect((await funnel(runner, dir).made.enable(PORT)).error).toMatch(/left them alone/)
    expect(changes(calls)).toEqual([])
    expect(await readFile(join(dir, 'tailscale-funnel.json'), 'utf8')).toContain('evil')
  })

  it('opens only Tailscale’s own sign-in page', async () => {
    const evil = funnel(
      fake({ state: 'NeedsLogin', authUrl: 'https://evil.example/a/1' }).runner,
      await tempDir('ari-link-'),
    ).made
    expect((await evil.page('sign-in')).url).toBe('https://login.tailscale.com/a/abc123')
    const known = fake({ state: 'NeedsLogin', authUrl: 'https://login.tailscale.com/a/xyz' })
    expect((await funnel(known.runner, await tempDir('ari-link-')).made.page('sign-in')).url).toBe(
      'https://login.tailscale.com/a/xyz',
    )
    expect(changes(known.calls)).toEqual([])
  })
})
