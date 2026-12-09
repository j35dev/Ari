import { useEffect, useRef } from 'react'

/** The app-icon badge, where the platform has one (installed Chrome, Edge and Safari). */
interface BadgeNavigator {
  setAppBadge?: (count?: number) => Promise<void>
  clearAppBadge?: () => Promise<void>
}

/** The tab or window title, with the count of things waiting in front. */
export function titleFor(waiting: number): string {
  return waiting > 0 ? `(${waiting}) Ari` : 'Ari'
}

/**
 * Carries "something needs you" beyond the screen that shows it: the count
 * goes on the home-screen icon and in the window title, and a new arrival
 * gives a short buzz where the phone allows one. A push notification covers
 * the app being closed; this covers it being open on another screen.
 */
export function useAttentionSignals(waiting: number | null): void {
  const previous = useRef<number | null>(null)
  useEffect(() => {
    if (waiting === null) return
    document.title = titleFor(waiting)
    const badge = navigator as Navigator & BadgeNavigator
    // Unsupported, or refused by the browser: the list still says what is waiting.
    const quiet = (): void => undefined
    if (waiting > 0) void badge.setAppBadge?.(waiting).catch(quiet)
    else void badge.clearAppBadge?.().catch(quiet)
    // The first reading is the state the app opened into, not news.
    if (previous.current !== null && waiting > previous.current) navigator.vibrate?.(12)
    previous.current = waiting
  }, [waiting])
}

/** A light tap under the finger for an action that landed. */
export function tapFeedback(): void {
  navigator.vibrate?.(8)
}
