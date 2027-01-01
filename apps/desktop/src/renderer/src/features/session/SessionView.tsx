import {
  Activity,
  memo,
  useCallback,
  useDeferredValue,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from 'react'
import { ChildSessionActivity } from './ChildSessionActivity'
import { SubagentView } from './SubagentView'
import { SubagentLinksContext } from '../transcript/SubagentRow'
import { BackgroundWork, backgroundSummary } from './BackgroundWork'
import {
  foldBackgroundTask,
  hasRunningNativeTask,
  type BackgroundTask,
} from '@ari/contracts/background-task'
import { delegatedChildren, type SpawnRecord } from './delegation-view'
import type { EffortControl } from '../composer/EffortFooter'
import { PICKER, PickerOption, sentenceCase } from './TextPicker'
import { ModeMark } from './mode-mark'
import { modeEntries, selectedModeEntry, type DiscoveredModeOption } from './permission-modes'
import { driverLabel } from '../composer/agent-mark'
import { useTurnResume } from './use-turn-resume'
import type { SessionActivity } from './session-activity'
import type { DelegatedChild } from '../transcript/types'
import type { ChildTask } from '@ari/contracts/agent-control'
import { ChevronDown, X } from 'lucide-react'
import type { JournalEvent } from '@ari/contracts/events'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { foldPending, type PendingMessages as Pending } from '@ari/contracts/pending-messages'
import type { Message } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import { hasProviderContext } from '@ari/contracts/session'
import type { Chief } from '@ari/contracts/chiefs'
import { canSwitchProvider, isHelmSession } from '@ari/contracts/helm'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import type { ProviderSwitch, TurnTimes } from '../transcript/types'
import type {
  CatalogModelInfo,
  SessionCommands,
  SessionEventFrame,
  SessionSummary,
} from '@ari/contracts/rpc'
import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import type { ApprovalOption } from '@ari/contracts/common'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { resolveOfferedModel } from '@ari/providers/catalogs'
import {
  SessionClientProvider,
  createSessionClient,
  useSessionClient,
  sessionViewKey,
  parseSessionViewKey,
  type SessionScope,
  MachineNotReached,
} from './session-client'
import { useToast } from '@ari/ui/toast'
import { Popover } from '@ari/ui/popover'
import { AriaMark } from '@ari/ui/aria-mark'
import { chip, cx, outlineButton } from '../../lib/recipes'
import type { ariaActivity } from '../aria/aria-activity'
import { TranscriptView } from '../transcript'
import { PendingMessages, WaitingMessage, type PendingMessage } from '../transcript/PendingMessages'
import {
  Composer,
  type ComposerDraft,
  type ComposerRecovery,
  type ComposerSeed,
} from '../composer/Composer'
import { readSessionDraftText } from '../composer/use-drafts'
import {
  imageIntent,
  MAX_RECOVERIES,
  readSessionDraftIntent,
  updateSessionDraftIntent,
  useSessionDraftIntent,
  type DraftImage,
} from '../composer/draft-recovery-store'
import { ModelSelector } from '../composer/ModelSelector'
import { rememberProjectModel } from '../composer/project-models'
import { requestTriage } from '../triage/events'
import { TriageBar } from '../triage/TriageBar'
import { useTriageCase } from '../triage/triage-case'
import { TRIAGE_GROUP_ID } from '../triage/triage-group'
import { ApprovalCard, type ApprovalAnswer } from '../approvals/ApprovalCard'
import { QuestionPanel } from '../approvals/QuestionPanel'
import { PlanReviewRail } from '../approvals/PlanReviewRail'
import { parseQuestionPayload } from '../approvals/questionnaire'
import { notifyNeedsAttention, playSettleSound, useSettleNotify } from '../moment'
import { WorkingGlyph } from '../moment'
import { useEngineSettings } from '../settings/useEngineSettings'
import { PlanPanel } from './PlanPanel'
import { ParentSessionLink, paneOriginLink } from './ParentSessionLink'
import { isLooseGroup } from '../machines/loose-group'
import { ComposerDock } from './ComposerDock'
import {
  SESSION_CONTEXT_METER,
  SESSION_STATUS_TAB,
  SessionStatusContext,
  type SessionStatus,
} from './SessionStatusCapsule'
import { useSourceControl } from '../changes/use-source-control'
import { MachineLine } from '../machines/MachineLine'
import { machineLabel, reachingText } from '../machines/reaching'
import { useMachines } from '../machines/use-machines'
import {
  endWaitingSend,
  machineNotReached,
  useSendReturned,
  useWaitingSend,
  waitForMachine,
} from './waiting-send'
import { historyJournal, type HistoryJournal } from './history-journal'
import {
  transcriptStore,
  useTranscriptMessages,
  useTranscriptSelector,
  type TranscriptStore,
} from './transcript-store'
import './session-canvas.css'
import { TurnErrorBanner } from './TurnErrorBanner'
import { isStopEscape, transcriptOwnsEscape } from './escape-stop'
import { ElementChips } from '../browser/ElementChips'
import {
  browserPicksState,
  promptForPicks,
  takeBrowserPicks,
  type BrowserPick,
} from '../browser/browser-picks'
import {
  appendReviewNote,
  formatReviewDrafts,
  readReviewDrafts,
  reviewDraftChipLabel,
  useReviewDrafts,
  writeReviewDrafts,
  type ReviewDraft,
} from '../changes/review-drafts'

interface UnsentMessage extends ComposerRecovery {
  sessionId: string
  notes: readonly ReviewDraft[]
  picks: readonly BrowserPick[]
}

interface PendingApproval {
  approvalId: string
  toolName: string
  summaryJson: string
  /** The choices the provider offered; empty on pre-option journals. */
  options: ApprovalOption[]
  /** The native sub-agent that asked, as its background task id. */
  taskId?: string
}

/** A question the agent is waiting on (drives the QuestionPanel mount). */
interface PendingQuestion {
  inputId: string
  prompt: string
  choicesJson: string | null
}

/**
 * Structural guard for the pending-question journal event. The contracts
 * union gains `input.requested` / `input.responded` together with engine
 * decider support; until then these arrive as unknown-typed stream frames
 * and are narrowed here so the UI is ready the moment they flow.
 */
function asInputRequested(event: JournalEvent): PendingQuestion | null {
  const e = event as {
    type?: unknown
    inputId?: unknown
    prompt?: unknown
    choicesJson?: unknown
  }
  if (e.type !== 'input.requested') return null
  if (typeof e.inputId !== 'string' || typeof e.prompt !== 'string') return null
  return {
    inputId: e.inputId,
    prompt: e.prompt,
    choicesJson: typeof e.choicesJson === 'string' ? e.choicesJson : null,
  }
}

/** Returns the answered question's id for `input.responded` events, else null. */
function respondedInputId(event: JournalEvent): string | null {
  const e = event as { type?: unknown; inputId?: unknown }
  return e.type === 'input.responded' && typeof e.inputId === 'string' ? e.inputId : null
}

/** Per-session telemetry shown under the transcript (latency + token counts). */
interface Telemetry {
  turnCount: number
  lastDurationMs: number | null
  /** Session totals. Input counts every token read, cached or not. */
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  startedAt: number | null
  /** The provider's latest context-window reading; null until it sends one. */
  context: { usedTokens: number; windowTokens: number | null } | null
}

const NO_TURN_TIMES: TurnTimes = new Map()
const NO_DELEGATIONS: readonly DelegatedChild[] = []
const NO_CHILD_SESSIONS: SessionSummary[] = []

/** The newest user message, which regenerate and retry resend. */
function lastUserOf(messages: Message[]): Message | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i]
    if (m?.role === 'user') return m
  }
  return null
}

/** Prompts typed here, not messages another session or Ari put into this conversation. */
function humanPromptsOf(messages: Message[]): Message[] {
  return messages.filter(
    (m) => m.role === 'user' && (m.origin === undefined || m.origin.kind === 'human'),
  )
}

function sameItems<T>(a: readonly T[], b: readonly T[]): boolean {
  return a.length === b.length && a.every((item, i) => item === b[i])
}

const isEmpty = (messages: Message[]): boolean => messages.length === 0

/** Skips the pass that `useDeferredValue` renders first, still holding the old list. */
const DeferredTranscriptView = memo(TranscriptView)

/**
 * The transcript, subscribed to the session's message store on its own: a
 * streamed delta re-renders it, not the session view and composer around it.
 * The list is deferred, so a keystroke interrupts a transcript render rather
 * than queueing behind it.
 */
function StoreTranscript({
  store,
  loading,
  loadingEarlier = false,
  ...props
}: { store: TranscriptStore } & Omit<ComponentProps<typeof TranscriptView>, 'messages'>) {
  const latest = useTranscriptMessages(store)
  const messages = useDeferredValue(latest)
  // History that has landed but not rendered yet is still loading: the
  // transcript must not read the stale empty list as an empty session.
  const pending = messages !== latest && messages.length === 0
  // Ends in the same render as the older messages show.
  const earlierPending = useDeferredValue(loadingEarlier)
  return (
    <DeferredTranscriptView
      messages={messages}
      loading={loading === true || pending}
      loadingEarlier={earlierPending}
      {...props}
    />
  )
}

const NO_PENDING: Pending = { queued: [], unsent: [] }
const EMPTY_BACKGROUND = {
  tasks: [] as BackgroundTask[],
  reporting: false,
  workingSince: null,
  since: null,
}

/** Who an approval is from when a Claude sub-agent asked, for its card. */
function subagentRequester(task: BackgroundTask | undefined, providerLabel: string): string {
  return task?.label ? `${providerLabel} subagent · ${task.label}` : `${providerLabel} subagent`
}
const EMPTY_PROVIDER_CONTEXT = {
  hasMessages: false,
  hasTurns: false,
  providerSessionId: null as string | null,
}
/** How long the rail keeps saying the agent reports back after its last output. */
const REPORTING_LINGER_MS = 4000
/** The message waited for its machine, which did not come. */
class NotReached extends Error {}

/** A load that failed, as one row in the chat column: red dot, message, retry. */
const NOTICE_ROW = 'ari-chat-column mb-2 flex shrink-0 items-center gap-2.5 px-3 text-[13.5px]'

const hasDraft = (viewKey: string): boolean =>
  readSessionDraftText(viewKey).trim() !== '' || readSessionDraftIntent(viewKey).images.length > 0

const EMPTY_TELEMETRY: Telemetry = {
  turnCount: 0,
  lastDurationMs: null,
  inputTokens: 0,
  cachedInputTokens: 0,
  outputTokens: 0,
  startedAt: null,
  context: null,
}

/**
 * Parses a catalog `contextHint` ("200k", "1M", "32768") into a token count.
 * Returns null when absent or unparseable — the meter then shows the used
 * count without a denominator rather than inventing a window size.
 */
export function contextTokensFromHint(hint: string | undefined): number | null {
  if (!hint) return null
  const match = /^(\d+(?:\.\d+)?)\s*([kKmM]?)$/.exec(hint.trim())
  if (!match) return null
  const value = Number(match[1])
  if (!Number.isFinite(value) || value <= 0) return null
  const unit = match[2]?.toLowerCase() ?? ''
  if (unit === 'k') return Math.round(value * 1000)
  if (unit === 'm') return Math.round(value * 1_000_000)
  return Math.round(value)
}

export interface SessionDefaults {
  driverKind: DriverKind
  modelId: string | null
  permissionMode: PermissionMode
  /** Harness thought/reasoning level; null leaves the agent's default. */
  effort: string | null
  /** A faster speed the model offers; absent or null is standard. */
  speed?: string | null | undefined
}

/**
 * Binds one session's journal to the transcript and composer. The events
 * subscription is established before any state load: history arrives as a
 * journal replay through the same stream live events use, so there is exactly
 * one fold path and no load/replay race.
 */
export function SessionView(
  props: Parameters<typeof SessionViewContent>[0] & { scope?: SessionScope },
) {
  const inherited = useSessionClient()
  const scope =
    props.scope ??
    (inherited.scope.kind === 'remote'
      ? { ...inherited.scope, sessionId: props.sessionId }
      : parseSessionViewKey(props.sessionId))
  if (!scope) throw new Error('SessionView requires a recognized session scope.')
  if (props.scope && scope.sessionId !== props.sessionId)
    throw new Error('SessionView requires the scoped wire session id.')
  const client = useMemo(
    () => createSessionClient(scope),
    [scope.kind, scope.sessionId, scope.kind === 'remote' ? scope.machineId : null],
  )
  const keyOf = (id: string) =>
    scope.kind === 'remote' ? sessionViewKey({ ...scope, sessionId: id }) : id
  return (
    <SessionClientProvider client={client}>
      <ScopedSessionView
        {...props}
        sessionId={scope.sessionId}
        onOpenSession={props.onOpenSession ? (id) => props.onOpenSession?.(keyOf(id)) : undefined}
        sessionTitle={props.sessionTitle ? (id) => props.sessionTitle?.(keyOf(id)) : undefined}
        activityOf={props.activityOf ? (id) => props.activityOf?.(keyOf(id)) : undefined}
      />
    </SessionClientProvider>
  )
}

function ScopedSessionView(props: Parameters<typeof SessionViewContent>[0]) {
  const client = useSessionClient()
  return <SessionViewContent key={`${client.viewKey}:${client.authorizationEpoch}`} {...props} />
}

function SessionViewContent({
  sessionId,
  defaults,
  onDefaultsChange,
  projectId,
  localModelCatalog,
  onOpenSession,
  childSessions = NO_CHILD_SESSIONS,
  activityOf,
  sessionTitle,
  parentSession = null,
  startedByAria = false,
  onOpenAria,
  ariaStatus,
  ariaDesk,
  chief,
  hidden = false,
  onComposerReady,
}: {
  sessionId: string
  defaults: SessionDefaults
  onDefaultsChange: (next: SessionDefaults) => void
  /** The repository group shown in the project sidebar. */
  projectId?: string
  localModelCatalog?: RemoteModelCatalog | null
  onOpenSession?: (id: string) => void
  childSessions?: SessionSummary[]
  activityOf?: (id: string) => SessionActivity | undefined
  /** Current title of any session, for naming the sender of a relayed message. */
  sessionTitle?: (id: string) => string | undefined
  /** The session that delegated to this one, when it is a child. */
  parentSession?: { id: string; title: string } | null
  startedByAria?: boolean
  onOpenAria?: () => void
  /**
   * What Aria's sessions are doing, for her mark.
   */
  ariaStatus?: ReturnType<typeof ariaActivity>
  /** Aria's empty chat: how things stand, and the work under the composer. */
  ariaDesk?: { heading: string; list?: ReactNode }
  /** Whose chat this is, when it is a Chief's. */
  chief?: Pick<Chief, 'name' | 'look'> | undefined
  /**
   * Kept mounted behind the pane's current session. The journal subscription
   * stays live so the view is current when it returns, but its subtree's
   * effects pause and its cues stay quiet: an unseen session makes no sound,
   * as it did when switching away unmounted it.
   */
  hidden?: boolean
  /** Used only by the shell's explicit session-start handoff. */
  onComposerReady?: (input: HTMLTextAreaElement) => void
}) {
  const rpc = useSessionClient()
  const viewKey = rpc.viewKey
  const remote = rpc.scope.kind === 'remote'
  /** Its machine is only not connected: what the user does here connects it first. */
  const asleep = remote && rpc.availability === 'offline'
  const [readCatalog, setHostCatalog] = useState<RemoteModelCatalog | null>(null)
  const { machines, inventories } = useMachines()
  const hostCatalog =
    readCatalog ??
    (rpc.scope.kind === 'remote' ? inventories.get(rpc.scope.machineId)?.catalog : null) ??
    null
  useEffect(() => {
    if (rpc.scope.kind !== 'remote' || rpc.readOnly) return
    let cancelled = false
    void import('./session-client')
      .then(({ readHostModelCatalog }) =>
        readHostModelCatalog(rpc.scope.kind === 'remote' ? rpc.scope.machineId : ''),
      )
      .then((catalog) => {
        if (!cancelled) setHostCatalog(catalog)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [rpc, rpc.availability])
  const [, setReceiptRevision] = useState(0)
  let receiptPending = false
  let receiptError: string | null = null
  try {
    receiptPending = rpc.receipt() !== null
  } catch (error) {
    receiptPending = true
    receiptError = error instanceof Error ? error.message : 'Submission evidence is unreadable.'
  }
  const unusable = rpc.readOnly && !asleep
  const hostBlocked = remote && (unusable || receiptPending)
  const actionReason = (operation: string): string | null =>
    remote
      ? receiptPending
        ? 'Check the original submission receipt before another action.'
        : unusable
          ? (rpc.capabilityReason('events.desktop.subscribe') ?? 'This host session is read-only.')
          : rpc.capabilityReason(operation, true)
      : null
  const updateReason = actionReason('session.update')
  const [readAloud, setReadAloud] = useState(false)
  const store = useMemo(() => transcriptStore(viewKey), [viewKey])
  const [historyReadySession, setHistoryReadySession] = useState<string | null>(null)
  const [metadataReadySession, setMetadataReadySession] = useState<string | null>(null)
  const [workspaceInfo, setWorkspaceInfo] = useState<{
    sessionId: string
    workspace: Session['workspace']
    machine: Session['machine']
  } | null>(null)
  /** The machine its agent runs on, when that is not where this chat is kept. */
  const workMachine = workspaceInfo?.sessionId === sessionId ? workspaceInfo.machine : undefined
  const managedWorkspace =
    workspaceInfo?.sessionId === sessionId && workspaceInfo.workspace?.kind === 'managed-worktree'
      ? workspaceInfo.workspace
      : null
  const [historyFailureSession, setHistoryFailureSession] = useState<string | null>(null)
  const [historyRetrying, setHistoryRetrying] = useState(false)
  /** The newest messages are on screen; the ones before them are still being read. */
  const [loadingEarlier, setLoadingEarlier] = useState(false)
  const [metadataFailureSession, setMetadataFailureSession] = useState<string | null>(null)
  const [metadataRetrying, setMetadataRetrying] = useState(false)
  const retryHistoryRef = useRef<() => void>(() => {})
  const retryMetadataRef = useRef<() => void>(() => {})
  // History is loading until its replay has been applied, so the transcript
  // never paints an empty state, or animates history in, while it is in flight.
  const loading = historyReadySession !== sessionId
  // A machine that goes away changes nothing on screen: what it asked and what ran
  // there is still so. Once it is back, everything since then is read.
  const [journal, setJournal] = useState({ availability: rpc.availability, reads: 0 })
  if (journal.availability !== rpc.availability)
    setJournal(({ reads }) => ({
      availability: rpc.availability,
      reads: rpc.availability === 'offline' ? reads : reads + 1,
    }))
  const historyJournalRef = useRef<HistoryJournal | null>(null)
  const canvasRef = useRef<HTMLDivElement>(null)
  const [running, setRunning] = useState(false)
  const sendReason = actionReason(running ? 'session.queue' : 'session.prompt')
  const [providerSwitchable, setProviderSwitchable] = useState(false)
  // Aria's own chat (the helm project): it wears her identity, not a session's.
  const [helm, setHelm] = useState(false)
  const [providerSwitches, setProviderSwitches] = useState<ProviderSwitch[]>([])
  const [providerContext, setProviderContext] = useState(EMPTY_PROVIDER_CONTEXT)
  const providerLocked = !providerSwitchable && hasProviderContext(providerContext)
  const [pending, setPending] = useState<Pending>(NO_PENDING)
  const [approvals, setApprovals] = useState<PendingApproval[]>([])
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null)
  const [turnError, setTurnError] = useState<string | null>(null)
  const errorTurnIdRef = useRef<string | null>(null)
  const dismissedErrorTurnIdRef = useRef<string | null>(null)
  const { toast } = useToast()
  const [telemetry, setTelemetry] = useState<Telemetry>(EMPTY_TELEMETRY)
  const [turnTimes, setTurnTimes] = useState<TurnTimes>(NO_TURN_TIMES)
  const [fileSuggestions, setFileSuggestions] = useState<string[]>([])
  const [slashCommands, setSlashCommands] = useState<SessionCommands | null>(null)
  const [composerSeed, setComposerSeed] = useState<ComposerSeed | null>(null)
  const draftIntent = useSessionDraftIntent(viewKey)
  const sendPending = draftIntent.pendingId !== undefined || hostBlocked || sendReason !== null
  const viewMountedRef = useRef(true)
  useEffect(() => {
    viewMountedRef.current = true
    return () => {
      viewMountedRef.current = false
    }
  }, [])
  const sessionIdRef = useRef(sessionId)
  sessionIdRef.current = sessionId
  const [catalogModels, setCatalogModels] = useState<
    { kind: string; models: CatalogModelInfo[] }[]
  >([])
  // Refresh tick driving the plan panel (per-session
  // `.ari-todo-<sessionId>.json`, keyed by this view's session id).
  const [planNonce, setPlanNonce] = useState(0)
  // Review notes (M21.1): inline diff comments and review ranges attached to
  // the next message. They live in session storage so a reload keeps them.
  const reviewNotes = useReviewDrafts(viewKey)
  const elementPicks = draftIntent.picks
  const sessionTitleRef = useRef('Session')
  // Stream ordering guards (M23.12): the journal replay on (re)subscribe races
  // live events, so frames are sequenced by journal `seq` — replayed frames
  // apply immediately, live frames buffer until the replay sentinel, and any
  // seq already applied is dropped. Without this, returning from Settings
  // mid-turn renders every message twice.
  const appliedSeqsRef = useRef<Set<number>>(new Set())
  const replayDoneRef = useRef(false)
  const liveBufferRef = useRef<JournalEvent[]>([])
  // Mirrors the engine fold's activeTurnId so locally synthesized assistant
  // messages carry their turn id (drives per-turn diff card placement).
  const activeTurnIdRef = useRef<string | null>(null)
  // Delegated children: where each was spawned in this transcript, and the
  // latest snapshot of how each is doing. The ref tracks the newest message
  // part in journal order so a spawn can be anchored without reading state.
  const [spawns, setSpawns] = useState<SpawnRecord[]>([])
  // Null until the first snapshot lands: a card drawn before it would have
  // to guess, and reads as idle for the moment it takes to arrive.
  const [tasks, setTasks] = useState<ChildTask[] | null>(null)
  const stopChildrenKeyRef = useRef<string | null>(null)
  const [stoppingChildren, setStoppingChildren] = useState(false)
  // The agent harness's own sub-agents and background shells, and whether it
  // is reporting back between turns right now (output with no turn live).
  const [background, setBackground] = useState<{
    tasks: BackgroundTask[]
    reporting: boolean
    /** When the agent began the run it is on with no turn, if it is on one. */
    workingSince: number | null
    since: number | null
  }>(EMPTY_BACKGROUND)
  const reportingTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  // A native sub-agent opened in place of the conversation, by background
  // task id, and a tick that moves whenever any sub-agent's transcript grows.
  const [openSubagent, setOpenSubagent] = useState<string | null>(null)
  const [subagentRevision, setSubagentRevision] = useState(0)
  const [stoppingSubagents, setStoppingSubagents] = useState(false)
  const lastPartRef = useRef<{ messageId: string; parts: number } | null>(null)
  const refreshTasksRef = useRef<() => void>(() => {})
  const notifySettledTurn = useSettleNotify(() => sessionTitleRef.current)
  const notifySettledRef = useRef(notifySettledTurn)
  notifySettledRef.current = notifySettledTurn
  // Settle chime toggle; null until settings load (defaults on). Ref so the
  // stable event applier reads it without re-subscribing.
  const { settings: engineSettings } = useEngineSettings()
  const settleSoundRef = useRef(true)
  settleSoundRef.current = engineSettings?.notifications.settleSound ?? true
  const defaultsRef = useRef(defaults)
  defaultsRef.current = defaults
  const modelPicksRef = useRef({
    sequence: 0,
    pending: 0,
    confirmed: {
      driverKind: defaults.driverKind,
      modelId: defaults.modelId,
      effort: defaults.effort,
    },
  })
  const effortRevisionRef = useRef(0)
  const chosenModelRef = useRef<Pick<SessionDefaults, 'driverKind' | 'modelId'> | null>(null)
  const hiddenRef = useRef(hidden)
  hiddenRef.current = hidden
  const onDefaultsChangeRef = useRef(onDefaultsChange)
  onDefaultsChangeRef.current = onDefaultsChange

  // The "/" menu: Ari's commands plus the provider's, answered from the main
  // process's per-session cache. Asked for each time the menu opens, never
  // before: a session nobody types "/" in must not start a provider to list
  // them. A remote host does not offer the listing.
  const loadCommands = useCallback(() => {
    if (remote) return
    const requested = sessionId
    void rpc
      .invoke('session.commands', { sessionId })
      .then((result) => {
        if (sessionIdRef.current === requested) setSlashCommands(result)
      })
      .catch(() => undefined)
  }, [remote, rpc, sessionId])
  useEffect(() => setSlashCommands(null), [sessionId])

  // @file mentions index the first registered workspace; ad-hoc sessions have none.
  // Model catalogs feed the context-window meter's denominator.
  useEffect(() => {
    let cancelled = false
    void rpc
      .invoke('files.index', { sessionId })
      .then((r) => {
        if (!cancelled) setFileSuggestions(r.paths)
      })
      .catch(() => undefined)
    void rpc
      .invoke('providers.models')
      .then((models) => {
        if (!cancelled) setCatalogModels(models)
      })
      .catch(() => undefined)
    return () => {
      cancelled = true
    }
  }, [sessionId, rpc, rpc.availability])

  // Window size for the meter: what the provider measured, else the session
  // model's contextHint from the live catalog. Neither → used-count-only chip.
  const catalogWindow = useMemo(() => {
    const row = catalogModels.find((r) => r.kind === defaults.driverKind)
    const id =
      defaults.modelId === null || row === undefined
        ? null
        : resolveOfferedModel(defaults.modelId, row.models)
    const model = row?.models.find((m) => m.id === id)
    return contextTokensFromHint(model?.contextHint)
  }, [catalogModels, defaults.driverKind, defaults.modelId])
  const contextWindow = telemetry.context?.windowTokens ?? catalogWindow
  // The cheap branch read the titlebar uses: a local session waits for its
  // workspace, as the titlebar does; a host's session is read through the host.
  const git = useSourceControl(
    remote || workspaceInfo?.sessionId === sessionId ? { sessionId } : null,
    'summary',
    hidden,
  ).summary
  // Named only where there is a choice of computers: with no hosts set up,
  // "This PC" under every composer would say nothing.
  const clientScope = rpc.scope
  const host =
    clientScope.kind === 'remote'
      ? machines.find((item) => item.id === clientScope.machineId)
      : undefined
  const hostName = host?.name ?? 'this machine'
  const workHost = workMachine && machines.find((item) => item.id === workMachine.id)
  const ownerLabel =
    clientScope.kind === 'remote'
      ? machineLabel(host)
      : workMachine
        ? workHost
          ? machineLabel(workHost)
          : `${workMachine.name} · unavailable`
        : machines.length > 0
          ? 'This PC'
          : null
  const modelLabel = useCallback(
    (kind: DriverKind, id: string) =>
      catalogModels
        .find((row) => row.kind === kind)
        ?.models.find((model) => model.id === id || model.aliases?.includes(id))?.label,
    [catalogModels],
  )

  useEffect(() => {
    let cancelled = false
    const history = historyJournal(store)
    history.begin()
    historyJournalRef.current = history
    setHistoryReadySession(null)
    setHistoryFailureSession(null)
    setHistoryRetrying(false)
    setLoadingEarlier(false)
    setMetadataFailureSession(null)
    setMetadataRetrying(false)
    setRunning(false)
    setProviderSwitchable(false)
    setHelm(false)
    setProviderSwitches([])
    setProviderContext(EMPTY_PROVIDER_CONTEXT)
    modelPicksRef.current = {
      sequence: 0,
      pending: 0,
      confirmed: {
        driverKind: defaultsRef.current.driverKind,
        modelId: defaultsRef.current.modelId,
        effort: defaultsRef.current.effort,
      },
    }
    chosenModelRef.current = null
    setPending(NO_PENDING)
    setApprovals([])
    setPendingQuestion(null)
    setTurnError(null)
    errorTurnIdRef.current = null
    dismissedErrorTurnIdRef.current = null
    setTelemetry(EMPTY_TELEMETRY)
    setTurnTimes(NO_TURN_TIMES)
    setSpawns([])
    setTasks(null)
    stopChildrenKeyRef.current = null
    setStoppingChildren(false)
    setBackground(EMPTY_BACKGROUND)
    setOpenSubagent(null)
    setStoppingSubagents(false)
    if (reportingTimerRef.current !== null) clearTimeout(reportingTimerRef.current)
    reportingTimerRef.current = null
    lastPartRef.current = null
    activeTurnIdRef.current = null

    // Task snapshots trail the journal: a burst of child events (replay, or
    // siblings settling together) coalesces into one fetch.
    let tasksTimer: ReturnType<typeof setTimeout> | null = null
    let taskRequest = 0
    refreshTasksRef.current = () => {
      if (tasksTimer !== null) return
      tasksTimer = setTimeout(() => {
        tasksTimer = null
        const request = ++taskRequest
        void rpc
          .invoke('session.tasks', { sessionId })
          .then((next) => {
            if (!cancelled && request === taskRequest) setTasks(next)
          })
          // Without a snapshot the cards still show, from live activity alone.
          .catch(() => {
            if (remote) return
            if (!cancelled && request === taskRequest) setTasks((prev) => prev ?? [])
          })
      }, 200)
    }

    appliedSeqsRef.current = new Set()
    replayDoneRef.current = false
    liveBufferRef.current = []

    const ingest = (raw: JournalEvent, live: boolean, recovering = false): void => {
      if (!raw || raw.sessionId !== sessionId) return
      const seq = typeof raw.seq === 'number' ? raw.seq : null
      if (seq !== null) {
        if (appliedSeqsRef.current.has(seq)) return // replay/live overlap
        appliedSeqsRef.current.add(seq)
      }
      // The stored form, with large tool-result images already moved out of text.
      const event = history.add(raw)
      // Retry folds controls once in journal order at its terminal. Applying a
      // recovered older request now could overwrite a newer live answer.
      if (!recovering || raw.type.startsWith('child.session.')) applyEvent(event, live)
      if (raw.type.startsWith('orchestration.')) refreshTasksRef.current()
    }
    // One transcript update per IPC frame, and live deltas at most once per
    // animation frame: a burst of flushes (several panes streaming, or a
    // batched stream frame) paints once.
    let publishFrame: number | null = null
    const publishMessages = (): void => {
      if (publishFrame !== null) cancelAnimationFrame(publishFrame)
      publishFrame = null
      history.publish()
    }
    const publishSoon = (): void => {
      publishFrame ??= requestAnimationFrame(() => {
        publishFrame = null
        history.publish()
      })
    }

    let generation = 0
    let unsubscribe: (() => void) | null = null
    let retiring: { attempt: number; stop: () => void } | null = null
    let continuedReplay = false
    const subscribeHistory = (): void => {
      if (generation > 0 && !replayDoneRef.current) return
      const attempt = ++generation
      if (unsubscribe) {
        // Keep the previous live source until the new subscription's terminal.
        // Otherwise async unsubscribe/subscribe IPC leaves a gap on failed reads.
        retiring = { attempt: attempt - 1, stop: unsubscribe }
        publishMessages()
      }
      replayDoneRef.current = false
      let snapshotSeq: number | null = null
      // A retry starts only after a terminal drained the previous buffer.
      setHistoryRetrying(true)
      unsubscribe = rpc.subscribe('session.events', { sessionId }, (payload) => {
        if (cancelled) return
        const frame = payload as SessionEventFrame & { seq?: number; replayStart?: boolean }
        if (frame.sessionId !== sessionId) return
        if (
          attempt !== generation &&
          (retiring?.attempt !== attempt || frame.replay === true || frame.replayDone === true)
        )
          return
        if (typeof frame.betweenTurns === 'boolean') {
          const working = frame.betweenTurns
          setBackground((prev) =>
            (prev.workingSince !== null) === working
              ? prev
              : { ...prev, workingSince: working ? Date.now() : null },
          )
          if (frame.replayDone !== true) return
        }
        if (frame.replayStart === true) {
          if (!replayDoneRef.current) return
          continuedReplay = true
          replayDoneRef.current = false
          appliedSeqsRef.current = new Set()
          snapshotSeq = null
          liveBufferRef.current = []
          history.begin()
          setHistoryRetrying(true)
          return
        }
        if (frame.replayDone === true) {
          if (replayDoneRef.current) return
          replayDoneRef.current = true
          retiring?.stop()
          retiring = null
          setHistoryReadySession(sessionId)
          setHistoryRetrying(false)
          setHistoryFailureSession(frame.replayOutcome === 'incomplete' ? sessionId : null)
          const buffered = liveBufferRef.current
          liveBufferRef.current = []
          // Live text a snapshot already holds would otherwise land twice.
          const ordered = buffered
            .filter((event) => snapshotSeq === null || event.seq > snapshotSeq)
            .sort((a, b) => a.seq - b.seq)
          const afterBarrier =
            remote && frame.seq !== undefined
              ? ordered.filter((event) => event.seq > frame.seq!)
              : []
          for (const event of ordered) if (!afterBarrier.includes(event)) ingest(event, true)
          history.finish(
            frame.replayOutcome !== 'incomplete',
            (frame as SessionEventFrame & { replayMode?: 'full' | 'resume' }).replayMode,
          )
          const { model, telemetry, turnTimes } = history.controls()
          // Retry can recover a settlement that never reached the live applier.
          // Derive its banner without replaying notifications or undoing dismissal.
          const failure =
            frame.liveTurnId == null &&
            model.activeTurnId === null &&
            model.lastTurn?.stopReason === 'error'
              ? model.lastTurn
              : null
          errorTurnIdRef.current = failure?.turnId ?? null
          setTurnError(
            failure && failure.turnId !== dismissedErrorTurnIdRef.current
              ? (failure.errorMessage ?? null)
              : null,
          )
          setTelemetry(telemetry)
          setTurnTimes(turnTimes)
          setSubagentRevision((revision) => revision + 1)
          setApprovals(model.pendingApprovals)
          setPendingQuestion(model.pendingInputs.at(-1) ?? null)
          if (attempt > 1 || continuedReplay) {
            setPending({ queued: model.queuedMessages, unsent: model.unsentMessages ?? [] })
            setBackground((prev) => ({ ...prev, tasks: model.backgroundTasks ?? [] }))
          }
          // All buffered events predate this runtime boundary. Journaled starts
          // (including a process that died mid-read) cannot resurrect execution.
          if (frame.liveTurnId !== undefined) {
            activeTurnIdRef.current = frame.liveTurnId
            setRunning(frame.liveTurnId !== null)
            if (frame.liveTurnId === null) {
              setPendingQuestion(null)
              setApprovals(
                model.pendingApprovals.filter((approval) =>
                  hasRunningNativeTask(model.backgroundTasks ?? [], approval.taskId),
                ),
              )
              setTelemetry((prev) => ({ ...prev, startedAt: null }))
            }
          }
          // Events newer than the host's replay barrier own the current runtime.
          for (const event of afterBarrier) ingest(event, true)
          publishMessages()
          lastPartRef.current = history.lastPart
          return
        }
        if (frame.snapshot) {
          // A local open: saved messages land whole; the other events fold as a
          // replay would. A delegation card keeps the place it was spawned at.
          const { seq, messages, controls } = frame.snapshot
          const holdsEarlier = history.seed(
            seq,
            messages.map((json) => JSON.parse(json) as Message),
            frame.earlierFollows,
          )
          setLoadingEarlier(frame.earlierFollows === true && !holdsEarlier)
          if (messages.length > 0)
            setProviderContext((previous) =>
              previous.hasMessages ? previous : { ...previous, hasMessages: true },
            )
          for (const row of controls) {
            const event = JSON.parse(row.json) as JournalEvent
            if (event.type === 'child.session.spawned')
              lastPartRef.current =
                row.anchor === null
                  ? null
                  : (JSON.parse(row.anchor) as { messageId: string; parts: number })
            ingest(event, false, attempt > 1 || continuedReplay)
          }
          snapshotSeq = seq
          if (attempt === 1 && !continuedReplay) publishMessages()
          return
        }
        if (frame.earlier !== undefined) {
          // Lands on its own, long after the chat is live, so nothing waits for it.
          setLoadingEarlier(false)
          if (frame.earlier === null) setHistoryFailureSession(sessionId)
          else history.prepend(frame.earlier)
          if (replayDoneRef.current) publishMessages()
          return
        }
        if (frame.replay === true) {
          // The burst is seq-ordered but split across bounded frames: each
          // chunk folds and lands before the next one, so a long session
          // paints progressively instead of waiting for one serialization.
          for (const event of (frame.events ?? []) as JournalEvent[])
            ingest(event, false, attempt > 1 || continuedReplay)
          // A retry retains the current transcript until the ordered merge can
          // commit once, rather than rebuilding a long history per old chunk.
          if (attempt === 1 && !continuedReplay) publishMessages()
          return
        }
        const event = frame.event as JournalEvent
        if (!event || event.sessionId !== sessionId) return
        // Live frame: hold until the replay burst has drained so history and
        // live events interleave in journal order, not arrival order.
        if (!replayDoneRef.current) {
          liveBufferRef.current.push(event)
          return
        }
        ingest(event, true)
        // A prompt lands at once; streamed parts wait for the next frame.
        if (event.type === 'assistant.parts.appended') publishSoon()
        else publishMessages()
      })
    }
    retryHistoryRef.current = subscribeHistory
    subscribeHistory()

    // Metadata only — message history comes exclusively from the replayed
    // stream above, so this can never clobber or duplicate it.
    let metadataRequest = 0
    const loadMetadata = (): void => {
      const request = ++metadataRequest
      setMetadataRetrying(true)
      void rpc
        .invoke('session.load', { sessionId })
        .then((model) => {
          if (cancelled || request !== metadataRequest) return
          if (!model) throw new Error('Session details unavailable')
          const m = model as {
            session: Session
            activeTurnId: string | null
            messages?: Message[]
            lastTurn?: unknown
            providerSessionId?: string | null
            context?: { hasMessages: boolean; hasTurns: boolean; hasProviderContext: boolean }
          }
          setReadAloud(isHelmSession(m.session))
          if (m.session.title.trim().length > 0) sessionTitleRef.current = m.session.title
          setWorkspaceInfo({
            sessionId,
            workspace: m.session.workspace,
            machine: m.session.machine,
          })
          setMetadataFailureSession(null)
          setProviderSwitchable(canSwitchProvider(m.session))
          setHelm(isHelmSession(m.session))
          setProviderContext((previous) => ({
            hasMessages:
              previous.hasMessages ||
              (m.messages?.length ?? 0) > 0 ||
              m.context?.hasMessages === true,
            hasTurns:
              previous.hasTurns ||
              m.activeTurnId !== null ||
              m.lastTurn != null ||
              m.context?.hasTurns === true,
            providerSessionId: m.providerSessionId ?? previous.providerSessionId,
          }))
          setMetadataReadySession(sessionId)
          onDefaultsChange({
            driverKind: m.session.driverKind,
            modelId: m.session.modelId,
            permissionMode: m.session.permissionMode,
            effort: m.session.effort ?? null,
            speed: m.session.speed ?? null,
          })
        })
        .catch(() => {
          if (!cancelled && request === metadataRequest) setMetadataFailureSession(sessionId)
        })
        .finally(() => {
          if (!cancelled && request === metadataRequest) setMetadataRetrying(false)
        })
    }
    retryMetadataRef.current = loadMetadata
    loadMetadata()

    return () => {
      cancelled = true
      generation++
      retryHistoryRef.current = () => {}
      retryMetadataRef.current = () => {}
      if (tasksTimer !== null) clearTimeout(tasksTimer)
      if (reportingTimerRef.current !== null) clearTimeout(reportingTimerRef.current)
      reportingTimerRef.current = null
      refreshTasksRef.current = () => {}
      if (publishFrame !== null) cancelAnimationFrame(publishFrame)
      unsubscribe?.()
      retiring?.stop()
    }
  }, [sessionId, store, rpc, journal.reads])

  const applyEvent = useCallback((event: JournalEvent, live: boolean) => {
    switch (event.type) {
      case 'session.created':
        setWorkspaceInfo({
          sessionId,
          workspace: event.session.workspace,
          machine: event.session.machine,
        })
        setProviderSwitchable(canSwitchProvider(event.session))
        setHelm(isHelmSession(event.session))
        break
      case 'session.provider.switched':
        // The note in the chat already says that Ari continued by itself.
        if (event.reason === 'conversation-missing') break
        setProviderSwitches((prev) => [...prev, event])
        if (live && event.reason === undefined)
          onDefaultsChangeRef.current({
            ...defaultsRef.current,
            driverKind: event.driverKind,
            modelId: event.modelId,
            effort: event.effort,
            speed: null,
          })
        break
      case 'child.session.spawned': {
        // The card sits where the spawn happened: after whatever part of the
        // conversation was last on screen when this event was journaled.
        const anchor = lastPartRef.current
        const record: SpawnRecord = {
          sessionId: event.childSessionId,
          title: event.title,
          role: event.role ?? null,
          driverKind: event.driverKind,
          modelId: event.modelId,
          anchor: { messageId: anchor?.messageId ?? null, partIndex: (anchor?.parts ?? 1) - 1 },
          destroyed: false,
          spawnedAt: event.at,
        }
        setSpawns((prev) =>
          prev.some((spawn) => spawn.sessionId === record.sessionId) ? prev : [...prev, record],
        )
        refreshTasksRef.current()
        break
      }
      case 'child.session.destroyed':
        setSpawns((prev) =>
          prev.map((spawn) =>
            spawn.sessionId === event.childSessionId ? { ...spawn, destroyed: true } : spawn,
          ),
        )
        refreshTasksRef.current()
        break
      case 'child.session.settled':
      case 'child.session.stopped':
        refreshTasksRef.current()
        break
      case 'child.session.integrated':
      case 'child.session.acknowledged':
        refreshTasksRef.current()
        break
      case 'user.message.added':
        setPending((previous) => foldPending(previous, event))
        setProviderContext((previous) =>
          previous.hasMessages ? previous : { ...previous, hasMessages: true },
        )
        lastPartRef.current = historyJournalRef.current?.lastPart ?? null
        break
      case 'assistant.parts.appended': {
        setProviderContext((previous) =>
          previous.hasMessages ? previous : { ...previous, hasMessages: true },
        )
        // Counted per message: a steered user message lands in the middle of
        // a turn, and the assistant message it interrupts keeps growing after.
        lastPartRef.current = historyJournalRef.current?.lastPart ?? null
        // Output with no turn live is the agent reporting back on its own;
        // the rail says so while it streams, and a little after.
        if (live && activeTurnIdRef.current === null) {
          setBackground((prev) => (prev.reporting ? prev : { ...prev, reporting: true }))
          if (reportingTimerRef.current !== null) clearTimeout(reportingTimerRef.current)
          reportingTimerRef.current = setTimeout(() => {
            reportingTimerRef.current = null
            setBackground((prev) => ({ ...prev, reporting: false }))
          }, REPORTING_LINGER_MS)
        }
        break
      }
      case 'background.task.updated':
        refreshTasksRef.current()
        // controls() refolds the whole journal. History folds approvals once
        // when the replay settles; doing it per event here is quadratic and
        // froze long sessions with many finished sub-agent tasks on open.
        if (live && event.status !== 'running')
          setApprovals(historyJournalRef.current?.controls().model.pendingApprovals ?? [])
        setBackground((prev) => ({
          ...prev,
          tasks: foldBackgroundTask(prev.tasks, event, event.at),
        }))
        break
      case 'background.task.parts.appended':
        // Read from the history journal by the sub-agent's view; this only
        // tells an open view to read again.
        setSubagentRevision((revision) => revision + 1)
        break
      case 'turn.started':
        setProviderContext((previous) =>
          previous.hasTurns ? previous : { ...previous, hasTurns: true },
        )
        // A fresh turn supersedes any stale failure banner.
        setTurnError(null)
        errorTurnIdRef.current = null
        if (live) {
          setRunning(true)
          activeTurnIdRef.current = event.turnId
          setTurnTimes((prev) =>
            new Map(prev).set(event.turnId, { startedAt: event.at, endedAt: null }),
          )
          setBackground((prev) => ({ ...prev, reporting: false, since: event.at }))
        } else {
          // History, too, lists only the work of the latest turn as finished.
          setBackground((prev) => (prev.since === event.at ? prev : { ...prev, since: event.at }))
        }
        setTelemetry((t) => ({
          ...t,
          turnCount: t.turnCount + 1,
          startedAt: live ? event.at : t.startedAt,
        }))
        break
      case 'turn.settled': {
        // Parent prompts end here; native children retain their own live
        // permission callbacks on the parked provider connection.
        if (live) {
          setRunning(false)
          setPendingQuestion(null)
          setApprovals(historyJournalRef.current?.controls().model.pendingApprovals ?? [])
          activeTurnIdRef.current = null
          setTurnTimes((prev) =>
            new Map(prev).set(event.turnId, {
              startedAt: prev.get(event.turnId)?.startedAt ?? null,
              endedAt: event.at,
              stopped: event.stopReason === 'interrupted',
            }),
          )
        }
        setTelemetry((t) => ({
          ...t,
          lastDurationMs:
            t.startedAt !== null ? Math.max(0, event.at - t.startedAt) : t.lastDurationMs,
          startedAt: live ? null : t.startedAt,
        }))
        setPlanNonce((n) => n + 1)
        if (event.stopReason === 'error' && event.errorMessage) {
          // Raw text is kept: the banner's Details disclosure shows it verbatim.
          errorTurnIdRef.current = event.turnId
          setTurnError(event.errorMessage)
          if (live && !hiddenRef.current) notifySettledRef.current({ error: event.errorMessage })
        } else if (live && !hiddenRef.current) {
          notifySettledRef.current()
        }
        // Settle chime — live settles only, so remounting a session never
        // replays the cue for turns that finished while it was closed.
        if (live && settleSoundRef.current && !hiddenRef.current) {
          playSettleSound(event.stopReason === 'error' ? 'error' : 'complete')
        }
        break
      }
      case 'message.enqueued':
      case 'message.dequeued':
        setPending((previous) => foldPending(previous, event))
        break
      case 'approval.requested':
        // Replayed requests wait for the runtime boundary before becoming
        // actionable; a historical journal alone cannot own an approval.
        if (!live) break
        setApprovals((prev) => [
          ...prev.filter((a) => a.approvalId !== event.approvalId),
          {
            approvalId: event.approvalId,
            toolName: event.toolName,
            summaryJson: event.summaryJson,
            options: event.options,
            ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
          },
        ])
        if (!live || hiddenRef.current) break
        // An approval blocks the turn silently while away — say so.
        notifyNeedsAttention(sessionTitleRef.current, {
          detail: `${event.toolName} approval`,
        })
        // Attention cue — live blocks only, so journal replay on remount
        // never replays it. Fires even when focused: the card is visible
        // but the user may be looking away.
        if (live && settleSoundRef.current) {
          playSettleSound('attention')
        }
        break
      case 'approval.responded':
        setApprovals((prev) => prev.filter((a) => a.approvalId !== event.approvalId))
        break
      case 'session.updated':
        // An always-allow answer widens the mode from the engine side. Live
        // only: `session.load` already seeds the chip with the replayed value.
        if (live && event.permissionMode !== undefined) {
          onDefaultsChangeRef.current({
            ...defaultsRef.current,
            permissionMode: event.permissionMode,
          })
        }
        break
      case 'session.ref.observed':
        setProviderContext((previous) => ({ ...previous, providerSessionId: event.ref }))
        break
      case 'usage.recorded':
        setTelemetry((t) => ({
          ...t,
          inputTokens: t.inputTokens + (event.inputTokens ?? 0),
          cachedInputTokens: t.cachedInputTokens + (event.cachedInputTokens ?? 0),
          outputTokens: t.outputTokens + (event.outputTokens ?? 0),
        }))
        break
      case 'context.recorded':
        setTelemetry((t) => ({
          ...t,
          context: {
            usedTokens: event.usedTokens,
            // Mid-turn readings may omit the size; the last one given holds.
            windowTokens: event.windowTokens ?? t.context?.windowTokens ?? null,
          },
        }))
        break
      default: {
        const question = asInputRequested(event)
        if (question) {
          if (!live) break
          setPendingQuestion(question)
          if (!live || hiddenRef.current) break
          notifyNeedsAttention(sessionTitleRef.current, {
            detail: question.prompt.slice(0, 80),
          })
          if (live && settleSoundRef.current) {
            playSettleSound('attention')
          }
          break
        }
        const respondedId = respondedInputId(event)
        if (respondedId !== null) {
          setPendingQuestion((prev) => (prev?.inputId === respondedId ? null : prev))
        }
      }
    }
  }, [])

  // The engine answers a declined command with `accepted: false` on a resolved
  // promise, not a rejection — so both have to be surfaced, or a rejected send
  // looks like a no-op. `onRejected` lets a caller put the user's text back.
  const dispatch = useCallback(
    (
      command: Record<string, unknown>,
      failureTitle: string,
      onRejected?: (reason: string, uncertain?: boolean) => void,
    ): Promise<boolean> => {
      const fail = (reason: string, uncertain = false): void => {
        onRejected?.(reason, uncertain)
        if (
          viewMountedRef.current &&
          !hiddenRef.current &&
          command.sessionId === sessionIdRef.current
        ) {
          toast({ title: failureTitle, description: reason, tone: 'danger', durationMs: 6000 })
        }
      }
      return rpc
        .invoke('command.dispatch', { command })
        .then((result) => {
          if (!result.accepted) {
            fail(result.reason ?? 'The command was rejected.')
            return false
          }
          return true
        })
        .catch((err: unknown) => {
          let uncertain = !remote
          if (remote) {
            try {
              uncertain = rpc.receipt() !== null
            } catch {
              uncertain = true
            }
          }
          const reason = err instanceof Error ? err.message : String(err)
          if (err instanceof MachineNotReached && onRejected) {
            // The line above the composer says why.
            onRejected(reason, uncertain)
            machineNotReached(viewKey)
          } else fail(reason, uncertain)
          return false
        })
        .finally(() => setReceiptRevision((value) => value + 1))
    },
    [toast, rpc, remote, viewKey],
  )

  const rememberUnsent = useCallback(
    (message: Omit<UnsentMessage, 'id'>) => {
      updateSessionDraftIntent(viewKey, (state) => ({
        ...state,
        recoveries: [
          ...state.recoveries,
          {
            ...message,
            id: crypto.randomUUID(),
            images: message.images ?? message.files.map(imageIntent),
            delivery: message.delivery ?? 'unsent',
          },
        ],
      }))
    },
    [viewKey],
  )

  const recoverMessage = useCallback(
    (message: ComposerRecovery, current: ComposerDraft, focus: boolean): boolean => {
      if (
        hostBlocked ||
        hiddenRef.current ||
        sessionIdRef.current !== sessionId ||
        readSessionDraftIntent(viewKey).pendingId
      )
        return false
      const state = readSessionDraftIntent(viewKey)
      const saved = state.recoveries.find((entry) => entry.id === message.id)
      if (!saved) return false
      const latest = {
        ...current,
        text: readSessionDraftText(viewKey),
        files: state.images.flatMap((image) => (image.file ? [image.file] : [])),
        images: state.images,
      }
      if (!focus && (latest.text.length > 0 || latest.images.length > 0)) return false
      const notes = readReviewDrafts(viewKey)
      const picks = browserPicksState(viewKey)
      const remaining = state.recoveries.filter((entry) => entry.id !== saved.id)
      if (
        latest.text.length > 0 ||
        latest.images.length > 0 ||
        notes.length > 0 ||
        picks.length > 0
      ) {
        remaining.push({
          ...latest,
          notes,
          picks,
          id: crypto.randomUUID(),
          autoRestore: false,
          delivery: state.delivery ?? 'saved',
          reattachRequired: state.reattachRequired,
        })
      }
      updateSessionDraftIntent(viewKey, (prev) => ({
        ...prev,
        images: saved.images,
        picks: saved.picks,
        recoveries: remaining,
        delivery: saved.delivery === 'uncertain' ? 'uncertain' : undefined,
        reattachRequired: saved.reattachRequired,
      }))
      writeReviewDrafts(viewKey, saved.notes)
      setComposerSeed((prev) => ({
        text: saved.text,
        files: saved.files,
        images: saved.images,
        sessionId: viewKey,
        nonce: (prev?.nonce ?? 0) + 1,
        replaceFiles: true,
        focus,
      }))
      return true
    },
    [sessionId, viewKey, hostBlocked],
  )

  const recoveries = useMemo(
    () => draftIntent.recoveries.filter((message) => message.id !== draftIntent.pendingId),
    [draftIntent.recoveries, draftIntent.pendingId],
  )

  const dispatchSend = useCallback(
    (
      text: string,
      attachments: AttachmentRef[],
      files: File[],
      fromComposer = true,
      images?: DraftImage[],
    ): boolean => {
      // Reserve synchronously: repeated Enter/clicks can precede React's render.
      if (
        hostBlocked ||
        hiddenRef.current ||
        sessionIdRef.current !== sessionId ||
        readSessionDraftIntent(viewKey).pendingId
      )
        return false
      // Snapshot context before asynchronous image preparation. New notes/picks
      // belong to the next draft, including when another session becomes active.
      const notes = fromComposer ? readReviewDrafts(viewKey) : []
      const picks = fromComposer ? browserPicksState(viewKey) : []
      const composerImages = images ?? files.map(imageIntent)
      const pickImages = picks.flatMap((pick) =>
        pick.imageIntent ? [pick.imageIntent] : pick.image ? [imageIntent(pick.image)] : [],
      )
      const allImages = [...pickImages, ...composerImages]
      if (allImages.some((image) => !image.file && !image.ref)) return false
      if (allImages.length + attachments.length > 4) {
        toast({
          title: 'Too many images',
          description: 'Attach at most four images, including selected page elements.',
          tone: 'danger',
        })
        return false
      }
      const state = readSessionDraftIntent(viewKey)
      if (fromComposer && state.reattachRequired) return false
      if (fromComposer && state.recoveries.length >= MAX_RECOVERIES) {
        toast({
          title: 'Saved messages are full',
          description: 'Restore or remove a saved message before sending another.',
          tone: 'danger',
        })
        return false
      }
      const receiptId = crypto.randomUUID()
      updateSessionDraftIntent(viewKey, (prev) => ({
        ...prev,
        pendingId: receiptId,
        recoveries: fromComposer
          ? [
              ...prev.recoveries,
              {
                id: receiptId,
                text,
                files,
                images: composerImages,
                notes,
                picks,
                delivery: 'preparing',
                // Nothing has left yet: closing Ari now brings it back as a draft.
                autoRestore: remote,
              },
            ]
          : prev.recoveries,
      }))
      if (fromComposer) takeBrowserPicks(viewKey)
      const elementBlock = promptForPicks(picks)
      const outgoing = [elementBlock, formatReviewDrafts(notes), text]
        .filter((part) => part.length > 0)
        .join('\n\n')
      if (notes.length > 0) writeReviewDrafts(viewKey, [])
      const restoreDraft = (_reason?: string, uncertain = false): void => {
        // Regenerate/retry already has its complete message in the transcript.
        // Recovery never merges a failed message into a newer draft.
        if (fromComposer)
          updateSessionDraftIntent(viewKey, (prev) => ({
            ...prev,
            recoveries: prev.recoveries.map((entry) =>
              entry.id === receiptId
                ? {
                    ...entry,
                    delivery: uncertain ? 'uncertain' : 'unsent',
                    autoRestore: !uncertain,
                  }
                : entry,
            ),
          }))
      }
      const prepared = (async (): Promise<DraftImage[]> => {
        if (remote) {
          const message = { id: receiptId, text, images: composerImages, fromComposer }
          if (!(await waitForMachine(rpc, message))) throw new NotReached()
        }
        // A durable ref can outlive bytes removed from disk. Verify restored refs
        // through the existing attachment reader before a prompt can use them.
        const checked = await Promise.all(
          allImages.map(async (image) => {
            if (!image.ref) return image
            const result = await rpc.invoke('attachments.read', { id: image.ref.id })
            return result.attachment ? image : { ...image, ref: undefined }
          }),
        )
        if (checked.some((image) => !image.file && !image.ref)) return checked
        const filesToStage = checked.flatMap((image) =>
          !image.ref && image.file ? [image.file] : [],
        )
        const refs = filesToStage.length ? await rpc.stageImages(filesToStage) : []
        if (refs.length !== filesToStage.length)
          throw new Error('Some images were not staged. Your message has been saved.')
        let index = 0
        return checked.map((image) => ({ ...image, ref: image.ref ?? refs[index++] }))
      })()
      void prepared
        .then(
          (staged) => {
            if (readSessionDraftIntent(viewKey).pendingId !== receiptId) return false
            const refs = [
              ...attachments,
              ...staged.flatMap((image) => (image.ref ? [image.ref] : [])),
            ]
            let pickIndex = 0
            const stagedPicks = picks.map((pick) =>
              pick.image || pick.imageIntent ? { ...pick, imageIntent: staged[pickIndex++] } : pick,
            )
            updateSessionDraftIntent(viewKey, (prev) => ({
              ...prev,
              recoveries: prev.recoveries.map((entry) =>
                entry.id === receiptId
                  ? {
                      ...entry,
                      images: staged.slice(pickImages.length),
                      picks: stagedPicks,
                      delivery: staged.some((image) => !image.ref) ? 'preparing' : 'pending',
                      autoRestore: false,
                    }
                  : entry,
              ),
            }))
            if (staged.some((image) => !image.ref)) {
              restoreDraft()
              if (viewMountedRef.current && !hiddenRef.current)
                toast({
                  title: 'Images need reattachment',
                  description:
                    'Staged image bytes are unavailable. Restore the saved message and reattach its images.',
                  tone: 'danger',
                })
              return false
            }
            const used = defaultsRef.current
            const chosenModel = chosenModelRef.current
            const explicit =
              chosenModel?.driverKind === used.driverKind && chosenModel.modelId === used.modelId
            const provider = (remote ? hostCatalog : localModelCatalog)?.providers.find(
              (row) => row.driverKind === used.driverKind,
            )
            const submittedAt = Date.now()
            return dispatch(
              {
                type: running ? 'message.enqueue' : 'turn.start',
                sessionId,
                text: outgoing,
                attachments: refs,
              },
              'Couldn’t send message',
              restoreDraft,
            ).then((accepted) => {
              if (accepted) {
                endWaitingSend(viewKey, receiptId, true)
                if (fromComposer && projectId) {
                  rememberProjectModel(projectId, used, provider, explicit, submittedAt)
                  if (explicit && chosenModelRef.current === chosenModel)
                    chosenModelRef.current = null
                }
                updateSessionDraftIntent(viewKey, (prev) => ({
                  ...prev,
                  recoveries: prev.recoveries.filter((entry) => entry.id !== receiptId),
                }))
              }
              if (
                accepted &&
                viewMountedRef.current &&
                !running &&
                sessionIdRef.current === sessionId
              )
                setTurnError(null)
              return accepted
            })
          },
          (err: unknown) => {
            restoreDraft(undefined, remote && rpc.receipt() !== null)
            if (
              // The line above the composer says why a machine was not reached.
              !(err instanceof NotReached) &&
              viewMountedRef.current &&
              !hiddenRef.current &&
              sessionIdRef.current === sessionId
            ) {
              toast({
                title: 'Couldn’t attach images',
                description: err instanceof Error ? err.message : String(err),
                tone: 'danger',
                durationMs: 6000,
              })
            }
          },
        )
        .then((accepted) => {
          if (accepted !== true) endWaitingSend(viewKey, receiptId, false)
        })
        .finally(() => {
          setReceiptRevision((value) => value + 1)
          updateSessionDraftIntent(viewKey, (prev) =>
            prev.pendingId === receiptId ? { ...prev, pendingId: undefined } : prev,
          )
        })
      return true
    },
    [
      sessionId,
      viewKey,
      hostBlocked,
      remote,
      rpc,
      running,
      dispatch,
      toast,
      projectId,
      hostCatalog,
      localModelCatalog,
    ],
  )

  const handleSend = useCallback(
    (text: string, files: File[], images?: DraftImage[]) =>
      dispatchSend(text, [], files, true, images),
    [dispatchSend],
  )
  const handleTriage = useCallback(
    (description: string): boolean => {
      if (hostBlocked || hiddenRef.current || sessionIdRef.current !== sessionId) return false
      requestTriage(description, { ...defaultsRef.current })
      return true
    },
    [hostBlocked, sessionId],
  )

  /** M21.1 review loop: a saved diff line note joins the next message. */
  const handleDiffComment = useCallback(
    (comment: { path: string; line: number | null; text: string }) => {
      appendReviewNote(viewKey, comment)
    },
    [sessionId],
  )

  const handleStop = useCallback(() => {
    void dispatch(
      { type: 'turn.interrupt', sessionId, keepWorkers: true },
      'Couldn’t stop the turn',
    )
  }, [sessionId, dispatch])

  const handleSendPending = useCallback(
    ({ id, text, attachments }: PendingMessage) => {
      void dispatch(
        { type: 'message.steer', sessionId, ...(id ? { messageId: id } : {}), text, attachments },
        'Couldn’t send message',
      )
    },
    [sessionId, dispatch],
  )

  const handleRemovePending = useCallback(
    ({ id, text, attachments }: PendingMessage) => {
      void dispatch(
        { type: 'message.dequeue', sessionId, ...(id ? { messageId: id } : {}), text, attachments },
        'Couldn’t remove message',
      )
    },
    [sessionId, dispatch],
  )

  const handleEditPending = useCallback(
    ({ id, text, attachments }: PendingMessage) => {
      if (readSessionDraftIntent(viewKey).recoveries.length >= MAX_RECOVERIES) return
      // The draft changes only after the engine accepts: the agent may have
      // read the message by now, and a draft in progress must survive that.
      void dispatch(
        { type: 'message.dequeue', sessionId, ...(id ? { messageId: id } : {}), text, attachments },
        'Couldn’t edit message',
      ).then((accepted) => {
        if (accepted) rememberUnsent({ sessionId, text, files: [], notes: [], picks: [] })
      })
    },
    [sessionId, dispatch, rememberUnsent],
  )

  // M19.4 edit-and-resend: filling the composer (and focusing it) is all an
  // edit does; sending then starts a new turn through the normal send path.
  const handleEditMessage = useCallback(
    (text: string) => {
      setComposerSeed((prev) => ({ text, sessionId: viewKey, nonce: (prev?.nonce ?? 0) + 1 }))
    },
    [sessionId],
  )

  // Quote replies the way a messaging app does: a reply card sits in the
  // composer above whatever is drafted, and goes out with the next send.
  // Keyed to the view so a reply never follows the user into another session.
  const [replyQuote, setReplyQuote] = useState<{ quote: string; key: string } | null>(null)
  const handleQuoteAssistant = useCallback(
    (quote: string) => setReplyQuote({ quote, key: viewKey }),
    [viewKey],
  )
  const clearReply = useCallback(() => setReplyQuote(null), [])

  // M19.4 regenerate/retry: the prompt to re-run is the most recent user
  // message's text plus its staged image refs (null when the transcript has
  // no user message yet).
  const lastUser = useTranscriptSelector(store, lastUserOf)
  const lastUserMessage = useMemo((): { text: string; attachments: AttachmentRef[] } | null => {
    const m = lastUser
    // A turn another session or Ari itself started is not the user's to
    // resend: it would go back out as if they had typed it.
    if (m === null || (m.origin && m.origin.kind !== 'human')) return null
    const text = m.parts
      .filter((part) => part.type === 'text')
      .map((part) => part.text)
      .join('\n')
      .trim()
    const attachments: AttachmentRef[] = m.parts
      .filter((part) => part.type === 'image')
      .map((part) => ({
        id: part.attachmentId,
        name: part.name,
        mimeType: part.mimeType,
        size: part.size,
      }))
    if (text.length === 0 && attachments.length === 0) return null
    return { text, attachments }
  }, [lastUser])

  // Both regenerate (assistant footer) and retry (error banner) resend the
  // last user prompt as a fresh turn via the normal send path; disabled while
  // a turn runs so it can never enqueue behind itself.
  const resendLastPrompt = useCallback(() => {
    if (running || lastUserMessage === null) return
    // No composer Files to restore: the resend does not come from the draft.
    dispatchSend(lastUserMessage.text, lastUserMessage.attachments, [], false)
  }, [running, lastUserMessage, dispatchSend])

  const startFreshConversation = useCallback(() => {
    void dispatch(
      { type: 'session.provider.restart', sessionId },
      'Could not start a fresh conversation',
    ).then((started) => {
      if (!started) return
      dismissedErrorTurnIdRef.current = errorTurnIdRef.current
      setTurnError(null)
    })
  }, [dispatch, sessionId])

  const respondApproval = useCallback(
    (approvalId: string, answer: ApprovalAnswer) => {
      void dispatch(
        { type: 'approval.respond', sessionId, approvalId, ...answer },
        'Could not send approval',
      )
    },
    [sessionId, dispatch],
  )

  const respondQuestion = useCallback(
    (value: string) => {
      if (pendingQuestion === null) return
      const current = pendingQuestion
      // Whether the turn was alive when the user answered: a turn that died
      // underneath the answer (e.g. Stop) owns no question anymore, so a
      // rejected dispatch must not resurrect its card.
      const turnAlive = running
      // Drop the overlay immediately so Submit cannot leave a locked card
      // sitting on screen while the engine journals the answer.
      setPendingQuestion(null)
      void dispatch(
        {
          type: 'input.respond',
          sessionId,
          inputId: current.inputId,
          value,
        },
        'Could not send answer',
      )
        .then((accepted) => {
          if (accepted) return
          if (turnAlive) setPendingQuestion(current)
          toast({
            title: 'Couldn’t send answer',
            description: turnAlive
              ? 'The agent is no longer waiting on this question.'
              : 'The turn ended before your answer was sent.',
            tone: 'danger',
            durationMs: 6000,
          })
        })
        .catch((err: unknown) => {
          if (turnAlive) setPendingQuestion(current)
          toast({
            title: 'Couldn’t send answer',
            description: err instanceof Error ? err.message : String(err),
            tone: 'danger',
            durationMs: 6000,
          })
        })
    },
    [sessionId, pendingQuestion, running, toast, dispatch],
  )

  /**
   * Skips the parked question: an empty value is the dismissal convention —
   * adapters answer `cancelled` so the agent proceeds with its best judgment
   * instead of parking on the question forever.
   */
  const cancelQuestion = useCallback(() => {
    respondQuestion('')
  }, [respondQuestion])

  const changeModel = useCallback(
    (next: { driverKind: DriverKind; modelId: string | null }) => {
      if (hostBlocked) return
      const switched = next.driverKind !== defaults.driverKind
      if (switched && providerLocked) return
      const switchProvider =
        switched && (remote || (providerSwitchable && hasProviderContext(providerContext)))
      const effort = switched && (remote || providerSwitchable) ? { effort: null } : {}
      // The engine drops it too: a speed belongs to its provider.
      const speedBefore = defaultsRef.current.speed
      const speed = switched ? { speed: null } : {}
      const before = {
        driverKind: defaultsRef.current.driverKind,
        modelId: defaultsRef.current.modelId,
        effort: defaultsRef.current.effort,
      }
      const pick: Partial<typeof before> = { ...next, ...effort }
      const changedFields = (Object.keys(pick) as (keyof typeof before)[]).filter(
        (field) => pick[field] !== before[field],
      )
      const effortRevision = effortRevisionRef.current
      const picks = modelPicksRef.current
      if (picks.pending === 0)
        picks.confirmed = {
          driverKind: defaultsRef.current.driverKind,
          modelId: defaultsRef.current.modelId,
          effort: defaultsRef.current.effort,
        }
      const sequence = ++picks.sequence
      picks.pending++
      if (!switchProvider && !remote) {
        onDefaultsChange({ ...defaultsRef.current, ...next, ...effort, ...speed })
      }
      void dispatch(
        switchProvider
          ? { type: 'session.provider.switch', sessionId, ...next, effort: null }
          : {
              type: 'session.update',
              sessionId,
              // A machine changes the provider only through its own command.
              ...(remote ? { modelId: next.modelId } : next),
              ...effort,
            },
        'Couldn’t change model',
      ).then((accepted) => {
        if (modelPicksRef.current !== picks) return
        picks.pending--
        const current = defaultsRef.current
        if (remote) {
          if (accepted && sequence === picks.sequence && viewMountedRef.current) {
            onDefaultsChange({ ...current, ...next, ...effort, ...speed })
            chosenModelRef.current = next
          }
          return
        }
        const acceptedEffort =
          effortRevision === effortRevisionRef.current &&
          (current.effort === pick.effort || (switchProvider && current.effort === before.effort))
            ? effort
            : {}
        if (accepted) {
          picks.confirmed = { ...picks.confirmed, ...next, ...acceptedEffort }
          chosenModelRef.current = next
        }
        // An older rejection must not overwrite a more recent optimistic pick.
        if (sequence !== picks.sequence) return
        if (!accepted || switchProvider || remote) {
          const patch = Object.fromEntries(
            changedFields
              .filter(
                (field) =>
                  (field !== 'effort' || effortRevision === effortRevisionRef.current) &&
                  (current[field] === pick[field] ||
                    (switchProvider && current[field] === before[field])),
              )
              .map((field) => [field, accepted ? pick[field] : picks.confirmed[field]]),
          ) as Partial<typeof before>
          onDefaultsChange({
            ...current,
            ...patch,
            ...(switched ? { speed: accepted ? null : speedBefore } : {}),
          })
        }
      })
    },
    [
      sessionId,
      onDefaultsChange,
      defaults,
      providerSwitchable,
      providerContext,
      providerLocked,
      dispatch,
      hostBlocked,
      remote,
    ],
  )

  const changeEffort = useCallback(
    (effort: string | null) => {
      if (hostBlocked) return
      if (remote) {
        void dispatch(
          { type: 'session.update', sessionId, effort },
          'Could not change effort',
        ).then((accepted) => {
          if (!accepted || !viewMountedRef.current) return
          effortRevisionRef.current++
          modelPicksRef.current.confirmed.effort = effort
          onDefaultsChange({ ...defaultsRef.current, effort })
        })
        return
      }
      effortRevisionRef.current++
      modelPicksRef.current.confirmed.effort = effort
      onDefaultsChange({ ...defaults, effort })
      void rpc
        .invoke('command.dispatch', {
          command: { type: 'session.update', sessionId, effort },
        })
        .catch(() => undefined)
    },
    [sessionId, onDefaultsChange, defaults, hostBlocked, remote, dispatch],
  )

  const changeSpeed = useCallback(
    (speed: string | null) => {
      if (hostBlocked) return
      const before = defaultsRef.current.speed
      if (!remote) onDefaultsChange({ ...defaultsRef.current, speed })
      void dispatch({ type: 'session.update', sessionId, speed }, 'Could not change speed').then(
        (accepted) => {
          if (!viewMountedRef.current) return
          if (remote && accepted) onDefaultsChange({ ...defaultsRef.current, speed })
          // It can cost more, so the menu never claims a speed the session does not have.
          if (!remote && !accepted && defaultsRef.current.speed === speed)
            onDefaultsChange({ ...defaultsRef.current, speed: before })
        },
      )
    },
    [sessionId, onDefaultsChange, hostBlocked, remote, dispatch],
  )

  const changePermissionMode = useCallback(
    (permissionMode: PermissionMode) => {
      if (hostBlocked) return
      if (remote) {
        void dispatch(
          { type: 'session.update', sessionId, permissionMode },
          'Could not change permission mode',
        ).then((accepted) => {
          if (accepted && viewMountedRef.current)
            onDefaultsChange({ ...defaultsRef.current, permissionMode })
        })
        return
      }
      // `defaults` must stay in the dep list: omitting it retained a closure
      // over the pre-model-change defaults, so switching modes wrote the stale
      // driverKind/modelId back and the model chip snapped to the CLI default.
      onDefaultsChange({ ...defaults, permissionMode })
      void rpc
        .invoke('command.dispatch', {
          command: { type: 'session.update', sessionId, permissionMode },
        })
        .catch(() => undefined)
    },
    [sessionId, onDefaultsChange, defaults, hostBlocked, remote, dispatch],
  )

  const delegations = useMemo(
    // One shared empty list for the common case: the activity lookup is new on
    // every render, and a fresh array each time would re-derive the transcript.
    () =>
      tasks === null || spawns.length === 0
        ? NO_DELEGATIONS
        : delegatedChildren(spawns, tasks, activityOf),
    [spawns, tasks, activityOf],
  )

  // A parent that ended its turn to wait has no Stop of its own, yet its
  // children may run for a long time. The rail offers one for all of them.
  const delegatedWorkLive =
    delegations.some(
      (child) => !['idle', 'done', 'failed', 'stopped', 'removed'].includes(child.state),
    ) ||
    childSessions.some((child) => {
      const phase = activityOf?.(child.id)?.phase
      return phase === 'working' || phase === 'paused'
    })
  const stopChildren = useCallback(() => {
    if (stoppingChildren || hostBlocked) return
    setStoppingChildren(true)
    void (
      remote
        ? rpc.invoke('session.stopChildren', { sessionId })
        : rpc.invoke('orchestration.stop', {
            sessionId,
            tree: true,
            idempotencyKey: (stopChildrenKeyRef.current ??= `work_${crypto.randomUUID()}`),
          })
    )
      .then(() => {
        stopChildrenKeyRef.current = null
        refreshTasksRef.current()
      })
      .catch(() => toast({ tone: 'danger', title: 'Could not stop the child sessions' }))
      .finally(() => {
        setStoppingChildren(false)
        setReceiptRevision((value) => value + 1)
      })
  }, [sessionId, rpc, remote, toast, stoppingChildren, hostBlocked])

  // Claude's own sub-agents list with the children: those running, and those
  // that finished since the latest turn began. Shells keep their own rail.
  const subagents = useMemo(
    () =>
      background.tasks.filter(
        (task) =>
          task.kind === 'subagent' &&
          (task.status === 'running' ||
            background.since === null ||
            (task.endedAt ?? task.updatedAt) >= background.since),
      ),
    [background.tasks, background.since],
  )
  const nativeProviderLabel = driverLabel(defaults.driverKind)
  const shellTasks = useMemo(
    () => background.tasks.filter((task) => task.kind === 'shell'),
    [background.tasks],
  )
  const subagentIdsKey = background.tasks
    .filter((task) => task.kind === 'subagent')
    .flatMap((task) => [task.id, ...(task.providerItemId ? [task.providerItemId] : [])])
    .join('\n')
  const subagentCalls = useMemo(
    () => new Set(subagentIdsKey.length > 0 ? subagentIdsKey.split('\n') : []),
    [subagentIdsKey],
  )
  const subagentLinks = useMemo(() => {
    const byId = new Map(background.tasks.map((task) => [task.id, task]))
    for (const task of background.tasks)
      for (const alias of [task.providerItemId, task.nativeTaskId]) if (alias) byId.set(alias, task)
    return {
      taskOf: (callId: string) => byId.get(callId),
      open: (callId: string) => setOpenSubagent(byId.get(callId)?.id ?? callId),
      providerLabel: nativeProviderLabel,
    }
  }, [background.tasks, nativeProviderLabel])
  const subagentsLive = subagents.some((task) => task.status === 'running')
  // A parent whose turn ended keeps no Stop, yet its sub-agents may run on.
  const stopSubagents = useCallback(() => {
    if (stoppingSubagents || hostBlocked) return
    setStoppingSubagents(true)
    void rpc
      .invoke('session.stopChildren', { sessionId })
      .catch(() => toast({ tone: 'danger', title: 'Could not stop the subagents' }))
      .finally(() => {
        setStoppingSubagents(false)
        setReceiptRevision((value) => value + 1)
      })
  }, [sessionId, rpc, toast, stoppingSubagents, hostBlocked])
  const stopAllBelow = useCallback(() => {
    if (delegatedWorkLive) stopChildren()
    if (subagentsLive) stopSubagents()
  }, [delegatedWorkLive, subagentsLive, stopChildren, stopSubagents])
  const openSubagentTask = openSubagent === null ? undefined : subagentLinks.taskOf(openSubagent)
  const openSubagentParts = useMemo(
    () =>
      openSubagent === null
        ? []
        : (historyJournalRef.current?.subagentParts(
            openSubagentTask?.id ?? openSubagent,
            openSubagentTask?.providerItemId,
          ) ?? []),
    // The revision moves whenever a sub-agent's transcript grows.
    [openSubagent, openSubagentTask?.id, openSubagentTask?.providerItemId, subagentRevision],
  )

  useEffect(() => {
    if (childSessions.length > 0) refreshTasksRef.current()
  }, [childSessions.length])

  useEffect(
    () => rpc.subscribe('orchestration.changed', { sessionId }, () => refreshTasksRef.current()),
    [sessionId],
  )

  const turnResume = useTurnResume(sessionId, turnError, defaults.driverKind)

  // What the composer's ArrowUp recalls: prompts typed here, not messages
  // another session or Ari put into this conversation.
  const humanPrompts = useTranscriptSelector(store, humanPromptsOf, sameItems)
  const sentPrompts = useMemo(
    () =>
      humanPrompts.map((m) =>
        m.parts
          .filter((part) => part.type === 'text')
          .map((part) => part.text)
          .join('\n'),
      ),
    [humanPrompts],
  )
  const transcriptEmpty = useTranscriptSelector(store, isEmpty)
  const storedWaiting = useWaitingSend(viewKey)
  const waitingSend = storedWaiting?.shown ? storedWaiting : null
  const sendReturned = useSendReturned(viewKey)
  const [sendRequest, setSendRequest] = useState(0)
  // By now the transcript, or the list of unread messages, has the message itself.
  const delivered = waitingSend?.sent === true && !loading ? waitingSend.id : null
  useEffect(() => {
    if (delivered !== null) endWaitingSend(viewKey, delivered, false)
  }, [viewKey, delivered])

  const pendingPlan = useMemo(() => {
    if (pendingQuestion === null) return null
    const payload = parseQuestionPayload(pendingQuestion.prompt, pendingQuestion.choicesJson)
    return payload.kind === 'plan-approval' ? payload : null
  }, [pendingQuestion])

  /**
   * Docked UI that needs an answer before anything else, so an empty session
   * does not greet the user over it. A plan approval is answered in the side
   * panel, so it does not count here.
   */
  const composerAttentionRequired =
    (pendingQuestion !== null && pendingPlan === null) || approvals.length > 0
  const centered =
    !loading &&
    historyFailureSession !== sessionId &&
    metadataFailureSession !== sessionId &&
    transcriptEmpty &&
    !running &&
    !composerAttentionRequired &&
    pendingPlan === null &&
    turnError === null &&
    waitingSend === null

  // At work with no turn, as when a sub-agent's result woke it: the chat shows
  // that like any reply. Only the turn's own controls stay tied to `running`.
  const workingAlone = !running && background.workingSince !== null
  const reporting = background.reporting && !workingAlone
  const backgroundShown = backgroundSummary(shellTasks, reporting) !== null
  const childrenShown = childSessions.length > 0 || subagents.length > 0
  const [triageCase, setTriageCase] = useTriageCase(
    projectId === TRIAGE_GROUP_ID ? sessionId : null,
  )
  // Something waiting on an answer comes before what to do with the result.
  const triageShown = triageCase !== null && !composerAttentionRequired
  const pendingMessages = useMemo<PendingMessage[]>(
    () =>
      // What needs a decision was sent first.
      [...pending.unsent, ...pending.queued].map((message) => ({
        ...message,
        ...(message.origin && message.origin.kind !== 'human'
          ? {
              senderLabel:
                message.origin.kind === 'session' || message.origin.kind === 'question'
                  ? (sessionTitle?.(message.origin.sessionId) ?? 'Agent message')
                  : message.origin.kind === 'completion'
                    ? 'Agent results'
                    : 'Scheduled message',
            }
          : {}),
      })),
    [pending, sessionTitle],
  )
  const lastPending = pendingMessages.findLast(
    (message) => !message.senderLabel && message.attachments.length === 0,
  )
  const editLastPending = useMemo(
    () => (lastPending ? () => handleEditPending(lastPending) : undefined),
    [lastPending, handleEditPending],
  )
  const waitingLine =
    waitingSend === null
      ? ''
      : asleep || host?.reaching
        ? reachingText(hostName, host?.reaching)
        : 'Sending…'
  const pendingBubbles = useMemo(
    () =>
      pendingMessages.length > 0 || waitingSend !== null ? (
        <>
          <PendingMessages
            messages={pendingMessages}
            running={running}
            onSend={handleSendPending}
            onEdit={handleEditPending}
            onRemove={handleRemovePending}
          />
          {waitingSend ? (
            <WaitingMessage
              text={waitingSend.text}
              images={waitingSend.images}
              status={waitingLine}
              onCancel={asleep || host?.reaching ? waitingSend.cancel : undefined}
            />
          ) : null}
        </>
      ) : asleep && transcriptEmpty ? (
        // Opening a chat never wakes its machine.
        <p className="flex h-full items-center justify-center text-sm text-fg-subtle">
          This chat is on {hostName}. Reconnect to read it.
        </p>
      ) : null,
    [
      pendingMessages,
      running,
      handleSendPending,
      handleEditPending,
      handleRemovePending,
      waitingSend,
      waitingLine,
      asleep,
      transcriptEmpty,
      hostName,
      host?.reaching,
    ],
  )

  const status = useMemo<SessionStatus>(
    () => ({
      machine: ownerLabel,
      branch: git?.branch ?? null,
      additions: git?.additions,
      deletions: git?.deletions,
      inputTokens: telemetry.inputTokens,
      cachedInputTokens: telemetry.cachedInputTokens,
      outputTokens: telemetry.outputTokens,
      context: telemetry.context,
      contextWindow,
      // The welcome canvas is an intro, not a conversation with figures yet.
      hidden: centered,
    }),
    [
      ownerLabel,
      git?.branch,
      git?.additions,
      git?.deletions,
      telemetry.inputTokens,
      telemetry.cachedInputTokens,
      telemetry.outputTokens,
      telemetry.context,
      contextWindow,
      centered,
    ],
  )

  const chiefMark = useMemo(
    () => (chief ? <ChiefAvatar look={chief.look} size={64} /> : undefined),
    [chief],
  )

  // The composer is built only when something it shows changes: a session
  // view re-render (telemetry, child snapshots) must not re-render the editor
  // and its chips, nor re-measure the dock's layout animation around it.
  const composer = useMemo(
    () => (
      <Composer
        centered={centered}
        placeholder={
          helm
            ? 'Ask Aria to start, check or finish work in any project…'
            : chief
              ? `Message ${chief.name}`
              : undefined
        }
        onReady={
          !hidden && centered && metadataReadySession === sessionId ? onComposerReady : undefined
        }
        sessionId={viewKey}
        onSend={handleSend}
        onTriage={handleTriage}
        sendPending={sendPending}
        sendNote={waitingSend === null ? undefined : null}
        sendRequest={sendRequest}
        recoveries={recoveries}
        onRecover={recoverMessage}
        onStop={handleStop}
        running={running}
        onEditPending={editLastPending}
        seed={composerSeed ?? undefined}
        suggestions={fileSuggestions.length > 0 ? fileSuggestions : undefined}
        {...(slashCommands ? { commands: slashCommands.commands } : {})}
        commandsNote={
          remote
            ? 'The agent’s own commands are not listed for a chat on another computer.'
            : slashCommands === null
              ? 'Loading the agent’s commands…'
              : slashCommands.note
        }
        onCommandMenu={loadCommands}
        history={sentPrompts}
        footer={SESSION_STATUS_TAB}
        meter={SESSION_CONTEXT_METER}
        reply={
          replyQuote?.key === viewKey
            ? { quote: replyQuote.quote, label: nativeProviderLabel, onClear: clearReply }
            : undefined
        }
        above={
          // A plan approval is answered in the side panel, so it mounts no
          // QuestionPanel and must not raise the strip on its own — an
          // `above` of empty children still draws the border.
          composerAttentionRequired || childrenShown || backgroundShown || triageShown ? (
            <fieldset
              disabled={hostBlocked}
              className="min-w-0"
              title={
                hostBlocked
                  ? (actionReason('session.prompt') ?? 'This session is read-only.')
                  : undefined
              }
            >
              {/* The question rides in the same layer as the approvals: the
                  strip that peeks out from behind the composer. A plan approval
                  is not asked here — it has the side panel. */}
              {pendingQuestion !== null && pendingPlan === null ? (
                <>
                  <fieldset
                    disabled={actionReason('input.respond') !== null}
                    title={actionReason('input.respond') ?? undefined}
                    className="min-w-0"
                  >
                    <QuestionPanel
                      prompt={pendingQuestion.prompt}
                      choicesJson={pendingQuestion.choicesJson}
                      onRespond={respondQuestion}
                      onCancel={cancelQuestion}
                    />
                  </fieldset>
                  {approvals.length > 0 || childrenShown ? (
                    <div className="border-t border-border" />
                  ) : null}
                </>
              ) : null}
              {approvals.length > 0 ? (
                <div className="max-h-40 space-y-px overflow-y-auto">
                  {approvals.map((a, i) => (
                    <fieldset
                      key={a.approvalId}
                      disabled={
                        actionReason('approval.respond') !== null ||
                        (remote && a.options.length === 0)
                      }
                      title={
                        actionReason('approval.respond') ??
                        (remote && a.options.length === 0
                          ? 'This host approval has no named options to answer.'
                          : undefined)
                      }
                      className="min-w-0"
                    >
                      <ApprovalCard
                        key={a.approvalId}
                        approvalId={a.approvalId}
                        toolName={a.toolName}
                        summaryJson={a.summaryJson}
                        options={a.options}
                        position={i + 1}
                        total={approvals.length}
                        requester={
                          a.taskId === undefined
                            ? undefined
                            : subagentRequester(subagentLinks.taskOf(a.taskId), nativeProviderLabel)
                        }
                        onRespond={(answer) => respondApproval(a.approvalId, answer)}
                      />
                    </fieldset>
                  ))}
                </div>
              ) : null}
              {childrenShown ? (
                <ChildSessionActivity
                  sessions={childSessions}
                  activityOf={activityOf}
                  onOpen={onOpenSession}
                  subagents={subagents}
                  nativeDriverKind={defaults.driverKind}
                  onOpenSubagent={setOpenSubagent}
                  // While this session runs, its own Stop reaches the children.
                  onStopAll={
                    !running && (delegatedWorkLive || subagentsLive) ? stopAllBelow : undefined
                  }
                  stopping={stoppingChildren || stoppingSubagents}
                />
              ) : null}
              {backgroundShown ? (
                <>
                  {composerAttentionRequired || childrenShown ? (
                    <div className="border-t border-border" />
                  ) : null}
                  <BackgroundWork
                    providerLabel={nativeProviderLabel}
                    tasks={shellTasks}
                    reporting={reporting}
                    since={background.since}
                  />
                </>
              ) : null}
              {triageShown ? (
                <>
                  {childrenShown || backgroundShown ? (
                    <div className="border-t border-border" />
                  ) : null}
                  <TriageBar
                    item={triageCase}
                    onChange={setTriageCase}
                    sessionId={sessionId}
                    running={running}
                    agent={defaults}
                    onOpenSession={onOpenSession}
                  />
                </>
              ) : null}
            </fieldset>
          ) : null
        }
        leading={
          <>
            <fieldset
              disabled={updateReason !== null}
              title={updateReason ?? undefined}
              className="contents"
            >
              <div className="ari-picker-group">
                <SessionModelPicker
                  hostCatalog={remote ? hostCatalog : undefined}
                  driverKind={defaults.driverKind}
                  modelId={defaults.modelId}
                  onChange={changeModel}
                  lockedTo={providerLocked ? defaults.driverKind : null}
                  effort={defaults.effort}
                  onEffortChange={changeEffort}
                  speed={{
                    value: defaults.speed ?? null,
                    onChange: changeSpeed,
                    disabled: updateReason !== null,
                  }}
                  disabledReason={updateReason}
                />
                <PermissionModeChip
                  driverKind={defaults.driverKind}
                  mode={defaults.permissionMode}
                  onChange={changePermissionMode}
                  disabledReason={updateReason}
                />
              </div>
            </fieldset>
            {managedWorkspace ? (
              <span
                className="max-w-40 truncate text-2xs text-fg-subtle"
                title={workMachine ? `On ${workMachine.name}` : managedWorkspace.path}
              >
                Worktree · {managedWorkspace.branch}
              </span>
            ) : null}
          </>
        }
      />
    ),
    [
      centered,
      viewKey,
      chief,
      remote,
      hostCatalog,
      hostBlocked,
      updateReason,
      sendReason,
      hidden,
      metadataReadySession,
      managedWorkspace,
      workMachine,
      onComposerReady,
      sessionId,
      handleSend,
      handleTriage,
      sendPending,
      waitingSend,
      sendRequest,
      recoveries,
      recoverMessage,
      handleStop,
      running,
      editLastPending,
      composerSeed,
      fileSuggestions,
      composerAttentionRequired,
      sentPrompts,
      replyQuote,
      viewKey,
      nativeProviderLabel,
      clearReply,
      childSessions,
      pendingQuestion,
      pendingPlan,
      respondQuestion,
      cancelQuestion,
      approvals,
      respondApproval,
      activityOf,
      onOpenSession,
      delegatedWorkLive,
      stopChildren,
      stoppingChildren,
      subagents,
      subagentsLive,
      subagentLinks,
      stopAllBelow,
      stoppingSubagents,
      childrenShown,
      shellTasks,
      backgroundShown,
      triageShown,
      triageCase,
      setTriageCase,
      background,
      defaults.driverKind,
      defaults.modelId,
      defaults.effort,
      defaults.speed,
      defaults.permissionMode,
      changeModel,
      changeEffort,
      changeSpeed,
      changePermissionMode,
      telemetry.turnCount,
      providerSwitchable,
      providerLocked,
    ],
  )
  const startFromStarter = useCallback(
    (text: string) => {
      setComposerSeed({ text, sessionId: viewKey, nonce: Date.now() })
    },
    [sessionId],
  )

  /** What this host does not offer here, as "Feature: reason" lines. */
  const unavailableHere = remote
    ? (
        [
          ['files.index', 'File suggestions'],
          ['message.dequeue', 'Editing unread messages'],
          ['session.stopChildren', 'Stopping child sessions'],
          ['approval.respond', 'Approvals'],
          ['input.respond', 'Answers'],
        ] as const
      ).flatMap(([operation, label]) => {
        const reason = rpc.capabilityReason(operation, true)
        return reason ? [`${label}: ${reason}`] : []
      })
    : []

  const subagentOpen = openSubagent !== null
  const view = (
    <div
      className="ari-session-workspace relative flex h-full min-h-0"
      data-file-link-session={sessionId}
      data-remote-workspace={remote ? '' : undefined}
    >
      {/* An opened sub-agent takes the pane; the conversation stays mounted
          behind it, so Back returns to it as it was. */}
      {openSubagent !== null ? (
        <SubagentView
          parentSession={{ id: sessionId, title: sessionTitleRef.current }}
          taskId={openSubagentTask?.id ?? openSubagent}
          task={openSubagentTask}
          parts={openSubagentParts}
          onBack={() => setOpenSubagent(null)}
          onStop={!running && subagentsLive ? stopSubagents : undefined}
          stopping={stoppingSubagents}
          chatStyle={engineSettings?.appearance.chatStyle ?? 'conversation'}
          chatSteps={engineSettings?.appearance.chatSteps ?? 'clean'}
          providerLabel={nativeProviderLabel}
        />
      ) : null}
      <div
        ref={canvasRef}
        className={cx(
          'ari-session-canvas relative isolate flex h-full min-h-0 min-w-0 flex-1 flex-col',
          subagentOpen && 'hidden',
        )}
        inert={subagentOpen}
      >
        <ParentSessionLink parentSession={parentSession} onOpenSession={onOpenSession} />
        {/* A remote session that cannot act says why on one row in the
            conversation column, with the one action that can fix it. A message
            that is only on its way has no unknown outcome yet. */}
        {hostBlocked && (unusable || draftIntent.pendingId === undefined) ? (
          <div
            role="status"
            className="ari-chat-column mt-3 flex items-center gap-3 rounded-xl border border-border bg-surface-1 px-3.5 py-2.5"
          >
            <span aria-hidden className="ari-status" data-status="attention" />
            <span className="min-w-0 flex-1 text-[13px] text-fg">
              {receiptPending
                ? (receiptError ??
                  'Submission outcome is unknown. Check its original receipt before sending again.')
                : (rpc.capabilityReason('events.desktop.subscribe') ??
                  'Cached session. Reconnect to continue.')}
            </span>
            <button
              type="button"
              className={outlineButton}
              onClick={() => {
                void (receiptPending ? rpc.checkReceipt() : rpc.reconnect())
                  .then(() => {
                    setReceiptRevision((value) => value + 1)
                    retryHistoryRef.current()
                    retryMetadataRef.current()
                  })
                  .catch((error: unknown) =>
                    toast({
                      title: 'Could not confirm host state',
                      description: error instanceof Error ? error.message : String(error),
                      tone: 'danger',
                    }),
                  )
              }}
            >
              {receiptPending ? 'Check status' : 'Reconnect'}
            </button>
          </div>
        ) : null}
        {remote && !hostBlocked && sendReason ? (
          <p role="status" className="ari-chat-column mt-2 text-[13px] text-fg-subtle">
            {sendReason}
          </p>
        ) : null}
        {remote && unavailableHere.length > 0 ? (
          <p className="ari-chat-column mt-1 text-xs text-fg-subtle">{unavailableHere.join(' ')}</p>
        ) : null}
        {startedByAria ? (
          <button type="button" onClick={onOpenAria} className={paneOriginLink}>
            <span aria-hidden="true" className="flex shrink-0">
              <AriaMark size={14} />
            </span>
            Started by Aria
          </button>
        ) : null}
        {/* Focusable so a click in the transcript keeps keys here: Esc on it
            stops a running turn, as it does in the composer. */}
        <div
          tabIndex={-1}
          className={`min-h-0 flex-1 focus:outline-none ${centered ? 'invisible' : ''}`}
          inert={centered}
          onKeyDown={(event) => {
            if (
              running &&
              isStopEscape(event) &&
              transcriptOwnsEscape(event.currentTarget, event.target)
            ) {
              event.preventDefault()
              handleStop()
            }
          }}
        >
          <SubagentLinksContext.Provider value={subagentLinks}>
            <StoreTranscript
              readAloud={readAloud}
              sessionId={sessionId}
              store={store}
              loading={
                loading || (historyFailureSession === sessionId && transcriptEmpty && !asleep)
              }
              loadingEarlier={loadingEarlier}
              onEditUserMessage={handleEditMessage}
              onQuoteAssistant={handleQuoteAssistant}
              onRegenerate={lastUserMessage !== null ? resendLastPrompt : undefined}
              regenerateDisabled={running || sendPending}
              running={running || workingAlone}
              chatStyle={engineSettings?.appearance.chatStyle ?? 'conversation'}
              chatSteps={engineSettings?.appearance.chatSteps ?? 'clean'}
              turnTimes={turnTimes}
              header={<PlanPanel sessionId={sessionId} refreshNonce={planNonce} />}
              onDiffComment={handleDiffComment}
              working={
                // Nobody knows what goes on there while it is not connected.
                (running || workingAlone) && !asleep ? (
                  <WorkingGlyph
                    startedAt={running ? telemetry.startedAt : background.workingSince}
                    waiting={approvals.length > 0 || pendingQuestion !== null}
                  />
                ) : null
              }
              pending={pendingBubbles}
              delegations={delegations}
              providerSwitches={providerSwitches}
              modelLabel={modelLabel}
              sessionTitle={sessionTitle}
              onOpenSession={onOpenSession}
              hidden={hidden || subagentOpen}
              subagentCalls={subagentCalls}
            />
          </SubagentLinksContext.Provider>
        </div>
        {asleep && waitingSend === null && clientScope.kind === 'remote' ? (
          <MachineLine
            machineId={clientScope.machineId}
            className={NOTICE_ROW}
            action={sendReturned ? 'Try again' : 'Reconnect'}
            onAction={() => {
              if (sendReturned && hasDraft(viewKey)) setSendRequest((count) => count + 1)
              else void rpc.reconnect().catch(() => undefined)
            }}
          />
        ) : null}
        {historyFailureSession === sessionId && !asleep ? (
          <div role="status" className={NOTICE_ROW}>
            <span aria-hidden="true" className="ari-status" data-status="error" />
            <span className="min-w-0 flex-1 text-fg">
              History is incomplete. Some saved messages could not be loaded.
            </span>
            <button
              type="button"
              disabled={historyRetrying}
              onClick={() => retryHistoryRef.current()}
              className={cx(outlineButton, 'shrink-0')}
            >
              {historyRetrying ? 'Retrying history…' : 'Retry history'}
            </button>
          </div>
        ) : null}
        {metadataFailureSession === sessionId && !asleep ? (
          <div role="status" className={NOTICE_ROW}>
            <span aria-hidden="true" className="ari-status" data-status="error" />
            <span className="min-w-0 flex-1 text-fg">Session details could not be loaded.</span>
            <button
              type="button"
              disabled={metadataRetrying}
              onClick={() => retryMetadataRef.current()}
              className={cx(outlineButton, 'shrink-0')}
            >
              {metadataRetrying ? 'Retrying session details…' : 'Retry session details'}
            </button>
          </div>
        ) : null}
        {turnError ? (
          <TurnErrorBanner
            message={turnError}
            canRetry={lastUserMessage !== null}
            retryDisabled={running || sendPending}
            onRetry={resendLastPrompt}
            onDismiss={() => {
              dismissedErrorTurnIdRef.current = errorTurnIdRef.current
              setTurnError(null)
            }}
            {...(remote ? {} : { onStartFresh: startFreshConversation })}
            resume={turnResume}
          />
        ) : null}
        <ElementChips picks={elementPicks} sessionId={viewKey} />
        {reviewNotes.length > 0 ? (
          <div
            className="ari-chat-column mb-2 flex shrink-0 flex-wrap items-center gap-1.5 px-3"
            aria-label="Review notes attached to next message"
          >
            <span className="text-[12.5px] text-fg-subtle">
              {reviewNotes.length} note{reviewNotes.length > 1 ? 's' : ''} with your next message:
            </span>
            {reviewNotes.map((note) => (
              <span
                key={note.id}
                className={cx(chip, 'max-w-64 pe-1')}
                title={note.context ?? note.text}
              >
                <span className="min-w-0 truncate">{reviewDraftChipLabel(note)}</span>
                <button
                  type="button"
                  aria-label={`Remove note ${note.text}`}
                  onClick={() =>
                    writeReviewDrafts(
                      sessionId,
                      reviewNotes.filter((item) => item.id !== note.id),
                    )
                  }
                  className="inline-flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-subtle transition-colors hover:bg-fg/9 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
          </div>
        ) : null}
        <ComposerDock
          centered={centered}
          canvasRef={canvasRef}
          reducedMotion={engineSettings?.appearance.reducedMotion ?? false}
          onStart={startFromStarter}
          blank={isLooseGroup(projectId)}
          aria={helm}
          ariaState={ariaStatus?.state}
          desk={helm ? ariaDesk?.list : undefined}
          heading={
            helm ? ariaDesk?.heading : chief ? `What should ${chief.name} take care of?` : undefined
          }
          mark={chiefMark}
        >
          <SessionStatusContext.Provider value={status}>{composer}</SessionStatusContext.Provider>
        </ComposerDock>
      </div>
      {pendingPlan !== null ? (
        <PlanReviewRail
          prompt={pendingPlan.prompt}
          planContent={pendingPlan.planContent}
          onRespond={respondQuestion}
        />
      ) : null}
    </div>
  )
  // Hidden views keep their DOM and state; React defers their renders and
  // pauses the effects inside, so a background stream costs no layout.
  return <Activity mode={hidden ? 'hidden' : 'visible'}>{view}</Activity>
}

interface EffortOption {
  id: string
  label: string
  description?: string
  current?: boolean
}

interface CatalogModelEfforts {
  id: string
  aliases?: string[]
  efforts?: EffortOption[]
  effortsSource?: 'agent' | 'fallback'
}

/**
 * Thought/reasoning chip backed by the harness's own ACP selector
 * (`thought_level`, `effort`, `reasoning_effort`, or a thinking-shaped mode
 * list). Hidden when the agent advertises nothing — we never invent
 * low/medium/high.
 *
 * Effort can be per-model (OpenCode only advertises it for
 * reasoning-capable models), so with a model selected the chip re-queries
 * that model's own levels and prefers them over the default-model catalog.
 */
export function useEffortControl({
  driverKind,
  modelId,
  effort,
  onChange,
  disabledReason = null,
}: {
  driverKind: DriverKind
  modelId?: string | null
  effort: string | null
  onChange: (effort: string | null) => void
  disabledReason?: string | null
}): EffortControl | null {
  const rpc = useSessionClient()
  const [loaded, setLoaded] = useState(false)
  const [options, setOptions] = useState<EffortOption[]>([])

  useEffect(() => {
    let cancelled = false
    // A model-specific probe is the authority on this model's vocabulary, so
    // `loaded` is withheld until it settles. Releasing it on the generic
    // catalog alone lets the reset effect below clear a saved effort that only
    // the model's own list advertises — the very case this control exists for.
    // Reset on every generation: leaving `loaded` true across a model switch
    // lets the catalog's first paint clear a saved effort the new model still
    // advertises.
    setLoaded(false)
    const probesModel = modelId !== undefined && modelId !== null && modelId.length > 0
    let agentEfforts = false
    let provisional = false
    const apply = (
      rows: { kind: string; models?: CatalogModelEfforts[]; efforts?: EffortOption[] }[],
    ): void => {
      if (cancelled) return
      const row = rows.find((r) => r.kind === driverKind)
      const model = probesModel
        ? row?.models?.find(
            (entry) => entry.id === modelId || entry.aliases?.includes(modelId ?? ''),
          )
        : undefined
      const modelEfforts = model?.efforts ?? []
      agentEfforts = modelEfforts.length > 0 && model?.effortsSource === 'agent'
      // The kind-level list was read against another model; only the agent's
      // answer for this one may judge a saved level.
      provisional = probesModel && !agentEfforts
      setOptions(modelEfforts.length > 0 ? modelEfforts : (row?.efforts ?? []))
      if (!probesModel || agentEfforts) setLoaded(true)
    }
    const load = (): void => {
      setLoaded(false)
      agentEfforts = false
      provisional = false
      const base = rpc
        .invoke('providers.models')
        .then(apply)
        .catch(() => {
          if (!cancelled && rpc.availability !== 'offline') {
            setOptions([])
            if (!probesModel) setLoaded(true)
          }
        })
      // A selected model may advertise thought levels the default-model
      // catalog probe never saw; a non-empty answer wins, an empty one
      // keeps whatever the catalog reported.
      if (probesModel) {
        void base.finally(() => {
          if (cancelled || agentEfforts) return
          void rpc
            .invoke('providers.efforts', { kind: driverKind, modelId })
            .then((result) => {
              if (cancelled) return
              if (result.efforts.length > 0) {
                setOptions(result.efforts)
                setLoaded(true)
              }
            })
            .catch(() => undefined)
            .finally(() => {
              if (!cancelled && !provisional) setLoaded(true)
            })
        })
      }
    }
    load()
    const unsubscribe = rpc.subscribe('providers.updates', {}, (payload) => {
      const frame = payload as { type?: string }
      if (frame.type === 'catalog' || frame.type === 'detections') load()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [driverKind, modelId, rpc, rpc.availability])

  useEffect(() => {
    // No list is not a verdict: an agent that has not answered yet (or a
    // probe that failed) would otherwise wipe the level the user saved.
    if (rpc.scope.kind === 'remote' || !loaded || effort === null || options.length === 0) return
    if (!options.some((o) => o.id === effort)) onChange(null)
  }, [loaded, options, effort, onChange])

  const remote = rpc.scope.kind === 'remote'
  const known = effort !== null && options.some((option) => option.id === effort)
  if (options.length === 0 && !remote) return null
  // A host that has not confirmed the saved level keeps showing it, untouched.
  const unconfirmed = remote && !known && (effort !== null || options.length === 0)
  const value = known ? effort : (options.find((o) => o.current)?.id ?? options[0]?.id ?? null)
  return {
    options,
    value: unconfirmed ? null : value,
    label: effort === null ? 'Host default' : sentenceCase(effort),
    onChange,
    disabled: disabledReason !== null || unconfirmed,
    title:
      disabledReason ?? (unconfirmed ? 'The host has not confirmed this effort level.' : undefined),
  }
}

/** The session's agent, model and effort, chosen in one panel. */
export function SessionModelPicker({
  effort,
  onEffortChange,
  disabledReason,
  ...model
}: Omit<ComponentProps<typeof ModelSelector>, 'effort'> & {
  effort: string | null
  onEffortChange: (effort: string | null) => void
  disabledReason: string | null
}) {
  const control = useEffortControl({
    driverKind: model.driverKind,
    modelId: model.modelId,
    effort,
    onChange: onEffortChange,
    disabledReason,
  })
  // Effort belongs to a model, so it waits until one is picked.
  return <ModelSelector {...model} effort={model.unchosen === undefined ? control : null} />
}

/** Permission-mode chip in the composer foot. */
export function PermissionModeChip({
  driverKind,
  mode,
  onChange,
  disabledReason = null,
}: {
  driverKind: DriverKind
  mode: PermissionMode
  onChange: (mode: PermissionMode) => void
  disabledReason?: string | null
}) {
  const rpc = useSessionClient()
  const [open, setOpen] = useState(false)
  const [discovered, setDiscovered] = useState<DiscoveredModeOption[]>([])
  const menuRef = useRef<HTMLDivElement>(null)
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)

  useEffect(() => {
    let cancelled = false
    const apply = (rows: { kind: string; modes?: DiscoveredModeOption[] }[]): void => {
      if (cancelled) return
      setDiscovered(rows.find((r) => r.kind === driverKind)?.modes ?? [])
    }
    const load = (): void => {
      void rpc
        .invoke('providers.models')
        .then(apply)
        .catch(() => {
          // What a machine offered before it went away is still what it offers.
          if (!cancelled && rpc.availability !== 'offline') setDiscovered([])
        })
    }
    load()
    const unsubscribe = rpc.subscribe('providers.updates', {}, (payload) => {
      const frame = payload as { type?: string }
      if (frame.type === 'catalog' || frame.type === 'detections') load()
    })
    return () => {
      cancelled = true
      unsubscribe()
    }
  }, [driverKind, rpc, rpc.availability])

  const entries = modeEntries(discovered)
  const reason =
    disabledReason ??
    (rpc.scope.kind === 'remote' && discovered.length === 0
      ? 'The host has not reported permission choices.'
      : null)
  const current = selectedModeEntry(entries, mode)

  useEffect(() => {
    if (!open) return
    const selected =
      menuRef.current?.querySelector<HTMLButtonElement>('[aria-selected="true"]') ??
      menuRef.current?.querySelector<HTMLButtonElement>('button')
    selected?.focus()
  }, [open])

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    const buttons = Array.from(menuRef.current?.querySelectorAll('button') ?? [])
    const i = buttons.findIndex((b) => b === document.activeElement)
    if (e.key === 'Escape') {
      e.preventDefault()
      setOpen(false)
      return
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault()
      if (buttons.length === 0) return
      const delta = e.key === 'ArrowDown' ? 1 : -1
      const next = buttons[(Math.max(i, 0) + delta + buttons.length) % buttons.length]
      next?.focus()
    }
  }

  return (
    <div ref={setAnchor} className="relative">
      <button
        type="button"
        disabled={reason !== null}
        onClick={() => setOpen((o) => !o)}
        title={reason ?? `Permission mode: ${current.hint}`}
        aria-label={`Permission mode: ${current.label}`}
        aria-haspopup="listbox"
        aria-expanded={open}
        className={PICKER}
      >
        <span aria-hidden className="ari-picker-glyph">
          <ModeMark mode={current.value} />
        </span>
        <span className="ari-picker-label">{current.label}</span>
        <ChevronDown
          size={12}
          aria-hidden
          className={`-ms-0.5 shrink-0 text-fg-subtle transition-transform duration-[var(--ari-dur-fast)] ease-[var(--ari-ease-out-expo)] motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
        />
      </button>
      <Popover open={open} onOpenChange={setOpen} anchor={anchor}>
        <Popover.Content side="top" align="start" className="w-72">
          <div ref={menuRef} role="listbox" aria-label="Permission mode" onKeyDown={onMenuKeyDown}>
            {entries.map((m) => (
              <PickerOption
                key={m.nativeId ?? m.value}
                label={m.label}
                hint={m.hint}
                mark={<ModeMark mode={m.value} />}
                selected={m === current}
                onSelect={() => {
                  onChange(m.value)
                  setOpen(false)
                }}
              />
            ))}
          </div>
        </Popover.Content>
      </Popover>
    </div>
  )
}
