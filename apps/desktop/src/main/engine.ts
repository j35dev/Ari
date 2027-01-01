import { existsSync } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import {
  MAX_ATTACHMENT_BYTES,
  type AttachmentRef,
  type MessageDelivery,
  type QueuedMessage,
} from '@ari/contracts/attachments'
import { ControlFailure } from '@ari/contracts/agent-control'
import type { Command, CommandReceipt } from '@ari/contracts/commands'
import type { DriverKind } from '@ari/contracts/common'
import { journalEventSchema, type JournalEvent } from '@ari/contracts/events'
import type { Session } from '@ari/contracts/session'
import type { MessageOrigin, MessagePart } from '@ari/contracts/message'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { runningBackgroundTasks, type BackgroundTask } from '@ari/contracts/background-task'
import type { ApprovalOption } from '@ari/contracts/common'
import {
  decideCommand,
  dequeued,
  pendingOf,
  previewDispatch,
  restartedConversation,
} from '@ari/engine/dispatcher'
import { findPending } from '@ari/contracts/pending-messages'
import type { DispatchIds } from '@ari/engine/dispatcher'
import type { SessionReadModel, UnstampedEvent } from '@ari/engine/projection'
import type { SessionStore } from '@ari/engine/session-store'
import { chiefToolGuard } from '@ari/engine/chief-guard'
import { onMachine, type MachineSession } from '@ari/engine/control-machines'
import { resolveSessionWorkspace } from '@ari/engine/workspace'
import {
  botSessionInstructions,
  chiefReminder,
  controlPreamble,
  IMAGE_DISPLAY_GUIDANCE,
  SHARED_FILES_GUIDANCE,
  type BotPersona,
  type ChiefPersona,
} from '@ari/engine/control-preamble'
import { isBotSession } from '@ari/contracts/bots'
import { customizationPrompt } from '@ari/contracts/customize'
import { helmReportRecipient } from '@ari/engine/helm'
import { forEachOutline } from '@ari/engine/session-outline'
import { isCoordinatorSession, isHelmSession } from '@ari/contracts/helm'
import {
  coordinationContext,
  freshTurnContext,
  providerTurnContext,
  type ProviderTurnContext,
} from '@ari/engine/provider-context'
import {
  deterministicTitleStrategy,
  firstReply,
  isAutoTitle,
  isThinPrompt,
} from '@ari/engine/title'
import type { TitleStrategy } from '@ari/engine/title'
import { newTypedId } from '@ari/shared/ids'
import { createLogger } from '@ari/shared/logger'
import { offeredSpeed } from '@ari/providers/catalogs'
import type { DriverRegistry } from '@ari/providers/registry'
import {
  getProviderCapabilities,
  type AdapterApprovalDecision,
  type SessionAttachment,
  type ProviderAdapter,
  type SessionMcpServer,
  type SteerOutcome,
} from '@ari/providers/driver'
import { ConversationMissingError } from '@ari/providers/missing-conversation'
import type { CoordinationMessage } from '@ari/contracts/coordination'
import {
  CONVERSATION_MISSING_FAILURE,
  CONVERSATION_MISSING_NOTICE,
  restartFailure,
} from '@ari/contracts/missing-conversation'
import type { SessionCommands, SessionEventFrame } from '@ari/contracts/rpc'
import { ARI_SLASH_COMMANDS } from '@ari/contracts/slash-commands'
import { loadChatImages } from './chat-images'
import { SessionCommandCache, routeSlashCommand, sessionCommands } from './slash-commands'

const log = createLogger('desktop:engine')

/** Longest streamed text is held before it is journaled and published. */
const TEXT_FLUSH_MS = 50
/** Events that show the agent is at work on the turn, and so can be steered. */
const AGENT_OUTPUT = new Set<AgentEvent['type']>([
  'text-delta',
  'thinking-delta',
  'tool-started',
  'approval-requested',
  'input-requested',
])
/** Background output is not watched live; fewer, larger journal writes suit it. */
const BACKGROUND_FLUSH_MS = 150

function backgroundTaskUpdated(
  event: Extract<AgentEvent, { type: 'background-task' }>,
): UnstampedEvent {
  return {
    type: 'background.task.updated',
    taskId: event.id,
    ...(event.nativeTaskId !== undefined ? { nativeTaskId: event.nativeTaskId } : {}),
    kind: event.kind,
    label: event.label,
    status: event.status,
    ...(event.detail !== undefined ? { detail: event.detail } : {}),
    ...(event.providerThreadId !== undefined ? { providerThreadId: event.providerThreadId } : {}),
    ...(event.providerTurnId !== undefined ? { providerTurnId: event.providerTurnId } : {}),
    ...(event.providerItemId !== undefined ? { providerItemId: event.providerItemId } : {}),
    ...(event.subagentType !== undefined ? { subagentType: event.subagentType } : {}),
    ...(event.prompt !== undefined ? { prompt: event.prompt } : {}),
    ...(event.model !== undefined ? { model: event.model } : {}),
    ...(event.result !== undefined ? { result: event.result } : {}),
  }
}

/** A sub-agent's activity as one part of its own transcript. */
function subagentPartsAppended(
  event: Extract<AgentEvent, { type: 'subagent-activity' }>,
): UnstampedEvent {
  const activity = event.event
  const part: MessagePart =
    activity.type === 'text-delta'
      ? {
          type: 'text',
          text: activity.text,
          ...(activity.streamId !== undefined ? { streamId: activity.streamId } : {}),
          ...(activity.replace !== undefined ? { replace: activity.replace } : {}),
        }
      : activity.type === 'thinking-delta'
        ? {
            type: 'thinking',
            text: activity.text,
            ...(activity.streamId !== undefined ? { streamId: activity.streamId } : {}),
            ...(activity.replace !== undefined ? { replace: activity.replace } : {}),
          }
        : activity.type === 'tool-started'
          ? {
              type: 'tool-call',
              callId: activity.callId,
              name: activity.name,
              argsJson: activity.argsJson,
            }
          : {
              type: 'tool-result',
              callId: activity.callId,
              resultJson: activity.resultJson,
              isError: activity.type === 'tool-completed' && activity.isError,
              ...(activity.type === 'tool-progress' ? { isPartial: true } : {}),
            }
  return { type: 'background.task.parts.appended', taskId: event.taskId, parts: [part] }
}

/** A message handed to a running turn, kept in case its provider conversation is gone. */
interface SteeredInput {
  text: string
  attachments: SessionAttachment[]
}

/** Whether an event shows the provider acted on the message, however little. */
function isProviderWork(event: AgentEvent): boolean {
  switch (event.type) {
    case 'text-delta':
    case 'thinking-delta':
      return event.text.length > 0
    case 'usage':
      return event.inputTokens > 0 || event.outputTokens > 0
    case 'session-ref':
    case 'commands':
    case 'status':
    case 'context-usage':
    case 'notice':
    case 'error':
    case 'message-read':
    case 'message-dropped':
    case 'done':
      return false
    default:
      return true
  }
}

function attributedInput(text: string, origin?: MessageOrigin): string {
  return origin?.kind === 'session'
    ? `[Ari message from session ${origin.sessionId}]\n\n${text}`
    : text
}

/**
 * Lower wins: a person's message outranks the legacy `room` and `routine`
 * priorities that journals from the removed Hive bots may still carry.
 */
function wakeRank(priority: QueuedMessage['priority']): number {
  switch (priority) {
    case 'routine':
      return 2
    case 'room':
      return 1
    default:
      return 0
  }
}

/** The oldest message of the most urgent kind. */
function nextQueued(messages: readonly QueuedMessage[]): QueuedMessage | undefined {
  let next: QueuedMessage | undefined
  for (const queued of messages)
    // Strictly lower only, so equal priorities keep enqueue (FIFO) order.
    if (!next || wakeRank(queued.priority) < wakeRank(next.priority)) next = queued
  return next
}

export interface CheckpointCapturer {
  captureTurnEnd?(
    cwd: string,
    sessionId: string,
    turnId: string,
  ): Promise<{ ok: true; value: string | null } | { ok: false; error: { message: string } }>
  pinSessionBaseline?(
    cwd: string,
    sessionId: string,
    checkpoint: string,
  ): Promise<{ ok: true; value: string } | { ok: false; error: { message: string } }>
  captureCheckpoint(
    cwd: string,
    sessionId: string,
    turnId: string,
  ): Promise<{ ok: true; value: string | null } | { ok: false; error: { message: string } }>
  /**
   * Best-effort GC of hidden checkpoint refs: keeps the last `maxPerSession`
   * of `turnIds` (capture order, oldest first) and deletes the session's
   * other refs. Returns the deleted refs. Optional so test doubles can omit it.
   */
  pruneCheckpoints?(
    cwd: string,
    sessionId: string,
    turnIds: readonly string[],
    maxPerSession: number,
  ): Promise<{ ok: true; value: string[] } | { ok: false; error: { message: string } }>
}

/** What goes to an agent on another machine; its id there is the one it has here. */
export interface MachineMessage {
  id: string
  /** A task for a turn, or a note that joins the running one. */
  kind: 'prompt' | 'note'
  from: 'parent' | 'person'
  text: string
}

/** Sessions whose agent runs on a paired machine: what the engine asks of that machine. */
export interface MachineSessions {
  /** Whether the user lets agents work on any of them. */
  allowed(): boolean
  /** Connects, and waits for a machine that sleeps; throws what to tell whoever asked. */
  reach(machineId: string): Promise<void>
  /** False when the machine did not confirm it. Sending it again with the same id is safe. */
  send(session: MachineSession, message: MachineMessage): Promise<boolean>
  /** Carries out a command there. What changes comes back with the chat. */
  forward(session: MachineSession, command: Command): Promise<void>
}

/** Upper bound on stored checkpoints per session before oldest are pruned. */
export interface EngineDeps {
  /** Dynamic application experiment setting; ordinary sessions never consult it. */
  ariaEnabled?: () => boolean
  store: SessionStore
  registry: DriverRegistry
  /** Delivers a journal event to live subscribers of that session. */
  publish: (sessionId: string, event: JournalEvent) => void
  /** The agent started or finished work of its own, outside any turn. */
  publishBetweenTurns?: (sessionId: string, working: boolean) => void
  /** @deprecated Automatic Git checkpoints have been removed. */
  git?: CheckpointCapturer
  /** @deprecated Automatic Git checkpoints have been removed. */
  checkpointTimeoutMs?: number
  /**
   * Maps a session's projectId to a workspace folder. Absent for tests: the
   * legacy fallback treats 'adhoc' as process.cwd() and any other id as a
   * literal path.
   */
  resolveWorkspace?: (projectId: string) => Promise<string | null>
  runtimeEnvironment?: (session: Session) => Promise<Record<string, string | undefined>>
  respondControlApproval?: (id: string, decision: AdapterApprovalDecision) => boolean
  canRespondControlApproval?: (id: string) => boolean
  authorizeTurn?: (session: Session) => Promise<string | null>
  /** Detaches a parked provider connection before awaiting its shutdown. */
  releaseProviderConnection?: (sessionId: string) => Promise<void>
  /** SDK background work can request permission after its initiating turn settled. */
  backgroundAdapter?: (
    sessionId: string,
  ) => Pick<ProviderAdapter, 'respondApproval' | 'respondInput'> | null
  /**
   * Live state put ahead of a turn's prompt for the provider only, never in
   * the transcript. Aria reads the state of every project this way.
   */
  turnContext?: (session: Session) => Promise<string | null>
  /**
   * Who a bot is: its name, role, instructions and memory. Asked for when a
   * session in a bot's home starts a fresh provider context, and put ahead of
   * Ari's own preamble. Null for any other session.
   */
  botPersona?: (session: Session) => Promise<BotPersona | null>
  /**
   * The Chief whose chat this is. Asked for top-level lead sessions at every
   * turn; a failure stops the turn, since it would run without the Chief's limits.
   */
  chief?: (session: Session) => Promise<ChiefPersona | null>
  /** False when the user turned Chiefs off, so Aria is not told about them. */
  chiefsEnabled?: () => boolean
  /**
   * MCP servers this session gets besides Ari's own: a bot's connections, with
   * their secrets already in place. Empty for any other session. The result
   * goes to the driver only; it is never journaled or logged.
   */
  sessionMcpServers?: (session: Session) => Promise<SessionMcpServer[]>
  /** Whether finished children are reported to their parent; told to the agent. */
  deliversResults?: () => boolean
  /**
   * Names the option to answer a provider's permission request with when it
   * needs no human — Ari's own control commands — or null to ask as usual.
   */
  autoApprove?: (request: {
    toolName: string
    summaryJson: string
    options: readonly ApprovalOption[]
  }) => string | null
  /** Why a kind has no driver, worded for the user; null when the cause is unknown. */
  driverUnavailable?: (kind: DriverKind) => Promise<string | null>
  /** Cheap turn gate for registered drivers; must not probe CLI installations. */
  driverBlocked?: (kind: DriverKind) => string | null
  machines?: MachineSessions
  /**
   * Resolves a staged attachment id to its disk path for adapters. Absent
   * for tests: attachments resolve as unavailable and are named in text.
   */
  resolveAttachmentPath?: (id: string) => Promise<string | null>
  /** Persists assistant image bytes and returns the lightweight journal ref. */
  stageOutputImage?: (image: {
    name: string
    mimeType: string
    dataBase64: string
  }) => Promise<AttachmentRef>
  /**
   * Upgrades the auto-slice title after the first settled turn (M18.2).
   * Receives the first prompt plus the reply of the session's first answered
   * turn; defaults to the deterministic response-first strategy. An LLM-backed
   * one can be injected without touching the turn flow. Failures never surface.
   */
  titleStrategy?: TitleStrategy
}

interface ActiveTurn {
  capabilities: { approval: boolean; question: boolean; steer: boolean }
  sessionId: string
  turnId: string
  interrupt: (stop?: { keepWorkers?: boolean }) => void
  dispose: () => Promise<void>
  /** Forwards approval decisions into the live adapter (M16.8). */
  respondApproval: (approvalId: string, decision: AdapterApprovalDecision) => void
  /** Forwards an answered agent question into the live adapter. */
  respondInput: (inputId: string, value: string) => void
  /** Forwards a mid-turn message; see {@link ProviderAdapter.steer} for what each answer means. */
  steer: (
    text: string,
    attachments?: SessionAttachment[],
    messageId?: string,
  ) => Promise<SteerOutcome>
  /** Takes back a message the agent has not read; false when it can no longer be taken back. */
  withdraw: (messageId: string) => Promise<boolean>
  /** The agent has produced output, so a refusal no longer means "not ready yet". */
  began: boolean
  /** The adapter's stream is over: it can report nothing more. */
  ended: boolean
  /** The user stopped this turn; the next one may already be running. */
  stopped: boolean
  /** The message this turn refused. Later ones wait behind it, so none overtakes another. */
  refused: string | null
  showImages: (images: AttachmentRef[], signal?: AbortSignal) => Promise<void>
  /**
   * Starts a fresh assistant message for whatever the adapter emits next. A
   * user message journaled mid-turn calls this so later output folds below it
   * instead of into the message above. Resolves once the text written before
   * the split has been journaled.
   */
  splitMessage: () => Promise<void>
}

/** What {@link untilAborted} yields when Stop arrived before the adapter existed. */
const STARTUP_STOPPED: unique symbol = Symbol('startup stopped')

/** Thrown inside a turn's startup once Stop gave up on it. */
class StartupStopped extends Error {}

/** The value, or {@link STARTUP_STOPPED} as soon as the signal aborts. */
function untilAborted<T>(
  work: Promise<T>,
  signal: AbortSignal,
): Promise<T | typeof STARTUP_STOPPED> {
  if (signal.aborted) return Promise.resolve(STARTUP_STOPPED)
  let onAbort = (): void => undefined
  const aborted = new Promise<typeof STARTUP_STOPPED>((resolve) => {
    onAbort = () => resolve(STARTUP_STOPPED)
    signal.addEventListener('abort', onAbort, { once: true })
  })
  return Promise.race([work, aborted]).finally(() => signal.removeEventListener('abort', onAbort))
}

/**
 * The session engine: validates commands through the pure decider, persists
 * the decided events to journals, executes provider side effects, and
 * streams every appended event to subscribers.
 */
export class Engine {
  readonly #commands = new Map<string, Promise<unknown>>()
  /** Each session's last provider command list, for the "/" menu and routing. */
  readonly #slash = new SessionCommandCache()
  readonly #slashDiscovery = new Map<string, Promise<SessionCommands>>()
  #admission: Promise<unknown> = Promise.resolve()
  readonly #deps: EngineDeps
  readonly #activeTurns = new Map<string, ActiveTurn>()
  readonly #liveTurnListeners = new Set<(sessionId: string) => void>()
  readonly #turnTasks = new Map<string, Promise<void>>()
  readonly #providerReleases = new Map<string, Promise<void>>()
  readonly #executingTurnIds = new Map<string, string>()
  readonly #capacityBlockedQueues = new Map<string, Set<string>>()
  /** Turns still waiting on `driver.create`; Stop aborts them. */
  readonly #startups = new Map<string, { turnId: string; controller: AbortController }>()
  /** Adapters a stopped startup still has to dispose once creation returns. */
  readonly #abandonedStartups = new Map<string, Set<Promise<void>>>()
  #closing = false
  #shutdown: Promise<void> | null = null

  /** Stop admission, interrupt active/startup turns, and await provider disposal. */
  shutdown(closeRetained: () => Promise<void> = () => Promise.resolve()): Promise<void> {
    if (this.#shutdown) return this.#shutdown
    this.#closing = true
    const sessionIds = [...this.#turnTasks.keys()]
    this.#shutdown = Promise.resolve().then(async () => {
      // Stop live transports immediately, even when a command is awaiting
      // provider I/O. Protocol cancellation alone need not end that provider.
      const active = [...this.#activeTurns.values()]
      for (const turn of active) {
        try {
          turn.interrupt()
        } catch (error) {
          log.warn('provider cancellation failed during shutdown', { error })
        }
      }
      const disposed = Promise.allSettled(active.map((turn) => turn.dispose())).then(closeRetained)
      // Commands already awaiting I/O may still own a turn's startup gate.
      await Promise.allSettled(this.#commands.values())
      await Promise.allSettled(
        [...new Set([...sessionIds, ...this.#turnTasks.keys()])].map((sessionId) =>
          this.#cutOff(sessionId),
        ),
      )
      await disposed
      await closeRetained()
      await Promise.allSettled(this.#turnTasks.values())
      await Promise.allSettled([...this.#abandonedStartups.values()].flatMap((set) => [...set]))
      // Providers completing startup during shutdown may retain a transport
      // in dispose(). The owner closes those after the final turn exits too.
      await closeRetained()
    })
    return this.#shutdown
  }

  /** Waits for provider disposal, including interrupted startup, before reading worker files. */
  async quiesce(sessionId: string): Promise<void> {
    await this.#turnTasks.get(sessionId)
    await Promise.allSettled([
      ...(this.#abandonedStartups.get(sessionId) ?? new Set<Promise<void>>()),
    ])
  }

  /** Includes providers still disposing after a durable settle. */
  hasLiveTurn(sessionId: string): boolean {
    if (this.#machineTurns.has(sessionId))
      return this.#machineTurns.get(sessionId) !== null || this.#inFlight.has(sessionId)
    return this.#turnTasks.has(sessionId) || this.#abandonedStartups.has(sessionId)
  }

  /** A created adapter can now receive live coordination accepted during startup. */
  subscribeLiveTurnReady(listener: (sessionId: string) => void): () => void {
    this.#liveTurnListeners.add(listener)
    return () => this.#liveTurnListeners.delete(listener)
  }

  /** Current execution only; excludes journal history and provider disposal. */
  liveTurnId(sessionId: string): string | null {
    return this.#executingTurnIds.get(sessionId) ?? this.#machineTurns.get(sessionId) ?? null
  }

  async showImages(
    sessionId: string,
    paths: string[],
    signal?: AbortSignal,
  ): Promise<{
    images: AttachmentRef[]
  }> {
    const turn = this.#activeTurns.get(sessionId)
    if (!turn || this.liveTurnId(sessionId) !== turn.turnId || this.#closing)
      throw new ControlFailure('unavailable', 'Show images while the assistant is replying.')
    const stage = this.#deps.stageOutputImage
    if (!stage) throw new ControlFailure('unavailable', 'Image storage is unavailable.')
    const { session } = await this.#deps.store.load(sessionId)
    if (!session || session.archived)
      throw new ControlFailure('scope_denied', 'Restore this chat before showing images.')
    const files = await loadChatImages(paths, await this.workspace(session))
    signal?.throwIfAborted()
    const images = await Promise.all(files.map((file) => stage(file)))
    return this.#chain(session.rootSessionId ?? sessionId, async () => {
      await turn.showImages(images, signal)
      return { images }
    })
  }

  /** Live methods, never inferred from a replayed request or provider name. */
  liveCapabilities(sessionId: string) {
    // Its machine says when a request can no longer be answered.
    if (this.#machineTurns.has(sessionId)) return { approval: true, question: true, steer: true }
    const background = this.#deps.backgroundAdapter?.(sessionId)
    return (
      this.#activeTurns.get(sessionId)?.capabilities ?? {
        approval: background?.respondApproval !== undefined,
        question: background?.respondInput !== undefined,
        steer: false,
      }
    )
  }

  /** Inbox coordination can use only a live transport, never ACP's buffered follow-up. */
  async deliverCoordination(message: CoordinationMessage): Promise<boolean> {
    if (this.#machineTurns.has(message.recipientSessionId)) {
      const { session } = await this.#deps.store.load(message.recipientSessionId)
      if (!onMachine(session) || session.archived || this.#closing) return false
      const from =
        message.senderSessionId === session.parentSessionId
          ? ''
          : '[From another agent that works on the same task]\n'
      return (
        (await this.#deps.machines?.send(session, {
          id: message.messageId,
          kind: 'note',
          from: 'parent',
          text: `${from}${message.text}`,
        })) ?? false
      )
    }
    const turn = this.#activeTurns.get(message.recipientSessionId)
    if (!turn?.capabilities.steer || turn.turnId !== message.turnId) return false
    const answer = await turn.steer(
      attributedInput(`[Coordination ${message.messageId}]\n${message.text}`, {
        kind: 'session',
        sessionId: message.senderSessionId,
      }),
    )
    const delivered = answer !== false
    if (delivered) {
      // The inbox retains identity and delivery state. A transcript echo preserves origin without a queued assignment.
      const flushed = turn.splitMessage()
      await Promise.all([
        flushed,
        this.#append(message.recipientSessionId, {
          type: 'user.message.added',
          message: {
            id: message.messageId,
            sessionId: message.recipientSessionId,
            turnId: turn.turnId,
            role: 'user',
            parts: [{ type: 'text', text: message.text }],
            createdAt: message.createdAt,
            origin: { kind: 'session', sessionId: message.senderSessionId },
          },
        }),
      ])
    }
    return delivered
  }

  /** Sessions whose agent is at work on its own, outside any turn. */
  readonly #betweenTurns = new Set<string>()

  worksBetweenTurns(sessionId: string): boolean {
    return this.#betweenTurns.has(sessionId)
  }

  #setBetweenTurns(sessionId: string, working: boolean): void {
    if (this.#betweenTurns.has(sessionId) === working) return
    if (working) this.#betweenTurns.add(sessionId)
    else this.#betweenTurns.delete(sessionId)
    this.#deps.publishBetweenTurns?.(sessionId, working)
  }

  /** Between-turn output buffered per session, flushed as one journal event. */
  readonly #background = new Map<
    string,
    {
      messageId: string
      at: number
      parts: MessagePart[]
      timer: ReturnType<typeof setTimeout> | null
      flushing: Promise<void>
    }
  >()

  /**
   * Records what an agent produced between turns: a background shell or
   * sub-agent reporting back after the turn that started it ended. It joins
   * the transcript as an agent message outside any turn. Output during a turn
   * never comes here; the turn's own stream carries it.
   */
  recordBackground(sessionId: string, events: AgentEvent[]): void {
    // Pools route only output outside the adapter's turn stream. It can
    // arrive while disposal/checkpoint capture still fences that turn.
    const now = Date.now()
    let state = this.#background.get(sessionId)
    // A quiet minute starts a new message, so separate reports read separately.
    if (!state || (state.parts.length === 0 && now - state.at > 60_000)) {
      state = {
        messageId: newTypedId('msg'),
        at: now,
        parts: [],
        timer: null,
        flushing: Promise.resolve(),
      }
      this.#background.set(sessionId, state)
    }
    state.at = now
    for (const event of events) {
      if (event.type === 'commands') {
        this.#slash.record(sessionId, null, null, event.commands)
        continue
      }
      if (event.type === 'between-turns') {
        this.#setBetweenTurns(sessionId, event.working)
        continue
      }
      if (event.type === 'approval-requested') {
        const grant = this.#deps.autoApprove?.(event) ?? null
        const adapter = this.#deps.backgroundAdapter?.(sessionId)
        if (grant !== null && adapter?.respondApproval) {
          adapter.respondApproval(event.approvalId, { optionId: grant })
          continue
        }
      }
      const last = state.parts[state.parts.length - 1]
      if (event.type === 'background-task' || event.type === 'subagent-activity') {
        // Journaled at once, in order with the parts flushed before it. A
        // sub-agent's output goes to its own transcript, never this message.
        const current = state
        const recorded =
          event.type === 'background-task'
            ? backgroundTaskUpdated(event)
            : subagentPartsAppended(event)
        current.flushing = current.flushing
          .then(() => this.#append(sessionId, recorded).then(() => undefined))
          .catch((error: unknown) =>
            log.warn('background task could not be journaled', { sessionId, error: String(error) }),
          )
      } else if (event.type === 'text-delta' || event.type === 'thinking-delta') {
        const type = event.type === 'text-delta' ? 'text' : 'thinking'
        if (last && last.type === type && last.streamId === event.streamId && !event.replace)
          last.text += event.text
        else
          state.parts.push({
            type,
            text: event.text,
            ...(event.streamId !== undefined ? { streamId: event.streamId } : {}),
            ...(event.replace !== undefined ? { replace: event.replace } : {}),
          })
      } else if (event.type === 'tool-started') {
        state.parts.push({
          type: 'tool-call',
          callId: event.callId,
          name: event.name,
          argsJson: event.argsJson,
        })
      } else if (event.type === 'tool-completed' || event.type === 'tool-progress') {
        state.parts.push({
          type: 'tool-result',
          callId: event.callId,
          resultJson: event.resultJson,
          isError: event.type === 'tool-completed' && event.isError,
          ...(event.type === 'tool-progress' ? { isPartial: true } : {}),
        })
      } else if (event.type === 'notice' || event.type === 'error') {
        state.parts.push({
          type: 'text',
          text: `\n\n${event.type === 'error' ? '⚠' : 'ℹ'} ${event.message}`,
        })
      } else {
        let data: UnstampedEvent | null = null
        if (event.type === 'usage')
          data = {
            type: 'usage.recorded',
            inputTokens: event.inputTokens,
            outputTokens: event.outputTokens,
            cachedInputTokens: event.cachedInputTokens,
            costUsd: event.costUsd,
          }
        else if (event.type === 'context-usage')
          data = {
            type: 'context.recorded',
            usedTokens: event.usedTokens,
            windowTokens: event.windowTokens,
          }
        else if (event.type === 'permission-mode')
          data = { type: 'session.updated', permissionMode: event.mode }
        else if (event.type === 'approval-requested')
          data = { ...event, type: 'approval.requested' }
        else if (event.type === 'input-requested') data = { ...event, type: 'input.requested' }
        if (data) {
          const current = state
          const recorded = data
          current.flushing = current.flushing
            .then(() => this.#append(sessionId, recorded).then(() => undefined))
            .catch((error: unknown) =>
              log.warn('background event could not be journaled', {
                sessionId,
                error: String(error),
              }),
            )
        }
      }
    }
    if (state.parts.length === 0) return
    const current = state
    current.timer ??= setTimeout(() => {
      current.timer = null
      const parts = current.parts.splice(0)
      if (parts.length === 0) return
      current.flushing = current.flushing
        .then(() =>
          this.#append(sessionId, {
            type: 'assistant.parts.appended',
            messageId: current.messageId,
            parts,
          }).then(() => undefined),
        )
        .catch((error: unknown) =>
          log.warn('background output could not be journaled', { sessionId, error: String(error) }),
        )
    }, BACKGROUND_FLUSH_MS)
  }

  /**
   * Ends the sub-agents and shells the journal still shows running once
   * nothing can be running them any more: the agent process that ran them is
   * gone and no turn is live. The host calls it when a parked connection ends
   * and when a session is opened without one (after a restart, say).
   */
  async releaseBackgroundTasks(sessionId: string, detail: string): Promise<void> {
    // The process of an agent on another machine is not this one's to miss.
    if (this.#turnTasks.has(sessionId) || this.#machineTurns.has(sessionId)) return
    await this.#endAllBackgroundWork(sessionId, 'stopped', detail)
  }

  /**
   * A startup Stop gave up on: the turn moves on now, and whatever the driver
   * eventually returns is stopped and disposed. `quiesce` still waits for it.
   */
  #abandonStartup(sessionId: string, creating: Promise<ProviderAdapter>, contextSeq: number): void {
    const pending = this.#abandonedStartups.get(sessionId) ?? new Set<Promise<void>>()
    this.#abandonedStartups.set(sessionId, pending)
    const late: Promise<void> = creating
      .then(
        async (adapter) => {
          try {
            adapter.interrupt()
          } catch (error) {
            log.warn('provider cancellation failed after a stopped startup', { error })
          }
          await adapter.dispose()
          await this.#releaseProviderConnection(sessionId, contextSeq)
        },
        (error: unknown) =>
          log.info('stopped provider startup failed', { sessionId, error: String(error) }),
      )
      .catch((error: unknown) =>
        log.warn('stopped provider startup could not be disposed', {
          sessionId,
          error: String(error),
        }),
      )
      .finally(() => {
        pending.delete(late)
        if (pending.size === 0 && this.#abandonedStartups.get(sessionId) === pending)
          this.#abandonedStartups.delete(sessionId)
      })
    pending.add(late)
  }

  /** A new turn waits for shutdown outside the root's command chain. */
  async #releaseProviderConnection(sessionId: string, staleContextSeq?: number): Promise<void> {
    if (
      staleContextSeq !== undefined &&
      ((await this.#deps.store.load(sessionId)).providerContextSeq ?? 0) === staleContextSeq
    )
      return
    const endTasks = staleContextSeq !== undefined || !this.#activeTurns.has(sessionId)
    const previous = this.#providerReleases.get(sessionId)
    const release = (async () => {
      if (previous) await previous.catch(() => undefined)
      try {
        await this.#deps.releaseProviderConnection?.(sessionId)
      } finally {
        if (endTasks || !this.#activeTurns.has(sessionId))
          await this.#endAllBackgroundWork(sessionId, 'stopped', 'Provider connection released')
      }
    })()
    this.#providerReleases.set(sessionId, release)
    try {
      await release
    } finally {
      if (this.#providerReleases.get(sessionId) === release)
        this.#providerReleases.delete(sessionId)
    }
  }

  /** The process that did the work is gone, and its own runs with it. */
  async #endAllBackgroundWork(
    sessionId: string,
    status: 'completed' | 'stopped',
    detail: string,
  ): Promise<void> {
    this.#setBetweenTurns(sessionId, false)
    await this.#endBackgroundTasks(sessionId, () => true, status, detail)
  }

  /** Journals an end for every running task `which` selects. */
  async #endBackgroundTasks(
    sessionId: string,
    which: (task: BackgroundTask) => boolean,
    status: 'completed' | 'stopped',
    detail: string,
  ): Promise<void> {
    const model = await this.#deps.store.load(sessionId)
    for (const task of runningBackgroundTasks(model.backgroundTasks ?? [])) {
      if (!which(task)) continue
      await this.#append(sessionId, {
        type: 'background.task.updated',
        taskId: task.id,
        kind: task.kind,
        label: task.label,
        status,
        detail,
      })
    }
  }
  /** Per session, the last pass of {@link #handOver}; the next one waits for it. */
  readonly #handovers = new Map<string, Promise<void>>()
  /**
   * Messages a provider may already have, by session. `taken` ones were
   * accepted and wait for the agent to read them. Until its fate is known such
   * a message must neither run as a turn nor be handed over again.
   */
  readonly #inFlight = new Map<string, Map<string, 'handing' | 'taken'>>()
  /** Sessions whose agent runs on another machine, with the turn it is in. */
  readonly #machineTurns = new Map<string, string | null>()
  /** Sessions whose first non-error settle already ran title generation. */
  readonly #titleSettled = new Set<string>()

  constructor(deps: EngineDeps) {
    this.#deps = deps
  }

  /** Stops only Aria on disable, preserving its journal, queue and delegated work. */
  async refreshAriaExperiment(): Promise<void> {
    const rows = await this.#deps.store.listSessions()
    for (const row of rows) {
      if (!isHelmSession(row)) continue
      if (this.#deps.ariaEnabled?.() !== false) {
        this.#scheduleQueueDrain(row.id, row.rootSessionId ?? null)
        continue
      }
      const model = await this.#deps.store.loadExisting(row.id)
      if (model?.activeTurnId) await this.dispatch({ type: 'turn.interrupt', sessionId: row.id })
      await this.quiesce(row.id)
      await this.#releaseProviderConnection(row.id)
    }
  }

  async dispatch(
    command: Command,
    origin?: MessageOrigin,
    admissionGuard?: (session: Session) => void,
    /** Names the chat message; one the session has already is accepted and not run again. */
    messageId?: string,
  ): Promise<CommandReceipt> {
    // Asked of the provider before the chain, which Stop and approvals share.
    if (command.type === 'message.dequeue' && !(await this.#withdraw(command)))
      return { accepted: false, reason: 'The agent already has this message.' }
    const target =
      'sessionId' in command ? (await this.#deps.store.load(command.sessionId)).session : null
    if (onMachine(target)) {
      const answer = await this.#atMachine(target, command, origin, admissionGuard)
      if (answer) return answer
    }
    const id = target?.rootSessionId ?? ('sessionId' in command ? command.sessionId : '-')
    return this.#chain(id, () =>
      [
        'turn.start',
        'message.enqueue',
        'message.steer',
        'approval.respond',
        'input.respond',
      ].includes(command.type)
        ? this.#admit(() => this.#dispatch(command, origin, admissionGuard, messageId))
        : this.#dispatch(command, origin, admissionGuard, messageId),
    )
  }

  /**
   * Ends a turn here that Ari's own end cut off. The journal tells it from a
   * turn that somebody stopped, after which nothing may start by itself.
   */
  async endCutOffTurn(sessionId: string): Promise<CommandReceipt> {
    const { session } = await this.#deps.store.load(sessionId)
    return this.#chain(session?.rootSessionId ?? sessionId, () => this.#cutOff(sessionId))
  }

  #cutOff(sessionId: string): Promise<CommandReceipt> {
    return this.#dispatch(
      { type: 'turn.interrupt', sessionId },
      undefined,
      undefined,
      undefined,
      true,
    )
  }

  /**
   * What a command for an agent on another machine needs from that machine.
   * Runs outside the command chain, since waking one takes a while. An answer
   * ends the command here; without one it goes on as for any session.
   */
  async #atMachine(
    session: MachineSession,
    command: Command,
    origin: MessageOrigin | undefined,
    admissionGuard: ((session: Session) => void) | undefined,
  ): Promise<CommandReceipt | null> {
    const { id: machineId, name } = session.machine
    const refused = (reason: string): CommandReceipt => ({ accepted: false, reason })
    const machines = this.#deps.machines
    if (!machines) return refused(`${name} is not available in this window.`)
    try {
      switch (command.type) {
        case 'turn.start':
        case 'message.enqueue':
        case 'message.steer':
          if ('attachments' in command && command.attachments?.length)
            return refused(`Images cannot be sent to an agent on ${name} yet.`)
          // Work a lead hands over waits here until the machine is there.
          if (command.type !== 'message.enqueue' || command.hold !== true)
            await machines.reach(machineId)
          return null
        case 'turn.interrupt':
        case 'approval.respond':
        case 'input.respond': {
          const decision = decideCommand(
            await this.#deps.store.load(session.id),
            command,
            { turnId: newTypedId('turn'), messageId: newTypedId('msg') },
            origin,
          )
          // A turn there may have begun without its start being copied yet. That machine knows.
          const unheard = command.type === 'turn.interrupt' && this.#inFlight.has(session.id)
          if (!decision.accepted && !unheard)
            return refused(decision.reason ?? 'That is not possible now.')
          admissionGuard?.(session)
          await machines.forward(session, command)
          return { accepted: true }
        }
        case 'session.update':
          if (command.driverKind !== undefined && command.driverKind !== session.driverKind)
            return refused(`The provider of an agent on ${name} cannot be changed.`)
          if (
            [command.modelId, command.permissionMode, command.effort, command.speed].some(
              (value) => value !== undefined,
            )
          )
            await machines.forward(session, command)
          return null
        case 'session.provider.switch':
        case 'session.provider.restart':
          return refused(`The provider of an agent on ${name} cannot be changed.`)
        default:
          return null
      }
    } catch (error) {
      if (error instanceof ControlFailure) return refused(error.message)
      throw error
    }
  }

  /** Check and persist admission atomically across roots; provider execution stays parallel. */
  #admit<T>(fn: () => Promise<T>): Promise<T> {
    const result = this.#admission.catch(() => undefined).then(fn)
    this.#admission = result
    return result
  }

  /** Serializes work per root session tree: commands and queue drains share one chain. */
  #chain<T>(id: string, fn: () => Promise<T>): Promise<T> {
    const result = (this.#commands.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn)
    this.#commands.set(id, result)
    void result
      .finally(() => {
        if (this.#commands.get(id) === result) this.#commands.delete(id)
      })
      .catch(() => undefined)
    return result
  }

  /** Creates a normal session through the same journal and publication path as turns. */
  async createSession(session: Session): Promise<void> {
    await this.#append(session.id, { type: 'session.created', session })
  }

  /** Durable lifecycle write for the scoped control service. */
  record(sessionId: string, event: UnstampedEvent): Promise<JournalEvent> {
    return this.#append(sessionId, event)
  }

  async #dispatch(
    command: Command,
    origin?: MessageOrigin,
    admissionGuard?: (session: Session) => void,
    messageId?: string,
    cutOff = false,
  ): Promise<CommandReceipt> {
    if (this.#closing && command.type !== 'turn.interrupt')
      return { accepted: false, reason: 'Ari is shutting down' }
    if (!('sessionId' in command)) {
      return { accepted: false, reason: 'session.create is handled by the store' }
    }
    const model = await this.#deps.store.load(command.sessionId)
    if (
      messageId !== undefined &&
      [...model.messages, ...model.queuedMessages, ...(model.unsentMessages ?? [])].some(
        (message) => message.id === messageId,
      )
    )
      return { accepted: true }
    if (
      isHelmSession(model.session) &&
      this.#deps.ariaEnabled?.() === false &&
      ['turn.start', 'message.enqueue', 'message.steer'].includes(command.type)
    )
      return { accepted: false, reason: 'Aria is off. Enable it in Settings → Aria.' }
    if (
      command.type === 'approval.respond' &&
      command.approvalId.startsWith('ari_delegate_') &&
      this.#deps.canRespondControlApproval &&
      !this.#deps.canRespondControlApproval(command.approvalId)
    )
      return {
        accepted: false,
        reason: 'This delegation approval callback is no longer available.',
      }
    if (command.type === 'input.respond' && !this.liveCapabilities(command.sessionId).question)
      return {
        accepted: false,
        reason: 'The provider question callback is unavailable. Resume in a new turn.',
      }
    if (
      command.type === 'approval.respond' &&
      !command.approvalId.startsWith('ari_delegate_') &&
      !this.liveCapabilities(command.sessionId).approval
    )
      return {
        accepted: false,
        reason: 'The provider approval callback is unavailable. Resume in a new turn.',
      }
    /** The message a person sends: a new one, or one that was still pending. */
    const sent =
      command.type === 'message.steer'
        ? findPending(pendingOf(model), command)
        : command.type === 'message.enqueue' || command.type === 'turn.start'
          ? command
          : undefined
    const ids: DispatchIds = {
      turnId: newTypedId('turn'),
      messageId: messageId ?? newTypedId('msg'),
      ...(sent && model.session && this.#canSteer(model, sent.text)
        ? { delivery: 'sending' as const }
        : {}),
      ...(cutOff ? { cutOff } : {}),
    }
    const decision = decideCommand(model, command, ids, origin)
    if (!decision.accepted) {
      return { accepted: false, reason: decision.reason }
    }
    if (model.session) admissionGuard?.(model.session)
    // A message decided with no active turn is promoted to a turn start (see
    // decideCommand), so the turn lifecycle keys off the decision and never
    // off the command type.
    const startRequest =
      decision.startsTurn === true && sent
        ? {
            text: sent.text,
            attachments: sent.attachments ?? [],
            origin: origin ?? ('origin' in sent ? sent.origin : undefined),
          }
        : null
    const turnSession = startRequest !== null ? previewDispatch(model, decision).session : null
    if (turnSession && this.#deps.authorizeTurn) {
      const reason = await this.#deps.authorizeTurn(turnSession)
      if (reason) return { accepted: false, reason }
    }
    if (this.#closing && command.type !== 'turn.interrupt')
      return { accepted: false, reason: 'Ari is shutting down' }
    if (model.session) admissionGuard?.(model.session)
    let releaseTurn: ((persisted: boolean) => void) | undefined
    if (startRequest !== null && turnSession !== null) {
      const previous = this.#turnTasks.get(command.sessionId) ?? Promise.resolve()
      const gate = new Promise<boolean>((resolve) => {
        releaseTurn = resolve
      })
      const task = previous
        .then(() => gate)
        .then((persisted) =>
          persisted
            ? this.#runTurn(
                turnSession,
                attributedInput(startRequest.text, startRequest.origin),
                startRequest.attachments,
                ids.turnId,
                model,
              )
            : undefined,
        )
        .catch((e) => {
          log.error('turn execution crashed', { error: String(e) })
        })
      this.#turnTasks.set(command.sessionId, task)
      void task.then(() => {
        if (this.#turnTasks.get(command.sessionId) === task) {
          this.#turnTasks.delete(command.sessionId)
          if (this.#executingTurnIds.get(command.sessionId) === ids.turnId)
            this.#executingTurnIds.delete(command.sessionId)
          this.#retryCapacityBlockedQueues()
        }
      })
    }

    try {
      for (const event of decision.events) {
        await this.#append(command.sessionId, event)
      }
    } catch (error) {
      releaseTurn?.(false)
      throw error
    }
    releaseTurn?.(true)

    if (decision.events.some((event) => event.type === 'session.provider.switched'))
      void this.#releaseProviderConnection(command.sessionId).catch((error: unknown) =>
        log.warn('provider connection release failed', {
          sessionId: command.sessionId,
          error: String(error),
        }),
      )

    if (command.type === 'turn.interrupt') {
      const startup = this.#startups.get(command.sessionId)
      if (startup && startup.turnId === model.activeTurnId) startup.controller.abort()
      this.#activeTurns
        .get(command.sessionId)
        ?.interrupt(command.keepWorkers === true ? { keepWorkers: true } : undefined)
      await this.#holdUnsent(command.sessionId)
      this.#onFirstSettle(command.sessionId, null)
    }

    if (command.type === 'approval.respond') {
      // The exact option is the answer; the coarse decision is what older
      // clients and replayed journals carry. Answering `deny` when neither is
      // present is fail-closed, and unreachable through the command schema.
      const answer: AdapterApprovalDecision =
        command.optionId !== undefined
          ? { optionId: command.optionId }
          : (command.decision ?? 'deny')
      if (this.#deps.respondControlApproval?.(command.approvalId, answer)) return { accepted: true }
      // Route the decision to the live adapter so in-band approval protocols
      // (claude stdin control, ACP request_permission) actually proceed —
      // previously the decision was only journaled and the provider hung.
      const responder =
        this.#activeTurns.get(command.sessionId) ??
        this.#deps.backgroundAdapter?.(command.sessionId)
      responder?.respondApproval?.(command.approvalId, answer)
    }

    if (command.type === 'input.respond') {
      const responder =
        this.#activeTurns.get(command.sessionId) ??
        this.#deps.backgroundAdapter?.(command.sessionId)
      responder?.respondInput?.(command.inputId, command.value)
    }

    if (command.type === 'message.dequeue') {
      for (const event of decision.events)
        if (event.type === 'message.dequeued' && event.id) this.#landed(command.sessionId, event.id)
    }

    if (
      (command.type === 'message.enqueue' || command.type === 'message.steer') &&
      decision.startsTurn !== true
    ) {
      // Handed to the running turn when the agent can take it. If the turn
      // settled between this dispatch's snapshot and now, the drain starts the
      // message as the next one.
      this.#deliver(command.sessionId)
      this.#scheduleQueueDrain(command.sessionId, model.session?.rootSessionId ?? null)
    }

    return {
      accepted: true,
      ...(command.type === 'session.provider.switch'
        ? {
            switchTiming: model.activeTurnId
              ? { effective: 'next_turn' as const, afterTurnId: model.activeTurnId }
              : { effective: 'ready' as const, afterTurnId: null },
          }
        : {}),
    }
  }

  /**
   * Whether a message can go into the running turn now. A turn still starting
   * counts: its adapter takes the message as soon as it is ready.
   */
  #canSteer(model: SessionReadModel, text: string): boolean {
    const { session } = model
    if (!session) return false
    const turn = this.#activeTurns.get(session.id)
    return (
      turn?.capabilities.steer !== false &&
      !model.queuedMessages.some((message) => message.delivery === 'waiting') &&
      this.#isPrompt(session, text)
    )
  }

  /** False for a slash command the provider or Ari runs itself: it needs a turn of its own. */
  #isPrompt(session: Session, text: string): boolean {
    return (
      routeSlashCommand(text, session.driverKind, this.#slash.get(session.id, session.driverKind))
        .kind === 'prompt'
    )
  }

  /**
   * Hands what a person sent to the running turn, one pass after another. It
   * runs outside the command chain: a slow provider answer must never hold up
   * Stop or an approval.
   */
  #deliver(sessionId: string): void {
    const pass = (this.#handovers.get(sessionId) ?? Promise.resolve())
      .then(() => this.#handOver(sessionId))
      .catch((error: unknown) =>
        log.error('message could not be handed over', { sessionId, error: String(error) }),
      )
    this.#handovers.set(sessionId, pass)
    void pass.then(() => {
      if (this.#handovers.get(sessionId) === pass) this.#handovers.delete(sessionId)
    })
  }

  /**
   * One message at a time, oldest first. The first one the turn cannot take
   * ends the pass; it and those behind it run as turns of their own.
   */
  async #handOver(sessionId: string): Promise<void> {
    for (;;) {
      const model = await this.#deps.store.load(sessionId)
      const turn = this.#activeTurns.get(sessionId)
      const { session } = model
      if (this.#closing || !session || !turn || model.activeTurnId !== turn.turnId) return
      const inFlight = this.#inFlight.get(sessionId)
      const next = model.queuedMessages.find(
        (message) => message.delivery !== undefined && !inFlight?.has(message.id ?? ''),
      )
      const id = next?.id
      if (!next || id === undefined || turn.refused === id) return
      const steerable = turn.capabilities.steer && this.#isPrompt(session, next.text)
      let outcome: SteerOutcome | 'unknown' = false
      if (steerable) {
        this.#inFlight.set(
          sessionId,
          (inFlight ?? new Map<string, 'handing' | 'taken'>()).set(id, 'handing'),
        )
        try {
          outcome = await turn.steer(
            customizationPrompt(attributedInput(next.text, next.origin)),
            await this.#resolveAttachments(next.attachments),
            id,
          )
        } catch {
          // It may have arrived, so it is never sent again without being asked to.
          outcome = 'unknown'
        }
      }
      if (outcome === 'pending') {
        const waiting = this.#inFlight.get(sessionId)
        // Its fate may already have come through the turn's own stream.
        if (!waiting?.has(id)) continue
        if (!turn.ended) {
          waiting.set(id, 'taken')
          continue
        }
        outcome = 'unknown'
      }
      if (outcome === true) await this.#recordRead(sessionId, turn.turnId, id)
      else if (outcome === 'unknown') await this.#moveQueued(sessionId, id, 'uncertain')
      else if (turn.stopped) await this.#moveQueued(sessionId, id, 'stopped')
      else {
        turn.refused = id
        // Before the first output a refusal only means the turn is not ready;
        // it is offered again then.
        if (next.delivery !== 'waiting' && (turn.began || !steerable))
          await this.#moveQueued(sessionId, id, 'waiting')
      }
      this.#landed(sessionId, id)
      if (outcome === false) {
        await this.#holdUnsent(sessionId)
        return
      }
    }
  }

  /**
   * The agent read the message: it joins the chat here, below the text written
   * before it. The chat message comes first and takes it out of the queue, so a
   * crash in between can neither lose it nor run it again.
   */
  async #recordRead(sessionId: string, turnId: string, id: string): Promise<void> {
    const pending = pendingOf(await this.#deps.store.load(sessionId))
    // Also one already given up on: the agent showing it settles the question.
    const message = [...pending.queued, ...pending.unsent].find((entry) => entry.id === id)
    if (!message) return
    // Split and append in the same tick: the store sequences appends in call
    // order, so nothing of the running turn can land between them.
    const turn = this.#activeTurns.get(sessionId)
    const flushed = turn?.turnId === turnId ? turn.splitMessage() : undefined
    await Promise.all([
      flushed,
      this.#append(sessionId, {
        type: 'user.message.added',
        message: {
          id,
          sessionId,
          turnId,
          role: 'user',
          ...(message.origin ? { origin: message.origin } : {}),
          ...(message.externalSource ? { externalSource: message.externalSource } : {}),
          // Images first, then the text, as a message that starts a turn has them.
          parts: [
            ...message.attachments.map((a) => ({
              type: 'image' as const,
              attachmentId: a.id,
              name: a.name,
              mimeType: a.mimeType,
              size: a.size,
            })),
            ...(message.text.length > 0 ? [{ type: 'text' as const, text: message.text }] : []),
          ],
          createdAt: Date.now(),
        },
      }),
      // For clients that fold the queue without knowing about ids.
      this.#append(sessionId, dequeued(message)),
    ])
  }

  async #moveQueued(sessionId: string, id: string, delivery: MessageDelivery): Promise<void> {
    const { queuedMessages } = await this.#deps.store.load(sessionId)
    const message = queuedMessages.find((queued) => queued.id === id)
    if (message) await this.#append(sessionId, dequeued(message, delivery))
  }

  /** A provider no longer holds the message; whatever is still queued may run. */
  #landed(sessionId: string, id: string): void {
    const inFlight = this.#inFlight.get(sessionId)
    if (!inFlight?.delete(id) || inFlight.size > 0) return
    this.#inFlight.delete(sessionId)
    void this.#deps.store
      .load(sessionId)
      .then(({ session }) => this.#scheduleQueueDrain(sessionId, session?.rootSessionId ?? null))
      .catch((error: unknown) => log.warn('queue check failed', { error: String(error) }))
  }

  /**
   * After a turn that was stopped or failed, what a person sent and the agent
   * never got waits for them to decide. Nothing starts running by surprise.
   */
  async #holdUnsent(sessionId: string): Promise<void> {
    const { activeTurnId, lastTurn, queuedMessages } = await this.#deps.store.load(sessionId)
    if (activeTurnId !== null || !lastTurn || lastTurn.stopReason === 'completed') return
    for (const message of queuedMessages)
      if (message.delivery !== undefined && !this.#inFlight.get(sessionId)?.has(message.id ?? ''))
        await this.#append(sessionId, dequeued(message, 'stopped'))
  }

  /** False when the message is with the agent and cannot be taken back. */
  async #withdraw(command: Extract<Command, { type: 'message.dequeue' }>): Promise<boolean> {
    const model = await this.#deps.store.load(command.sessionId)
    const id = findPending(pendingOf(model), command)?.id
    if (id === undefined || !this.#inFlight.get(command.sessionId)?.has(id)) return true
    const taken = await this.#activeTurns.get(command.sessionId)?.withdraw(id)
    return taken === true
  }

  async #append(sessionId: string, event: UnstampedEvent): Promise<JournalEvent> {
    const stamped = await this.#deps.store.append(sessionId, event)
    // Only starts owned by this engine establish execution. Clear at durable
    // settlement, before publishing; transport and disposal may outlive it.
    if (event.type === 'turn.started' && this.#turnTasks.has(sessionId))
      this.#executingTurnIds.set(sessionId, event.turnId)
    if (event.type === 'turn.settled' && this.#executingTurnIds.get(sessionId) === event.turnId)
      this.#executingTurnIds.delete(sessionId)
    if (event.type === 'session.created' && event.session.machine)
      this.#machineTurns.set(sessionId, null)
    else if (this.#machineTurns.has(sessionId)) this.#trackMachineTurn(sessionId, event)
    this.#deps.publish(sessionId, stamped)
    if (event.type === 'turn.settled') {
      const model = await this.#deps.store.load(sessionId)
      const parentId = model.session?.parentSessionId
      const settled = {
        type: 'child.session.settled' as const,
        childSessionId: sessionId,
        turnId: event.turnId,
        stopReason: event.stopReason,
        settledAt: stamped.at,
      }
      if (parentId) await this.#append(parentId, settled)
      // Aria hears about every turn it asked for, in any project.
      const asker = await helmReportRecipient(this.#deps.store, model, event.turnId)
      if (asker !== null && asker !== parentId && asker !== sessionId) {
        await this.#append(asker, settled)
      }
    }
    return stamped
  }

  /** What the copied chat of an agent on another machine says about its turns. */
  #trackMachineTurn(sessionId: string, event: UnstampedEvent): void {
    if (event.type === 'turn.started') this.#machineTurns.set(sessionId, event.turnId)
    else if (event.type === 'user.message.added') this.#landed(sessionId, event.message.id)
    else if (event.type === 'message.dequeued' && event.id) this.#landed(sessionId, event.id)
    else if (event.type === 'turn.settled') {
      this.#machineTurns.set(sessionId, null)
      this.drainMachine(sessionId)
      this.#retryCapacityBlockedQueues()
    }
  }

  /** Before anything asks for live turns: a turn on another machine outlives this process. */
  async restoreMachineTurns(): Promise<void> {
    for (const row of await this.#deps.store.listSessions())
      if (row.machine && !this.#machineTurns.has(row.id))
        this.#machineTurns.set(
          row.id,
          (await this.#deps.store.loadOutline(row.id))?.activeTurnId ?? null,
        )
  }

  /** Sends what waits for an agent on another machine, which is connected now. */
  drainMachine(sessionId: string): void {
    void this.#deps.store
      .loadOutline(sessionId)
      .then((outline) => this.#scheduleQueueDrain(sessionId, outline?.session?.rootSessionId ?? null))
      .catch((error: unknown) => log.warn('queue check failed', { error: String(error) }))
  }

  /**
   * The agent cannot be heard from again. Work it still had ends as a failed
   * turn, which is also how its parent hears of it.
   */
  async endMachineWork(sessionId: string, reason: string): Promise<void> {
    const model = await this.#deps.store.loadExisting(sessionId)
    const session = model?.session
    if (!model || !onMachine(session)) return
    await this.#chain(session.rootSessionId ?? sessionId, async () => {
      const { activeTurnId, queuedMessages } = await this.#deps.store.load(sessionId)
      this.#inFlight.delete(sessionId)
      const task = queuedMessages.find((message) => message.held === true)
      for (const message of queuedMessages)
        if (message !== task || activeTurnId !== null)
          await this.#append(sessionId, dequeued(message, message.held ? undefined : 'stopped'))
      let turnId = activeTurnId
      if (turnId === null && task) {
        turnId = newTypedId('turn')
        await this.#append(sessionId, { type: 'turn.started', turnId })
        await this.#append(sessionId, {
          type: 'user.message.added',
          message: {
            id: task.id ?? newTypedId('msg'),
            sessionId,
            turnId,
            role: 'user',
            ...(task.origin ? { origin: task.origin } : {}),
            parts: [{ type: 'text', text: task.text }],
            createdAt: Date.now(),
          },
        })
        if (!task.id) await this.#append(sessionId, dequeued(task))
      }
      await this.#endAllBackgroundWork(sessionId, 'stopped', reason)
      if (turnId !== null) await this.#settle(sessionId, turnId, 'error', reason)
    })
  }

  /** Resolves the workspace folder for a session; null when unresolvable. */
  async #workspaceFor(projectId: string): Promise<string | null> {
    if (!this.#deps.resolveWorkspace) {
      // Legacy/test fallback: the id doubles as a literal path, unchecked.
      return projectId === 'adhoc' ? process.cwd() : projectId
    }
    const resolved = await this.#deps.resolveWorkspace(projectId)
    if (resolved !== null && !existsSync(resolved)) return null
    return resolved
  }

  async #parentTitle(session: Session): Promise<string | null> {
    // A session a bot started in a project has no parent; its brief names the bot.
    if (!session.parentSessionId && session.createdBy?.kind === 'session') {
      const creator = (await this.#deps.store.loadExisting(session.createdBy.sessionId))?.session
      return isBotSession(creator) ? (creator?.title ?? null) : null
    }
    if (!session.parentSessionId) return null
    return (await this.#deps.store.load(session.parentSessionId)).session?.title ?? null
  }

  /**
   * The "/" menu for a session: Ari's commands and its provider's. Answers
   * from the cache when the provider already reported a list; otherwise asks
   * a driver that can list commands without a turn, once at a time per
   * session. `env` is the process environment such a listing runs with.
   */
  async slashCommands(
    sessionId: string,
    options: {
      refresh?: boolean
      env?: (kind: DriverKind) => Record<string, string | undefined>
    } = {},
  ): Promise<SessionCommands> {
    const { session } = await this.#deps.store.load(sessionId)
    if (!session)
      return { commands: [...ARI_SLASH_COMMANDS], driverKind: null, complete: true, note: null }
    const kind = session.driverKind
    const cached = options.refresh ? null : this.#slash.get(sessionId, kind)
    if (cached !== null) return sessionCommands(kind, cached, true)
    const pending = this.#slashDiscovery.get(sessionId)
    if (pending) return pending
    const discovery = (async (): Promise<SessionCommands> => {
      const driver = this.#deps.registry.get(kind)
      const workspace = await this.workspace(session)
      if (!driver?.listCommands || workspace === null)
        return sessionCommands(kind, this.#slash.forScope(kind, workspace), false)
      try {
        const listed = await driver.listCommands({
          sessionId,
          workspacePath: workspace,
          ...(options.env ? { runtimeEnv: options.env(kind) } : {}),
        })
        // A turn may have reported a fresher list while this one was read.
        const current = this.#slash.get(sessionId, kind)
        if (current !== null && !options.refresh) return sessionCommands(kind, current, true)
        this.#slash.record(sessionId, kind, workspace, listed)
        return sessionCommands(kind, listed, true)
      } catch (error) {
        log.warn('provider commands could not be listed', { kind, error: String(error) })
        return sessionCommands(kind, this.#slash.forScope(kind, workspace), true)
      }
    })().finally(() => this.#slashDiscovery.delete(sessionId))
    this.#slashDiscovery.set(sessionId, discovery)
    return discovery
  }

  /** Authoritative cwd for providers, checkpoints, control operations and the UI. */
  workspace(session: Session): Promise<string | null> {
    return resolveSessionWorkspace(
      session,
      (id) => this.#workspaceFor(id),
      async (id) => (await this.#deps.store.loadOutline(id))?.session ?? null,
    )
  }

  /**
   * Runs one turn. `before` is the session as the turn found it, frozen so a
   * provider switch affects the following turn even while this one starts.
   *
   * When the provider no longer has the conversation to resume, the same turn
   * runs once more in a fresh one with Ari's own history. Only an attempt in
   * which the provider did nothing ends that way, and the second one resumes
   * nothing, so a message can neither run twice nor loop.
   */
  async #runTurn(
    session: Session,
    prompt: string,
    attachments: AttachmentRef[],
    turnId: string,
    before: SessionReadModel,
  ): Promise<void> {
    const context = providerTurnContext(before, !this.#isPrompt(session, prompt))
    const steered: SteeredInput[] = []
    const outcome = await this.#attemptTurn(session, prompt, attachments, turnId, context, {
      steered,
    })
    if (outcome !== 'conversation-missing') return
    const current = await this.#deps.store.load(session.id)
    // Stopped meanwhile: that settled the turn, and the next one resumes nothing gone.
    if (current.activeTurnId !== turnId) return
    log.warn('provider conversation is missing; continuing from the saved history', {
      sessionId: session.id,
      driverKind: session.driverKind,
    })
    // A provider the user switched to meanwhile already starts from the history.
    const contextSeq =
      (current.providerContextSeq ?? 0) === context.contextSeq
        ? (
            await this.#append(
              session.id,
              // As it is now: a model picked while this turn failed stays picked.
              restartedConversation(current, 'conversation-missing'),
            )
          ).seq
        : context.contextSeq
    // Its own message, so neither the reply nor a quiet routine carries it.
    await this.#append(session.id, {
      type: 'assistant.parts.appended',
      messageId: newTypedId('msg'),
      parts: [{ type: 'text', text: `\n\nℹ ${CONVERSATION_MISSING_NOTICE}` }],
    })
    await this.#attemptTurn(
      session,
      [prompt, ...steered.map((message) => message.text)].filter(Boolean).join('\n\n'),
      attachments,
      turnId,
      freshTurnContext(before, contextSeq),
      { steered, retry: true },
    )
  }

  /**
   * One launch of the provider for a turn: spawns the adapter, maps normalized
   * agent events into journal parts (coalescing text), and settles the turn.
   * Resolves 'conversation-missing', with the turn still open, when the first
   * attempt found nothing to resume before the provider did any work.
   */
  async #attemptTurn(
    session: Session,
    prompt: string,
    attachments: AttachmentRef[],
    turnId: string,
    providerContext: ProviderTurnContext,
    /** `steered` collects what the first attempt reported as read, for the retry to carry. */
    attempt: { steered: SteeredInput[]; retry?: boolean },
  ): Promise<'conversation-missing' | undefined> {
    const recoverable = providerContext.resumeOf !== null && attempt.retry !== true
    if (this.#closing || (isHelmSession(session) && this.#deps.ariaEnabled?.() === false)) {
      await this.#settle(session.id, turnId, 'interrupted', null)
      return
    }
    const { resumeOf, handoff, contextSeq } = providerContext
    // A slash command the provider would treat as a terminal-only or Ari-owned
    // command is answered here: sent as text it would reach the model instead.
    const slash = routeSlashCommand(
      prompt,
      session.driverKind,
      this.#slash.get(session.id, session.driverKind),
    )
    if (slash.kind === 'blocked') {
      await this.#append(session.id, {
        type: 'assistant.parts.appended',
        messageId: newTypedId('msg'),
        parts: [{ type: 'text', text: `\n\nℹ ${slash.message}` }],
      })
      await this.#settle(session.id, turnId, 'completed', null)
      return
    }
    const releaseError = (error: unknown): void =>
      log.warn('provider connection release failed', {
        sessionId: session.id,
        error: String(error),
      })
    const waitForProviderRelease = async (): Promise<void> => {
      let freshRequired = providerContext.handoffPending
      let pending = this.#providerReleases.get(session.id)
      while (pending || freshRequired) {
        if (pending) await pending.catch(releaseError)
        else {
          // A finishing old turn may have parked another connection during shutdown.
          freshRequired = false
          await this.#releaseProviderConnection(session.id).catch(releaseError)
        }
        pending = this.#providerReleases.get(session.id)
      }
    }
    const needsRelease = this.#providerReleases.has(session.id) || providerContext.handoffPending
    if (needsRelease) await waitForProviderRelease()
    const driver = this.#deps.registry.get(session.driverKind)
    const reason =
      this.#deps.driverBlocked?.(session.driverKind) ??
      (driver
        ? null
        : await this.#deps.driverUnavailable?.(session.driverKind).catch((error: unknown) => {
            log.warn('could not explain a missing driver', { error: String(error) })
            return null
          }))
    if (!driver || reason) {
      await this.#settle(
        session.id,
        turnId,
        'error',
        reason ?? `no driver registered for ${session.driverKind}`,
      )
      return
    }

    const workspacePath = await this.workspace(session)
    if (workspacePath === null) {
      await this.#settle(
        session.id,
        turnId,
        'error',
        `workspace folder not found for project ${session.projectId} — add the folder in Projects and try again`,
      )
      return
    }
    let adapter
    /** Whether this turn's process was given the `ari` control CLI. */
    let hasControl: boolean
    /** Whether the prompt carried the handoff; a slash command goes out alone. */
    let handoffSent: boolean
    let inboxMessageIds: string[] = []
    // Stop during startup must not wait out a slow or wedged provider launch:
    // the turn is already settled, and the next message queues behind this task.
    const startup = { turnId, controller: new AbortController() }
    this.#startups.set(session.id, startup)
    try {
      if ((await this.#deps.store.load(session.id)).activeTurnId !== turnId) {
        return
      }
      const runtimeEnv = await this.#deps.runtimeEnvironment?.(session)
      if (this.#closing) {
        await this.#settle(session.id, turnId, 'interrupted', null)
        return
      }
      hasControl = runtimeEnv?.ARI_ENV === '1'
      // What Ari tells this session goes through the provider's system
      // channel when the driver has one. A note at the top of the user's
      // message is the fallback: providers treat instructions arriving there
      // as suspect, and Claude refuses them outright as an injection. That
      // fallback is only sent into a fresh provider context — a resumed
      // thread still holds the copy from its first turn.
      const viaSystem = driver.systemInstructions === true
      const fresh = viaSystem || resumeOf === null
      const chief =
        session.lead === true && !session.parentSessionId
          ? ((await this.#deps.chief?.(session)) ?? null)
          : null
      const controlNote =
        fresh && hasControl
          ? controlPreamble(
              session,
              await this.#parentTitle(session),
              viaSystem ? 'system' : 'prompt',
              this.#deps.deliversResults?.() ?? true,
              chief,
              this.#deps.chiefsEnabled?.() ?? true,
              this.#deps.machines?.allowed() ?? false,
            )
          : null
      // A bot's identity, instructions and memory lead; Ari's own note follows.
      const persona =
        fresh && isBotSession(session)
          ? await (this.#deps.botPersona?.(session) ?? Promise.resolve(null)).catch(
              (error: unknown) => {
                log.warn('bot persona could not be read', { error: String(error) })
                return null
              },
            )
          : null
      const preamble =
        persona !== null
          ? botSessionInstructions(persona, controlNote, viaSystem ? 'system' : 'prompt')
          : controlNote
      const context = hasControl
        ? await (this.#deps.turnContext?.(session) ?? Promise.resolve(null)).catch(
            (error: unknown) => {
              log.warn('turn context could not be built', { error: String(error) })
              return null
            },
          )
        : null
      const inbox = hasControl ? coordinationContext(await this.#deps.store.load(session.id)) : null
      inboxMessageIds = inbox?.messageIds ?? []
      // A provider only expands a slash command that opens the prompt, so a
      // command turn goes out exactly as typed, without history or context.
      const command = slash.kind === 'rpc' || slash.kind === 'verbatim' ? slash.invocation : null
      handoffSent = command === null
      // Older resumed threads without a system channel never received this capability.
      const imageHint =
        hasControl && !fresh ? `[Ari: ${IMAGE_DISPLAY_GUIDANCE} ${SHARED_FILES_GUIDANCE}]` : null
      const body =
        command !== null
          ? prompt.trim()
          : [
              handoff,
              imageHint,
              chief && !(fresh && hasControl) ? chiefReminder(chief) : null,
              context,
              inbox?.text ?? null,
              customizationPrompt(prompt),
            ]
              .filter((part) => part !== null)
              .join('\n\n')
      const resolvedAttachments = [
        ...(attachments.length > 0 ? await this.#resolveAttachments(attachments) : []),
        ...(attempt.retry ? attempt.steered.flatMap((message) => message.attachments) : []),
      ]
      // A turn still runs when the servers cannot be read; it only lacks them.
      const mcpServers = await (
        this.#deps.sessionMcpServers?.(session) ?? Promise.resolve([])
      ).catch(() => {
        log.warn('session MCP servers could not be read', { sessionId: session.id })
        return [] as SessionMcpServer[]
      })
      await waitForProviderRelease()
      if (startup.controller.signal.aborted) throw new StartupStopped()
      const creating = driver.create({
        ...(runtimeEnv ? { runtimeEnv } : {}),
        sessionId: session.id,
        workspacePath,
        prompt:
          preamble === null || viaSystem || command !== null ? body : `${preamble}\n\n${body}`,
        ...(handoff ? { handoff } : {}),
        ...(viaSystem && preamble !== null ? { instructions: preamble } : {}),
        modelId: session.modelId,
        permissionMode: session.permissionMode,
        effort: session.effort ?? null,
        speed: offeredSpeed(session.driverKind, session.modelId, session.speed),
        resumeOf,
        ...(resolvedAttachments.length > 0 ? { attachments: resolvedAttachments } : {}),
        ...(slash.kind === 'rpc' ? { command: slash.invocation } : {}),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(chief ? { toolGuard: chiefToolGuard } : {}),
      })
      const created = await untilAborted(creating, startup.controller.signal)
      if (created === STARTUP_STOPPED) {
        this.#abandonStartup(session.id, creating, contextSeq)
        throw new StartupStopped()
      }
      adapter = created
      // Adapter creation accepted the prompt. Consumption still requires the recipient's ack.
      for (const id of inboxMessageIds) {
        const message = (await this.#deps.store.load(session.id)).inbox?.[id]
        if (message && (message.status === 'pending' || message.status === 'delivering'))
          await this.#append(session.id, {
            type: 'coordination.updated',
            message: { ...message, status: 'delivered', turnId },
          }).catch((error: unknown) =>
            log.warn('coordination delivery receipt could not be recorded', {
              sessionId: session.id,
              messageId: id,
              error: String(error),
            }),
          )
      }
    } catch (e) {
      const missing = e instanceof ConversationMissingError
      // Nothing reached the provider, so the inbox goes out with the retry.
      if (missing && recoverable && !startup.controller.signal.aborted)
        return 'conversation-missing'
      for (const id of inboxMessageIds) {
        const message = (await this.#deps.store.load(session.id)).inbox?.[id]
        if (message && (message.status === 'pending' || message.status === 'delivering'))
          await this.#append(session.id, {
            type: 'coordination.updated',
            message: { ...message, status: 'uncertain', turnId },
          }).catch(() => undefined)
      }
      // Stopped while starting: the interrupt already settled the turn.
      if (e instanceof StartupStopped) return
      // A failed reuse can have closed the process that owned earlier tasks.
      // There is no adapter stream left to publish their terminal state.
      await this.#endAllBackgroundWork(session.id, 'stopped', 'The agent could not continue').catch(
        (error: unknown) =>
          log.warn('background tasks could not be closed', {
            sessionId: session.id,
            error: String(error),
          }),
      )
      const reason = missing
        ? CONVERSATION_MISSING_FAILURE
        : attempt.retry
          ? restartFailure(e instanceof Error ? e.message : String(e))
          : String(e)
      await this.#settle(session.id, turnId, 'error', reason)
      return
    } finally {
      if (this.#startups.get(session.id) === startup) this.#startups.delete(session.id)
    }

    // A reused native process still owns its earlier tasks. Other transports
    // cannot attribute them across turns, so keep their existing cleanup.
    if (adapter.continuesBackgroundWork?.() !== true) {
      await this.#endAllBackgroundWork(
        session.id,
        'completed',
        'No longer tracked after the next turn started',
      ).catch((error: unknown) =>
        log.warn('background tasks could not be closed', {
          sessionId: session.id,
          error: String(error),
        }),
      )
    }

    if ((await this.#deps.store.load(session.id)).activeTurnId !== turnId || this.#closing) {
      try {
        adapter.interrupt()
      } catch (error) {
        log.warn('provider cancellation failed before startup completed', { error })
      }
      await adapter.dispose()
      await this.#releaseProviderConnection(session.id, contextSeq)
      if (this.#closing) await this.#settle(session.id, turnId, 'interrupted', null)
      return
    }

    let interrupted = false
    let acceptingImages = true
    /** The provider did something this turn, so running the message again could repeat it. */
    let worked = false
    let conversationMissing = false
    /** Messages offered to the first attempt, by id, in case it turns out to have nothing to resume. */
    const handed = new Map<string, SteeredInput>()
    /** The chat shows it as read, so a fresh conversation must be given it with the prompt. */
    const carryRead = (id: string): void => {
      const message = handed.get(id)
      if (message) attempt.steered.push(message)
      handed.delete(id)
    }
    let messageId = newTypedId('msg')
    // A result joins the message holding its call, even across a split.
    const callMessageIds = new Map<string, string>()
    const capabilities = getProviderCapabilities(adapter)
    let disposal: Promise<void> | null = null
    const dispose = (): Promise<void> => {
      disposal ??= Promise.resolve().then(() => adapter.dispose())
      return disposal
    }
    const activeTurn: ActiveTurn = {
      capabilities: {
        approval:
          ['approvals', 'approvals-and-input'].includes(String(capabilities.liveResponses)) &&
          adapter.respondApproval !== undefined,
        question:
          capabilities.liveResponses === 'approvals-and-input' &&
          adapter.respondInput !== undefined,
        steer: capabilities.steering === 'live' && adapter.steer !== undefined,
      },
      sessionId: session.id,
      turnId,
      interrupt: (stop) => {
        if (interrupted) return
        interrupted = true
        activeTurn.stopped = true
        adapter.interrupt(stop)
      },
      dispose,
      respondApproval: (approvalId, decision) => {
        adapter.respondApproval?.(approvalId, decision)
      },
      respondInput: (inputId, value) => {
        adapter.respondInput?.(inputId, value)
      },
      steer: async (text, attachments, messageId) => {
        if (adapter.steer === undefined || interrupted || conversationMissing) return false
        if (recoverable && messageId !== undefined)
          handed.set(messageId, { text, attachments: [...(attachments ?? [])] })
        try {
          const outcome = await adapter.steer(text, attachments, messageId)
          // Nothing was read in a conversation that is gone; the fresh one gets it.
          if (conversationMissing) return false
          if (outcome === true && messageId !== undefined) carryRead(messageId)
          return outcome
        } catch (e) {
          log.debug('steer failed', { sessionId: session.id, error: String(e) })
          if (conversationMissing) return false
          throw e
        }
      },
      withdraw: async (messageId) => {
        try {
          return (await adapter.withdraw?.(messageId)) === true
        } catch (error) {
          log.debug('withdraw failed', { sessionId: session.id, error: String(error) })
          return false
        }
      },
      began: false,
      ended: false,
      stopped: false,
      refused: null,
      showImages: async (images, signal) => {
        await flush()
        signal?.throwIfAborted()
        if (
          interrupted ||
          !acceptingImages ||
          this.liveTurnId(session.id) !== turnId ||
          this.#closing
        )
          throw new ControlFailure(
            'unavailable',
            'The assistant turn ended before the images could be shown.',
          )
        await appendImages(images)
      },
      splitMessage: () => {
        // Text still in the buffer was written before the split, so it is
        // journaled under the message it belongs to before the id rotates.
        const flushed = flush()
        messageId = newTypedId('msg')
        return flushed
      },
    }
    this.#activeTurns.set(session.id, activeTurn)
    queueMicrotask(() => {
      if (this.#activeTurns.get(session.id)?.turnId !== turnId) return
      // What was sent while the agent was starting, or is left from the turn before.
      this.#deliver(session.id)
      for (const listener of this.#liveTurnListeners) listener(session.id)
    })

    // Coalesced part buffer: text/thinking flush every TEXT_FLUSH_MS or on
    // non-text. Adjacent deltas of one kind merge, so a flush journals one
    // part per run instead of one per provider token.
    let buffer: {
      type: 'text' | 'thinking'
      text: string
      streamId?: string
      replace?: boolean
    }[] = []
    let lastFlush = Date.now()
    let flushTimer: ReturnType<typeof setTimeout> | null = null
    const timedFlush: { error: Error | null; pending: Promise<void> | null } = {
      error: null,
      pending: null,
    }

    // Post-interrupt guard: the decider already settled an interrupted turn;
    // late adapter events must never overwrite that state.
    const append = async (event: UnstampedEvent): Promise<void> => {
      if (interrupted) return
      await this.#append(session.id, event)
    }
    // Background work is not part of the reply: how it goes is still recorded
    // while a stopped turn winds down.
    const appendBackground = async (event: UnstampedEvent): Promise<void> => {
      await this.#append(session.id, event)
    }

    const appendImages = (images: AttachmentRef[]): Promise<void> =>
      append({
        type: 'assistant.parts.appended',
        messageId,
        parts: images.map(({ id, ...image }) => ({ type: 'image', attachmentId: id, ...image })),
      })

    const flush = async (): Promise<void> => {
      if (flushTimer !== null) {
        clearTimeout(flushTimer)
        flushTimer = null
      }
      if (buffer.length === 0 || interrupted) {
        buffer = []
        return
      }
      const parts = buffer.map((b) => ({ ...b }))
      buffer = []
      lastFlush = Date.now()
      await this.#append(session.id, {
        type: 'assistant.parts.appended',
        messageId,
        parts,
      })
    }

    // Without a timer the tail of a burst sat in the buffer until the next
    // delta arrived, so text stalled mid-sentence whenever the provider paused.
    const flushSoon = (): void => {
      flushTimer ??= setTimeout(() => {
        flushTimer = null
        timedFlush.pending = flush().catch((error: unknown) => {
          timedFlush.error = error instanceof Error ? error : new Error(String(error))
        })
      }, TEXT_FLUSH_MS)
    }

    const stageProviderImage = async (
      image: { name: string; mimeType: string },
      loadBase64: () => Promise<string>,
    ): Promise<void> => {
      await flush()
      try {
        const dataBase64 = await loadBase64()
        const attachment = await this.#deps.stageOutputImage?.({
          name: image.name,
          mimeType: image.mimeType,
          dataBase64,
        })
        if (attachment === undefined) throw new Error('image storage is unavailable')
        await appendImages([attachment])
      } catch (error) {
        log.warn('provider image output could not be staged', {
          sessionId: session.id,
          error: String(error),
        })
        await append({
          type: 'assistant.parts.appended',
          messageId,
          parts: [{ type: 'text', text: `\n\n⚠ Could not display ${image.name}.` }],
        })
      }
    }

    // A slash command goes out alone, so the history still waits for the next message.
    let handoffPending = providerContext.handoffPending && handoffSent
    const acceptContext = async (): Promise<void> => {
      if (!handoffPending) return
      await append({ type: 'session.provider.context.started', contextSeq })
      handoffPending = false
    }
    let stopReason: 'completed' | 'interrupted' | 'error'
    let providerStopReason: 'completed' | 'interrupted' | 'error' | undefined
    let errorMessage: string | null
    try {
      let firstErrorMessage: string | null = null
      for await (const received of interrupted ? [] : adapter.start()) {
        let event = received
        // A timed flush that could not journal fails the turn like any other.
        if (timedFlush.error !== null) throw timedFlush.error
        if (event.type === 'error' && event.reason === 'conversation-missing') {
          if (recoverable && !worked && !interrupted) {
            conversationMissing = true
            break
          }
          event = { ...event, message: CONVERSATION_MISSING_FAILURE }
        } else if (event.type === 'error' && attempt.retry && !worked)
          event = { ...event, message: restartFailure(event.message) }
        worked ||= isProviderWork(event)
        if (!activeTurn.began && AGENT_OUTPUT.has(event.type)) {
          activeTurn.began = true
          activeTurn.refused = null
          this.#deliver(session.id)
        }
        switch (event.type) {
          case 'text-delta':
          case 'thinking-delta': {
            if (event.type === 'text-delta' && event.text.length > 0) await acceptContext()
            const type = event.type === 'text-delta' ? 'text' : 'thinking'
            const last = buffer[buffer.length - 1]
            if (last?.type === type && last.streamId === event.streamId && !event.replace)
              last.text += event.text
            else
              buffer.push({
                type,
                text: event.text,
                ...(event.streamId !== undefined ? { streamId: event.streamId } : {}),
                ...(event.replace !== undefined ? { replace: event.replace } : {}),
              })
            if (Date.now() - lastFlush >= TEXT_FLUSH_MS) await flush()
            else flushSoon()
            break
          }
          case 'image-output': {
            await acceptContext()
            await stageProviderImage(event, () => Promise.resolve(event.dataBase64))
            break
          }
          case 'image-output-path': {
            await acceptContext()
            await stageProviderImage(event, async () => {
              const info = await stat(event.path)
              if (!info.isFile() || info.size === 0 || info.size > MAX_ATTACHMENT_BYTES) {
                throw new Error(`generated image has invalid size: ${info.size}`)
              }
              return (await readFile(event.path)).toString('base64')
            })
            break
          }
          case 'tool-started': {
            await acceptContext()
            await flush()
            // Tool calls attach to the same streaming assistant message. A
            // repeat (refined args) goes to the message holding the call.
            const callMessageId = callMessageIds.get(event.callId) ?? messageId
            callMessageIds.set(event.callId, callMessageId)
            await append({
              type: 'assistant.parts.appended',
              messageId: callMessageId,
              parts: [
                {
                  type: 'tool-call',
                  callId: event.callId,
                  name: event.name,
                  argsJson: event.argsJson,
                },
              ],
            })
            break
          }
          case 'tool-progress':
          case 'tool-completed': {
            await flush()
            const callMessageId = callMessageIds.get(event.callId) ?? messageId
            if (event.type === 'tool-completed') callMessageIds.delete(event.callId)
            await append({
              type: 'assistant.parts.appended',
              messageId: callMessageId,
              parts: [
                {
                  type: 'tool-result',
                  callId: event.callId,
                  resultJson: event.resultJson,
                  isError: event.type === 'tool-completed' && event.isError,
                  ...(event.type === 'tool-progress' ? { isPartial: true } : {}),
                },
              ],
            })
            break
          }
          case 'usage': {
            await append({
              type: 'usage.recorded',
              inputTokens: event.inputTokens,
              outputTokens: event.outputTokens,
              ...(event.cachedInputTokens === undefined
                ? {}
                : { cachedInputTokens: event.cachedInputTokens }),
              costUsd: event.costUsd,
            })
            break
          }
          case 'context-usage':
            await append({
              type: 'context.recorded',
              usedTokens: event.usedTokens,
              windowTokens: event.windowTokens,
            })
            break
          case 'commands':
            this.#slash.record(session.id, session.driverKind, workspacePath, event.commands)
            break
          case 'status':
            await append({
              type: 'session.status.changed',
              from: session.status,
              to: event.status,
              reason: null,
            })
            break
          case 'approval-requested': {
            // Ari's own control commands are governed by its delegation
            // policy, not by a click on every one of them.
            const grant = hasControl ? (this.#deps.autoApprove?.(event) ?? null) : null
            if (
              grant !== null &&
              this.liveCapabilities(session.id).approval &&
              adapter.respondApproval !== undefined
            ) {
              adapter.respondApproval(event.approvalId, { optionId: grant })
              break
            }
            await (event.taskId === undefined ? append : appendBackground)({
              type: 'approval.requested',
              approvalId: event.approvalId,
              toolName: event.toolName,
              summaryJson: event.summaryJson,
              options: event.options,
              ...(event.providerThreadId !== undefined
                ? { providerThreadId: event.providerThreadId }
                : {}),
              ...(event.providerTurnId !== undefined
                ? { providerTurnId: event.providerTurnId }
                : {}),
              ...(event.providerItemId !== undefined
                ? { providerItemId: event.providerItemId }
                : {}),
              ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
            })
            break
          }
          case 'input-requested':
            // Journal the question so the QuestionPanel can answer it via
            // `input.respond` and answers survive replay.
            await append({
              type: 'input.requested',
              inputId: event.inputId,
              prompt: event.prompt,
              choicesJson: event.choicesJson,
            })
            break
          case 'session-ref':
            // Persist the provider-native thread id so the next turn resumes
            // it instead of re-prompting cold.
            await append({ type: 'session.ref.observed', ref: event.ref, contextSeq })
            break
          case 'permission-mode':
            await append({ type: 'session.updated', permissionMode: event.mode })
            break
          case 'background-task':
            await appendBackground(backgroundTaskUpdated(event))
            break
          case 'subagent-activity':
            // The sub-agent's transcript, beside the parent's and never in it.
            await appendBackground(subagentPartsAppended(event))
            break
          case 'notice':
            // Shown, but deliberately not recorded as `firstErrorMessage`:
            // the turn is answering, just not with what the user picked.
            await flush()
            await append({
              type: 'assistant.parts.appended',
              messageId,
              parts: [{ type: 'text', text: `\n\nℹ ${event.message}` }],
            })
            break
          case 'error':
            if (firstErrorMessage === null) firstErrorMessage = event.message
            await append({
              type: 'assistant.parts.appended',
              messageId,
              parts: [{ type: 'text', text: `\n\n⚠ ${event.message}` }],
            })
            break
          case 'message-read':
            carryRead(event.messageId)
            await this.#recordRead(session.id, turnId, event.messageId)
            this.#landed(session.id, event.messageId)
            break
          case 'message-dropped':
            // Stopped with its turn, even if the user has started another since.
            if (event.outcome === 'unknown' || interrupted)
              await this.#moveQueued(
                session.id,
                event.messageId,
                event.outcome === 'unknown' ? 'uncertain' : 'stopped',
              )
            this.#landed(session.id, event.messageId)
            await this.#holdUnsent(session.id)
            break
          case 'done':
            providerStopReason = event.stopReason ?? providerStopReason
            break
        }
      }
      await flush()
      // The stream can end right behind a timed flush. Its text has already
      // left the buffer, so a failure there must not settle as completed.
      await timedFlush.pending
      if (timedFlush.error !== null) throw timedFlush.error
      // Provider-emitted errors (auth failures, CLI crashes with exit 0, HTTP
      // errors) must settle the turn as `error`, never as a completed chat —
      // otherwise the failure is invisible and the UI looks broken.
      stopReason = firstErrorMessage === null ? (providerStopReason ?? 'completed') : 'error'
      errorMessage = firstErrorMessage
    } catch (e) {
      await flush().catch((error: unknown) =>
        log.warn('final text flush failed', { error: String(error) }),
      )
      stopReason = 'error'
      errorMessage = String(e)
    } finally {
      acceptingImages = false
      if (flushTimer !== null) clearTimeout(flushTimer)
    }
    if (conversationMissing) {
      // Together: an adapter still holding a message answers once it is closed.
      const [disposed] = await Promise.allSettled([dispose(), this.#handovers.get(session.id)])
      if (disposed.status === 'rejected')
        log.warn('provider disposal failed', {
          sessionId: session.id,
          error: String(disposed.reason),
        })
      this.#activeTurns.delete(session.id)
      // What was not read waits again, for the fresh conversation to take.
      for (const id of [...(this.#inFlight.get(session.id)?.keys() ?? [])]) {
        if (interrupted) await this.#moveQueued(session.id, id, 'stopped')
        this.#landed(session.id, id)
      }
      await this.#holdUnsent(session.id)
      return 'conversation-missing'
    }
    // Nothing more can be heard about a message the provider took and never
    // reported on. It must not run as a second copy.
    activeTurn.ended = true
    for (const [id, state] of [...(this.#inFlight.get(session.id) ?? [])]) {
      if (state !== 'taken') continue
      await this.#moveQueued(session.id, id, 'uncertain').catch((error: unknown) =>
        log.error('message outcome could not be saved', { error: String(error) }),
      )
      this.#landed(session.id, id)
    }
    // The reply reads as done as soon as it ends; the next turn still waits
    // for provider teardown so an old process cannot mutate its new context.
    try {
      // Opening a thread does not prove the prompt reached the provider.
      // Output or a completed turn acknowledges delivery, including ref-less CLIs.
      if (!interrupted && stopReason === 'completed') {
        try {
          await acceptContext()
        } catch (error) {
          stopReason = 'error'
          errorMessage = String(error)
        }
      }
      if (!interrupted) await this.#settle(session.id, turnId, stopReason, errorMessage)
    } finally {
      try {
        try {
          await dispose()
        } finally {
          this.#activeTurns.delete(session.id)
        }
        await this.#releaseProviderConnection(session.id, contextSeq)
      } catch (error) {
        log.warn('provider disposal failed', { sessionId: session.id, error: String(error) })
      }
    }
    // Background work outlives the turn only in a process kept for the next
    // one. A full stop ends the turn's sub-agents with it; its shells run on.
    try {
      if (adapter.keepsBackgroundWork?.() !== true)
        await this.#endAllBackgroundWork(session.id, 'stopped', 'Ended with the turn')
      else if (interrupted && adapter.keptWorkersOnStop?.() !== true)
        await this.#endBackgroundTasks(
          session.id,
          (task) => task.kind === 'subagent',
          'stopped',
          'Stopped with the turn',
        )
    } catch (error) {
      log.warn('background tasks could not be closed', {
        sessionId: session.id,
        error: String(error),
      })
    }
    return undefined
  }

  async #settle(
    sessionId: string,
    turnId: string,
    stopReason: 'completed' | 'interrupted' | 'error',
    errorMessage: string | null,
  ): Promise<void> {
    const model = await this.#deps.store.load(sessionId)
    if (model.activeTurnId !== turnId) return
    const nextStatus = stopReason === 'error' ? 'error' : 'idle'
    // Fold status before publishing turn.settled so subscribers that load
    // the read model on settle already see idle/error, not a stale `running`.
    if (model.status !== nextStatus) {
      await this.#append(sessionId, {
        type: 'session.status.changed',
        from: model.status === 'unknown' ? 'idle' : model.status,
        to: nextStatus,
        reason: errorMessage,
      })
    }
    await this.#append(sessionId, {
      type: 'turn.settled',
      turnId,
      stopReason,
      errorMessage,
      // A stop that somebody asked for settles its turn itself.
      ...(stopReason === 'interrupted' && this.#closing ? { cutOff: true } : {}),
    })
    await this.#holdUnsent(sessionId)
    if (stopReason !== 'error') {
      this.#onFirstSettle(sessionId, stopReason === 'completed' ? turnId : null)
    }

    // Durable queue continuation: never decide from the pre-settle snapshot
    // above — a message.enqueued may land between that load and this append
    // and would strand. Schedule a drain on the per-root chain instead, so
    // the fresh queue snapshot is ordered with every concurrent enqueue.
    // Error/interrupted settles hold the queue (M15.10); the drain re-checks
    // the stop reason and no-ops for those.
    this.#scheduleQueueDrain(sessionId, model.session?.rootSessionId ?? null)
  }

  /** Queues a serialized queue-drain; fire-and-forget, never rejects. */
  #scheduleQueueDrain(sessionId: string, rootSessionId: string | null): void {
    const id = rootSessionId ?? sessionId
    void this.#chain(id, () => this.#admit(() => this.#drainQueue(sessionId))).catch((e) => {
      log.error('queued-turn drain failed', { error: String(e) })
    })
  }

  /**
   * No turn survives a restart, but its `turn.started` does. A session left
   * that way reads as busy forever: sends only queue behind a turn that will
   * never settle, and steering is refused because no transport is live. Settle
   * every such turn as interrupted so the session can be used again.
   */
  async recoverInterruptedTurns(): Promise<void> {
    await forEachOutline(
      this.#deps.store,
      await this.#deps.store.listSessions(),
      async (outline, row) => {
        // A turn this process is executing (a second runtime sharing the engine)
        // is not a leftover; only journal history with no live task is. One on
        // another machine went on without this process.
        if (this.hasLiveTurn(row.id) || row.machine) return
        // Ari went away while it held these. One on its way may have arrived;
        // the others did not, and nothing starts just because Ari opened.
        for (const message of outline.queuedMessages)
          if (message.delivery !== undefined)
            await this.#append(
              row.id,
              dequeued(message, message.delivery === 'sending' ? 'uncertain' : 'stopped'),
            )
        if (outline.activeTurnId !== null) await this.endCutOffTurn(row.id)
      },
      () => this.#closing,
    )
  }

  /** Starts delegated work left waiting by a restart, through the same gate. */
  async drainHeld(): Promise<void> {
    await forEachOutline(
      this.#deps.store,
      await this.#deps.store.listSessions(),
      (outline, row) => {
        if (
          outline.activeTurnId === null &&
          outline.queuedMessages.some((message) => message.held === true)
        )
          this.#scheduleQueueDrain(row.id, row.rootSessionId ?? null)
      },
      () => this.#closing,
    )
  }

  /** Lets waiting work try again after something outside a turn made room for it. */
  retryQueued(): void {
    this.#retryCapacityBlockedQueues()
  }

  /** A released folder can unblock a different root's queue. */
  #retryCapacityBlockedQueues(): void {
    const waiting = [...this.#capacityBlockedQueues]
    this.#capacityBlockedQueues.clear()
    for (const [rootId, blocked] of waiting)
      for (const sessionId of blocked) this.#scheduleQueueDrain(sessionId, rootId)
  }

  /**
   * Runs inside the per-root chain: reloads a fresh snapshot, and after a
   * clean settle starts the oldest queued message as the next
   * turn — dequeue plus turn.started appends atomically in this slot, so no
   * concurrent enqueue can slip between the snapshot and the decision.
   */
  async #drainQueue(sessionId: string): Promise<void> {
    if (this.#closing) return
    const fresh = await this.#deps.store.load(sessionId)
    const session = fresh.session
    if (!session || session.archived) return
    if (onMachine(session)) return this.#drainToMachine(fresh, session)
    if (fresh.activeTurnId !== null) return
    // The provider may still take an earlier message; the answer drains again.
    if (this.#inFlight.has(sessionId)) return
    if (isHelmSession(session) && this.#deps.ariaEnabled?.() === false) return
    // A user's Stop holds the user's own queue, but delegated work is already
    // promised to a lead: after any settle it may take the next free slot.
    const heldOnly = fresh.lastTurn !== undefined && fresh.lastTurn.stopReason !== 'completed'
    const next = nextQueued(
      heldOnly ? fresh.queuedMessages.filter(({ held }) => held === true) : fresh.queuedMessages,
    )
    if (next === undefined) return
    if (!(await this.#hasRoom(session))) return
    if (this.#closing || (isHelmSession(session) && this.#deps.ariaEnabled?.() === false)) return
    const ids: DispatchIds = {
      turnId: newTypedId('turn'),
      messageId: next.id ?? newTypedId('msg'),
    }
    const decision = decideCommand(
      fresh,
      {
        type: 'turn.start',
        sessionId,
        text: next.text,
        attachments: next.attachments,
        externalSource: next.externalSource,
      },
      ids,
      next.origin,
    )
    if (!decision.accepted) return

    const previous = this.#turnTasks.get(sessionId) ?? Promise.resolve()
    let releaseGate!: (persisted: boolean) => void
    const gate = new Promise<boolean>((resolve) => {
      releaseGate = resolve
    })
    const task = previous
      .then(() => gate)
      .then((persisted) =>
        persisted
          ? this.#runTurn(
              session,
              attributedInput(next.text, next.origin),
              next.attachments,
              ids.turnId,
              fresh,
            )
          : undefined,
      )
      .catch((e) => {
        log.error('turn execution crashed', { error: String(e) })
      })
    this.#turnTasks.set(sessionId, task)
    void task.then(() => {
      if (this.#turnTasks.get(sessionId) === task) {
        this.#turnTasks.delete(sessionId)
        this.#retryCapacityBlockedQueues()
      }
    })

    try {
      // The chat message itself takes an entry with an id out of the queue, so
      // a crash part way cannot lose it. Older entries have to leave first.
      const events = next.id
        ? [...decision.events, dequeued(next)]
        : [dequeued(next), ...decision.events]
      for (const event of events) await this.#append(sessionId, event)
    } catch (error) {
      releaseGate(false)
      throw error
    }
    releaseGate(true)
  }

  /** Whether a turn may start now; a session that has to wait is tried again when there is room. */
  async #hasRoom(session: Session): Promise<boolean> {
    const rootId = session.rootSessionId ?? session.id
    if ((await this.#deps.authorizeTurn?.(session)) != null) {
      const blocked = this.#capacityBlockedQueues.get(rootId) ?? new Set<string>()
      blocked.add(session.id)
      this.#capacityBlockedQueues.set(rootId, blocked)
      return false
    }
    this.#capacityBlockedQueues.get(rootId)?.delete(session.id)
    return true
  }

  /**
   * Sends what waits to the agent's machine, whose own queue takes it from
   * there. What a person wrote goes at once; the next task of a lead only when
   * the agent is idle and the lead may have another one at work. A message
   * stays queued here until the chat there shows it.
   */
  async #drainToMachine(model: SessionReadModel, session: MachineSession): Promise<void> {
    const inFlight = this.#inFlight.get(session.id) ?? new Map<string, 'handing' | 'taken'>()
    const idle = model.activeTurnId === null && inFlight.size === 0
    const next = nextQueued(
      model.queuedMessages.filter(
        ({ id, held }) => id !== undefined && !inFlight.has(id) && (held !== true || idle),
      ),
    )
    const id = next?.id
    if (!next || id === undefined || !this.#deps.machines) return
    if (next.held === true && !(await this.#hasRoom(session))) return
    this.#inFlight.set(session.id, inFlight.set(id, 'handing'))
    // Outside the command chain, which Stop shares.
    void this.#deps.machines
      .send(session, {
        id,
        kind: 'prompt',
        from: next.held === true ? 'parent' : 'person',
        text: next.text,
      })
      .catch((error: unknown) => {
        log.warn('message to a machine failed', { sessionId: session.id, error: String(error) })
        return false
      })
      .then((sent) => {
        const waiting = this.#inFlight.get(session.id)
        if (!waiting?.has(id)) return
        if (sent) {
          waiting.set(id, 'taken')
          this.#scheduleQueueDrain(session.id, session.rootSessionId ?? null)
          return
        }
        // Tried again when the machine is connected again, and not in a loop before.
        waiting.delete(id)
        if (waiting.size === 0) this.#inFlight.delete(session.id)
        this.#retryCapacityBlockedQueues()
      })
  }

  /**
   * Resolves staged attachment refs to adapter inputs. Unknown ids resolve
   * with a null path so drivers name them in text instead of failing the turn.
   */
  async #resolveAttachments(
    attachments: AttachmentRef[],
  ): Promise<{ id: string; name: string; mimeType: string; path: string | null }[]> {
    const resolve = this.#deps.resolveAttachmentPath
    return Promise.all(
      attachments.map(async (attachment) => ({
        id: attachment.id,
        name: attachment.name,
        mimeType: attachment.mimeType,
        path: resolve ? await resolve(attachment.id) : null,
      })),
    )
  }

  /**
   * Title generation hook (M18.2): after the session's first settled turn
   * that did not end in error — and only while the title is still the
   * automatic slice of the first prompt — upgrades it through the configured
   * {@link TitleStrategy}. The reply of `completedTurnId` names the session
   * when it is the session's first answer and substantive; the prompt remains
   * the fallback, and the only source for an interrupted turn (`null`), whose
   * reply was cut short. Fire-and-forget: never blocks or fails the turn.
   */
  #onFirstSettle(sessionId: string, completedTurnId: string | null): void {
    if (this.#titleSettled.has(sessionId)) return
    this.#titleSettled.add(sessionId)
    void this.#generateTitle(sessionId, completedTurnId)
      .then((attempted) => {
        // Only greetings so far: the next settled turn gets to name it.
        if (!attempted) this.#titleSettled.delete(sessionId)
      })
      .catch((e) => {
        log.debug('title generation skipped', { sessionId, error: String(e) })
      })
  }

  /**
   * Names the session after its first prompt that asks for something.
   * Resolves false when every prompt so far was a greeting or nudge, so a
   * later turn can try again; true once titling was decided either way.
   */
  async #generateTitle(sessionId: string, completedTurnId: string | null): Promise<boolean> {
    const model = await this.#deps.store.load(sessionId)
    const session = model.session
    // Aria's and a bot's chats keep their own names, so no model is asked for one.
    if (!session || session.parentSessionId || isCoordinatorSession(session)) return true
    const prompts = model.messages
      .filter((m) => m.role === 'user')
      .map((m) => m.parts.find((p) => p.type === 'text')?.text ?? '')
    const prompt = prompts.find((text) => !isThinPrompt(text))
    if (prompt === undefined) return false
    if (!isAutoTitle(session.title, prompts)) return true
    const response =
      completedTurnId === null ? undefined : firstReply(model.messages, completedTurnId)
    const strategy = this.#deps.titleStrategy ?? deterministicTitleStrategy
    const title = await strategy.generate({ prompt, response, currentTitle: session.title })
    if (title === null || title.length === 0 || title === session.title) return true
    // The model answers in seconds; a rename made meanwhile wins.
    const latest = (await this.#deps.store.load(sessionId)).session
    if (!latest || latest.title !== session.title) return true
    await this.#append(sessionId, { type: 'session.updated', title })
    return true
  }

  /** Live tail: replays the journal, then forwards appended events. */
  async replaySession(sessionId: string): Promise<JournalEvent[]> {
    const events: JournalEvent[] = []
    await this.replaySessionChunks(
      sessionId,
      (chunk) => {
        events.push(...chunk)
      },
      { compact: false },
    )
    return events
  }

  /** The events from `fromSeq` on, without reading the history before them. */
  async replaySessionFrom(sessionId: string, fromSeq: number): Promise<JournalEvent[]> {
    const { lastSeq } = await this.#deps.store.load(sessionId)
    if (fromSeq > lastSeq) return []
    const events: JournalEvent[] = []
    await this.replaySessionChunks(
      sessionId,
      (chunk) => {
        events.push(...chunk)
      },
      { compact: false, fromSeq },
    )
    let next = Math.min(events[0]?.seq ?? fromSeq, fromSeq)
    const whole = events.every((event) => event.seq === next++) && next > lastSeq
    // An imported history can skip or repeat events. Its rows are then not in
    // sequence, and only a full read is sure to find each of them.
    return (whole ? events : await this.replaySession(sessionId)).filter(
      (event) => event.seq >= fromSeq,
    )
  }

  /**
   * Replays the journal as bounded chunks of events instead of one array,
   * letting callers stream history out of the process (an IPC frame that big
   * blocks both sides while it serializes) with roughly constant memory.
   */
  /**
   * Opens a session's transcript for a local view: its saved messages and
   * other events in one frame when the store keeps them, else the compact replay.
   */
  async openSession(
    sessionId: string,
    onChunk: (events: JournalEvent[]) => void,
    onSnapshot: (snapshot: NonNullable<SessionEventFrame['snapshot']>) => void,
  ): Promise<void> {
    const snapshot = await this.#deps.store.readConversationSnapshot(sessionId)
    if (!snapshot) return this.replaySessionChunks(sessionId, onChunk)
    onSnapshot({ seq: snapshot.lastSeq, messages: snapshot.messages, controls: snapshot.controls })
  }

  async replaySessionChunks(
    sessionId: string,
    onChunk: (events: JournalEvent[]) => void,
    options: { compact?: boolean; fromSeq?: number } = {},
  ): Promise<void> {
    if (options.compact !== false) {
      for await (const events of this.#deps.store.readConversationChunks(sessionId)) onChunk(events)
      return
    }
    const journal = await this.#deps.store.openJournal(sessionId, options.fromSeq)
    for await (const chunk of journal.readByChunk()) {
      const events = chunk.flatMap((e) => (e.kind === 'value' ? [e.value] : []))
      if (events.length > 0) onChunk(events)
    }
  }

  /** A stable prefix reader that awaits its consumer and certifies sequence continuity. */
  async replaySessionRangeChunks(
    sessionId: string,
    options: { afterSeq?: number; throughSeq: number; signal?: AbortSignal },
    onChunk: (events: JournalEvent[]) => Promise<void>,
  ): Promise<{ outcome: 'complete' | 'incomplete'; seq: number; reason: string | null }> {
    let last = options.afterSeq ?? -1
    let expected: number | null = null
    const fail = (reason: string) => ({ outcome: 'incomplete' as const, seq: last, reason })
    if (last > options.throughSeq) return fail('resume sequence exceeds host history')
    if (last === options.throughSeq) return { outcome: 'complete', seq: last, reason: null }
    try {
      const journal = await this.#deps.store.openJournal(sessionId, last + 1)
      for await (const chunk of journal.readStrictByChunk(options.signal)) {
        options.signal?.throwIfAborted()
        const events: JournalEvent[] = []
        let reached = false
        for (const entry of chunk) {
          if (entry.kind !== 'value') {
            if (events.length) await onChunk(events)
            return fail('journal contains an unreadable record')
          }
          const parsed = journalEventSchema.safeParse(entry.value)
          if (
            !parsed.success ||
            parsed.data.sessionId !== sessionId ||
            // A resume begins at the saved row that holds the next event, or before it.
            parsed.data.seq !== (expected ?? Math.min(parsed.data.seq, last + 1))
          ) {
            if (events.length) await onChunk(events)
            return fail('journal sequence or event is invalid')
          }
          const event = parsed.data
          expected = event.seq + 1
          if (event.seq > options.throughSeq) break
          if (event.seq > last) {
            events.push(event)
            last = event.seq
          }
          if (event.seq === options.throughSeq) {
            reached = true
            break
          }
        }
        if (events.length) await onChunk(events)
        if (reached) return { outcome: 'complete', seq: last, reason: null }
      }
      return fail('journal prefix is missing')
    } catch {
      return fail(
        options.signal?.aborted ? 'replay cancelled' : 'journal could not be read completely',
      )
    }
  }
}
