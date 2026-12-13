/**
 * Which composer the user last worked in. Split view can show several chats
 * at once and the inspector browser is shared between them, so a pick cannot
 * assume the focused pane's session is the chat the user means: the composer
 * they last interacted with is the one their next message goes to.
 */
let focused: string | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** Records that the composer of `sessionId` was used; call from its focus path. */
export function noteComposerFocus(sessionId: string | undefined): void {
  const next = sessionId ?? null
  if (next === focused) return
  focused = next
  emit()
}

/** Forgets a composer that unmounted, so a closed pane cannot keep receiving picks. */
export function clearComposerFocus(sessionId: string): void {
  if (focused !== sessionId) return
  focused = null
  emit()
}

export function focusedComposerSession(): string | null {
  return focused
}

export function subscribeComposerFocus(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
