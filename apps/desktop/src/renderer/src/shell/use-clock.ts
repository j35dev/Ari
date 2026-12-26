import { useSyncExternalStore } from 'react'

/** Ages read in minutes, so one is never more than half a minute behind. */
const CLOCK_MS = 30_000

const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | undefined

function tick(): void {
  if (document.hidden) return
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  if (listeners.size === 0) {
    timer = setInterval(tick, CLOCK_MS)
    document.addEventListener('visibilitychange', tick)
  }
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
    if (listeners.size > 0) return
    clearInterval(timer)
    document.removeEventListener('visibilitychange', tick)
  }
}

/**
 * Something read off the wall clock, kept current while Ari is on screen. Only
 * the component that reads it renders again, and only when it reads differently.
 */
export function useClock<T extends string | number>(read: (now: number) => T): T {
  return useSyncExternalStore(subscribe, () => read(Date.now()))
}

/** When today began. It moves at midnight, whether or not a session changes. */
export function useToday(): number {
  return useClock((now) => new Date(now).setHours(0, 0, 0, 0))
}
