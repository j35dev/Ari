export type Destination =
  'home' | 'settings' | 'new' | 'search' | 'aria' | 'bots' | 'chief' | 'archived'
export interface MobileRoute {
  destination: Destination
  sessionId: string | null
  /** A bot's own screen, over the Bots list. */
  botId?: string | null
  /** The Chief a `chief` route opens. */
  chiefId?: string | null
  /** A file a chat shared, open over it. It never enters the address: a reload shows the chat. */
  file?: { sessionId: string; path: string; title?: string }
}

const DESTINATIONS: readonly Destination[] = [
  'settings',
  'new',
  'search',
  'aria',
  'bots',
  'chief',
  'archived',
]

/** Routes use the query string so invitation fragments remain private and disposable. */
export function readRoute(href: string): MobileRoute {
  const params = new URL(href).searchParams
  const view = params.get('view')
  const destination = DESTINATIONS.find((entry) => entry === view) ?? 'home'
  const botId = destination === 'bots' ? params.get('bot') : null
  const chiefId = destination === 'chief' ? params.get('chief') : null
  // A Chief's address without the Chief opens nothing.
  if (destination === 'chief' && !chiefId)
    return { destination: 'home', sessionId: params.get('session') }
  return {
    destination,
    sessionId: params.get('session'),
    ...(botId ? { botId } : {}),
    ...(chiefId ? { chiefId } : {}),
  }
}

/** Preserve the serving path: a private gateway and the hosted PWA share this router. */
export function routeUrl(route: MobileRoute, href: string): string {
  const url = new URL(href)
  url.searchParams.delete('view')
  url.searchParams.delete('session')
  url.searchParams.delete('bot')
  url.searchParams.delete('chief')
  if (route.destination !== 'home') url.searchParams.set('view', route.destination)
  if (route.sessionId !== null) url.searchParams.set('session', route.sessionId)
  if (route.destination === 'bots' && route.botId) url.searchParams.set('bot', route.botId)
  if (route.destination === 'chief' && route.chiefId) url.searchParams.set('chief', route.chiefId)
  return url.pathname + url.search + url.hash
}
