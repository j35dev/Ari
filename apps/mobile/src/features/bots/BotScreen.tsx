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
import { ChevronLeft } from 'lucide-react'
import type { RemoteBot, RemoteBotDetails } from '@ari/contracts/remote'
import type { BotCardState } from '@ari/contracts/bots'
import { platformHint } from '@ari/contracts/bot-cards'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { useApp } from '../../lib/app-state'
import { answerField } from '../../lib/bots'
import { BotCardsProvider, type BotCards } from './BotCard'
import type { BotSend } from './BotPanels'

const SessionScreen = lazy(async () => {
  const module = await import('../session/SessionScreen')
  return { default: module.SessionScreen }
})

const POLL_MS = 15_000

/** What the chat screen needs to be a bot's: who it is, its panels, and its actions. */
export interface BotMode {
  bot: RemoteBot
  details: RemoteBotDetails
  send: BotSend
  cards: BotCards
  /** The chat was cleared; follow its new session. */
  onReset: () => void
  onDeleted: () => void
}

/**
 * A bot on the phone: its chat, with its Inbox, Routines and Memory beside
 * it. Everything is read from and written to the computer; opening it marks
 * what the bot said as seen there too.
 */
export function BotScreen({
  botId,
  onBack,
  onOpenSession,
}: {
  botId: string
  onBack: () => void
  onOpenSession: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const { session, connection, wake, refresh } = app
  const [details, setDetails] = useState<RemoteBotDetails | null>(null)
  const [missing, setMissing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const listed = app.bots.find((entry) => entry.id === botId) ?? null
  const connected = connection === 'connected'
  const load = useCallback(async (): Promise<void> => {
    if (session === null || !session.supports('bots.get')) return
    try {
      const next = await session.query<RemoteBotDetails | null>('bots.get', { botId })
      if (next === null) setMissing(true)
      else {
        setMissing(false)
        setDetails(next)
      }
      setFailure(null)
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Could not read this bot.')
    }
  }, [session, botId])
  // The list's line for this bot moves when it works or replies: read the panel again then.
  const pulse = listed === null ? null : `${listed.status}:${listed.lineAt}:${listed.routineCount}`
  useEffect(() => {
    if (connected) void load()
  }, [connected, load, wake, pulse])
  useEffect(() => {
    if (!connected) return
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [connected, load])
  // What it said while the user was away has now been seen, here and on the desktop.
  const unread = listed?.unread === true
  const seenFor = useRef<string | null>(null)
  useEffect(() => {
    if (!connected || session === null || !session.supports('bots.seen')) return
    if (!unread && seenFor.current === botId) return
    seenFor.current = botId
    void session
      .send({ op: 'bots.seen', botId })
      .then(refresh)
      .catch(() => undefined)
  }, [connected, session, botId, unread, refresh])
  const send = useCallback<BotSend>(
    async (command) => {
      if (session === null || !connected) throw new Error('Reconnect to your computer first.')
      const answer = await session.send({ ...command, botId })
      await load()
      void refresh().catch(() => undefined)
      return answer
    },
    [session, connected, botId, load, refresh],
  )
  const [states, setStates] = useState<readonly BotCardState[] | null>(null)
  const saved = states ?? details?.cards ?? []
  // The list is polled for status; the panel read is what follows a cleared chat first.
  const bot =
    listed !== null && details !== null
      ? { ...listed, sessionId: details.bot.sessionId }
      : (listed ?? details?.bot ?? null)
  const platform = useMemo(
    () =>
      details === null
        ? null
        : platformHint({
            name: details.bot.name,
            role: details.bot.role,
            instructions: details.instructions,
          }),
    [details],
  )
  const cards = useMemo<BotCards>(() => {
    const byId = new Map(saved.map((state) => [state.id, state]))
    return {
      platform,
      get: (id) => byId.get(id),
      set: (id, change) => {
        const before = byId.get(id)
        const next: BotCardState = {
          id,
          status: change.status === undefined ? (before?.status ?? null) : change.status,
          text: change.text === undefined ? (before?.text ?? null) : change.text,
          checked: change.checked ?? before?.checked ?? [],
          at: Date.now(),
        }
        setStates([...saved.filter((state) => state.id !== id), next])
        if (session === null) return
        void session
          .send({ op: 'bots.cards.set', botId, id, ...change })
          .then((answer) => {
            const list = answerField<BotCardState[]>(answer, 'cards')
            if (list !== null) setStates(list)
          })
          .catch(() => {
            setStates(null)
            void load()
          })
      },
    }
  }, [saved, platform, session, botId, load])
  // A fresh read is the truth again once it arrives.
  useEffect(() => setStates(null), [details])
  if (bot === null || details === null || bot.sessionId === null)
    return (
      <div className="mobile-shell">
        <header className="flex shrink-0 items-center gap-1 px-2 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
            <ChevronLeft size={24} />
          </button>
          <h1 className="text-[16px] font-semibold tracking-tight">{bot?.name ?? 'Bot'}</h1>
        </header>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
          {bot !== null && <BotAvatar look={bot.look} size={48} mood="idle" />}
          {missing ? (
            <p role="alert" className="text-sm text-fg-muted">
              This bot is no longer on your computer.
            </p>
          ) : failure !== null ? (
            <p role="alert" className="text-sm leading-relaxed text-fg-muted">
              {failure}
            </p>
          ) : bot !== null && details !== null && bot.sessionId === null ? (
            <button
              type="button"
              className="primary-button"
              disabled={!connected}
              onClick={() =>
                void send({ op: 'bots.resetChat' }).catch((error: unknown) =>
                  setFailure(error instanceof Error ? error.message : 'Could not start a chat.'),
                )
              }
            >
              Start a chat
            </button>
          ) : (
            <p role="status" className="text-sm text-fg-muted">
              {connected ? 'Opening…' : 'Reconnect to reach your bots.'}
            </p>
          )}
        </div>
      </div>
    )
  return (
    <BotCardsProvider value={cards}>
      <Suspense fallback={null}>
        <SessionScreen
          sessionId={bot.sessionId}
          onBack={onBack}
          onForked={onOpenSession}
          onOpenSession={onOpenSession}
          bot={{
            bot,
            details,
            send,
            cards,
            onReset: () => void load().then(refresh),
            onDeleted: () => {
              void refresh()
              onBack()
            },
          }}
        />
      </Suspense>
    </BotCardsProvider>
  )
}
