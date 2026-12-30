// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { InstallEvent, runInstall } from '@ari/providers/install'
import { CcusageReports } from './reports'

const MINUTE = 60_000
const report = (cost: number): string =>
  JSON.stringify({ daily: [{ period: '2026-01-02', totalCost: cost }] })

let root: string
let now: number
/** Commands started so far, and how each one ends. */
let started: string[][]
let answer: (argv: readonly string[]) => InstallEvent[]
const tool = {
  ensure: vi.fn<() => Promise<string | null>>(),
  update: vi.fn<() => Promise<void>>(),
  discard: vi.fn<() => Promise<void>>(),
}

const exit = (code: number, timedOut = false): InstallEvent => ({
  type: 'exit',
  code,
  signal: null,
  durationMs: 1,
  truncated: false,
  timedOut,
})
const prints = (text: string): InstallEvent[] => [
  { type: 'progress', line: { stream: 'stderr', text: 'noise' } },
  { type: 'progress', line: { stream: 'stdout', text } },
  exit(0),
]
const cannotStart: InstallEvent[] = [{ type: 'failed', reason: 'ENOENT', durationMs: 1 }]

const run: typeof runInstall = (argv, onEvent) => {
  started.push([...argv])
  const events = answer(argv)
  return {
    done: Promise.resolve().then(() => events.forEach(onEvent)),
    cancel: () => Promise.resolve(),
  }
}

/** A new instance is a restarted app: it shares only the file. */
const reports = (): CcusageReports =>
  new CcusageReports({ file: join(root, 'daily.json'), tool, run, now: () => now })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-usage-'))
  now = 1_000_000_000_000
  started = []
  answer = () => prints(report(1))
  tool.ensure.mockReset().mockResolvedValue('/tool/ccusage')
  tool.update.mockReset().mockResolvedValue()
  tool.discard.mockReset().mockResolvedValue()
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

it('has nothing saved at first, then shares one scan between callers', async () => {
  const usage = reports()
  expect(await usage.saved()).toBeNull()
  expect(started).toEqual([])

  const [a, b] = await Promise.all([usage.daily(), usage.daily()])
  expect(a).toEqual({ ok: true, output: report(1), error: null, at: now })
  expect(b).toEqual(a)
  expect(started).toEqual([['/tool/ccusage', 'daily', '--json']])
  expect(tool.update).toHaveBeenCalledOnce()
})

it('keeps the report across a restart and scans again only once it is stale', async () => {
  await reports().daily()
  const scannedAt = now
  answer = () => prints(report(2))

  now += 9 * MINUTE
  const restarted = reports()
  expect(await restarted.daily()).toMatchObject({ output: report(1), at: scannedAt })
  expect(started).toHaveLength(1)

  now += MINUTE
  expect(await restarted.saved()).toMatchObject({ output: report(1), at: scannedAt })
  expect(await restarted.daily()).toMatchObject({ output: report(2), at: now })
  expect(await reports().saved()).toMatchObject({ output: report(2), at: now })
})

it('scans again when the saved report is from the future', async () => {
  await reports().daily()
  now -= 60 * MINUTE
  await reports().daily()
  expect(started).toHaveLength(2)
})

it.each([
  ['cut short', '{"version":1,"at":999999999999,"output":"{'],
  ['not a report', JSON.stringify({ version: 1, at: 999_999_999_999, output: '{"daily":3}' })],
  ['from another version', JSON.stringify({ version: 2, at: 999_999_999_999, output: report(9) })],
  ['empty', 'null'],
])('ignores a saved file that is %s and replaces it', async (_name, text) => {
  await writeFile(join(root, 'daily.json'), text)
  const usage = reports()
  expect(await usage.saved()).toBeNull()
  expect(await usage.daily()).toMatchObject({ ok: true, output: report(1) })
  expect(await reports().saved()).toMatchObject({ output: report(1) })
})

it('runs through npx when there is no native program', async () => {
  tool.ensure.mockResolvedValue(null)
  answer = () => prints(`npm notice\n${report(3)}`)
  expect(await reports().daily()).toMatchObject({ ok: true })
  expect(started).toEqual([
    ['npx', '--prefer-offline', '-y', 'ccusage@latest', 'daily', '--json'],
  ])
})

it('runs through npx, and drops the native program, when it does not start', async () => {
  answer = ([program]) => (program === 'npx' ? prints(report(3)) : cannotStart)
  expect(await reports().daily()).toMatchObject({ ok: true, output: report(3) })
  expect(tool.discard).toHaveBeenCalledOnce()
})

it.each([
  ['nothing can start', () => cannotStart, /Check your connection/],
  ['ccusage fails', () => [exit(1)], 'Could not read local usage.'],
  ['the scan times out', () => [exit(1, true)], 'Loading usage timed out.'],
  ['the output is unreadable', () => prints('{"daily":'), /could not read/],
])('says so, and keeps the last report, when %s', async (_name, fails, message) => {
  await reports().daily()
  const file = await readFile(join(root, 'daily.json'), 'utf8')
  now += 60 * MINUTE
  answer = fails

  const usage = reports()
  const result = await usage.daily()
  expect(result).toMatchObject({ ok: false, at: null })
  expect(result.error).toMatch(message)
  expect(await usage.saved()).toMatchObject({ ok: true, output: report(1) })
  expect(await readFile(join(root, 'daily.json'), 'utf8')).toBe(file)

  answer = () => prints(report(4))
  expect(await usage.daily()).toMatchObject({ ok: true, output: report(4) })
})

it('never runs two scans at once', async () => {
  let running = 0
  let most = 0
  const slow: typeof runInstall = (_argv, onEvent) => {
    most = Math.max(most, ++running)
    return {
      done: new Promise((resolve) => setTimeout(resolve, 5)).then(() => {
        running--
        prints(report(1)).forEach(onEvent)
      }),
      cancel: () => Promise.resolve(),
    }
  }
  const usage = new CcusageReports({ file: join(root, 'daily.json'), tool, run: slow })
  await Promise.all([usage.daily(), usage.scan('monthly'), usage.scan('blocks')])
  expect(most).toBe(1)
})
