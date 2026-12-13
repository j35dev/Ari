import {
  BOT_ROUTINE_MIN_EVERY_MS,
  botIdSchema,
  type BotRoutine,
  type BotRoutineInput,
  type BotSchedule,
  type BotWatcher,
} from './bots'

export type EveryUnit = 'minutes' | 'hours' | 'days'
export type WatchKind = 'none' | BotWatcher['kind']

/** The routine dialog's fields, all as the text the inputs hold. */
export interface RoutineForm {
  name: string
  prompt: string
  kind: BotSchedule['kind']
  everyValue: string
  everyUnit: EveryUnit
  /** `HH:MM` for a daily routine. */
  time: string
  /** Weekdays a daily routine runs on, 0 for Sunday; empty means every day. */
  days: number[]
  /** `YYYY-MM-DD` and `HH:MM` for a one-off. */
  date: string
  onceTime: string
  /** For an `after` (chained) routine: the upstream bot id and optional routine id. */
  sourceBotId: string
  sourceRoutineId: string
  /** Optional zero-token change watcher attached to scheduled routines. */
  watchKind: WatchKind
  watchTarget: string
  quiet: boolean
}

export type RoutineField = 'name' | 'prompt' | 'every' | 'time' | 'once' | 'after' | 'watch'
export type RoutineErrors = Partial<Record<RoutineField, string>>

const UNIT_MS: Record<EveryUnit, number> = { minutes: 60_000, hours: 3_600_000, days: 86_400_000 }
const TIME = /^([01]\d|2[0-3]):[0-5]\d$/
const pad = (n: number): string => String(n).padStart(2, '0')

function localDate(at: number): string {
  const date = new Date(at)
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
}

function localTime(at: number): string {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

export function emptyRoutineForm(now: number): RoutineForm {
  const inAnHour = now + 3_600_000
  return {
    name: '',
    prompt: '',
    kind: 'daily',
    everyValue: '1',
    everyUnit: 'hours',
    time: '09:00',
    days: [1, 2, 3, 4, 5],
    date: localDate(inAnHour),
    onceTime: localTime(inAnHour),
    sourceBotId: '',
    sourceRoutineId: '',
    watchKind: 'none',
    watchTarget: '',
    quiet: false,
  }
}

export function routineFormOf(routine: BotRoutine, now: number): RoutineForm {
  const form = { ...emptyRoutineForm(now), name: routine.name, prompt: routine.prompt }
  form.kind = routine.schedule.kind
  form.quiet = routine.quiet
  if (routine.watch) {
    form.watchKind = routine.watch.kind
    form.watchTarget = routine.watch.target
  }
  if (routine.schedule.kind === 'every') {
    const ms = routine.schedule.everyMs
    const unit: EveryUnit =
      ms % UNIT_MS.days === 0 ? 'days' : ms % UNIT_MS.hours === 0 ? 'hours' : 'minutes'
    form.everyUnit = unit
    form.everyValue = String(Math.round(ms / UNIT_MS[unit]))
  } else if (routine.schedule.kind === 'daily') {
    form.time = routine.schedule.time
    form.days = [...routine.schedule.days]
  } else if (routine.schedule.kind === 'after') {
    form.sourceBotId = routine.schedule.sourceBotId
    form.sourceRoutineId = routine.schedule.sourceRoutineId ?? ''
  } else {
    form.date = localDate(routine.schedule.at)
    form.onceTime = localTime(routine.schedule.at)
  }
  return form
}

/**
 * Checks the dialog's fields against what the contract accepts and builds the
 * routine to save. Errors are keyed by field so each sits under its input.
 */
export function validateRoutine(
  form: RoutineForm,
  now: number,
): { ok: true; routine: BotRoutineInput } | { ok: false; errors: RoutineErrors } {
  const errors: RoutineErrors = {}
  const name = form.name.trim()
  const prompt = form.prompt.trim()
  if (name === '') errors.name = 'Give the routine a name.'
  else if (name.length > 60) errors.name = 'Keep the name under 60 characters.'
  if (prompt === '') errors.prompt = 'Say what the bot should do.'

  let schedule: BotSchedule | null = null
  if (form.kind === 'every') {
    const value = Number(form.everyValue)
    if (!Number.isInteger(value) || value < 1) errors.every = 'Enter a whole number.'
    else if (value * UNIT_MS[form.everyUnit] < BOT_ROUTINE_MIN_EVERY_MS)
      errors.every = `The shortest interval is ${BOT_ROUTINE_MIN_EVERY_MS / 60_000} minutes.`
    else schedule = { kind: 'every', everyMs: value * UNIT_MS[form.everyUnit] }
  } else if (form.kind === 'daily') {
    if (!TIME.test(form.time)) errors.time = 'Enter a time as HH:MM.'
    else
      schedule = {
        kind: 'daily',
        time: form.time,
        // Every day is stored as no days at all.
        days: form.days.length === 7 ? [] : [...new Set(form.days)].sort((a, b) => a - b),
      }
  } else if (form.kind === 'after') {
    if (!botIdSchema.safeParse(form.sourceBotId).success) {
      errors.after = 'Pick the bot whose finished run should trigger this routine.'
    } else {
      schedule = {
        kind: 'after',
        sourceBotId: form.sourceBotId,
        sourceRoutineId: form.sourceRoutineId.trim() || null,
      }
    }
  } else {
    const at = new Date(`${form.date}T${form.onceTime}`).getTime()
    if (!TIME.test(form.onceTime) || Number.isNaN(at)) errors.once = 'Enter a date and a time.'
    else if (at <= now) errors.once = 'Pick a time that has not passed.'
    else schedule = { kind: 'once', at }
  }

  let watch: BotWatcher | null = null
  if (form.watchKind !== 'none' && (form.kind === 'every' || form.kind === 'daily')) {
    const target = form.watchTarget.trim()
    if (!target) {
      errors.watch =
        form.watchKind === 'url'
          ? 'Enter a URL to watch.'
          : form.watchKind === 'file'
            ? 'Enter a file path to watch.'
            : 'Enter a command to check.'
    } else if (form.watchKind === 'url' && !/^https?:\/\//i.test(target)) {
      errors.watch = 'URL must start with http:// or https://.'
    } else {
      watch = { kind: form.watchKind, target }
    }
  }

  if (schedule === null || Object.keys(errors).length > 0) return { ok: false, errors }
  return {
    ok: true,
    routine: {
      name,
      prompt,
      schedule,
      ...(watch ? { watch } : {}),
      quiet: form.quiet,
    },
  }
}
