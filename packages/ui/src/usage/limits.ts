import type { BankedReset } from '@ari/contracts/usage-reset'

/** A usage limit as reported: a provider's short label, how full it is and when it resets. */
export interface UsageWindow {
  label: string
  usedPercent: number
  resetsAt: number | null
  /** The provider's own wording, when it gave no timestamp. */
  resetText?: string | undefined
}

export interface LimitName {
  /** "Weekly limit", as its row is titled. */
  title: string
  /** The model or service it covers, when it is not everything: "Opus". */
  scope: string | null
  /** "Weekly reset": which limit comes back. */
  reset: string
  /** "Week", for the closed pill. */
  short: string
}

const named = (word: string, short: string, scope: string | null): LimitName => ({
  title: `${word} limit`,
  scope,
  reset: `${word} reset`,
  short: scope ?? short,
})

/** The words for a limit, from the labels providers' windows carry ("5h", "Weekly · Opus"). */
export function limitName(label: string): LimitName {
  const [head = '', scope = null] = label.split(' · ')
  if (head === 'Weekly') return named('Weekly', 'Week', scope)
  if (head === 'Monthly') return named('Monthly', 'Month', scope)
  const span = /^(?:(.+) )?(\d+)([mhd])$/.exec(head)
  if (!span) return { title: label, scope: null, reset: 'Reset', short: '' }
  const [, owner = null, count = '', unit = 'h'] = span
  if (unit === 'd' && count === '7') return { ...named('Weekly', 'Week', owner), short: 'Week' }
  const word = `${count}-${{ m: 'minute', h: 'hour', d: 'day' }[unit]}`
  return { ...named(word, `${count}${unit}`, owner), short: `${count}${unit}` }
}

/** At this much used, a limit is worth pointing at. */
export const LIMIT_NEAR = 75
export const LIMIT_CRITICAL = 90

export type LimitLevel = 'calm' | 'near' | 'critical'
export function limitLevel(usedPercent: number): LimitLevel {
  return usedPercent >= LIMIT_CRITICAL ? 'critical' : usedPercent >= LIMIT_NEAR ? 'near' : 'calm'
}

/**
 * The limit a one-line summary shows: the 5-hour one, unless a longer limit is
 * nearly used up and further along, since that is the one that will stop work.
 */
export function headlineLimit<T extends UsageWindow>(windows: readonly T[]): T | undefined {
  const usual =
    windows.find((window) => /(?:^| )5h$/.test(window.label)) ??
    windows.find((window) => window.label === 'Weekly' || window.label.endsWith(' 7d')) ??
    windows[0]
  return windows.reduce<T | undefined>(
    (best, window) =>
      window.usedPercent >= LIMIT_NEAR && window.usedPercent > (best?.usedPercent ?? 0)
        ? window
        : best,
    usual,
  )
}

/** "2h 14m", "4d 6h", "3d": two units at most, and no empty one. */
export function timeLeft(ms: number): string {
  const minutes = Math.max(1, Math.ceil(ms / 60_000))
  if (minutes < 60) return `${minutes}m`
  const [big, small, units] =
    minutes < 1440
      ? [Math.floor(minutes / 60), minutes % 60, 'hm']
      : [Math.floor(minutes / 1440), Math.floor((minutes % 1440) / 60), 'dh']
  return small === 0 ? `${big}${units[0]}` : `${big}${units[0]} ${small}${units[1]}`
}

function dayDistance(at: number, now: number): number {
  return Math.round(
    (new Date(at).setHours(0, 0, 0, 0) - new Date(now).setHours(0, 0, 0, 0)) / 864e5,
  )
}

/** "today", "tomorrow", "Sat" or "Jan 4". */
export function dayOf(at: number, now: number): string {
  const days = dayDistance(at, now)
  if (days === 0) return 'today'
  if (days === 1) return 'tomorrow'
  return new Date(at).toLocaleDateString(
    undefined,
    days > 1 && days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' },
  )
}

function clockTime(at: number): string {
  return new Date(at).toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
}

/** When a limit comes back: the moment for the line, the countdown beside it. */
export function resetTime(
  window: Pick<UsageWindow, 'resetsAt' | 'resetText'>,
  now: number,
): { when: string; left: string | null } {
  const { resetsAt, resetText } = window
  if (resetsAt === null)
    // The time zone is the reader's own; "Dec 25 at 3pm (Europe/Lisbon)" says it for nothing.
    return { when: resetText?.replace(/\s*\([^)]*\)\s*$/, '') ?? 'time not reported', left: null }
  if (resetsAt <= now) return { when: 'due now', left: null }
  return {
    when: `${dayOf(resetsAt, now)}, ${clockTime(resetsAt)}`,
    left: `in ${timeLeft(resetsAt - now)}`,
  }
}

export type ResetGroup<T extends BankedReset = BankedReset> = T & { count: number }

/**
 * Banked resets, one entry per kind and expiry: the one that is spent first
 * leads, then the soonest to expire. A provider may list fewer than it counts;
 * the rest stay undated rather than borrowing a date or a kind.
 */
export function groupResets<T extends BankedReset>(
  listed: readonly T[] | undefined,
  count: number,
  soonest: number | null = null,
): ResetGroup<T | BankedReset>[] {
  const at = (reset: BankedReset): number => reset.expiresAt ?? Number.MAX_SAFE_INTEGER
  const known: (T | BankedReset)[] = listed?.length
    ? [...listed]
        .sort((a, b) => Number(b.next ?? false) - Number(a.next ?? false) || at(a) - at(b))
        .slice(0, count)
    : Array.from({ length: count }, () => ({ expiresAt: soonest }))
  while (known.length < count) known.push({ expiresAt: null })
  const groups: ResetGroup<T | BankedReset>[] = []
  for (const reset of known) {
    const same = groups.find(
      (group) =>
        group.expiresAt === reset.expiresAt &&
        group.kind === reset.kind &&
        group.title === reset.title,
    )
    if (same) same.count += 1
    else groups.push({ ...reset, count: 1 })
  }
  return groups
}

/** One name per group, for lists and for which one is being confirmed. */
export function resetKey(reset: BankedReset): string {
  return `${reset.kind ?? ''}-${reset.title ?? ''}-${reset.expiresAt ?? 'open'}`
}

/** What a banked reset is called, and what spending it gives back. */
export function resetWords(
  reset: Pick<BankedReset, 'kind' | 'title'>,
  provider: string,
): { name: string; effect: string | null } {
  switch (reset.kind) {
    case 'session':
      return { name: '5-hour reset', effect: 'Refills your 5-hour limit' }
    case 'weekly':
      return { name: 'Weekly reset', effect: 'Refills your weekly limit' }
    case 'fable':
      return { name: 'Fable reset', effect: 'Gives back what Fable used this week' }
    case 'full':
      return { name: 'Full reset', effect: 'Refills your 5-hour and weekly limits' }
    case 'provider':
      return { name: reset.title ?? 'Usage reset', effect: `Refills your ${provider} limits` }
    case undefined:
      return { name: reset.title ?? 'Usage reset', effect: null }
  }
}

/** "Expires Sat, Dec 26, 3:00 PM", or "today" and "tomorrow" for the day; soon enough to matter when under two days are left. */
export function resetDeadline(
  expiresAt: number | null,
  now: number,
): { text: string; soon: boolean } | null {
  if (expiresAt === null || expiresAt <= now) return null
  const days = dayDistance(expiresAt, now)
  const day =
    days < 2
      ? dayOf(expiresAt, now)
      : new Date(expiresAt).toLocaleDateString(undefined, {
          weekday: 'short',
          month: 'short',
          day: 'numeric',
        })
  return {
    text: `Expires ${day}, ${clockTime(expiresAt)}`,
    soon: expiresAt - now < 2 * 864e5,
  }
}
