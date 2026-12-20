import { useCallback, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Clock, MoreHorizontal } from 'lucide-react'
import type { BotMood, BotView } from '@ari/contracts/bots'
import { parseQuestionPayload } from '@ari/contracts/questions'
import { withFileReferences } from '../../../../../shared/prompt-files'
import { rpc } from '../../../lib/rpc'
import { iconButton } from '../../../lib/recipes'
import { formatApprovalToolName } from '../../approvals/ApprovalCard'
import { BotAvatar, botTint } from '@ari/ui/bot-avatar'
import { ModelBadge } from '../BotBrain'
import { dayClock, moodOf } from '@ari/contracts/bot-format'
import { SharedFileOpener, type OpenedSharedFile } from '../../shared-files/shared-file-store'
import { useBotDetails } from '../bot-details'
import { openBotsPanel } from '../bots-store'
import { BotComposer } from './BotComposer'
import { BotPanel, type NeedsYou } from './BotPanel'
import { BotThread, type WorkingSession } from './BotThread'
import { chatCards, chatItems, replyHasWork, type BotGroup } from './chat-items'
import { platformHint } from '@ari/contracts/bot-cards'
import { ChatHeader, ChatIntro, ChatNotice } from './chat-parts'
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
  const nextRun =
    view.nextRunAt === null
      ? null
      : `Next run ${dayClock(view.nextRunAt, Date.now()).replace(/^today /, '')}`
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
        details={
          <>
            <ModelBadge driverKind={bot.driverKind} modelId={bot.modelId} />
            {nextRun !== null ? (
              <span className="flex min-w-0 items-center gap-1.5" title={nextRun}>
                <Clock size={13} strokeWidth={1.7} aria-hidden className="shrink-0" />
                <span className="truncate">{nextRun}</span>
              </span>
            ) : null}
          </>
        }
      >
        <button
          type="button"
          aria-label={`${bot.name}'s profile`}
          title="Profile"
          onClick={onOpenProfile}
          className={iconButton}
        >
          <MoreHorizontal size={16} strokeWidth={1.7} aria-hidden />
        </button>
      </ChatHeader>
      {children}
    </section>
  )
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

  const routines = details.routines
  const draftPlatform = useMemo(() => platformHint(bot), [bot])
  const items = useMemo(
    () =>
      chatItems(session.messages, {
        botName: bot.name,
        running: session.running,
        turns: session.turns,
        spawns: session.spawns,
        queued: session.queued,
        draftPlatform,
        routineName: (id) => routines.find((routine) => routine.id === id)?.name,
        senderName: (id) => bots.find((other) => other.bot.sessionId === id)?.bot.name,
        when: (at) => dayClock(at, Date.now()),
      }),
    [
      session.messages,
      session.running,
      session.turns,
      session.spawns,
      session.queued,
      bot.name,
      routines,
      bots,
      draftPlatform,
    ],
  )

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
  const live = items.find((item): item is BotGroup => item.kind === 'bot' && item.live)
  const active =
    live && (replyHasWork(live) || live.pieces.some((piece) => piece.kind === 'bubble'))
  const restingMood =
    session.ready && (view.status === 'working' || view.status === 'needs-you')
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
      title: formatApprovalToolName(approval.toolName),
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
                  colour={bot.look.colour}
                  mark={<BotAvatar look={bot.look} size={54} mood={mood} />}
                  title="Start a conversation"
                />
              )
            ) : (
              <BotThread
                bot={bot}
                items={items}
                approvals={session.approvals}
                question={session.question}
                working={working}
                onRespondApproval={session.respondApproval}
                onAnswer={session.answer}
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
        />
      ) : null}
    </SharedFileOpener.Provider>
  )
}
