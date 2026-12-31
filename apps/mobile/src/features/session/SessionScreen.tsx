import {
  lazy,
  Suspense,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import {
  Archive,
  ArrowDown,
  ChevronLeft,
  CornerLeftUp,
  FileDiff,
  FolderOpen,
  Gauge,
  Inbox,
  LayoutList,
  MessageSquarePlus,
  MoreHorizontal,
  PenLine,
} from 'lucide-react'
import { DeleteChat } from '../archived/DeleteChat'
import { isHelmSession } from '@ari/contracts/helm'
import { AriaMark } from '@ari/ui/aria-mark'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { chiefState } from '@ari/ui/chief-status'
import { FoldMark } from '@ari/ui/fold-mark'
import { moodOf } from '@ari/contracts/bot-format'
import type { PermissionMode } from '@ari/contracts/common'
import type { ChildTask } from '@ari/contracts/agent-control'
import type { QueuedMessage } from '@ari/contracts/attachments'
import type { RemoteWorker } from '@ari/contracts/remote'
import { useApp } from '../../lib/app-state'
import { useTranscript } from '../../lib/use-transcript'
import type { OutboxEntry } from '../../lib/outbox'
import { useSeen } from '../../lib/finished'
import { useOutbox } from '../../lib/use-outbox'
import { QueueTray } from './QueueTray'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { agentState, agentsStatus, isLive } from '../../lib/delegation'
import { Agents } from './Agents'
import { BottomSheet } from '../../components/ui'
import { AttentionDock } from './AttentionDock'
import { Composer } from './Composer'
import { Files } from './Files'
import { SessionDetails } from './SessionDetails'
import { UsageGlance } from '../usage/UsageGlance'
import { ReviewIntegration } from './ReviewIntegration'
import { modelChipLabel } from '../../components/ModelPicker'
import { SessionControls } from '../../components/SessionControls'
import { SheetRow } from '../../components/SheetRow'
import { PlaceTag } from '../../components/PlaceTag'
import { Unreachable } from '../../components/Unreachable'
import { useReading } from '../../lib/use-reading'
import { placeOf } from '../../lib/places'
import { Changes } from './Changes'
import { AriaDesk } from '../aria/AriaDesk'
import type { BotMode } from '../bots/BotScreen'
import { botStatusText } from '../../lib/bots'
import { ChiefBoard } from '../chiefs/ChiefBoard'
import type { ChiefMode } from '../chiefs/ChiefScreen'
// Drawing Markdown is most of this screen's code. The header and the composer do
// not wait for it: only what is said arrives after them.
const Conversation = lazy(async () => {
  const module = await import('./Conversation')
  return { default: module.Conversation }
})
const BotInbox = lazy(async () => {
  const module = await import('../bots/BotPanels')
  return { default: module.BotInbox }
})
const BotRoutines = lazy(async () => {
  const module = await import('../bots/BotPanels')
  return { default: module.BotRoutines }
})
const BotMemory = lazy(async () => {
  const module = await import('../bots/BotPanels')
  return { default: module.BotMemory }
})
const BotSettingsSheet = lazy(async () => {
  const module = await import('../bots/BotSettingsSheet')
  return { default: module.BotSettingsSheet }
})
const UsageSheet = lazy(async () => {
  const module = await import('../usage/UsageSheet')
  return { default: module.UsageSheet }
})
const Terminal = lazy(async () => {
  const module = await import('./Terminal')
  return { default: module.Terminal }
})

const NO_TASKS: ChildTask[] = []
const NO_WORKERS: RemoteWorker[] = []
const NO_QUEUE: QueuedMessage[] = []
/** Messages for the queue wait beside it; one that got stuck needs its buttons in the chat. */
const inTray = (entry: OutboxEntry): boolean =>
  entry.mode === 'queue' && (entry.state === 'sending' || entry.state === 'accepted')
type View =
  | 'conversation'
  | 'changes'
  | 'files'
  | 'terminal'
  | 'desk'
  | 'inbox'
  | 'routines'
  | 'memory'
  | 'board'
const BOT_VIEWS = [
  { id: 'conversation', label: 'Chat' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'routines', label: 'Routines' },
  { id: 'memory', label: 'Memory' },
] as const
const ARIA_VIEWS = [
  { id: 'conversation', label: 'Chat' },
  { id: 'desk', label: 'Desk' },
] as const
/** What a project's session can show, and the operation the computer must offer for it. */
const SESSION_VIEWS = [
  { id: 'conversation', label: 'Chat' },
  { id: 'changes', label: 'Changes', op: 'changes.files' },
  { id: 'files', label: 'Files', op: 'files.list' },
  { id: 'terminal', label: 'Terminal', op: 'terminal.create' },
] as const
/** A Chief's is a project's session with its board beside the chat. */
const CHIEF_VIEWS = [
  SESSION_VIEWS[0],
  { id: 'board', label: 'Board' },
  ...SESSION_VIEWS.slice(1),
] as const
/** The views worth a tap while the row of words is away. */
const SHORTCUTS = {
  changes: FileDiff,
  files: FolderOpen,
  desk: LayoutList,
  board: LayoutList,
  inbox: Inbox,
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
  /** This is a Chief's chat: its face and name, and its board. */
  chief?: ChiefMode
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
  chief,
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
  const [archiveConfirm, setArchiveConfirm] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [restoring, setRestoring] = useState(false)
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
  const scroll = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const follow = useRef(true)
  const isFollowing = useCallback(() => follow.current, [])
  const byHand = useRef(false)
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
  const { reading, onScrolled, placed, show } = useReading()
  const stickToBottom = useCallback((): void => {
    const element = scroll.current
    if (element !== null && follow.current && view === 'conversation') {
      element.scrollTop = element.scrollHeight
      placed(element)
    }
  }, [view, placed])
  /** Where the conversation was left, to find it there again after a look at the files. */
  const leftAt = useRef<number | null>(null)
  useLayoutEffect(() => {
    const element = scroll.current
    if (element === null) return
    if (view !== 'conversation') element.scrollTop = 0
    else if (leftAt.current !== null) element.scrollTop = leftAt.current
    leftAt.current = null
    placed(element)
  }, [view, placed])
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
  const { outbox, entries } = useOutbox(sessionId, snapshot)
  useSeen(app.origin, sessionId)
  const outgoing = entries.filter((entry) => !inTray(entry))
  useLayoutEffect(stickToBottom, [snapshot, entries, stickToBottom])
  const waiting =
    snapshot !== null && snapshot.pendingApprovals.length + snapshot.pendingInputs.length > 0
  /** The journal says running, yet nothing executes on the desktop. */
  const stalled = snapshot?.session.status === 'running' && snapshot.summary.live === false
  // The turn began with the last message the user sent.
  const workingSince = snapshot?.messages.findLast((message) => message.role === 'user')?.createdAt
  const open = (next: View): void => {
    if (view === 'conversation' && next !== 'conversation' && !follow.current)
      leftAt.current = scroll.current?.scrollTop ?? null
    setView(next)
    show()
    if (next === 'terminal') setTerminalOpened(true)
    setToolsOpen(false)
  }
  const tasks = snapshot?.tasks ?? NO_TASKS
  const workers = snapshot?.workers ?? NO_WORKERS
  const parent = snapshot?.parent ?? null
  const can = (op: string): boolean =>
    app.session?.supports(op) === true && app.connection === 'connected'
  /** A session that ended its turn to wait is not "ready": its agents are still at it. */
  const delegated = agentsStatus(tasks, workers.length)
  const sessions = app.sessions
  // Stable between renders, so streamed updates re-render only the message that changed.
  const titleOf = useCallback(
    (id: string): string | undefined =>
      tasks.find((task) => task.sessionId === id)?.title ??
      (parent?.id === id ? parent.title : sessions.find((entry) => entry.id === id)?.title),
    [tasks, parent, sessions],
  )
  /** While a reply runs its own Stop comes first; the computer ends its sub-agents only after it. */
  const replying =
    !stalled &&
    (snapshot?.session.status === 'running' || snapshot?.session.status === 'waiting-approval')
  const stopsBelow = !replying && can('session.stopChildren')
  const agentsLive = workers.length > 0 || tasks.some((task) => isLive(agentState(task)))
  const canStopAgents =
    agentsLive && (stopsBelow || (workers.length === 0 && can('session.interrupt')))
  /** All at once where the computer can; otherwise each running agent in turn. */
  async function stopAgents(): Promise<void> {
    const session = app.session
    if (session === null) return
    if (stopsBelow) {
      try {
        await session.send({ op: 'session.stopChildren', sessionId })
      } catch (error) {
        setFailure(messageOf(error))
      }
      await load()
      return
    }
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
  /** Model, effort and mode changes are confirmed by re-reading the session, never assumed. */
  function update(
    change:
      | { modelId: string | null }
      | { effort: string }
      | { speed: string | null }
      | { permissionMode: PermissionMode },
  ): Promise<void> {
    return Promise.resolve(app.session?.send({ op: 'session.update', sessionId, ...change }))
      .then(async () => {
        await load()
        void app.refresh().catch(() => undefined)
      })
      .catch((error: unknown) => setFailure(messageOf(error)))
  }
  /** Sends a waiting message into the turn in progress, or takes it out of the queue. */
  async function moveQueued(
    op: 'session.steer.attachments' | 'session.dequeue',
    { text, attachments }: QueuedMessage,
  ): Promise<void> {
    try {
      await app.session?.send({
        op,
        sessionId,
        text,
        ...(attachments.length === 0 ? {} : { attachmentIds: attachments.map((item) => item.id) }),
      })
    } catch (error) {
      setFailure(messageOf(error))
    }
    // Whatever was answered, the queue itself says what is still in it.
    await load()
  }
  function sendAgain(entry: OutboxEntry): void {
    const { session } = app
    if (session === null) return
    outbox.remove(entry.key)
    const { text, attachmentIds } = entry
    const mode = snapshot?.session.status === 'running' && !stalled ? 'queue' : 'send'
    void outbox
      .send(
        session,
        { text, attachmentIds, mode },
        { messages: snapshot?.messages ?? [], queued: snapshot?.queued ?? null },
      )
      .then((sent) => {
        if (sent.is === 'accepted') void load()
        if (sent.is !== 'refused') return
        setFailure(sent.reason)
        setPrefill({ text, nonce: Date.now() })
      })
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
  async function restore(): Promise<void> {
    setRestoring(true)
    try {
      await app.session?.send({ op: 'session.restore', sessionId })
      await Promise.all([load(), app.refresh()])
    } catch (error) {
      setFailure(messageOf(error))
    } finally {
      setRestoring(false)
    }
  }
  const latest = useRef({ open, update, moveQueued, snapshot })
  useLayoutEffect(() => {
    latest.current = { open, update, moveQueued, snapshot }
  })
  const openChanges = useCallback(() => latest.current.open('changes'), [])
  // What the composer is given stays the same while a reply is written, so it is not redrawn.
  const before = useCallback(
    () => ({
      messages: latest.current.snapshot?.messages ?? [],
      queued: latest.current.snapshot?.queued ?? null,
    }),
    [],
  )
  const driverKind = snapshot?.session.driverKind
  const modelId = snapshot?.session.modelId ?? ''
  const effort = snapshot?.session.effort ?? null
  const speed = snapshot?.session.speed ?? null
  const permissionMode = snapshot?.session.permissionMode
  const running = snapshot?.session.status === 'running'
  const canUpdate = can('session.update')
  const { catalog } = app
  const controls = useMemo(
    () =>
      // A bot's brain is its own setting, changed from Edit bot.
      driverKind !== undefined &&
      permissionMode !== undefined &&
      bot === undefined && (
        <SessionControls
          driverKind={driverKind}
          modelId={modelId}
          modelLabel={modelChipLabel(catalog, driverKind, modelId)}
          effort={effort}
          speed={speed}
          permissionMode={permissionMode}
          running={running}
          disabled={!canUpdate}
          fixedProvider
          onModel={(_driver, next) => {
            if (!canUpdate || running) return
            return latest.current.update({ modelId: next || null })
          }}
          onEffort={(next) => latest.current.update({ effort: next })}
          onSpeed={(next) => latest.current.update({ speed: next })}
          onMode={(next) => void latest.current.update({ permissionMode: next })}
        />
      ),
    [driverKind, modelId, effort, speed, permissionMode, running, canUpdate, catalog, bot],
  )
  const queued = snapshot?.queued ?? NO_QUEUE
  const canSteer = running && can('session.steer.attachments')
  const canDequeue = can('session.dequeue')
  const tray = useMemo(
    () => (
      <QueueTray
        queued={queued}
        sending={entries.filter(inTray)}
        titleOf={titleOf}
        {...(canSteer
          ? {
              onSendNow: (message) =>
                latest.current.moveQueued('session.steer.attachments', message),
            }
          : {})}
        {...(canDequeue
          ? { onRemove: (message) => latest.current.moveQueued('session.dequeue', message) }
          : {})}
      />
    ),
    [queued, entries, titleOf, canSteer, canDequeue],
  )
  /** One of a kind, with a face of its own: renaming, forking and archiving are not offered. */
  const own = aria || bot !== undefined || chief !== undefined
  const place = snapshot === null ? null : placeOf(app.projects, snapshot.summary.projectId)
  // Aria's and a bot's old chats were replaced; only an ordinary one can come back.
  const archived = snapshot?.session.archived === true && !aria && bot === undefined
  const offline = app.connection !== 'connected'
  /** A state worth words of its own; the ordinary ones are the dot beside the title. */
  const aside = offline
    ? null
    : stalled
      ? 'Not responding'
      : snapshot?.session.status === 'error' && !waiting
        ? 'Stopped with an error'
        : snapshot?.session.status !== 'running' && !waiting && delegated !== null
          ? delegated
          : null
  /** Only its agents are at work, which is news but asks for nothing. */
  const agentsBusy = aside === delegated && delegated?.endsWith('working') === true
  const state =
    (offline ? 'Last known state' : aside) ??
    (bot !== undefined
      ? botStatusText(bot.bot)
      : snapshot?.session.status === 'running'
        ? 'Working'
        : waiting
          ? 'Waiting for you'
          : 'Ready')
  /** The sign beside the title: at work, a colour that says why not, or nothing. */
  const mark = offline
    ? 'bg-fg-subtle'
    : stalled || waiting || delegated?.endsWith('you') === true
      ? 'bg-warning'
      : snapshot?.session.status === 'running' || agentsBusy
        ? 'working'
        : snapshot?.session.status === 'error'
          ? 'bg-danger'
          : null
  const views = (
    bot !== undefined
      ? BOT_VIEWS
      : aria
        ? ARIA_VIEWS
        : chief !== undefined
          ? CHIEF_VIEWS
          : SESSION_VIEWS
  ).filter((entry) => !('op' in entry) || app.session?.supports(entry.op) === true)
  // Her desk and a bot's panels are drawn from what the phone already read.
  const reachable = (entry: (typeof views)[number]): boolean => !('op' in entry) || !offline
  const title =
    bot !== undefined
      ? bot.bot.name
      : aria
        ? 'Aria'
        : chief?.chief.name || snapshot?.summary.title || titleOf(sessionId) || 'Session'
  const collapsed = reading && view === 'conversation'
  return (
    <div className={`mobile-shell relative ${collapsed ? 'is-reading' : ''}`}>
      <header className="chat-header swap-in relative z-10 flex h-[calc(3rem+max(0.25rem,env(safe-area-inset-top)))] shrink-0 items-center bg-bg px-1.5 pt-[max(0.25rem,env(safe-area-inset-top))]">
        <button
          type="button"
          className="icon-button"
          aria-label={view === 'conversation' ? 'Back' : 'Back to chat'}
          onClick={() => (view === 'conversation' ? onBack() : open('conversation'))}
        >
          <ChevronLeft size={24} strokeWidth={1.9} />
        </button>
        {bot !== undefined && (
          <BotAvatar
            look={bot.bot.look}
            size={26}
            mood={moodOf(bot.bot)}
            className="mr-2 shrink-0"
          />
        )}
        {chief !== undefined && (
          <ChiefAvatar
            look={chief.chief.look}
            size={28}
            mood={chiefState(chief.chief).mood}
            className="mr-2 shrink-0"
          />
        )}
        {aria && (
          <AriaMark
            size={22}
            className="mr-2 shrink-0"
            state={
              waiting
                ? 'attention'
                : snapshot?.session.status === 'running' && !stalled
                  ? 'thinking'
                  : 'idle'
            }
          />
        )}
        <h1 className="min-w-0 truncate text-[16px] font-semibold tracking-[-0.02em]">{title}</h1>
        {mark === 'working'
          ? // Aria, the bots and the Chiefs show it on their own faces.
            !own && <FoldMark width={16} className="ml-2 shrink-0" />
          : mark !== null && (
              <span aria-hidden className={`ml-2 size-2 shrink-0 rounded-full ${mark}`} />
            )}
        <p role="status" className="sr-only">
          {[place?.label, state].filter((part) => part !== undefined).join(', ')}
        </p>
        <div className="relative ml-auto shrink-0">
          <div className="chat-shortcuts flex" inert={!collapsed}>
            {views.map((entry) => {
              if (!(entry.id in SHORTCUTS)) return null
              const Icon = SHORTCUTS[entry.id as keyof typeof SHORTCUTS]
              return (
                <button
                  key={entry.id}
                  type="button"
                  className="icon-button -mr-1 text-fg-muted"
                  aria-label={entry.label}
                  disabled={!reachable(entry)}
                  onClick={() => open(entry.id)}
                >
                  <Icon size={19} strokeWidth={1.8} />
                </button>
              )
            })}
          </div>
          <button
            type="button"
            className="icon-button text-fg-muted"
            aria-label="More"
            disabled={snapshot === null && !own}
            onClick={() => (own ? setToolsOpen(true) : setDetails(true))}
          >
            <MoreHorizontal size={20} />
          </button>
        </div>
      </header>
      {/* With nothing read yet, the whole screen says it instead. */}
      {snapshot !== null && <ConnectionStrip detail="Your draft is kept" />}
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
          title={bot?.bot.name ?? chief?.chief.name ?? 'Aria'}
          onClose={() => setToolsOpen(false)}
        >
          <ul className="pb-2">
            {bot !== undefined && (
              <SheetRow
                icon={PenLine}
                label="Edit bot"
                disabled={!can('bots.update') || bot.details === null}
                onPress={() => {
                  setToolsOpen(false)
                  setBotSettings(true)
                }}
              />
            )}
            {chief !== undefined && (
              <SheetRow
                icon={PenLine}
                label="Edit Chief"
                disabled={chief.onEdit === null}
                onPress={() => {
                  setToolsOpen(false)
                  chief.onEdit?.()
                }}
              />
            )}
            {aria && can('aria.newChat') && (
              <SheetRow
                icon={MessageSquarePlus}
                label="New chat"
                onPress={() => {
                  setToolsOpen(false)
                  setNewChatConfirm(true)
                }}
              />
            )}
            {can('usage.allowance') && (
              <SheetRow
                icon={Gauge}
                label="Usage"
                {...(snapshot === null
                  ? {}
                  : { detail: <UsageGlance kind={snapshot.session.driverKind} /> })}
                onPress={() => {
                  setToolsOpen(false)
                  setUsage(true)
                }}
              />
            )}
          </ul>
        </BottomSheet>
      )}
      {failure !== null && (
        <div
          role="alert"
          className="flex shrink-0 items-center gap-3 bg-danger-subtle px-4 py-1.5 text-[14px] leading-snug text-danger"
        >
          <span className="flex-1">{failure}</span>
          <button
            type="button"
            className="min-h-11 shrink-0 font-medium"
            onClick={() => {
              setFailure(null)
              void load()
            }}
          >
            Try again
          </button>
        </div>
      )}
      <div className="swap-in relative flex min-h-0 flex-1 flex-col">
        <nav aria-label="Session views" inert={collapsed} className="chat-views">
          <div className="no-scrollbar flex items-center gap-5 overflow-x-auto px-4">
            {views.map((entry) => (
              <button
                key={entry.id}
                type="button"
                aria-pressed={view === entry.id}
                className="view-word"
                disabled={!reachable(entry)}
                onClick={() => open(entry.id)}
              >
                {entry.label}
              </button>
            ))}
            <span
              className={`ml-auto flex min-w-0 text-[13px] ${aside !== null && !agentsBusy ? 'text-warning' : 'text-fg-subtle'}`}
            >
              {aside !== null ? (
                <span className="truncate">{aside}</span>
              ) : (
                !own && place !== null && <PlaceTag place={place} />
              )}
            </span>
          </div>
        </nav>
        <div
          ref={scroll}
          onTouchMove={() => (byHand.current = true)}
          onWheel={() => (byHand.current = true)}
          onKeyDown={() => (byHand.current = true)}
          onScroll={() => {
            const element = scroll.current
            if (element !== null) {
              if (view === 'conversation') onScrolled(element)
              // Only a hand on the chat stops following: a picture that arrives
              // moves it too, without anyone having scrolled.
              if (element.scrollHeight - element.scrollTop - element.clientHeight < 120) {
                follow.current = true
                byHand.current = false
              } else if (byHand.current) follow.current = false
              if (showJump === follow.current) setShowJump(!follow.current)
            }
          }}
          className={`min-h-0 flex-1 overscroll-contain px-4 pb-6 pt-14 [overflow-anchor:none] ${view === 'terminal' ? 'overflow-hidden' : 'overflow-y-auto'}`}
        >
          {snapshot === null && app.connection !== 'connected' ? (
            <div className="pt-6">
              <h2 className="text-[24px] font-semibold tracking-[-0.04em] [word-spacing:0.06em]">
                Can’t reach your computer
              </h2>
              <Unreachable className="pt-2" />
            </div>
          ) : (
            snapshot === null && (
              <p role="status" className="sr-only">
                Opening…
              </p>
            )
          )}
          {view === 'conversation' && snapshot !== null && (
            <div ref={content}>
              {parent !== null && (
                <button
                  type="button"
                  aria-label={`Open parent session: ${parent.title}`}
                  className="-mt-1 mb-3 flex min-h-11 max-w-full items-center gap-1.5 text-[14px] text-fg-muted"
                  onClick={() => onOpenSession(parent.id)}
                >
                  <CornerLeftUp size={13} aria-hidden className="shrink-0 text-accent" />
                  <span className="min-w-0 truncate">{parent.title || 'Parent session'}</span>
                </button>
              )}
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
              {bot !== undefined && snapshot.messages.length === 0 && outgoing.length === 0 ? (
                <div className="flex flex-col items-center px-4 pb-4 pt-10 text-center">
                  <BotAvatar look={bot.bot.look} size={56} mood="idle" />
                  <h2 className="mt-5 text-[22px] font-semibold tracking-tight">{bot.bot.name}</h2>
                  {bot.bot.role !== '' && (
                    <p className="mt-2 max-w-72 text-sm leading-relaxed text-fg-muted">
                      {bot.bot.role}
                    </p>
                  )}
                </div>
              ) : chief !== undefined && snapshot.messages.length === 0 && outgoing.length === 0 ? (
                <div className="flex flex-col items-center px-4 pb-4 pt-10 text-center">
                  <ChiefAvatar look={chief.chief.look} size={84} />
                  <h2 className="mt-5 max-w-full break-words text-[22px] font-semibold tracking-tight">
                    {chief.chief.name}
                  </h2>
                  <p className="mt-2 max-w-72 text-sm leading-relaxed text-fg-muted">
                    Say what you want done in {chief.chief.projectName ?? 'this project'}. It hands
                    out the work, checks it and reports to you.
                  </p>
                </div>
              ) : aria && snapshot.messages.length === 0 && outgoing.length === 0 ? (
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
                          className="min-h-12 w-full rounded-xl bg-surface-1 px-4 py-2.5 text-left text-[15px] text-fg-muted"
                          onClick={() => setPrefill({ text: starter, nonce: Date.now() })}
                        >
                          {starter}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : (
                <Suspense fallback={null}>
                  <Conversation
                    messages={snapshot.messages}
                    sessionId={sessionId}
                    running={snapshot.session.status === 'running' && !stalled}
                    {...(workingSince === undefined ? {} : { workingSince })}
                    {...(!aria && bot === undefined && can('changes.files')
                      ? { onOpenChanges: openChanges }
                      : {})}
                    titleOf={titleOf}
                    onOpenSession={onOpenSession}
                    outgoing={outgoing}
                    {...(can('session.prompt') ? { onSendAgain: sendAgain } : {})}
                    onRemoveOutgoing={(entry) => outbox.remove(entry.key)}
                    following={isFollowing}
                  />
                </Suspense>
              )}
            </div>
          )}
          {view === 'desk' && <AriaDesk onOpen={onOpenSession} />}
          {view === 'board' && chief !== undefined && (
            <ChiefBoard
              chief={chief.chief}
              board={chief.board}
              onOpen={onOpenSession}
              onAnswer={() => open('conversation')}
            />
          )}
          {bot !== undefined && (
            <Suspense fallback={null}>
              {view === 'inbox' && (
                <BotInbox
                  messages={snapshot?.messages ?? []}
                  cards={bot.cards}
                  earlier={snapshot?.earlier ?? 0}
                />
              )}
              {view === 'routines' && bot.details !== null && (
                <BotRoutines
                  details={bot.details}
                  send={bot.send}
                  disabled={!can('bots.routine.add')}
                />
              )}
              {view === 'memory' && bot.details !== null && (
                <BotMemory
                  details={bot.details}
                  send={bot.send}
                  disabled={!can('bots.memory.add')}
                />
              )}
              {(view === 'routines' || view === 'memory') && bot.details === null && (
                <p role="status" className="text-[15px] text-fg-muted">
                  {offline ? 'Shows once your computer is back.' : 'Reading from your computer'}
                </p>
              )}
            </Suspense>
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
      </div>
      {view === 'conversation' && showJump && (
        <div className="relative z-10 h-0 shrink-0">
          <button
            type="button"
            aria-label="Jump to latest messages"
            className="jump-in absolute -top-14 right-3 flex size-11 items-center justify-center rounded-full border border-border bg-surface-1 shadow-[var(--ari-shadow-2)]"
            onClick={() => {
              follow.current = true
              setShowJump(false)
              scroll.current?.scrollTo({ top: scroll.current.scrollHeight, behavior: 'smooth' })
            }}
          >
            <ArrowDown size={19} strokeWidth={1.9} />
          </button>
        </div>
      )}
      {view === 'conversation' && (
        <Agents
          tasks={tasks}
          workers={workers}
          onOpen={onOpenSession}
          {...(canStopAgents ? { onStopAll: stopAgents } : {})}
          {...(replying && workers.length > 0 && can('session.stopChildren')
            ? { note: 'You can stop these once the reply is done or stopped.' }
            : {})}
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
      {view === 'conversation' && archived && (
        <div className="relative z-20 flex shrink-0 items-center gap-3 pl-5 pr-3 text-[14px] text-fg-muted">
          <Archive size={16} strokeWidth={1.8} aria-hidden className="shrink-0 text-fg-subtle" />
          <span className="min-w-0 flex-1">Archived. Reply to restore it.</span>
          {can('session.restore') && (
            <button
              type="button"
              className="min-h-11 shrink-0 px-2 font-medium text-fg disabled:opacity-40"
              disabled={restoring}
              onClick={() => void restore()}
            >
              Restore
            </button>
          )}
        </div>
      )}
      {view === 'conversation' && !waiting && (
        <Composer
          sessionId={sessionId}
          // A dead turn is not work in progress; the banner above offers to stop it.
          status={stalled ? 'idle' : (snapshot?.session.status ?? 'idle')}
          disabled={!can('session.prompt') || snapshot === null}
          placeholder={
            bot !== undefined
              ? `Message ${bot.bot.name}`
              : chief !== undefined
                ? `Message ${chief.chief.name}`
                : aria
                  ? 'Ask Aria'
                  : 'Message'
          }
          {...(prefill === null ? {} : { prefill })}
          controls={controls}
          onSent={load}
          onError={setFailure}
          outbox={outbox}
          before={before}
          above={tray}
        />
      )}
      {usage && (
        <Suspense fallback={null}>
          <UsageSheet
            {...(snapshot === null ? {} : { current: snapshot.session.driverKind })}
            onClose={() => setUsage(false)}
          />
        </Suspense>
      )}
      {details && snapshot !== null && (
        <SessionDetails
          session={snapshot.session}
          onClose={() => setDetails(false)}
          onChanged={load}
          onForked={onForked}
          {...(can('usage.allowance')
            ? {
                onUsage: () => {
                  setDetails(false)
                  setUsage(true)
                },
              }
            : {})}
          {...(archived && can('session.restore')
            ? {
                onRestore: () => {
                  setDetails(false)
                  void restore()
                },
              }
            : {})}
          {...(archived && can('session.destroy')
            ? {
                onDelete: () => {
                  setDetails(false)
                  setDeleting(true)
                },
              }
            : {})}
          {...(!archived && can('session.archive')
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
      {botSettings && bot !== undefined && bot.details !== null && (
        <Suspense fallback={null}>
          <BotSettingsSheet bot={bot} details={bot.details} onClose={() => setBotSettings(false)} />
        </Suspense>
      )}
      {deleting && snapshot !== null && (
        <DeleteChat
          session={snapshot.session}
          onClose={() => setDeleting(false)}
          onDeleted={onBack}
        />
      )}
      {archiveConfirm && (
        <BottomSheet title="Archive this chat?" onClose={() => setArchiveConfirm(false)}>
          <p className="py-3 text-sm text-fg-muted">
            It moves to Archived, at the end of your list. You can bring it back whenever you like.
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
  return failure instanceof Error ? failure.message : 'Your computer refused that.'
}
