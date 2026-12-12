import type { RemoteBot } from '@ari/contracts/remote'

/**
 * A field of a bot command's answer. Answers carry the host's own envelope
 * inside the gateway's (`{ ok, result: { bot } }`), so both layers are read.
 */
export function answerField<T>(answer: unknown, key: string): T | null {
  if (answer === null || typeof answer !== 'object') return null
  const outer = answer as Record<string, unknown>
  if (outer[key] !== undefined) return outer[key] as T
  const inner = outer['result']
  if (inner === null || typeof inner !== 'object') return null
  const nested = (inner as Record<string, unknown>)[key]
  return nested === undefined ? null : (nested as T)
}

/** The bot whose chat this session is, if it is one. */
export function botOfSession(bots: readonly RemoteBot[], sessionId: string): RemoteBot | null {
  return bots.find((bot) => bot.sessionId === sessionId) ?? null
}

/** Who needs the user first, then who is working, then who has news, then the rest by recency. */
export function sortBots(bots: readonly RemoteBot[]): RemoteBot[] {
  const rank = (bot: RemoteBot): number =>
    bot.status === 'needs-you'
      ? 0
      : bot.status === 'working'
        ? 1
        : bot.status === 'error'
          ? 2
          : bot.unread
            ? 3
            : 4
  return [...bots].sort(
    (a, b) =>
      rank(a) - rank(b) || (b.lineAt ?? 0) - (a.lineAt ?? 0) || a.name.localeCompare(b.name),
  )
}

/** The Bots row's second line on the home screen. */
export function botsLine(bots: readonly RemoteBot[]): string {
  if (bots.length === 0) return 'Make a bot that works for you'
  const needs = bots.filter((bot) => bot.status === 'needs-you')
  if (needs.length === 1) return `${needs[0]!.name} needs you`
  if (needs.length > 1) return `${needs.length} bots need you`
  const working = bots.filter((bot) => bot.status === 'working')
  if (working.length === 1) return `${working[0]!.name} is working`
  if (working.length > 1) return `${working.length} bots working`
  const unread = bots.filter((bot) => bot.unread)
  if (unread.length === 1) return `${unread[0]!.name} has something for you`
  if (unread.length > 1) return `${unread.length} bots have something for you`
  return bots.length === 1 ? bots[0]!.name : `${bots.length} bots`
}

/** What a bot is up to, in a few words, for its row and its header. */
export function botStatusText(bot: RemoteBot): string {
  switch (bot.status) {
    case 'needs-you':
      return 'needs you'
    case 'working':
      return 'working'
    case 'error':
      return 'stopped with an error'
    default:
      return bot.working > 0
        ? `${bot.working} ${bot.working === 1 ? 'session' : 'sessions'} working`
        : 'ready'
  }
}
