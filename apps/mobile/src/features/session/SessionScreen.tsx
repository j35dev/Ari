import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  ArrowDown,
  ChevronLeft,
  CornerLeftUp,
  Gauge,
  MessageSquarePlus,
  MoreHorizontal,
  PenLine,
  SlidersHorizontal,
  TerminalSquare,
} from 'lucide-react'
import { isHelmSession } from '@ari/contracts/helm'
import { AriaMark } from '@ari/ui/aria-mark'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { moodOf } from '@ari/contracts/bot-format'
import type { PermissionMode } from '@ari/contracts/common'
import type { ChildTask } from '@ari/contracts/agent-control'
import { useApp } from '../../lib/app-state'
import { delivered } from '../../lib/transcript'
import { useTranscript } from '../../lib/use-transcript'
import type { OutboxEntry } from './Composer'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { agentState, agentsStatus } from '../../lib/delegation'
import { Agents } from './Agents'
import { BottomSheet } from '../../components/ui'
import { Conversation } from './Conversation'
import { AttentionDock } from './AttentionDock'
import { Composer } from './Composer'
import { Files } from './Files'
import { SessionDetails } from './SessionDetails'
import { UsageSheet } from '../usage/UsageSheet'
import { ReviewIntegration } from './ReviewIntegration'
import { ModelPicker, modelChipLabel } from '../../components/ModelPicker'
import { SessionControls } from '../../components/SessionControls'
import { EmptyState } from '../../components/EmptyState'
import { computerName } from '../../lib/computers'
import { Changes } from './Changes'
import { AriaDesk } from '../aria/AriaDesk'
import type { BotMode } from '../bots/BotScreen'
import { BotInbox, BotMemory, BotRoutines } from '../bots/BotPanels'
import { BotSettingsSheet } from '../bots/BotSettingsSheet'
import { botStatusText } from '../../lib/bots'
const Terminal = lazy(async () => {
  const module = await import('./Terminal')
  return { default: module.Terminal }
})

const NO_TASKS: ChildTask[] = []
type View =
  'conversation' | 'changes' | 'files' | 'terminal' | 'desk' | 'inbox' | 'routines' | 'memory'
const VIEW_TITLE: Record<Exclude<View, 'conversation'>, string> = {
  changes: 'Changes',
  files: 'Files',
  terminal: 'Terminal',
  desk: 'Aria’s desk',
  inbox: 'Inbox',
  routines: 'Routines',
  memory: 'Memory',
}

/** Things to ask Aria first; each fills the composer rather than sending itself. */
const ARIA_STARTERS = [
  'What needs me right now?',
  'What is running, and how is it going?',
  'Summarise what finished today.',
]

interface SessionScreenProps {
  sessionId: string
  onBack: () => void
  onForked: (sessionId: string) => void
  onOpenSession?: (sessionId: string) => void
  /** This is Aria's chat: her name, her desk, and none of a project session's tools. */
  aria?: boolean
  /** Aria's chat was replaced by a new one with this id. */
  onAriaReplaced?: (sessionId: string) => void
  /** This is a bot's chat: its face and name, its Inbox, Routines and Memory. */
  bot?: BotMode
}

/** A phone-sized workspace with resumable activity, explicit approvals, and durable drafts. */
export function SessionScreen(props: SessionScreenProps): ReactNode {
  const app = useApp()
  return (
    <SessionWorkspace
      key={`${app.origin}:${app.session?.deviceId ?? ''}:${props.sessionId}`}
      {...props}
    />
  )
}

function SessionWorkspace({
  sessionId,
  onBack,
  onForked,
  // Moves to another session: a delegated agent, or the session that delegated to this one.
  onOpenSession = onForked,
  aria: openedAsAria = false,
  onAriaReplaced,
  bot,
}: SessionScreenProps): ReactNode {
  const app = useApp()
  const {
    transcript: snapshot,
    failure: readFailure,
    reload: load,
    loadEarlier,
    loadingEarlier,
  } = useTranscript(sessionId)
  const [view, setView] = useState<View>('conversation')
  const [details, setDetails] = useState(false)
  const [toolsOpen, setToolsOpen] = useState(false)
  const [usage, setUsage] = useState(false)
  const [pickingModel, setPickingModel] = useState(false)
  const [archiveConfirm, setArchiveConfirm] = useState(false)
  const [newChatConfirm, setNewChatConfirm] = useState(false)
  const [replacing, setReplacing] = useState(false)
  const [botSettings, setBotSettings] = useState(false)
  const [prefill, setPrefill] = useState<{ text: string; nonce: number } | null>(null)
  // A notification or a link can land on Aria's chat by its id alone.
  const aria = openedAsAria || isHelmSession(snapshot?.session)
  const [terminalOpened, setTerminalOpened] = useState(false)
  const [actionFailure, setFailure] = useState<string | null>(null)
  const failure = actionFailure ?? readFailure
  const [showJump, setShowJump] = useState(false)
  const [outbox, setOutbox] = useState<OutboxEntry | null>(null)
  const scroll = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  /** Distance from the bottom before an older page was added above. */
  const anchor = useRef<number | null>(null)
  const firstMessageId = snapshot?.messages[0]?.id
  // An older page is added above what the user is reading; keep their place.
  useLayoutEffect(() => {
    const element = scroll.current
    if (element !== null && anchor.current !== null) {
      element.scrollTop = element.scrollHeight - anchor.current
      anchor.current = null
    }
  }, [firstMessageId])
  const stickToBottom = useCallback((): void => {
    const element = scroll.current
    if (element !== null && follow.current && view === 'conversation')
      element.scrollTop = element.scrollHeight
  }, [view])
  useLayoutEffect(stickToBottom, [snapshot, outbox, stickToBottom])
  const hasTranscript = snapshot !== null
  useEffect(() => {
    // Content growing (a streamed reply, an image loading, the keyboard
    // shrinking the viewport) keeps the newest line in view while following.
    const element = scroll.current
    const inner = content.current
    if (element === null || typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver(stickToBottom)
    observer.observe(element)
    if (inner !== null) observer.observe(inner)
    return () => observer.disconnect()
  }, [stickToBottom, hasTranscript])
  // An accepted message leaves the outbox once the conversation shows it.
  const outboxFrom = useRef(0)
  const messageCount = useRef(0)
  useLayoutEffect(() => {
    messageCount.current = snapshot?.messages.length ?? 0
  })
  const changeOutbox = useCallback((entry: OutboxEntry | null): void => {
    if (entry?.state === 'sending') outboxFrom.current = messageCount.current
    setOutbox(entry)
  }, [])
  useEffect(() => {
    if (
      outbox?.state === 'accepted' &&
      snapshot !== null &&
      delivered(snapshot.messages, outbox.text, outboxFrom.current)
    )
      setOutbox(null)
  }, [outbox, snapshot])
  useEffect(() => {
    if (outbox?.state !== 'accepted') return
    // A steer, or a desktop that records it differently: do not keep it forever.
    const expire = setTimeout(() => setOutbox(null), 10_000)
    return () => clearTimeout(expire)
  }, [outbox])
  const waiting =
    snapshot !== null && snapshot.pendingApprovals.length + snapshot.pendingInputs.length > 0
  /** The journal says running, yet nothing executes on the desktop. */
  const stalled = snapshot?.session.status === 'running' && snapshot.summary.live === false
  // The turn began with the last message the user sent.
  const workingSince = snapshot?.messages.findLast((message) => message.role === 'user')?.createdAt
  const open = (next: View): void => {
    setView(next)
    follow.current = next === 'conversation'
    if (next === 'terminal') setTerminalOpened(true)
    setToolsOpen(false)
  }
  const projectName =
    app.projects.find((project) => project.id === snapshot?.summary.projectId)?.name ?? 'Workspace'
  const tasks = snapshot?.tasks ?? NO_TASKS
  const parent = snapshot?.parent ?? null
  /** A session that ended its turn to wait is not "ready": its agents are still at it. */
  const delegated = agentsStatus(tasks)
  const sessions = app.sessions
  // Stable between renders, so streamed updates re-render only the message that changed.
  const titleOf = useCallback(
    (id: string): string | undefined =>
      tasks.find((task) => task.sessionId === id)?.title ??
      (parent?.id === id ? parent.title : sessions.find((entry) => entry.id === id)?.title),
    [tasks, parent, sessions],
  )
  /** Each running agent is stopped in turn; the desktop carries a stop down to whatever it delegated. */
  async function stopAgents(): Promise<void> {
    const session = app.session
    if (session === null) return
    const running = tasks.filter((task) => {
      const state = agentState(task)
      return state === 'working' || state === 'needs-you'
    })
    const results = await Promise.allSettled(
      running.map((task) => session.send({ op: 'session.interrupt', sessionId: task.sessionId })),
    )
    if (results.some((result) => result.status === 'rejected'))
      setFailure('Some agents could not be stopped.')
    await load()
  }
  const can = (op: string): boolean =>
    app.session?.supports(op) === true && app.connection === 'connected'
  /** Model, effort and mode changes are confirmed by re-reading the session, never assumed. */
  function update(
    change: { modelId: string | null } | { effort: string } | { permissionMode: PermissionMode },
  ): void {
    void app.session
      ?.send({ op: 'session.update', sessionId, ...change })
      .then(async () => {
        await load()
        await app.refresh()
      })
      .catch((error: unknown) => setFailure(messageOf(error)))
  }
  async function archive(): Promise<void> {
    try {
      await app.session?.send({ op: 'session.archive', sessionId })
      await app.refresh()
      onBack()
    } catch (error) {
      setFailure(messageOf(error))
    }
  }
  return (
    <div className="mobile-shell relative">
      <header className="flex shrink-0 items-center gap-0.5 px-1.5 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button
          type="button"
          className="icon-button"
          aria-label={view === 'conversation' ? 'Back' : 'Back to chat'}
          onClick={() => (view === 'conversation' ? onBack() : setView('conversation'))}
        >
          <ChevronLeft size={22} />
        </button>
        {bot !== undefined && (
          <BotAvatar
            look={bot.bot.look}
            size={24}
            mood={moodOf(bot.bot)}
            className="mr-1.5 shrink-0"
          />
        )}
        {aria && (
          <AriaMark
            size={22}
            className="mr-1.5 shrink-0"
            state={
              waiting
                ? 'attention'
                : snapshot?.session.status === 'running' && !stalled
                  ? 'thinking'
                  : 'idle'
            }
          />
        )}
        <div className="min-w-0 flex-1 py-1">
          <h1 className="truncate text-[15px] font-semibold leading-5 tracking-tight">
            {view !== 'conversation'
              ? VIEW_TITLE[view]
              : bot !== undefined
                ? bot.bot.name
                : aria
                  ? 'Aria'
                  : snapshot?.summary.title || 'Session'}
          </h1>
          <p className="flex items-center gap-1.5 text-[11px] text-fg-muted">
            <span
              className={`size-1.5 shrink-0 rounded-full ${app.connection !== 'connected' ? 'bg-fg-subtle' : stalled ? 'bg-warning' : snapshot?.session.status === 'running' ? 'status-pulse bg-success' : waiting || delegated?.endsWith('you') === true ? 'bg-warning' : snapshot?.session.status === 'error' ? 'bg-danger' : 'bg-fg-subtle'}`}
            />
            <span className="truncate">
              {bot !== undefined
                ? `${bot.bot.role || 'Bot'}, ${app.connection !== 'connected' ? 'last known state' : botStatusText(bot.bot)}`
                : `${app.activeComputer?.name ?? (app.origin === null ? 'Computer' : computerName(app.origin))} · ${aria ? 'every project' : projectName}, ${
                    app.connection !== 'connected'
                      ? 'last known state'
                      : stalled
                        ? 'not responding'
                        : snapshot?.session.status === 'running'
                          ? 'working'
                          : waiting
                            ? 'waiting for you'
                            : snapshot?.session.status === 'error'
                              ? 'stopped with an error'
                              : (delegated ?? 'ready')
                  }`}
            </span>
          </p>
        </div>
        <button
          type="button"
          className="icon-button text-fg-muted"
          aria-label="More"
          onClick={() => setToolsOpen(true)}
        >
          <MoreHorizontal size={19} />
        </button>
      </header>
      <nav aria-label="Session views" className="shrink-0 border-b border-border px-5">
        <div className="flex gap-6">
          {(bot !== undefined
            ? ([
                { id: 'conversation', label: 'Chat', available: true },
                { id: 'inbox', label: 'Inbox', available: true },
                { id: 'routines', label: 'Routines', available: true },
                { id: 'memory', label: 'Memory', available: true },
              ] as const)
            : aria
              ? ([
                  { id: 'conversation', label: 'Chat', available: true },
                  { id: 'desk', label: 'Desk', available: true },
                ] as const)
              : ([
                  { id: 'conversation', label: 'Chat', available: true },
                  {
                    id: 'changes',
                    label: 'Changes',
                    available: app.session?.supports('changes.files') === true,
                  },
                  {
                    id: 'files',
                    label: 'Files',
                    available: app.session?.supports('files.list') === true,
                  },
                  {
                    id: 'terminal',
                    label: 'Terminal',
                    available: app.session?.supports('terminal.create') === true,
                  },
                ] as const)
          )
            .filter((entry) => entry.available)
            .map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={view === entry.id}
                className="workspace-tab"
                // Her desk and a bot's panels are drawn from what the phone already read.
                disabled={
                  entry.id !== 'conversation' &&
                  entry.id !== 'desk' &&
                  bot === undefined &&
                  app.connection !== 'connected'
                }
                onClick={() => open(entry.id)}
              >
                {entry.label}
              </button>
            ))}
        </div>
      </nav>
      <ConnectionStrip detail="Your draft stays on this phone." />
      {stalled && app.connection === 'connected' && (
        <div
          role="status"
          className="flex shrink-0 items-center gap-3 border-b border-border px-4 py-1.5 text-xs text-fg-muted"
        >
          <p className="min-w-0 flex-1">
            The agent stopped responding on your computer. Stop it to use this session again.
          </p>
          {can('session.interrupt') && (
            <button
              type="button"
              className="min-h-9 shrink-0 font-medium text-fg"
              onClick={() =>
                void app.session
                  ?.send({ op: 'session.interrupt', sessionId })
                  .then(load)
                  .then(app.refresh)
                  .catch((error: unknown) => setFailure(messageOf(error)))
              }
            >
              Stop
            </button>
          )}
        </div>
      )}
      {toolsOpen && (
        <BottomSheet
          title={bot?.bot.name ?? (aria ? 'Aria' : snapshot?.summary.title || 'Session')}
          onClose={() => setToolsOpen(false)}
        >
          <ul className="pb-2">
            {bot !== undefined && (
              <li>
                <button
                  type="button"
                  className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                  disabled={!can('bots.update')}
                  onClick={() => {
                    setToolsOpen(false)
                    setBotSettings(true)
                  }}
                >
                  <PenLine size={18} className="text-fg-muted" />
                  Edit bot
                </button>
              </li>
            )}
            {aria && can('aria.newChat') && (
              <li>
                <button
                  type="button"
                  className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                  onClick={() => {
                    setToolsOpen(false)
                    setNewChatConfirm(true)
                  }}
                >
                  <MessageSquarePlus size={18} className="text-fg-muted" />
                  New chat
                </button>
              </li>
            )}
            {(
              [
                {
                  id: 'terminal',
                  label: 'Terminal',
                  icon: TerminalSquare,
                  enabled: !aria && bot === undefined && can('terminal.create'),
                },
              ] as const
            )
              .filter((entry) => entry.enabled)
              .map(({ id, label, icon: Icon }) => (
                <li key={id}>
                  <button
                    type="button"
                    className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                    onClick={() => open(id)}
                  >
                    <Icon size={18} className="text-fg-muted" />
                    {label}
                  </button>
                </li>
              ))}
            {can('usage.allowance') && (
              <li>
                <button
                  type="button"
                  className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                  onClick={() => {
                    setToolsOpen(false)
                    setUsage(true)
                  }}
                >
                  <Gauge size={18} className="text-fg-muted" />
                  Usage
                </button>
              </li>
            )}
            {/* Forking, renaming and archiving do not apply to her one chat, nor a bot's. */}
            {!aria && bot === undefined && (
              <li>
                <button
                  type="button"
                  className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                  disabled={snapshot === null}
                  onClick={() => {
                    setToolsOpen(false)
                    setDetails(true)
                  }}
                >
                  <SlidersHorizontal size={18} className="text-fg-muted" />
                  Details
                </button>
              </li>
            )}
          </ul>
        </BottomSheet>
      )}
      {view === 'conversation' && parent !== null && (
        <button
          type="button"
          aria-label={`Open parent session: ${parent.title}`}
          className="mx-4 mb-1 flex min-h-9 shrink-0 items-center gap-1.5 self-start rounded-full bg-surface-1 px-3 text-xs text-fg-muted"
          onClick={() => onOpenSession(parent.id)}
        >
          <CornerLeftUp size={13} aria-hidden className="shrink-0 text-accent" />
          <span className="max-w-[70vw] truncate">{parent.title || 'Parent session'}</span>
        </button>
      )}
      {failure !== null && (
        <div
          role="alert"
          className="flex items-center gap-2 border-b border-border bg-danger-subtle px-4 py-2 text-xs text-danger"
        >
          <span className="flex-1">{failure}</span>
          <button
            type="button"
            className="min-h-11 shrink-0"
            onClick={() => {
              setFailure(null)
              void load()
            }}
          >
            Refresh session
          </button>
        </div>
      )}
      <div
        ref={scroll}
        onScroll={() => {
          const element = scroll.current
          if (element !== null) {
            follow.current = element.scrollHeight - element.scrollTop - element.clientHeight < 120
            if (showJump === follow.current) setShowJump(!follow.current)
          }
        }}
        className={`min-h-0 flex-1 overscroll-contain py-4 [overflow-anchor:none] ${view === 'conversation' || view === 'terminal' ? 'px-5' : 'px-4'} ${view === 'terminal' ? 'overflow-hidden' : 'overflow-y-auto'}`}
      >
        {snapshot === null && app.connection !== 'connected' ? (
          <EmptyState
            title="Reconnect to this session"
            detail="The conversation stays on your computer. Your saved draft is here when the connection returns."
          />
        ) : (
          snapshot === null && (
            <p role="status" className="text-sm text-fg-muted">
              Loading session…
            </p>
          )
        )}
        {view === 'conversation' && snapshot !== null && (
          <div ref={content}>
            {snapshot.earlier > 0 && (
              <button
                type="button"
                className="mx-auto mb-4 flex min-h-9 items-center px-3 text-xs text-fg-subtle"
                disabled={loadingEarlier}
                onClick={() => {
                  const element = scroll.current
                  if (element !== null) anchor.current = element.scrollHeight - element.scrollTop
                  void loadEarlier()
                }}
              >
                {loadingEarlier
                  ? 'Loading earlier messages…'
                  : `Show ${snapshot.earlier} earlier messages`}
              </button>
            )}
            {bot !== undefined && snapshot.messages.length === 0 && outbox === null ? (
              <div className="flex flex-col items-center px-4 pb-4 pt-10 text-center">
                <BotAvatar look={bot.bot.look} size={56} mood="idle" />
                <h2 className="mt-5 text-[22px] font-semibold tracking-tight">{bot.bot.name}</h2>
                {bot.bot.role !== '' && (
                  <p className="mt-2 max-w-72 text-sm leading-relaxed text-fg-muted">
                    {bot.bot.role}
                  </p>
                )}
              </div>
            ) : aria && snapshot.messages.length === 0 && outbox === null ? (
              <div className="flex flex-col items-center px-4 pb-4 pt-10 text-center">
                <AriaMark size={48} />
                <h2 className="mt-5 text-[22px] font-semibold tracking-tight">Ask Aria</h2>
                <p className="mt-2 max-w-72 text-sm leading-relaxed text-fg-muted">
                  She knows every project on this computer, starts sessions in them, and tells you
                  what needs you.
                </p>
                <ul className="mt-6 w-full space-y-2">
                  {ARIA_STARTERS.map((starter) => (
                    <li key={starter}>
                      <button
                        type="button"
                        className="min-h-12 w-full rounded-xl bg-surface-1 px-4 py-2.5 text-left text-sm text-fg-muted"
                        onClick={() => setPrefill({ text: starter, nonce: Date.now() })}
                      >
                        {starter}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ) : (
              <Conversation
                messages={snapshot.messages}
                sessionId={sessionId}
                running={snapshot.session.status === 'running' && !stalled}
                titleOf={titleOf}
                onOpenSession={onOpenSession}
                outbox={outbox}
              />
            )}
          </div>
        )}
        {view === 'desk' && <AriaDesk onOpen={onOpenSession} />}
        {bot !== undefined && view === 'inbox' && (
          <BotInbox
            messages={snapshot?.messages ?? []}
            cards={bot.cards}
            earlier={snapshot?.earlier ?? 0}
          />
        )}
        {bot !== undefined && view === 'routines' && (
          <BotRoutines details={bot.details} send={bot.send} disabled={!can('bots.routine.add')} />
        )}
        {bot !== undefined && view === 'memory' && (
          <BotMemory details={bot.details} send={bot.send} disabled={!can('bots.memory.add')} />
        )}
        {view === 'changes' && (
          <>
            {snapshot?.session.parentSessionId != null && (
              <ReviewIntegration sessionId={sessionId} onChanged={load} />
            )}
            <Changes sessionId={sessionId} />
          </>
        )}
        {view === 'files' && <Files sessionId={sessionId} />}
        {terminalOpened && (
          <Suspense
            fallback={
              <p role="status" className="text-sm text-fg-muted">
                Loading terminal…
              </p>
            }
          >
            <Terminal sessionId={sessionId} active={view === 'terminal'} />
          </Suspense>
        )}
      </div>
      {view === 'conversation' && showJump && (
        <div className="relative h-0 shrink-0">
          <button
            type="button"
            aria-label="Jump to latest messages"
            className="absolute -top-14 left-1/2 flex size-10 -translate-x-1/2 items-center justify-center rounded-full border border-border bg-surface-2 shadow-[var(--ari-shadow-2)]"
            onClick={() => {
              follow.current = true
              setShowJump(false)
              scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })
            }}
          >
            <ArrowDown size={17} />
          </button>
        </div>
      )}
      {view === 'conversation' && (
        <Agents
          tasks={tasks}
          onOpen={onOpenSession}
          {...(can('session.interrupt') ? { onStopAll: stopAgents } : {})}
        />
      )}
      {view === 'conversation' && waiting && snapshot !== null && (
        <AttentionDock
          disabled={app.connection !== 'connected'}
          approvals={snapshot.pendingApprovals}
          inputs={snapshot.pendingInputs}
          onApprove={async (approvalId, optionId) => {
            if (!can('approval.respond')) throw new Error('Reconnect before answering.')
            await app.session?.send({ op: 'approval.respond', sessionId, approvalId, optionId })
            await load()
          }}
          onAnswer={async (inputId, value) => {
            if (!can('input.respond')) throw new Error('Reconnect before answering.')
            await app.session?.send({ op: 'input.respond', sessionId, inputId, value })
            await load()
          }}
        />
      )}
      {view === 'conversation' && !waiting && (
        <Composer
          sessionId={sessionId}
          // A dead turn is not work in progress; the banner above offers to stop it.
          status={stalled ? 'idle' : (snapshot?.session.status ?? 'idle')}
          disabled={!can('session.prompt') || snapshot === null}
          placeholder={
            bot !== undefined ? `Message ${bot.bot.name}` : aria ? 'Ask Aria' : 'Message'
          }
          {...(prefill === null ? {} : { prefill })}
          {...(workingSince === undefined ? {} : { workingSince })}
          controls={
            // A bot's brain is its own setting, changed from Edit bot.
            snapshot !== null &&
            bot === undefined && (
              <SessionControls
                driverKind={snapshot.session.driverKind}
                modelId={snapshot.session.modelId ?? ''}
                modelLabel={modelChipLabel(
                  app.catalog,
                  snapshot.session.driverKind,
                  snapshot.session.modelId ?? '',
                )}
                effort={snapshot.session.effort ?? null}
                permissionMode={snapshot.session.permissionMode}
                running={snapshot.session.status === 'running'}
                disabled={!can('session.update')}
                modelDisabled={snapshot.session.status === 'running'}
                onPickModel={() => setPickingModel(true)}
                onEffort={(effort) => update({ effort })}
                onMode={(permissionMode) => update({ permissionMode })}
              />
            )
          }
          onSent={load}
          onError={setFailure}
          onOutbox={changeOutbox}
        />
      )}
      {pickingModel && snapshot !== null && (
        <ModelPicker
          fixedProvider
          driverKind={snapshot.session.driverKind}
          modelId={snapshot.session.modelId ?? ''}
          onClose={() => setPickingModel(false)}
          onSelect={(_driver, modelId) => {
            if (!can('session.update') || snapshot.session.status === 'running') return
            update({ modelId: modelId || null })
          }}
        />
      )}
      {usage && (
        <UsageSheet
          {...(snapshot === null ? {} : { current: snapshot.session.driverKind })}
          onClose={() => setUsage(false)}
        />
      )}
      {details && snapshot !== null && (
        <SessionDetails
          session={snapshot.session}
          onClose={() => setDetails(false)}
          onChanged={load}
          onForked={onForked}
          {...(can('session.archive')
            ? {
                onArchive: () => {
                  setDetails(false)
                  setArchiveConfirm(true)
                },
              }
            : {})}
        />
      )}
      {newChatConfirm && (
        <BottomSheet title="Start a new chat with Aria?" onClose={() => setNewChatConfirm(false)}>
          <p className="py-3 text-sm leading-relaxed text-fg-muted">
            This deletes the current conversation on your computer too. Sessions she started keep
            running and stay on her desk.
          </p>
          <div className="mt-2 flex gap-3">
            <button
              type="button"
              className="secondary-button flex-1"
              disabled={replacing}
              onClick={() => setNewChatConfirm(false)}
            >
              Keep it
            </button>
            <button
              type="button"
              className="primary-button flex-1"
              disabled={replacing}
              onClick={() => {
                setReplacing(true)
                void app
                  .newAriaChat()
                  .then((id) => {
                    setNewChatConfirm(false)
                    onAriaReplaced?.(id)
                  })
                  .catch((error: unknown) => {
                    setNewChatConfirm(false)
                    setFailure(messageOf(error))
                  })
                  .finally(() => setReplacing(false))
              }}
            >
              {replacing ? 'Starting…' : 'New chat'}
            </button>
          </div>
        </BottomSheet>
      )}
      {botSettings && bot !== undefined && (
        <BotSettingsSheet bot={bot} onClose={() => setBotSettings(false)} />
      )}
      {archiveConfirm && (
        <BottomSheet title="Archive session?" onClose={() => setArchiveConfirm(false)}>
          <p className="py-3 text-sm text-fg-muted">
            The session stays on your computer and can be restored there.
          </p>
          <button type="button" className="primary-button w-full" onClick={() => void archive()}>
            Archive
          </button>
        </BottomSheet>
      )}
    </div>
  )
}
function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : 'the desktop refused that'
}
