import { useEffect, useMemo, useRef, type ReactNode } from 'react'
import { Clock, MoreHorizontal } from 'lucide-react'
import type { BotMood, BotView } from '@ari/contracts/bots'
import { parseQuestionPayload } from '@ari/contracts/questions'
import { rpc } from '../../../lib/rpc'
import { cx, iconButton } from '../../../lib/recipes'
import { formatApprovalToolName } from '../../approvals/ApprovalCard'
import { BotAvatar } from '../BotAvatar'
import { ModelBadge } from '../BotBrain'
import { clock, dayClock, moodOf } from '../bot-format'
import { useBotDetails } from '../bot-details'
import { BotWash } from '../BotWash'
import { BotComposer } from './BotComposer'
import { BotPanel, type NeedsYou } from './BotPanel'
import { BotThread, type WorkingSession } from './BotThread'
import { chatItems } from './chat-items'
import { useBotSession } from './use-bot-session'

const CHIP =
  'inline-flex h-[26px] items-center gap-1.5 rounded-lg border border-border bg-bg/70 px-2.5 text-[12.5px] text-fg-muted'
const COLUMN = 'mx-auto w-full max-w-[660px] px-4'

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
        <p role="status" className="relative m-auto text-sm text-fg-subtle">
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

/** The chat's stage: the wash, then the bot's name, role, brain and next run. */
function Stage({
  view,
  onOpenProfile,
  children,
}: {
  view: BotView
  onOpenProfile: () => void
  children: ReactNode
}) {
  const { bot } = view
  return (
    <section
      aria-label={`Chat with ${bot.name}`}
      className="ari-stage flex min-w-0 flex-1 flex-col"
    >
      <BotWash colour={bot.look.colour} />
      <header className="relative flex h-[60px] shrink-0 items-center gap-3 px-5">
        <BotAvatar look={bot.look} size={30} mood={moodOf(view)} />
        <div className="flex min-w-0 flex-col gap-[3px]">
          <h1 className="ari-pixel truncate text-lg leading-none text-fg">{bot.name}</h1>
          {bot.role ? (
            <p className="truncate text-[12.5px] leading-tight text-fg-subtle">{bot.role}</p>
          ) : null}
        </div>
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <span className={CHIP}>
            <ModelBadge driverKind={bot.driverKind} modelId={bot.modelId} />
          </span>
          {view.nextRunAt !== null ? (
            <span className={CHIP}>
              <Clock size={12} strokeWidth={1.7} aria-hidden />
              Next run {dayClock(view.nextRunAt, Date.now()).replace(/^today /, '')}
            </span>
          ) : null}
          <button
            type="button"
            aria-label={`${bot.name}'s profile`}
            title="Profile"
            onClick={onOpenProfile}
            className={iconButton}
          >
            <MoreHorizontal size={16} strokeWidth={1.7} aria-hidden />
          </button>
        </div>
      </header>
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
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  const routines = details.routines
  const items = useMemo(
    () =>
      chatItems(session.messages, {
        botName: bot.name,
        running: session.running,
        turns: session.turns,
        spawns: session.spawns,
        queued: session.queued,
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
    ],
  )

  // The thread follows new messages unless the user has scrolled up to read.
  useEffect(() => {
    const element = scroller.current
    if (element && pinned.current) element.scrollTop = element.scrollHeight
  }, [items, session.approvals.length, session.question])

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
  const mood: BotMood = asking ? 'need' : session.running ? 'work' : moodOf(view)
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
  const lastAt = [...items].reverse().find((item) => item.kind === 'bot')?.at ?? null
  // A typed reply answers a question that takes free text.
  const freeText =
    session.question !== null &&
    parseQuestionPayload(session.question.prompt, session.question.choicesJson).kind === 'free-text'

  return (
    <>
      <Stage view={view} onOpenProfile={onOpenProfile}>
        <div
          ref={scroller}
          onScroll={(event) => {
            const element = event.currentTarget
            pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
          }}
          className="ari-scroll relative flex min-h-0 flex-1 flex-col overflow-y-auto"
        >
          <div className={cx(COLUMN, 'mt-auto')}>
            {!session.ready && items.length === 0 ? (
              <p role="status" className="py-10 text-center text-sm text-fg-subtle">
                Opening the chat…
              </p>
            ) : items.length === 0 && !asking ? (
              <div className="flex flex-col items-center gap-3 py-10 text-center">
                <BotAvatar look={bot.look} size={64} mood="idle" />
                <p className="text-sm text-fg-muted">{bot.name} is ready. Say what you need.</p>
              </div>
            ) : (
              <BotThread
                bot={bot}
                mood={mood}
                items={items}
                approvals={session.approvals}
                question={session.question}
                working={working}
                onRespondApproval={session.respondApproval}
                onAnswer={session.answer}
                onOpenSession={onOpenSession}
              />
            )}
            {lastAt !== null && items.length > 0 ? (
              <p className="-mt-2 mb-3 ml-[42px] text-[11.5px] text-fg-subtle">
                {clock(lastAt)}
                {asking ? ', waiting for your answer' : session.running ? ', working' : ''}
              </p>
            ) : null}
          </div>
        </div>
        <div className={cx(COLUMN, 'relative shrink-0 pb-[18px]')}>
          {session.error ? (
            <p role="status" className="mb-2 px-2 text-[12.5px] text-fg-subtle">
              {session.error}
            </p>
          ) : null}
          <BotComposer
            placeholder={freeText ? `Answer ${bot.name}` : `Message ${bot.name}`}
            running={session.running}
            onSend={async (text, images) => {
              if (freeText && images.length === 0) {
                session.answer(text)
                return true
              }
              return session.send(text, images)
            }}
            onStop={session.stop}
          />
        </div>
      </Stage>
      {panelOpen ? (
        <BotPanel
          view={view}
          details={details}
          needsYou={needsYou}
          projectNameOf={projectNameOf}
          onOpenSession={onOpenSession}
        />
      ) : null}
    </>
  )
}
