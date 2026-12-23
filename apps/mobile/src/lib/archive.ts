import type { SessionSummary } from '@ari/contracts/rpc'

/**
 * Archived chats, the latest first. An agent whose parent is archived too is
 * part of that chat: it is deleted with it, so it has no row of its own.
 */
export function archivedChats<T extends SessionSummary>(sessions: readonly T[]): T[] {
  const away = new Set(sessions.filter((entry) => entry.archived === true).map((entry) => entry.id))
  return sessions
    .filter((entry) => away.has(entry.id) && !away.has(entry.parentSessionId ?? ''))
    .sort((a, b) => b.updatedAt - a.updatedAt)
}

/** How many agents work under a chat, at any depth: they are deleted with it. */
export function agentsUnder(sessions: readonly SessionSummary[], id: string): number {
  const found = new Set([id])
  let grew = true
  while (grew) {
    grew = false
    for (const entry of sessions)
      if (entry.parentSessionId && found.has(entry.parentSessionId) && !found.has(entry.id)) {
        found.add(entry.id)
        grew = true
      }
  }
  return found.size - 1
}
