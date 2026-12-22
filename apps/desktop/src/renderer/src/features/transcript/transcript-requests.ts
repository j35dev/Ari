import { useCallback, useState, useSyncExternalStore } from 'react'

/** Transcripts on screen that can move between turns, keyed by session. */
const views = new Map<string, (direction: -1 | 1) => void>()

export function onTurnStepRequested(
  sessionId: string,
  listener: (direction: -1 | 1) => void,
): () => void {
  views.set(sessionId, listener)
  return () => {
    if (views.get(sessionId) === listener) views.delete(sessionId)
  }
}

/** Moves the session's transcript to the prompt before or after. False when none is on screen. */
export function requestTurnStep(sessionId: string | null, direction: -1 | 1): boolean {
  const listener = sessionId === null ? undefined : views.get(sessionId)
  listener?.(direction)
  return listener !== undefined
}

/** Whether every transcript shows its steps and thoughts opened up. */
let everyStep = false
const listeners = new Set<() => void>()

/** Opens every step and thought, or folds them back to their one-line summaries. */
export function toggleEveryStep(): void {
  everyStep = !everyStep
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function useEveryStep(): boolean {
  return useSyncExternalStore(subscribe, () => everyStep)
}

/**
 * A row's own open state, null until the reader has touched it. Switching the
 * whole transcript over clears it, so every row follows.
 */
export function useOpenOverride(): readonly [boolean | null, (open: boolean) => void, boolean] {
  const every = useEveryStep()
  const [state, setState] = useState<{ every: boolean; open: boolean | null }>({
    every,
    open: null,
  })
  const set = useCallback((open: boolean) => setState({ every, open }), [every])
  return [state.every === every ? state.open : null, set, every]
}
