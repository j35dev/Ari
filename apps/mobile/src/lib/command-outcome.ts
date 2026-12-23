import { RemoteError } from './gateway-client'
import type { MobileSession } from './session'

/**
 * What became of a command whose answer was lost. Asking is all this does: an
 * unanswered command may have run, so nothing here ever sends one again.
 */
export type Outcome =
  | { is: 'done'; result: unknown }
  /** The computer wrote down that it turned the command away. */
  | { is: 'refused' }
  /** Nobody can say. It may have run. */
  | { is: 'unknown' }

/** One question's answer. Neither `running`, `silent` nor `away` proves the command did not run. */
export type Answer =
  | { is: 'done'; result: unknown }
  | { is: 'refused' }
  | { is: 'running' }
  | { is: 'silent' }
  | { is: 'away' }

export type Asker = Pick<MobileSession, 'query'> &
  Partial<Pick<MobileSession, 'usable' | 'watch'>>

/** Asked again this long after the last answer, and then at the last of these. */
const PAUSES = [0, 1000, 2000, 4000, 6000]
/** How long a computer that is answering may have nothing to say. */
export const PATIENCE_MS = 20_000
/** A command the computer says is still running is given longer. */
const RUNNING_PATIENCE_MS = 60_000

const anyObject = (result: unknown): boolean => typeof result === 'object' && result !== null

/** Asks once. */
export async function askOutcome(
  session: Asker,
  key: string,
  valid: (result: unknown) => boolean,
): Promise<Answer> {
  if (session.usable === false) return { is: 'away' }
  try {
    const outcome = await session.query<unknown>('command.status', { idempotencyKey: key })
    return anyObject(outcome) &&
      (outcome as { ok?: unknown }).ok === true &&
      valid((outcome as { result?: unknown }).result)
      ? { is: 'done', result: outcome }
      : { is: 'silent' }
  } catch (error) {
    // A connection thrown away mid-question says as little as one that broke.
    if (!(error instanceof RemoteError) || error.code === 'unreachable') return { is: 'away' }
    // The gateway's own words are all that tells these apart: it answers
    // "conflict" to each of them, and to a key it has no record of.
    if (error.code === 'conflict' && /already failed/.test(error.message)) return { is: 'refused' }
    if (error.code === 'conflict' && /still running/.test(error.message)) return { is: 'running' }
    return { is: 'silent' }
  }
}

/**
 * Finds out what became of a command, by itself: at once, again with growing
 * pauses, and at once when the connection or the app comes back. It gives up
 * only after a computer that does answer has had nothing to say for a while.
 */
export async function outcomeOf(
  session: Asker,
  key: string,
  options: {
    valid?: (result: unknown) => boolean
    signal?: AbortSignal
    patience?: number
    runningPatience?: number
  } = {},
): Promise<Outcome> {
  const { valid = anyObject, signal, patience = PATIENCE_MS } = options
  const runningPatience = Math.max(patience, options.runningPatience ?? RUNNING_PATIENCE_MS)
  let heardSince: number | null = null
  for (let turn = 0; ; turn++) {
    signal?.throwIfAborted()
    const answer = await askOutcome(session, key, valid)
    signal?.throwIfAborted()
    if (answer.is === 'done' || answer.is === 'refused') return answer
    if (answer.is === 'away') heardSince = null
    else {
      heardSince ??= performance.now()
      const limit = answer.is === 'running' ? runningPatience : patience
      if (performance.now() - heardSince >= limit) return { is: 'unknown' }
    }
    if (await cameBack(session, PAUSES[Math.min(turn + 1, PAUSES.length - 1)]!, signal)) {
      // Time spent asleep or cut off is not time the computer stayed silent.
      heardSince = null
      turn = 0
    }
  }
}

/** Waits, or less: true when the phone woke or the connection returned meanwhile. */
function cameBack(session: Asker, ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    const wasAway = session.usable === false
    const finish = (back: boolean): void => {
      clearTimeout(timer)
      unwatch?.()
      window.removeEventListener('online', woke)
      window.removeEventListener('pageshow', woke)
      document.removeEventListener('visibilitychange', shown)
      signal?.removeEventListener('abort', left)
      resolve(back)
    }
    const woke = (): void => finish(true)
    const left = (): void => finish(false)
    const shown = (): void => {
      if (document.visibilityState === 'visible') finish(true)
    }
    const timer = setTimeout(() => finish(false), ms)
    const unwatch = session.watch?.(() => {
      if (wasAway && session.usable) finish(true)
    })
    window.addEventListener('online', woke)
    window.addEventListener('pageshow', woke)
    document.addEventListener('visibilitychange', shown)
    signal?.addEventListener('abort', left)
  })
}

/** Failures that leave a command's fate open. Everything else is the computer saying no. */
export function leftOpen(error: unknown): boolean {
  return (
    !(error instanceof RemoteError) ||
    ['unreachable', 'internal_error', 'conflict'].includes(error.code)
  )
}
