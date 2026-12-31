import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import type { BotMood, BotView } from '@ari/contracts/bots'
import { parseQuestionPayload } from '@ari/contracts/questions'
import { withFileReferences } from '../../../../../shared/prompt-files'
import { rpc } from '../../../lib/rpc'
import { quietButton } from '../../../lib/recipes'
import { BotAvatar, botTint } from '@ari/ui/bot-avatar'
import { askedFor, dayClock, moodOf } from '@ari/contracts/bot-format'
import { SharedFileOpener, type OpenedSharedFile } from '../../shared-files/shared-file-store'
import { useBotDetails } from '../bot-details'
import { openBotsPanel, refreshBots } from '../bots-store'
import { triesFor } from '../starters'
import { BotComposer } from './BotComposer'
import { BotPanel, type NeedsYou } from './BotPanel'
import { BotThread, chatItemHeight, type WorkingSession } from './BotThread'
import { chatCards, chatItems, replyHasWork, type BotGroup, type KeptRows } from './chat-items'
import { platformHint } from '@ari/contracts/bot-cards'
import { ChatHeader, ChatIntro, ChatNotice } from './chat-parts'
import { useLazyChat } from './lazy-chat'
import { useBotSession } from './use-bot-session'
import { useChatScroll } from './use-chat-scroll'

/** A bot's chat: its header, the conversation, the one-line composer and the panel beside it. */
export function BotChat({
  view,
  bots,
  panelOpen,
  projectNameOf,
  onOpenSession,
  onOpenProfile,
}: {
  view: BotView
  /** The roster, to name another bot that wrote into this chat. */
  bots: readonly BotView[]
  panelOpen: boolean
  projectNameOf: (projectId: string) => string | null
  onOpenSession: (sessionId: string) => void
  onOpenProfile: () => void
}) {
  const { bot } = view
  const details = useBotDetails(bot.id)
  if (bot.sessionId !== null)
    return (
      <Conversation
        key={bot.sessionId}
        view={view}
        sessionId={bot.sessionId}
        bots={bots}
        details={details}
        panelOpen={panelOpen}
        projectNameOf={projectNameOf}
        onOpenSession={onOpenSession}
        onOpenProfile={onOpenProfile}
      />
    )
  return (
    <>
      <Stage view={view} onOpenProfile={onOpenProfile}>
        <p role="status" className="bot-chat-opening m-auto">
          Getting {bot.name} ready…
        </p>
      </Stage>
      {panelOpen ? (
        <BotPanel
          view={view}
          details={details}
          needsYou={[]}
          projectNameOf={projectNameOf}
          onOpenSession={onOpenSession}
          onOpenProfile={onOpenProfile}
        />
      ) : null}
    </>
  )
}

function Stage({
  view,
  mood,
  onOpenProfile,
  children,
}: {
  view: BotView
  /** The live face, so the header changes with the chat even before the roster poll. */
  mood?: BotMood
  onOpenProfile: () => void
  children: ReactNode
}) {
  const { bot } = view
  return (
    <section
      aria-label={`Chat with ${bot.name}`}
      className="ari-stage bot-chat bot-chat-direct bot-tint flex min-w-0 flex-1 flex-col"
      style={botTint(bot.look.colour)}
    >
      <ChatHeader
        name={bot.name}
        subtitle={bot.role}
        mark={<BotAvatar look={bot.look} size={30} mood={mood ?? moodOf(view)} />}
      >
        <button
          type="button"
          aria-label={`${bot.name}'s profile`}
          onClick={onOpenProfile}
          className={quietButton}
        >
          Profile
        </button>
      </ChatHeader>
      {children}
    </section>
  )
}

/** Names by id. The polls answer with new lists; only a changed name is a new map. */
function useNames(entries: readonly (readonly [string, string])[]): ReadonlyMap<string, string> {
  const key = JSON.stringify(entries)
  return useMemo(() => new Map(JSON.parse(key) as [string, string][]), [key])
}

function Conversation({
  view,
  sessionId,
  bots,
  details,
  panelOpen,
  projectNameOf,
  onOpenSession,
  onOpenProfile,
}: {
  view: BotView
  sessionId: string
  bots: readonly BotView[]
  details: ReturnType<typeof useBotDetails>
  panelOpen: boolean
  projectNameOf: (projectId: string) => string | null
  onOpenSession: (sessionId: string) => void
  onOpenProfile: () => void
}) {
  const { bot } = view
  const session = useBotSession(sessionId)
  const { viewport, content, onScroll, followLatest } = useChatScroll(
    session.ready || session.messages.length > 0,
  )

  const routineNames = useNames(details.routines.map((routine) => [routine.id, routine.name]))
  const senderNames = useNames(
    bots.flatMap(({ bot: other }) =>
      other.sessionId === null ? [] : [[other.sessionId, other.name] as const],
    ),
  )
  // The times in the thread say "today", so a chat left open is worked out again the next day.
  const today = new Date().toDateString()
  const kept = useRef<KeptRows>({ blocks: [], rows: [] })
  const draftPlatform = useMemo(() => platformHint(bot), [bot])
  const items = useMemo(
    () =>
      chatItems(
        session.messages,
        {
          botName: bot.name,
          running: session.running,
          turns: session.turns,
          spawns: session.spawns,
          earlierPending: session.earlierPending,
          pending: session.pending,
          draftPlatform,
          routineName: (id) => routineNames.get(id),
          senderName: (id) => senderNames.get(id),
          when: (at) => dayClock(at, Date.now()),
        },
        kept.current,
      ),
    [
      session.messages,
      session.running,
      session.turns,
      session.spawns,
      session.earlierPending,
      session.pending,
      bot.name,
      routineNames,
      senderNames,
      draftPlatform,
      today,
    ],
  )

  const lazy = useLazyChat(viewport, items, sessionId, chatItemHeight)

  // Opening the chat, or a new line arriving while it is open, marks it read.
  const { unread, lineAt } = view
  useEffect(() => {
    if (!unread || document.visibilityState === 'hidden') return
    void rpc.invoke('bots.seen', { botId: bot.id }).catch(() => undefined)
  }, [bot.id, unread, lineAt])
  useEffect(() => {
    void rpc.invoke('bots.seen', { botId: bot.id }).catch(() => undefined)
  }, [bot.id])

  const asking = session.approvals.length > 0 || session.question !== null
  // This chat hears of a run at once and the roster only at its next poll, so it
  // is read again whenever the two could disagree.
  const heard = useRef<string | null>(null)
  useEffect(() => {
    if (!session.ready) return
    const now = `${session.running ? 'running' : 'resting'}:${asking ? 'asking' : ''}`
    if (heard.current !== null && heard.current !== now) void refreshBots()
    heard.current = now
  }, [session.ready, session.running, asking])
  const live = items.find((item): item is BotGroup => item.kind === 'bot' && item.live)
  const active =
    live && (replyHasWork(live) || live.pieces.some((piece) => piece.kind === 'bubble'))
  // The chat knows better than the last poll whether its own turn runs, but
  // sessions the bot started elsewhere are the roster's to tell.
  const restingMood =
    session.ready &&
    view.working.length === 0 &&
    (view.status === 'working' || view.status === 'needs-you')
      ? 'idle'
      : moodOf(view)
  const mood: BotMood = asking ? 'need' : live ? (active ? 'work' : 'think') : restingMood
  const working = useMemo(
    () =>
      new Map<string, WorkingSession>(
        view.working.map((work) => [
          work.sessionId,
          { projectName: projectNameOf(work.projectId) },
        ]),
      ),
    [view.working, projectNameOf],
  )
  const needsYou: NeedsYou[] = [
    ...session.approvals.map((approval) => ({
      key: approval.approvalId,
      title: askedFor(approval.toolName),
      detail: 'Waiting for your approval',
    })),
    ...(session.question
      ? [
          {
            key: session.question.inputId,
            title:
              parseQuestionPayload(session.question.prompt, session.question.choicesJson).prompt ||
              'A question',
            detail: 'Waiting for your answer',
          },
        ]
      : []),
  ]
  const handed = useMemo(() => chatCards(items), [items])
  // A file or screenshot the bot shares opens in this bot's own panel, not the
  // workspace's side panel. Closing the panel lets it go.
  const [preview, setPreview] = useState<OpenedSharedFile | null>(null)
  const [draft, setDraft] = useState<{ text: string; add?: boolean } | null>(null)
  const openPreview = useCallback((file: OpenedSharedFile) => {
    setPreview(file)
    openBotsPanel()
  }, [])
  useEffect(() => {
    if (!panelOpen) setPreview(null)
  }, [panelOpen])
  const empty = items.length === 0 && !asking
  // A typed reply answers a question that takes free text.
  const freeText =
    session.question !== null &&
    parseQuestionPayload(session.question.prompt, session.question.choicesJson).kind === 'free-text'

  return (
    <SharedFileOpener.Provider value={openPreview}>
      <Stage view={view} mood={mood} onOpenProfile={onOpenProfile}>
        <div ref={viewport} onScroll={onScroll} className="ari-scroll bot-chat-viewport">
          <div ref={content} className="bot-chat-column" data-empty={empty ? '' : undefined}>
            {empty ? (
              !session.ready ? (
                <p role="status" className="bot-chat-opening">
                  Opening the chat…
                </p>
              ) : (
                <ChatIntro
                  mark={<BotAvatar look={bot.look} size={64} mood={mood} />}
                  title={`Hi, I’m ${bot.name}`}
                  tries={triesFor(bot)}
                  onTry={(text) => setDraft({ text })}
                >
                  {bot.role || null}
                </ChatIntro>
              )
            ) : (
              <BotThread
                bot={bot}
                items={items}
                lazy={lazy}
                approvals={session.approvals}
                question={session.question}
                working={working}
                running={session.running}
                onSendPending={session.sendPending}
                onRemovePending={(message) => void session.removePending(message)}
                onEditPending={(message) =>
                  void session
                    .removePending(message)
                    .then((taken) => taken && setDraft({ text: message.text, add: true }))
                }
                onRespondApproval={session.respondApproval}
                onAnswer={session.answer}
                startFresh={{ start: session.startFresh, done: session.startedFresh }}
                onOpenSession={onOpenSession}
              />
            )}
          </div>
        </div>
        <footer className="bot-chat-column bot-chat-dock">
          {session.error ? (
            <ChatNotice tone="error" alert>
              {session.error}
            </ChatNotice>
          ) : null}
          <BotComposer
            placeholder={freeText ? `Answer ${bot.name}` : `Message ${bot.name}`}
            running={session.running}
            draft={draft}
            onSend={async (text, { images, documents }) => {
              const prompt = withFileReferences(text, documents)
              if (freeText && images.length === 0) {
                session.answer(prompt)
                return true
              }
              const sent = await session.send(prompt, images)
              if (sent) followLatest()
              return sent
            }}
            onStop={session.stop}
          />
        </footer>
      </Stage>
      {panelOpen ? (
        <BotPanel
          view={view}
          details={details}
          needsYou={needsYou}
          handed={handed}
          preview={preview}
          projectNameOf={projectNameOf}
          onOpenSession={onOpenSession}
          onOpenProfile={onOpenProfile}
        />
      ) : null}
    </SharedFileOpener.Provider>
  )
}
