import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { HomeScreen } from '../features/home/HomeScreen'
import { SettingsScreen } from '../features/settings/SettingsScreen'
import { readRoute, routeUrl, type MobileRoute } from '../lib/routes'
import { UpdateBanner, applyUpdate, registerServiceWorker } from '../lib/service-worker'
import { useApp } from '../lib/app-state'
import { syncPush } from '../lib/push'

const SessionScreen = lazy(async () => {
  const module = await import('../features/session/SessionScreen')
  return { default: module.SessionScreen }
})
const NewChatScreen = lazy(async () => {
  const module = await import('../features/new/NewChatScreen')
  return { default: module.NewChatScreen }
})
const AriaScreen = lazy(async () => {
  const module = await import('../features/aria/AriaScreen')
  return { default: module.AriaScreen }
})
const BotsScreen = lazy(async () => {
  const module = await import('../features/bots/BotsScreen')
  return { default: module.BotsScreen }
})
const BotScreen = lazy(async () => {
  const module = await import('../features/bots/BotScreen')
  return { default: module.BotScreen }
})

/**
 * One list, and screens pushed over it. Every push is a history entry, so the
 * system back gesture is the back button.
 */
export function AppShell(): ReactNode {
  const app = useApp()
  const scope = `${app.origin}:${app.session?.deviceId ?? ''}`
  const [route, setRoute] = useState(() => readRoute(location.href))
  const [updateReady, setUpdateReady] = useState(false)
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const navigate = (next: MobileRoute): void => {
    const url = routeUrl(next, location.href)
    if (new URL(url, location.href).href === location.href) return
    history.pushState({ ariMobile: true, scope }, '', url)
    setRoute(next)
  }
  useEffect(() => {
    const pop = (): void => setRoute(readRoute(location.href))
    window.addEventListener('popstate', pop)
    registerServiceWorker(() => setUpdateReady(true))
    // A tapped notification names the session it was about; an app that is
    // already open goes there instead of starting a second copy of itself.
    const notified = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; sessionId?: unknown } | null
      if (data?.type !== 'ari.open-session' || typeof data.sessionId !== 'string') return
      const next: MobileRoute = { destination: 'home', sessionId: data.sessionId }
      history.pushState({ ariMobile: true }, '', routeUrl(next, location.href))
      setRoute(next)
    }
    navigator.serviceWorker?.addEventListener('message', notified)
    // Fetch the screens a tap will open while the phone is idle, so opening a
    // session never waits on its code crossing the tailnet (the worker keeps it).
    const warm = setTimeout(() => {
      void import('../features/session/SessionScreen')
      void import('../features/new/NewChatScreen')
      void import('../features/aria/AriaScreen')
      void import('../features/bots/BotScreen')
    }, 1500)
    return () => {
      clearTimeout(warm)
      window.removeEventListener('popstate', pop)
      navigator.serviceWorker?.removeEventListener('message', notified)
    }
  }, [])
  // A phone that turned notifications on keeps its subscription filed with the
  // computer it is talking to, without a visit to Settings.
  const { origin, session, connection } = app
  useEffect(() => {
    if (origin === null || session === null || connection !== 'connected') return
    void syncPush(origin, session).catch(() => undefined)
  }, [origin, session, connection])
  const onOpen = (sessionId: string): void => navigate({ ...route, sessionId })
  /** Back to where this screen was pushed from, or to home when it was opened by a link. */
  const back = (): void => {
    const state = history.state as { ariMobile?: boolean; scope?: string } | null
    if (state?.ariMobile === true && (state.scope === undefined || state.scope === scope))
      history.back()
    else {
      const home: MobileRoute =
        route.sessionId !== null
          ? { ...route, sessionId: null }
          : { destination: 'home', sessionId: null }
      history.replaceState(null, '', routeUrl(home, location.href))
      setRoute(home)
    }
  }
  // A bot's chat opens as the bot, whether a notification or a link named its session.
  const botForSession =
    route.sessionId === null
      ? null
      : (app.bots.find((bot) => bot.sessionId === route.sessionId) ?? null)
  const botId = route.destination === 'bots' ? (route.botId ?? null) : null
  if (botForSession !== null || (botId !== null && route.sessionId === null))
    return (
      <Suspense fallback={null}>
        <div key={`${scope}:bot:${botForSession?.id ?? botId}`} className="screen-push h-full">
          <BotScreen botId={(botForSession?.id ?? botId)!} onBack={back} onOpenSession={onOpen} />
        </div>
      </Suspense>
    )
  if (route.sessionId !== null)
    return (
      <Suspense
        fallback={
          // Below the notch: this shows while the screen's code arrives over the tailnet.
          <div className="mobile-shell safe-top p-5">
            <p role="status" className="text-sm text-fg-muted">
              Opening session…
            </p>
          </div>
        }
      >
        <div key={`${scope}:${route.sessionId}`} className="screen-push h-full">
          <SessionScreen sessionId={route.sessionId} onForked={onOpen} onBack={back} />
        </div>
      </Suspense>
    )
  if (route.destination === 'aria')
    return (
      <Suspense fallback={null}>
        <div className="screen-push h-full">
          <AriaScreen onBack={back} onOpenSession={onOpen} />
        </div>
      </Suspense>
    )
  if (route.destination === 'bots')
    return (
      <Suspense fallback={null}>
        <div className="screen-push h-full">
          <BotsScreen
            onBack={back}
            onOpen={(id) => navigate({ destination: 'bots', sessionId: null, botId: id })}
          />
        </div>
      </Suspense>
    )
  if (route.destination === 'new')
    return (
      <Suspense fallback={null}>
        <div className="screen-push h-full">
          <NewChatScreen
            onBack={back}
            onOpen={(sessionId) => {
              // The session takes this screen's place, so back from it reaches the list.
              const next: MobileRoute = { destination: 'home', sessionId }
              history.replaceState(history.state, '', routeUrl(next, location.href))
              setRoute(next)
            }}
          />
        </div>
      </Suspense>
    )
  if (route.destination === 'settings')
    return (
      <div className="mobile-shell screen-push">
        <SettingsScreen onBack={back} />
      </div>
    )
  return (
    <div className="mobile-shell relative">
      <main className="min-h-0 flex-1 overflow-hidden">
        <HomeScreen
          onOpen={onOpen}
          onNewSession={() => navigate({ destination: 'new', sessionId: null })}
          onSettings={() => navigate({ destination: 'settings', sessionId: null })}
          onAria={() => navigate({ destination: 'aria', sessionId: null })}
          onBots={() => navigate({ destination: 'bots', sessionId: null })}
        />
      </main>
      {updateReady && !updateDismissed && (
        <UpdateBanner onApply={applyUpdate} onDismiss={() => setUpdateDismissed(true)} />
      )}
    </div>
  )
}
