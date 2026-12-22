/** Transcripts on screen that can open their find bar, keyed by session. */
const open = new Map<string, () => void>()

export function onFindRequested(sessionId: string, listener: () => void): () => void {
  open.set(sessionId, listener)
  return () => {
    if (open.get(sessionId) === listener) open.delete(sessionId)
  }
}

/**
 * Opens find in the session's transcript, or in the only transcript on screen
 * (a bot's chat is never the active session). False when there is none.
 */
export function requestFind(sessionId: string | null): boolean {
  const listener =
    (sessionId === null ? undefined : open.get(sessionId)) ??
    (open.size === 1 ? [...open.values()][0] : undefined)
  listener?.()
  return listener !== undefined
}
