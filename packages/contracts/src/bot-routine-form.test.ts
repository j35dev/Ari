import { describe, expect, it } from 'vitest'
import { emptyRoutineForm, routineFormOf, validateRoutine } from './bot-routine-form'
import type { BotRoutine } from './bots'

const NOW = new Date(2026, 11, 9, 12, 0).getTime()
const base = { ...emptyRoutineForm(NOW), name: 'Sweep', prompt: 'Sweep the pull requests.' }

describe('validateRoutine', () => {
  it('requires a name and a prompt', () => {
    const result = validateRoutine(emptyRoutineForm(NOW), NOW)
    expect(result).toEqual({
      ok: false,
      errors: { name: 'Give the routine a name.', prompt: 'Say what the bot should do.' },
    })
  })

  it('builds a daily routine, storing every day as no days', () => {
    expect(validateRoutine({ ...base, kind: 'daily', time: '09:00', days: [5, 1] }, NOW)).toEqual({
      ok: true,
      routine: {
        name: 'Sweep',
        prompt: 'Sweep the pull requests.',
        schedule: { kind: 'daily', time: '09:00', days: [1, 5] },
        quiet: false,
      },
    })
    const all = validateRoutine({ ...base, days: [0, 1, 2, 3, 4, 5, 6] }, NOW)
    expect(all.ok && all.routine.schedule).toEqual({ kind: 'daily', time: '09:00', days: [] })
  })

  it('rejects a malformed time', () => {
    const result = validateRoutine({ ...base, kind: 'daily', time: '25:00' }, NOW)
    expect(result).toEqual({ ok: false, errors: { time: 'Enter a time as HH:MM.' } })
  })

  it('holds an interval to whole numbers and the five minute floor', () => {
    const every = { ...base, kind: 'every' as const }
    expect(validateRoutine({ ...every, everyValue: '2', everyUnit: 'hours' }, NOW)).toMatchObject({
      ok: true,
      routine: { schedule: { kind: 'every', everyMs: 7_200_000 } },
    })
    expect(validateRoutine({ ...every, everyValue: '3', everyUnit: 'minutes' }, NOW)).toEqual({
      ok: false,
      errors: { every: 'The shortest interval is 5 minutes.' },
    })
    for (const everyValue of ['', '0', '1.5', 'soon'])
      expect(validateRoutine({ ...every, everyValue }, NOW)).toEqual({
        ok: false,
        errors: { every: 'Enter a whole number.' },
      })
  })

  it('refuses a one-off in the past', () => {
    const once = { ...base, kind: 'once' as const }
    expect(validateRoutine({ ...once, date: '2026-12-09', onceTime: '11:00' }, NOW)).toEqual({
      ok: false,
      errors: { once: 'Pick a time that has not passed.' },
    })
    expect(validateRoutine({ ...once, date: '', onceTime: '11:00' }, NOW)).toEqual({
      ok: false,
      errors: { once: 'Enter a date and a time.' },
    })
    const later = validateRoutine(
      { ...once, date: '2026-12-10', onceTime: '18:00', quiet: true },
      NOW,
    )
    expect(later).toMatchObject({
      ok: true,
      routine: {
        quiet: true,
        schedule: { kind: 'once', at: new Date(2026, 11, 10, 18, 0).getTime() },
      },
    })
  })

  it('validates chained after routines and zero-token watchers', () => {
    const chained = validateRoutine({ ...base, kind: 'after', sourceBotId: 'bot_research1' }, NOW)
    expect(chained).toMatchObject({
      ok: true,
      routine: { schedule: { kind: 'after', sourceBotId: 'bot_research1', sourceRoutineId: null } },
    })

    const badAfter = validateRoutine({ ...base, kind: 'after', sourceBotId: '' }, NOW)
    expect(badAfter.ok).toBe(false)

    const watched = validateRoutine(
      {
        ...base,
        kind: 'every',
        everyValue: '30',
        everyUnit: 'minutes',
        watchKind: 'url',
        watchTarget: 'https://example.com/jobs',
      },
      NOW,
    )
    expect(watched).toMatchObject({
      ok: true,
      routine: { watch: { kind: 'url', target: 'https://example.com/jobs' } },
    })

    const badWatch = validateRoutine(
      { ...base, kind: 'every', watchKind: 'url', watchTarget: 'not-a-url' },
      NOW,
    )
    expect(badWatch.ok).toBe(false)
  })
})

describe('routineFormOf', () => {
  it('round-trips a saved routine through the form', () => {
    for (const schedule of [
      { kind: 'every', everyMs: 90 * 60_000 },
      { kind: 'every', everyMs: 2 * 86_400_000 },
      { kind: 'daily', time: '02:00', days: [1, 3] },
      { kind: 'once', at: new Date(2026, 11, 24, 7, 30).getTime() },
    ] as const) {
      const routine = routineFixture({ schedule: { ...schedule } as never, quiet: true })
      const result = validateRoutine(routineFormOf(routine, NOW), NOW)
      expect(result.ok && result.routine.schedule).toEqual(schedule)
      expect(result.ok && result.routine.quiet).toBe(true)
    }
  })
})

function routineFixture(patch: Partial<BotRoutine> = {}): BotRoutine {
  return {
    id: 'rt_morning',
    botId: 'bot_scout01',
    name: 'Morning PR sweep',
    prompt: 'Sweep the pull requests.',
    schedule: { kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] },
    enabled: true,
    quiet: false,
    nextAt: null,
    consecutiveFailures: 0,
    disabledReason: null,
    createdAt: 1,
    ...patch,
  }
}
