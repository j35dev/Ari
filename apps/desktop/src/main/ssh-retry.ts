import { SshError, type SshReason } from './ssh-tunnel'

const PAUSE_MS = 2_000
const LIMIT_MS = 90_000
/** What waiting can fix: a sandbox that sleeps wakes for SSH, but refuses the first attempts. */
const PASSING: readonly SshReason[] = ['no_answer', 'not_ready']

/**
 * Repeats an SSH connection while the computer at the other end may be waking
 * up, and fails at once on anything else. Only for an attempt that changes
 * nothing there: one that was cut off may have run. No attempt starts after
 * `limitMs`. An abort ends the wait; an attempt that runs has to end itself.
 */
export async function retryRefused<T>(
  attempt: () => Promise<T>,
  {
    signal,
    onRefused,
    limitMs = LIMIT_MS,
  }: { signal: AbortSignal; onRefused?: () => void; limitMs?: number },
): Promise<T> {
  const end = Date.now() + limitMs
  for (;;) {
    signal.throwIfAborted()
    try {
      return await attempt()
    } catch (error) {
      signal.throwIfAborted()
      if (!(error instanceof SshError) || !PASSING.includes(error.reason)) throw error
      if (Date.now() + PAUSE_MS > end) throw error
    }
    onRefused?.()
    await pause(signal)
  }
}

function pause(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      signal.removeEventListener('abort', done)
      resolve()
    }
    const timer = setTimeout(done, PAUSE_MS)
    signal.addEventListener('abort', done)
    if (signal.aborted) done()
  })
}
