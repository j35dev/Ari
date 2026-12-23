import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { HomeScreen } from '../features/home/HomeScreen'
import { readRoute, routeUrl, type MobileRoute } from '../lib/routes'
import { UpdateBanner, applyUpdate, registerServiceWorker } from '../lib/service-worker'
import { useApp } from '../lib/app-state'
import { ariaStatus } from '../lib/aria'
import { holdKeyboard } from '../lib/keyboard'
import { syncPush } from '../lib/push'
import { AttentionProvider, useAttention } from '../lib/use-attention'
import { Layers, type Layer } from './Layers'
import { TabBar } from './TabBar'
import { follow, isRoot, sameRoute } from './trail'

const SessionScreen = lazy(async () => {
  const module = await import('../features/session/SessionScreen')
  return { default: module.SessionScreen }
})
const NewChatScreen = lazy(async () => {
  const module = await import('../features/new/NewChatScreen')
  return { default: module.NewChatScreen }
})
const SearchScreen = lazy(async () => {
  const module = await import('../features/search/SearchScreen')
  return { default: module.SearchScreen }
})
const AriaScreen = lazy(async () => {
  const module = await import('../features/aria/AriaScreen')
  return { default: module.AriaScreen }
})
const BotsScreen = lazy(async () => {
  const module = await import('../features/bots/BotsScreen')
  return { default: module.BotsScreen }
})
const SettingsScreen = lazy(async () => {
  const module = await import('../features/settings/SettingsScreen')
  return { default: module.SettingsScreen }
})
const BotScreen = lazy(async () => {
  const module = await import('../features/bots/BotScreen')
  return { default: module.BotScreen }
})

const HOME: MobileRoute = { destination: 'home', sessionId: null }

/** A screen on the trail; `swap` when it took the place of the one before it. */
type Step = MobileRoute & { swap?: boolean }

export function AppShell(): ReactNode {
  return (
    <AttentionProvider>
      <Shell />
    </AttentionProvider>
  )
}

/**
 * The bar's two screens, and everything else opened over them. Every opening
 * is a history entry, so the system back gesture is the back button.
 */
function Shell(): ReactNode {
  const app = useApp()
  const attention = useAttention()
  const scope = `${app.origin}:${app.session?.deviceId ?? ''}`
  const [trail, setTrail] = useState<readonly Step[]>(() => [readRoute(location.href)])
  const [updateReady, setUpdateReady] = useState(false)
  const [updateDismissed, setUpdateDismissed] = useState(false)
  const route = trail.at(-1) ?? HOME
  const trailNow = useRef(trail)
  useEffect(() => {
    trailNow.current = trail
  })
  const navigate = (next: MobileRoute): void => {
    if (sameRoute(next, trailNow.current.at(-1) ?? HOME)) return
    history.pushState({ ariMobile: true, scope }, '', routeUrl(next, location.href))
    setTrail((held) => [...held, next])
  }
  useEffect(() => {
    const pop = (): void => setTrail((held) => follow(held, readRoute(location.href)))
    window.addEventListener('popstate', pop)
    registerServiceWorker(() => setUpdateReady(true))
    // A tapped notification names the session it was about; an app that is
    // already open goes there instead of starting a second copy of itself.
    const notified = (event: MessageEvent): void => {
      const data = event.data as { type?: unknown; sessionId?: unknown } | null
      if (data?.type !== 'ari.open-session' || typeof data.sessionId !== 'string') return
      const next: MobileRoute = { destination: 'home', sessionId: data.sessionId }
      if (sameRoute(next, trailNow.current.at(-1) ?? HOME)) return
      history.pushState({ ariMobile: true }, '', routeUrl(next, location.href))
      setTrail((held) => [...held, next])
    }
    navigator.serviceWorker?.addEventListener('message', notified)
    // Fetch the screens a tap will open while the phone is idle, so opening a
    // session never waits on its code crossing the tailnet (the worker keeps it).
    const warm = setTimeout(() => {
      void import('../features/session/SessionScreen')
      void import('../features/new/NewChatScreen')
      void import('../features/search/SearchScreen')
      void import('../features/aria/AriaScreen')
      void import('../features/bots/BotsScreen')
      void import('../features/bots/BotScreen')
      void import('../features/settings/SettingsScreen')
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
  /** Back to where this screen was opened from, or to home when it was opened by a link. */
  const back = (): void => {
    const state = history.state as { ariMobile?: boolean; scope?: string } | null
    if (state?.ariMobile === true && (state.scope === undefined || state.scope === scope))
      history.back()
    else {
      const home: MobileRoute = route.sessionId !== null ? { ...route, sessionId: null } : HOME
      history.replaceState(null, '', routeUrl(home, location.href))
      setTrail([home])
    }
  }
  const root = trail.findLast(isRoot)?.destination === 'bots' ? 'bots' : 'home'
  const [botsVisited, setBotsVisited] = useState(false)
  if (root === 'bots' && !botsVisited) setBotsVisited(true)
  const showRoot = (next: 'home' | 'bots'): void => {
    if (next === root) return
    // Home is where Bots was opened from, so the back button and the bar agree.
    if (next === 'home' && trail.length > 1 && isRoot(trail.at(-2)!)) history.back()
    else navigate({ destination: next, sessionId: null })
  }

  const layers: Layer[] = trail.flatMap((step, index) => {
    if (isRoot(step)) return []
    const screen = screenFor(step)
    const entry = step.swap === true ? 'swap' : screen.entry
    return [{ key: `${index}:${screen.id}`, entry, node: screen.node }]
  })

  function screenFor(step: Step): { id: string; entry: Layer['entry']; node: ReactNode } {
    // A bot's chat opens as the bot, whether a notification or a link named its session.
    const botForSession =
      step.sessionId === null ? undefined : app.bots.find((bot) => bot.sessionId === step.sessionId)
    const botId =
      botForSession?.id ??
      (step.destination === 'bots' && step.sessionId === null ? (step.botId ?? null) : null)
    if (botId !== null)
      return {
        id: `bot:${botId}`,
        entry: 'slide',
        node: (
          <Suspense fallback={<Opening />}>
            <BotScreen botId={botId} onBack={back} onOpenSession={onOpen} />
          </Suspense>
        ),
      }
    if (step.sessionId !== null)
      return {
        id: `session:${step.sessionId}`,
        entry: 'slide',
        node: (
          <Suspense fallback={<Opening />}>
            <SessionScreen sessionId={step.sessionId} onForked={onOpen} onBack={back} />
          </Suspense>
        ),
      }
    if (step.destination === 'aria')
      return {
        id: 'aria',
        entry: 'slide',
        node: (
          <Suspense fallback={<Opening />}>
            <AriaScreen onBack={back} onOpenSession={onOpen} />
          </Suspense>
        ),
      }
    if (step.destination === 'new')
      return {
        id: 'new',
        entry: 'rise',
        node: (
          <Suspense fallback={<Opening />}>
            <NewChatScreen
              onBack={back}
              onOpen={(sessionId) => {
                // The session takes this screen's place, so back from it reaches the list.
                const next: Step = { destination: 'home', sessionId, swap: true }
                history.replaceState(history.state, '', routeUrl(next, location.href))
                setTrail((held) => [...held.slice(0, -1), next])
              }}
            />
          </Suspense>
        ),
      }
    if (step.destination === 'search')
      return {
        id: 'search',
        entry: 'rise',
        node: (
          <Suspense fallback={<Opening />}>
            <SearchScreen onBack={back} onOpen={onOpen} />
          </Suspense>
        ),
      }
    return {
      id: 'settings',
      entry: 'slide',
      node: (
        <div className="mobile-shell">
          <Suspense fallback={null}>
            <SettingsScreen onBack={back} />
          </Suspense>
        </div>
      ),
    }
  }

  const canCreate = connection === 'connected' && session?.supports('session.create') === true
  const { items, cards } = attention
  const aria = useMemo(
    () => ariaStatus(app.aria ?? null, app.sessions, items),
    [app.aria, app.sessions, items],
  )
  const ariaId = app.aria?.id
  const botChats = new Set(app.bots.map((bot) => bot.sessionId))
  const bar = (
    <TabBar
      current={root}
      aria={
        session?.supports('aria.open') === true
          ? {
              state: aria.state,
              needsYou: ariaId !== undefined && cards.some((card) => card.sessionId === ariaId),
            }
          : null
      }
      bots={
        app.botsOffered
          ? {
              needsYou:
                app.bots.some((bot) => bot.status === 'needs-you') ||
                cards.some((card) => botChats.has(card.sessionId)),
              unread: app.bots.some((bot) => bot.unread),
            }
          : null
      }
      homeNeedsYou={root !== 'home' && cards.length > 0}
      canCreate={canCreate}
      onHome={() => showRoot('home')}
      onAria={() => navigate({ destination: 'aria', sessionId: null })}
      onBots={() => showRoot('bots')}
      onNew={() => {
        holdKeyboard()
        navigate({ destination: 'new', sessionId: null })
      }}
    />
  )
  return (
    <Layers
      layers={layers}
      onBack={back}
      root={
        <div className="mobile-shell relative">
          <main className="root-screen" hidden={root !== 'home'}>
            <HomeScreen
              active={root === 'home' && layers.length === 0}
              onOpen={onOpen}
              onNewSession={() => {
                holdKeyboard()
                navigate({ destination: 'new', sessionId: null })
              }}
              onSearch={() => {
                holdKeyboard()
                navigate({ destination: 'search', sessionId: null })
              }}
              onSettings={() => navigate({ destination: 'settings', sessionId: null })}
            />
          </main>
          {botsVisited && (
            <main className="root-screen" hidden={root !== 'bots'}>
              <Suspense fallback={null}>
                <BotsScreen
                  onOpen={(id) => navigate({ destination: 'bots', sessionId: null, botId: id })}
                />
              </Suspense>
            </main>
          )}
          {bar}
          {updateReady && !updateDismissed && (
            <UpdateBanner onApply={applyUpdate} onDismiss={() => setUpdateDismissed(true)} />
          )}
        </div>
      }
    />
  )
}

/** Holds a screen's place while its code arrives over a slow link. */
function Opening(): ReactNode {
  return (
    <div className="mobile-shell">
      <p role="status" className="sr-only">
        Opening…
      </p>
    </div>
  )
}
