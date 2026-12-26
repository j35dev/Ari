import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  BOT_ROUTINE_MAX_FAILURES,
  BOT_ROUTINE_MAX_PER_BOT,
  BOT_RUN_HISTORY,
  type BotRoutine,
  type BotRun,
  type BotSchedule,
} from '@ari/contracts/bots'
import {
  afterOutcome,
  BotRoutines,
  BotRuns,
  durationNote,
  firstFireAt,
  isDue,
  isQuietReply,
  nextFireAt,
  rearm,
  routinePrompt,
  soonestFire,
} from './bot-routines'

const HOUR = 3_600_000
const local = (y: number, m: number, d: number, h = 0, min = 0) => new Date(y, m - 1, d, h, min).getTime()

function routine(patch: Partial<BotRoutine> = {}): BotRoutine {
  return {
    id: 'r001',
    botId: 'bot_abcdef',
    name: 'Check',
    prompt: 'Check things',
    schedule: { kind: 'every', everyMs: HOUR },
    enabled: true,
    quiet: false,
    nextAt: 1000,
    consecutiveFailures: 0,
    disabledReason: null,
    createdAt: 0,
    ...patch,
  }
}

it('every: keeps its phase and never returns a past slot', () => {
  const schedule = { kind: 'every', everyMs: HOUR } as const
  expect(nextFireAt(schedule, 5000)).toBe(5000 + HOUR)
  expect(nextFireAt(schedule, 1000, 1000)).toBe(1000 + HOUR)
  // Fired 10 minutes late: the next slot is still on the original grid.
  expect(nextFireAt(schedule, 1000 + 600_000, 1000)).toBe(1000 + HOUR)
  // Ari was closed for 7.5 hours: one next slot, in the future.
  expect(nextFireAt(schedule, 1000 + 7.5 * HOUR, 1000)).toBe(1000 + 8 * HOUR)
  expect(nextFireAt(schedule, 500, 1000)).toBe(1000)
})

it('daily: fires at the local time on the chosen weekdays', () => {
  // 2026-12-09 is a Wednesday.
  const everyDay: BotSchedule = { kind: 'daily', time: '09:00', days: [] }
  expect(nextFireAt(everyDay, local(2026, 12, 9, 8))).toBe(local(2026, 12, 9, 9))
  expect(nextFireAt(everyDay, local(2026, 12, 9, 9))).toBe(local(2026, 12, 10, 9))
  expect(nextFireAt(everyDay, local(2026, 12, 31, 23, 30))).toBe(local(2027, 1, 1, 9))
  const weekdays: BotSchedule = { kind: 'daily', time: '18:30', days: [1, 5] }
  expect(nextFireAt(weekdays, local(2026, 12, 9, 8))).toBe(local(2026, 12, 11, 18, 30))
  expect(nextFireAt(weekdays, local(2026, 12, 11, 18, 30))).toBe(local(2026, 12, 14, 18, 30))
  // The same weekday a week on, when today's slot has passed.
  const wednesdays: BotSchedule = { kind: 'daily', time: '07:00', days: [3] }
  expect(nextFireAt(wednesdays, local(2026, 12, 9, 8))).toBe(local(2026, 12, 16, 7))
})

it('once: fires once, even when its time passed while Ari was closed', () => {
  const schedule = { kind: 'once', at: 5000 } as const
  expect(nextFireAt(schedule, 4000)).toBe(5000)
  expect(nextFireAt(schedule, 5000)).toBeNull()
  expect(firstFireAt(schedule, 9000)).toBe(5000)
  const due = routine({ schedule, nextAt: 5000 })
  expect(isDue(due, 9000)).toBe(true)
  expect(rearm(due, 9000)).toMatchObject({ enabled: false, nextAt: null })
})

it('a missed window fires once on wake and then re-arms into the future', () => {
  const start = routine({ nextAt: 1000 })
  const wake = 1000 + 30 * HOUR + 5
  let fires = 0
  let current = start
  while (isDue(current, wake)) {
    fires++
    current = rearm(current, wake)
  }
  expect(fires).toBe(1)
  expect(current.nextAt).toBe(1000 + 31 * HOUR)
  expect(isDue(routine({ enabled: false }), wake)).toBe(false)
  expect(isDue(routine({ nextAt: null }), wake)).toBe(false)
  const daily = routine({ schedule: { kind: 'daily', time: '09:00', days: [] }, nextAt: local(2026, 12, 1, 9) })
  expect(rearm(daily, local(2026, 12, 9, 12)).nextAt).toBe(local(2026, 12, 10, 9))
})

it('switches a routine off after a run of failures, with the reason', () => {
  let current = routine()
  for (let i = 1; i < BOT_ROUTINE_MAX_FAILURES; i++) {
    current = afterOutcome(current, 'failed', 'boom')
    expect(current).toMatchObject({ enabled: true, consecutiveFailures: i, disabledReason: null })
  }
  expect(afterOutcome(current, 'completed')).toMatchObject({ consecutiveFailures: 0, enabled: true })
  const off = afterOutcome(current, 'failed', 'rate limited')
  expect(off).toMatchObject({ enabled: false, nextAt: null, consecutiveFailures: BOT_ROUTINE_MAX_FAILURES })
  expect(off.disabledReason).toMatch(/5 failed runs in a row: rate limited/)
  expect(afterOutcome(current, 'failed', 'x'.repeat(400)).disabledReason?.length).toBeLessThanOrEqual(200)
})

it('finds the soonest fire, words the routine prompt and reads the quiet marker', () => {
  expect(soonestFire([routine({ nextAt: 9 }), routine({ nextAt: 4 }), routine({ nextAt: 1, enabled: false })])).toBe(4)
  expect(soonestFire([])).toBeNull()
  const loud = routinePrompt({ name: 'Morning', prompt: 'Summarise PRs', quiet: false })
  expect(loud).toMatch(/^\[Routine "Morning": Ari sent this on its schedule/)
  expect(loud).toMatch(/Summarise PRs$/)
  expect(loud).not.toContain('[quiet]')
  expect(routinePrompt({ name: 'Watch', prompt: 'Look', quiet: true })).toContain('reply with exactly [quiet]')
  expect(isQuietReply(' [quiet]\n')).toBe(true)
  expect(isQuietReply('[QUIET]')).toBe(true)
  expect(isQuietReply('Nothing new. [quiet]')).toBe(false)
  expect(isQuietReply(null)).toBe(false)
  expect(durationNote(0, 42_000)).toBe('42s')
  expect(durationNote(0, 125_000)).toBe('2m 5s')
})

let dir: string
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-routines-'))
})
afterEach(async () => {
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

it('stores routines: add, pause, resume, reschedule, remove, cap', async () => {
  let now = 10_000
  const routines = new BotRoutines(join(dir, 'routines.json'), 'bot_abcdef', () => now)
  const added = await routines.add({ name: 'Hourly', prompt: 'Go', schedule: { kind: 'every', everyMs: HOUR } })
  expect(added).toMatchObject({ enabled: true, quiet: false, nextAt: 10_000 + HOUR, botId: 'bot_abcdef' })
  await expect(
    routines.add({ name: 'Fast', prompt: 'Go', schedule: { kind: 'every', everyMs: 1000 } }),
  ).rejects.toThrow()

  const failing = await routines.change(added.id, (r) => ({ ...r, consecutiveFailures: 3, enabled: false, nextAt: null, disabledReason: 'Switched off' }))
  expect(failing?.disabledReason).toBe('Switched off')
  now = 50_000
  const resumed = await routines.update(added.id, { enabled: true })
  expect(resumed).toMatchObject({ enabled: true, nextAt: 50_000 + HOUR, consecutiveFailures: 0, disabledReason: null })
  const paused = await routines.update(added.id, { enabled: false })
  expect(paused).toMatchObject({ enabled: false, nextAt: null, disabledReason: null })
  const renamed = await routines.update(added.id, { name: 'Renamed' })
  expect(renamed).toMatchObject({ name: 'Renamed', enabled: false, nextAt: null })
  const daily = await routines.update(added.id, { enabled: true, schedule: { kind: 'daily', time: '09:00', days: [] } })
  expect(daily.nextAt).toBeGreaterThan(now)
  await expect(routines.update('nope', { name: 'x' })).rejects.toThrow(/no longer exists/)
  expect(await routines.remove(added.id)).toBe(true)
  expect(await routines.remove(added.id)).toBe(false)
  for (let i = 0; i < BOT_ROUTINE_MAX_PER_BOT; i++)
    await routines.add({ name: `R${String(i)}`, prompt: 'Go', schedule: { kind: 'once', at: 1 } })
  await expect(
    routines.add({ name: 'Over', prompt: 'Go', schedule: { kind: 'once', at: 1 } }),
  ).rejects.toThrow(/at most/)
})

it('keeps a capped, newest-first run history and closes runs a crash left open', async () => {
  const runs = new BotRuns(join(dir, 'runs.json'))
  const run = (i: number, outcome: BotRun['outcome'] = 'completed'): BotRun => ({
    id: `run${String(i).padStart(3, '0')}`,
    botId: 'bot_abcdef',
    routineId: 'r001',
    name: 'Check',
    startedAt: i,
    endedAt: outcome === 'running' ? null : i + 1,
    outcome,
    detail: null,
    turnId: null,
  })
  for (let i = 0; i < BOT_RUN_HISTORY + 5; i++) await runs.record(run(i))
  const list = await runs.list()
  expect(list).toHaveLength(BOT_RUN_HISTORY)
  expect(list[0]?.id).toBe('run054')
  await runs.record(run(100, 'running'))
  await runs.record({ ...run(100, 'running'), detail: 'x'.repeat(900) })
  expect((await runs.list())[0]?.detail?.length).toBeLessThanOrEqual(300)
  expect(await runs.list()).toHaveLength(BOT_RUN_HISTORY)
  expect(await runs.closeStale(500)).toBe(1)
  expect((await runs.list())[0]).toMatchObject({ outcome: 'failed', endedAt: 500 })
})
