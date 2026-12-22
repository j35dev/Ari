import type { BotMood, BotRoutine, BotRun, BotSchedule, BotView } from './bots'

/** What a bot's face and dot are read from, on the desktop or a phone. */
type BotState = Pick<BotView, 'status' | 'unread' | 'line' | 'nextRunAt'>

/** The face a roster row wears: status first, then whether it is resting or has news. */
export function moodOf(view: BotState): BotMood {
  switch (view.status) {
    case 'needs-you':
      return 'need'
    case 'working':
      return 'work'
    case 'error':
      return 'sleep'
    default:
      if (view.unread) return 'done'
      return view.line === null && view.nextRunAt !== null ? 'sleep' : 'idle'
  }
}

/** The `.ari-status` dot for a bot, or null when it is simply idle. */
export function statusDot(view: BotState): 'attention' | 'working' | 'error' | 'done' | null {
  if (view.status === 'needs-you') return 'attention'
  if (view.status === 'working') return 'working'
  if (view.status === 'error') return 'error'
  return view.unread ? 'done' : null
}

const pad = (n: number): string => String(n).padStart(2, '0')

/** `09:00`, local. */
export function clock(at: number): string {
  const date = new Date(at)
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`
}

function dayStart(at: number): number {
  const date = new Date(at)
  date.setHours(0, 0, 0, 0)
  return date.getTime()
}

export function isSameDay(a: number, b: number): boolean {
  return dayStart(a) === dayStart(b)
}

/** `today 09:00`, `tomorrow 09:00`, `yesterday 09:00`, else `12 Dec 09:00`. */
export function dayClock(at: number, now: number): string {
  const days = Math.round((dayStart(at) - dayStart(now)) / 86_400_000)
  const day =
    days === 0
      ? 'today'
      : days === 1
        ? 'tomorrow'
        : days === -1
          ? 'yesterday'
          : new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short' })
  return `${day} ${clock(at)}`
}

/** `now`, `12m`, `2h`, `1d`: how long ago, for a roster row. */
export function ago(at: number, now: number): string {
  const minutes = Math.floor(Math.max(0, now - at) / 60_000)
  if (minutes < 1) return 'now'
  if (minutes < 60) return `${minutes}m`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h`
  return `${Math.floor(hours / 24)}d`
}

/** `45s`, `2m 04s`, `1h 12m`. */
export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000))
  if (seconds < 60) return `${seconds}s`
  const minutes = Math.floor(seconds / 60)
  if (minutes < 60) return `${minutes}m ${pad(seconds % 60)}s`
  return `${Math.floor(minutes / 60)}h ${pad(minutes % 60)}m`
}

const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'] as const

function everyText(ms: number): string {
  const minutes = Math.round(ms / 60_000)
  if (minutes % 1440 === 0) return minutes === 1440 ? 'Every day' : `Every ${minutes / 1440} days`
  if (minutes % 60 === 0) return minutes === 60 ? 'Every hour' : `Every ${minutes / 60} hours`
  return `Every ${minutes} minutes`
}

/** A schedule in a few words: `Weekdays 09:00`, `Every 2 hours`, `Once, tomorrow 18:00`, `After another bot`. */
export function scheduleText(schedule: BotSchedule, now: number, sourceBotName?: string): string {
  if (schedule.kind === 'every') return everyText(schedule.everyMs)
  if (schedule.kind === 'once') return `Once, ${dayClock(schedule.at, now)}`
  if (schedule.kind === 'after')
    return sourceBotName ? `After ${sourceBotName}` : 'After another bot'
  const days = [...new Set(schedule.days)].sort((a, b) => a - b)
  if (days.length === 0 || days.length === 7) return `Every day ${schedule.time}`
  if (days.join() === '1,2,3,4,5') return `Weekdays ${schedule.time}`
  if (days.join() === '0,6') return `Weekends ${schedule.time}`
  return `${days.map((day) => DAY_NAMES[day]).join(', ')} ${schedule.time}`
}

/** A routine's second line: its schedule, then whether it is paused, watched, quiet or due. */
export function routineLine(routine: BotRoutine, now: number, sourceBotName?: string): string {
  const schedule = scheduleText(routine.schedule, now, sourceBotName)
  const watch = routine.watch ? ` · Watches ${routine.watch.kind}` : ''
  if (!routine.enabled) return `${schedule}${watch}. ${routine.disabledReason ?? 'Paused'}.`
  if (routine.schedule.kind === 'after') return `${schedule}. Runs automatically when it finishes.`
  if (routine.nextAt !== null)
    return `${schedule}${watch}. Next run ${dayClock(routine.nextAt, now)}.`
  return routine.quiet
    ? `${schedule}${watch}. Quiet unless something changed.`
    : `${schedule}${watch}.`
}

/** What a finished or running run says on the right of its row. */
export function runDetail(run: BotRun, now: number): string {
  if (run.outcome === 'running') return `Running, ${duration(now - run.startedAt)}`
  if (run.detail) return run.detail
  if (run.outcome === 'failed') return 'Failed'
  if (run.outcome === 'skipped') return 'Skipped'
  return run.endedAt === null ? 'Done' : duration(run.endedAt - run.startedAt)
}

export function runDot(run: BotRun): 'working' | 'done' | 'error' | 'stopped' {
  if (run.outcome === 'running') return 'working'
  if (run.outcome === 'failed') return 'error'
  return run.outcome === 'skipped' ? 'stopped' : 'done'
}

/** The one sentence under the Bots title: who is working, who needs you, what runs next. */
export function homeStatus(
  bots: readonly BotView[],
  now: number,
): { working: number; needsYou: number; nextRun: string | null } {
  const next = bots
    .map((view) => view.nextRunAt)
    .filter((at): at is number => at !== null)
    .sort((a, b) => a - b)[0]
  return {
    working: bots.filter((view) => view.status === 'working').length,
    needsYou: bots.filter((view) => view.status === 'needs-you').length,
    nextRun: next === undefined ? null : isSameDay(next, now) ? clock(next) : dayClock(next, now),
  }
}

/** The line under a bot's name in the roster and on its card. */
export function botLine(view: BotView, now: number, idle?: string): string {
  if (view.line) return view.line
  if (view.nextRunAt !== null) return `Next run ${dayClock(view.nextRunAt, now)}`
  // A card already shows the role above this line, so it passes its own idle text.
  return idle ?? (view.bot.role || 'Say hello')
}

/** What a bot waits for permission to do, from the tool it reached for. */
export function askedFor(toolName: string): string {
  const name = toolName.toLowerCase()
  if (/bash|shell|exec|command|terminal/.test(name)) return 'Wants to run a command'
  if (/edit|write|patch/.test(name)) return 'Wants to change a file'
  if (/fetch|browser|navigate|web/.test(name)) return 'Wants to open a web page'
  return `Wants to use ${toolName.replace(/[_-]+/g, ' ').trim()}`
}

export function plural(count: number, one: string, many = `${one}s`): string {
  return `${count} ${count === 1 ? one : many}`
}
