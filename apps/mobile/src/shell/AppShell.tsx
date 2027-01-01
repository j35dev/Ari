import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { ArchivedScreen } from '../features/archived/ArchivedScreen'
import { AriaScreen } from '../features/aria/AriaScreen'
import { BotScreen } from '../features/bots/BotScreen'
import { BotsScreen } from '../features/bots/BotsScreen'
import { ChiefScreen } from '../features/chiefs/ChiefScreen'
import { HomeScreen } from '../features/home/HomeScreen'
import { NewChatScreen } from '../features/new/NewChatScreen'
import { SearchScreen } from '../features/search/SearchScreen'
import { SessionScreen } from '../features/session/SessionScreen'
import { readRoute, routeUrl, type MobileRoute } from '../lib/routes'
import { UpdateBanner, applyUpdate, registerServiceWorker } from '../lib/service-worker'
import { useApp } from '../lib/app-state'
import { ariaStatus } from '../lib/aria'
import { OpenFileContext, type OpenedFile } from '../features/media/chat-files'
import { holdKeyboard } from '../lib/keyboard'
import { syncPush } from '../lib/push'
import { AttentionProvider, useAttention } from '../lib/use-attention'
import { Layers, type Layer } from './Layers'
import { TabBar } from './TabBar'
import { follow, isRoot, sameRoute } from './trail'

const SettingsScreen = lazy(async () => {
  const module = await import('../features/settings/SettingsScreen')
  return { default: module.SettingsScreen }
})

const FileScreen = lazy(async () => {
  const module = await import('../features/media/FileScreen')
  return { default: module.FileScreen }
})

/**
 * The bar's other screen. Not `hidden`, which takes it out of the layout: every
 * entrance on it would then play over each time it is shown again.
 */
const AWAY = { 'aria-hidden': true, inert: true, 'data-away': '' } as const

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
    history.pushState(
      { ariMobile: true, scope, ...(next.file === undefined ? {} : { over: true }) },
      '',
      routeUrl(next, location.href),
    )
    setTrail((held) => [...held, next])
  }
  const settled = useRef(false)
  useEffect(() => {
    // Reloaded with a file or a picture open: the address shows only what was under it.
    if (!settled.current && (history.state as { over?: boolean } | null)?.over === true)
      history.back()
    settled.current = true
  }, [])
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
    // What draws a conversation is fetched as soon as the first screen is up, so
    // opening a session never waits on it crossing the internet (the worker keeps it).
    const warm = setTimeout(() => {
      void import('../features/session/Conversation')
      void import('../features/settings/SettingsScreen')
      void import('../features/bots/BotPanels')
      void import('../features/usage/UsageSheet')
      void import('../features/media/FileScreen')
    }, 250)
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

  const onOpen = (sessionId: string): void => {
    const { file: _file, ...place } = route
    navigate({ ...place, sessionId })
  }
  // One function for good, so moving between screens does not redraw a chat.
  const fileOpener = useRef<(file: OpenedFile) => void>(() => undefined)
  useEffect(() => {
    fileOpener.current = (file) => navigate({ ...route, file })
  })
  const onOpenFile = useCallback((file: OpenedFile) => fileOpener.current(file), [])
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

  const openArchived = (): void => navigate({ destination: 'archived', sessionId: null })
  const layers: Layer[] = trail.flatMap((step, index) => {
    if (isRoot(step)) return []
    const screen = screenFor(step)
    const entry = step.swap === true ? 'swap' : screen.entry
    return [{ key: `${index}:${screen.id}`, entry, node: screen.node }]
  })

  function screenFor(step: Step): { id: string; entry: Layer['entry']; node: ReactNode } {
    if (step.file !== undefined)
      return {
        id: `file:${step.file.path}`,
        entry: 'slide',
        node: (
          <Suspense fallback={<div className="mobile-shell" />}>
            <FileScreen opened={step.file} onBack={back} />
          </Suspense>
        ),
      }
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
        node: <BotScreen botId={botId} onBack={back} onOpenSession={onOpen} />,
      }
    // A Chief's chat opens as the Chief for the same reason. With Chiefs turned off it is
    // reached only through what it asks the user, as a plain chat.
    const chiefId =
      step.sessionId === null
        ? step.destination === 'chief'
          ? (step.chiefId ?? null)
          : null
        : app.chiefsOff
          ? null
          : (app.chiefs.find((chief) => chief.sessionId === step.sessionId)?.id ??
            app.sessions.find((session) => session.id === step.sessionId)?.chief?.id ??
            null)
    if (chiefId !== null)
      return {
        id: `chief:${chiefId}`,
        entry: 'slide',
        node: <ChiefScreen chiefId={chiefId} onBack={back} onOpenSession={onOpen} />,
      }
    if (step.sessionId !== null)
      return {
        id: `session:${step.sessionId}`,
        entry: 'slide',
        node: <SessionScreen sessionId={step.sessionId} onForked={onOpen} onBack={back} />,
      }
    if (step.destination === 'aria')
      return {
        id: 'aria',
        entry: 'slide',
        node: <AriaScreen onBack={back} onOpenSession={onOpen} />,
      }
    if (step.destination === 'new')
      return {
        id: 'new',
        entry: 'rise',
        node: (
          <NewChatScreen
            onBack={back}
            onOpen={(sessionId) => {
              // The session takes this screen's place, so back from it reaches the list.
              const next: Step = { destination: 'home', sessionId, swap: true }
              history.replaceState(history.state, '', routeUrl(next, location.href))
              setTrail((held) => [...held.slice(0, -1), next])
            }}
          />
        ),
      }
    if (step.destination === 'search')
      return {
        id: 'search',
        entry: 'rise',
        node: <SearchScreen onBack={back} onOpen={onOpen} />,
      }
    if (step.destination === 'archived')
      return {
        id: 'archived',
        entry: 'slide',
        node: <ArchivedScreen onBack={back} onOpen={onOpen} />,
      }
    return {
      id: 'settings',
      entry: 'slide',
      node: (
        <div className="mobile-shell">
          <Suspense fallback={null}>
            <SettingsScreen onBack={back} onArchived={openArchived} />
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
    <OpenFileContext value={onOpenFile}>
      <Layers
        layers={layers}
        onBack={back}
        root={
          <div className="mobile-shell relative">
            <main className="root-screen" {...(root === 'home' ? {} : AWAY)}>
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
                onArchived={openArchived}
                onOpenChief={(chiefId) =>
                  navigate({ destination: 'chief', sessionId: null, chiefId })
                }
                onSettings={() => navigate({ destination: 'settings', sessionId: null })}
              />
            </main>
            {botsVisited && (
              <main className="root-screen" {...(root === 'bots' ? {} : AWAY)}>
                <BotsScreen
                  onOpen={(id) => navigate({ destination: 'bots', sessionId: null, botId: id })}
                />
              </main>
            )}
            {bar}
            {updateReady && !updateDismissed && (
              <UpdateBanner onApply={applyUpdate} onDismiss={() => setUpdateDismissed(true)} />
            )}
          </div>
        }
      />
    </OpenFileContext>
  )
}
