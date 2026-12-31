// @vitest-environment node
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { c } from 'tar'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { CcusageTool, type CcusageToolOptions } from './tool'

let root: string
let now: number
/** What the pretend registry serves as the latest release. */
let release: { version: string; archive: Buffer; integrity: string }
const requests: string[] = []

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-ccusage-'))
  now = 1_000_000_000_000
  requests.length = 0
  await publish('20.1.6')
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

async function publish(version: string, program = 'ccusage'): Promise<void> {
  const source = join(root, 'source')
  await rm(source, { recursive: true, force: true })
  await mkdir(join(source, 'package', 'bin'), { recursive: true })
  await writeFile(join(source, 'package', 'bin', program), `program ${version}`)
  await writeFile(join(source, 'package', 'package.json'), '{}')
  const file = join(root, 'package.tgz')
  await c({ gzip: true, file, cwd: source }, ['package'])
  const archive = await readFile(file)
  release = {
    version,
    archive,
    integrity: `sha512-${createHash('sha512').update(archive).digest('base64')}`,
  }
}

const registry = (async (input: string | URL | Request) => {
  const url = input instanceof Request ? input.url : String(input)
  requests.push(url)
  return url.endsWith('/latest')
    ? Response.json({ version: release.version, dist: { integrity: release.integrity } })
    : new Response(new Uint8Array(release.archive))
}) as typeof fetch

function tool(options: Partial<CcusageToolOptions> = {}): CcusageTool {
  return new CcusageTool({
    dir: join(root, 'tool'),
    platform: 'linux',
    arch: 'x64',
    fetch: registry,
    now: () => now,
    tryRun: () => Promise.resolve(),
    ...options,
  })
}

const contents = async (path: string | null): Promise<string> => readFile(path ?? '', 'utf8')

it('downloads the published program once, then starts from disk without the network', async () => {
  const first = tool()
  const [a, b] = await Promise.all([first.ensure(), first.ensure()])
  expect(await contents(a)).toBe('program 20.1.6')
  expect(b).toBe(a)
  expect(requests).toEqual([
    'https://registry.npmjs.org/@ccusage/ccusage-linux-x64/latest',
    'https://registry.npmjs.org/@ccusage/ccusage-linux-x64/-/ccusage-linux-x64-20.1.6.tgz',
  ])

  expect(await tool({ fetch: () => Promise.reject(new Error('offline')) }).ensure()).toBe(a)
})

it('picks the Windows program', async () => {
  await publish('20.1.6', 'ccusage.exe')
  expect(await contents(await tool({ platform: 'win32' }).ensure())).toBe('program 20.1.6')
})

it.each([
  ['the archive does not match its hash', () => void (release.integrity = 'sha512-AAAA')],
  ['the version is not a version', () => void (release.version = '../../elsewhere')],
])('installs nothing when %s', async (_name, spoil) => {
  spoil()
  expect(await tool().ensure()).toBeNull()
  expect(await readdir(join(root, 'tool')).catch(() => [])).toEqual([])
})

it('installs nothing when the program does not start here, or has no build for this machine', async () => {
  const tryRun = vi.fn(() => Promise.reject(new Error('ENOENT')))
  expect(await tool({ tryRun }).ensure()).toBeNull()
  expect(await readdir(join(root, 'tool'))).toEqual([])

  requests.length = 0
  expect(await tool({ platform: 'freebsd' }).ensure()).toBeNull()
  expect(requests).toEqual([])
})

it('tries a download that failed again after an hour, not for every report', async () => {
  const lost = vi.fn(() => Promise.reject(new Error('offline')))
  const usage = tool({ fetch: lost })
  expect(await usage.ensure()).toBeNull()
  expect(await usage.ensure()).toBeNull()
  expect(lost).toHaveBeenCalledOnce()
  now += 60 * 60_000
  await usage.ensure()
  expect(lost).toHaveBeenCalledTimes(2)
})

it('looks for a new release twice a day and keeps the one in use beside it', async () => {
  const kept = tool()
  const old = await kept.ensure()
  await publish('20.2.0')
  requests.length = 0

  now += 11 * 60 * 60_000
  await kept.update()
  expect(requests).toEqual([])

  now += 60 * 60_000
  await kept.update()
  expect(await contents(await kept.ensure())).toBe('program 20.2.0')
  expect(await contents(old)).toBe('program 20.1.6')

  await publish('20.3.0')
  now += 12 * 60 * 60_000
  await kept.update()
  expect((await readdir(join(root, 'tool'))).sort()).toEqual(['20.2.0', '20.3.0', 'installed.json'])
})

it('keeps the working program when an update fails', async () => {
  const old = await tool().ensure()
  await publish('20.2.0')
  now += 24 * 60 * 60_000
  await tool({ fetch: () => Promise.reject(new Error('offline')) }).update()
  await tool({ tryRun: () => Promise.reject(new Error('broken release')) }).update()
  expect(await tool().ensure()).toBe(old)
  expect(await contents(old)).toBe('program 20.1.6')
})

it('downloads a discarded or deleted program again', async () => {
  const kept = tool()
  const path = await kept.ensure()
  await writeFile(path ?? '', 'damaged')
  await kept.discard()
  expect(await contents(await kept.ensure())).toBe('program 20.1.6')

  await rm(path ?? '')
  expect(await contents(await kept.ensure())).toBe('program 20.1.6')
})
