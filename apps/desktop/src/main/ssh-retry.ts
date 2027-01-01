import { RemoteError } from '@ari/remote-client'
import { SshError } from './ssh-tunnel'

const LIMIT_MS = 90_000
const PAUSES_MS = [1000, 2000, 3000, 5000]

/** A computer that is asleep or still starting answers later. Nothing else changes by itself. */
export function waitingHelps(error: unknown): boolean {
  return error instanceof SshError
    ? error.reason === 'no_answer' || error.reason === 'not_ready'
    : error instanceof RemoteError && error.code === 'unreachable'
}

/** Repeats an attempt that changes nothing when it fails, for as long as waiting can help. */
export async function retryRefused<T>(
  attempt: () => Promise<T>,
  options: {
    signal: AbortSignal
    onRefused?: (error: unknown) => void
    limitMs?: number
    pausesMs?: readonly number[]
  },
): Promise<T> {
  const { signal, pausesMs = PAUSES_MS } = options
  const end = Date.now() + (options.limitMs ?? LIMIT_MS)
  for (let count = 0; ; count++) {
    signal.throwIfAborted()
    try {
      return await attempt()
    } catch (error) {
      signal.throwIfAborted()
      const pause = pausesMs[Math.min(count, pausesMs.length - 1)] ?? 0
      if (!waitingHelps(error) || Date.now() + pause > end) throw error
      options.onRefused?.(error)
      await new Promise<void>((resolve, reject) => {
        const stop = (): void => {
          clearTimeout(timer)
          reject(signal.reason as Error)
        }
        const timer = setTimeout(() => {
          signal.removeEventListener('abort', stop)
          resolve()
        }, pause)
        signal.addEventListener('abort', stop, { once: true })
      })
    }
  }
}
