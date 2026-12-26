import { createHash } from 'node:crypto'
import { EventEmitter } from 'node:events'
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  CLOUDFLARED_VERSION,
  CoworkTunnel,
  cloudflaredAsset,
  cloudflaredPath,
  cloudflaredUrl,
  ensureCloudflared,
  type CoworkTunnelState,
  type TunnelChild,
} from './cowork-tunnel'

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-tunnel-'))
})
afterEach(async () => {
  vi.useRealTimers()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const BYTES = Buffer.from('pretend cloudflared')
const SHA = createHash('sha256').update(BYTES).digest('hex')

function serve(body: Buffer) {
  return vi.fn(() => Promise.resolve(new Response(new Uint8Array(body))))
}

describe('cloudflared download', () => {
  it('pins one release for every platform Ari ships on', () => {
    for (const [platform, arch] of [
      ['win32', 'x64'],
      ['win32', 'arm64'],
      ['darwin', 'x64'],
      ['darwin', 'arm64'],
      ['linux', 'x64'],
      ['linux', 'arm64'],
    ] as const) {
      const asset = cloudflaredAsset(platform, arch)
      expect(asset?.sha256, `${platform}-${arch}`).toMatch(/^[0-9a-f]{64}$/)
      expect(cloudflaredUrl(asset!)).toBe(
        `https://github.com/cloudflare/cloudflared/releases/download/${CLOUDFLARED_VERSION}/${asset!.asset}`,
      )
    }
    expect(cloudflaredAsset('freebsd', 'x64')).toBeNull()
  })

  it('keeps a download only when it matches the pinned hash', async () => {
    const fetcher = serve(BYTES)
    const path = await ensureCloudflared({
      dir,
      platform: 'linux',
      arch: 'x64',
      fetch: fetcher,
      asset: { asset: 'cloudflared-linux-amd64', sha256: SHA },
    })
    expect(path).toBe(cloudflaredPath(dir, 'linux'))
    expect(await readFile(path)).toEqual(BYTES)
    // Fetched once; afterwards the kept copy is used.
    await ensureCloudflared({ dir, platform: 'linux', arch: 'x64', fetch: fetcher })
    expect(fetcher).toHaveBeenCalledTimes(1)
  })

  it('deletes a download that does not match and runs nothing', async () => {
    await expect(
      ensureCloudflared({
        dir,
        platform: 'linux',
        arch: 'x64',
        fetch: serve(Buffer.from('something else')),
        asset: { asset: 'cloudflared-linux-amd64', sha256: SHA },
      }),
    ).rejects.toThrow(/did not match/)
    expect(await readdir(dir)).toEqual([])
  })

  it('checks a macOS archive before unpacking it', async () => {
    const archive = Buffer.from('pretend tgz')
    const extract = vi.fn(async (_file: string, into: string) => {
      await writeFile(join(into, 'cloudflared'), BYTES)
    })
    const path = await ensureCloudflared({
      dir,
      platform: 'darwin',
      arch: 'arm64',
      fetch: serve(archive),
      extract,
      asset: {
        asset: 'cloudflared-darwin-arm64.tgz',
        sha256: createHash('sha256').update(archive).digest('hex'),
        archive: true,
      },
    })
    expect(await readFile(path)).toEqual(BYTES)
    expect(extract).toHaveBeenCalledTimes(1)
  })
})

class FakeChild extends EventEmitter implements TunnelChild {
  stdout = new PassThrough()
  stderr = new PassThrough()
  killed = false
  kill(): void {
    this.killed = true
    this.emit('exit', null)
  }
  say(line: string): void {
    this.stderr.write(`${line}\n`)
  }
}

async function settle(): Promise<void> {
  for (let i = 0; i < 10; i++) await new Promise((resolve) => setImmediate(resolve))
}

/** Waits for a started process; making cloudflared's home folder takes a moment on a loaded disk. */
async function spawned(children: unknown[], count: number): Promise<void> {
  for (let i = 0; i < 200 && children.length < count; i++)
    await new Promise((resolve) => setTimeout(resolve, 10))
  expect(children).toHaveLength(count)
}

describe('tunnel', () => {
  function tunnel() {
    const children: { child: FakeChild; args: string[]; env: NodeJS.ProcessEnv }[] = []
    const states: CoworkTunnelState[] = []
    const t = new CoworkTunnel({
      binary: () => Promise.resolve('/bin/cloudflared'),
      home: join(dir, 'home'),
      onChange: (state) => states.push(state),
      spawn: (_file, args, env) => {
        const child = new FakeChild()
        children.push({ child, args, env })
        return child
      },
    })
    return { t, children, states }
  }

  it('reads the quick tunnel address and is online once connected', async () => {
    const { t, children } = tunnel()
    t.start({ mode: 'quick', port: 7420 })
    await spawned(children, 1)
    expect(children[0]?.args).toEqual([
      'tunnel',
      '--no-autoupdate',
      '--url',
      'http://127.0.0.1:7420',
    ])
    // cloudflared keeps its own home, so a config for other tunnels is never read.
    expect(children[0]?.env.HOME).toBe(join(dir, 'home'))
    children[0]?.child.say(
      'INF Requesting new quick Tunnel on trycloudflare.com... ERR failed https://api.trycloudflare.com/tunnel',
    )
    children[0]?.child.say('INF |  https://bright-otter-lake.trycloudflare.com  |')
    await settle()
    expect(t.state).toMatchObject({
      status: 'starting',
      address: 'https://bright-otter-lake.trycloudflare.com',
    })
    children[0]?.child.say('INF Registered tunnel connection connIndex=0')
    await settle()
    expect(t.state.status).toBe('online')
    t.stop()
    expect(children[0]?.child.killed).toBe(true)
    expect(t.state.status).toBe('off')
  })

  it('passes a named tunnel token in the environment, never the command line', async () => {
    const { t, children } = tunnel()
    const token = 'eyJ'.padEnd(120, 'x')
    t.start({ mode: 'named', port: 7420, token, address: 'https://team.example.com' })
    await spawned(children, 1)
    expect(children[0]?.args).toEqual(['tunnel', '--no-autoupdate', 'run'])
    expect(children[0]?.args.join(' ')).not.toContain(token)
    expect(children[0]?.env.TUNNEL_TOKEN).toBe(token)
    expect(t.state.address).toBe('https://team.example.com')
    t.stop()
  })

  it('starts again after it stops on its own, with a new quick address', async () => {
    const { t, children } = tunnel()
    t.start({ mode: 'quick', port: 7420 })
    await spawned(children, 1)
    children[0]?.child.say('https://first-one.trycloudflare.com')
    children[0]?.child.say('Registered tunnel connection')
    await settle()
    vi.useFakeTimers()
    children[0]?.child.emit('exit', 1)
    expect(t.state).toMatchObject({ status: 'failed', address: null })
    await vi.advanceTimersByTimeAsync(2_000)
    vi.useRealTimers()
    await spawned(children, 2)
    children[1]?.child.say('https://second-one.trycloudflare.com')
    children[1]?.child.say('Registered tunnel connection')
    await settle()
    expect(t.state).toMatchObject({
      status: 'online',
      address: 'https://second-one.trycloudflare.com',
    })
    t.stop()
  })

  it('says why when the download fails', async () => {
    const t = new CoworkTunnel({
      binary: () => Promise.reject(new Error('The tunnel download did not match.')),
      home: dir,
      onChange: () => undefined,
      spawn: () => new FakeChild(),
    })
    t.start({ mode: 'quick', port: 7420 })
    await settle()
    expect(t.state).toMatchObject({
      status: 'failed',
      error: 'The tunnel download did not match.',
    })
  })
})
