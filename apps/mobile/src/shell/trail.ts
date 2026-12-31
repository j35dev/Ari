import type { MobileRoute } from '../lib/routes'

/** Screens the bar switches between. Everything else opens over them. */
export function isRoot(route: MobileRoute): boolean {
  return (
    route.sessionId === null &&
    route.file === undefined &&
    (route.destination === 'home' || (route.destination === 'bots' && !route.botId))
  )
}

export function sameRoute(a: MobileRoute, b: MobileRoute): boolean {
  return (
    a.destination === b.destination &&
    a.sessionId === b.sessionId &&
    (a.botId ?? null) === (b.botId ?? null) &&
    (a.chiefId ?? null) === (b.chiefId ?? null) &&
    a.file?.path === b.file?.path
  )
}

/**
 * The trail of screens after the browser moved to `next`: back to one already
 * on it, or on to a new one.
 */
export function follow(trail: readonly MobileRoute[], next: MobileRoute): MobileRoute[] {
  // Something drawn over the last screen was put away, or a reload forgot what was.
  if (trail.length > 0 && sameRoute(trail.at(-1)!, next)) return [...trail]
  const at = trail.findLastIndex(
    (route, index) => index < trail.length - 1 && sameRoute(route, next),
  )
  if (at >= 0) return trail.slice(0, at + 1)
  // Back past where this app was opened: the root is all there is.
  if (isRoot(next)) return [next]
  return [...trail, next]
}
