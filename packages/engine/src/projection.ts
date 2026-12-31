import type { CoordinationMessage } from '@ari/contracts/coordination'
import type { JournalEvent } from '@ari/contracts/events'
import type {
  ContextPackage,
  OperationReceipt,
  OrchestrationTaskRecord,
} from '@ari/contracts/orchestration'
import type { ApprovalOption } from '@ari/contracts/common'
import { sessionName } from '@ari/contracts/helm'
import { pushMessageParts, type Message, type MessagePart } from '@ari/contracts/message'
import type { QueuedMessage } from '@ari/contracts/attachments'
import type { Session, SessionStatus } from '@ari/contracts/session'
import {
  foldBackgroundTask,
  hasRunningNativeTask,
  type BackgroundTask,
} from '@ari/contracts/background-task'

/** Omit that distributes over unions — required for discriminated events. */
export type DistributiveOmit<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never

/** A journal event before the engine stamps seq/at/sessionId onto it. */
export type UnstampedEvent = DistributiveOmit<JournalEvent, 'seq' | 'at' | 'sessionId'>

/** Cumulative token/cost accounting for one session. */
export interface UsageTotals {
  inputTokens: number
  outputTokens: number
  /** Sum of provider-reported costs; null until an event carries a price. */
  costUsd: number | null
}

/**
 * Read model for one session, derived purely by folding journal events.
 * The UI observes this shape; it never reads journals directly.
 */
export interface SessionReadModel {
  inbox?: Record<string, CoordinationMessage>
  lastObservedAt?: number
  usageObserved?: boolean
  orchestration?: {
    tasks: Record<string, OrchestrationTaskRecord>
    contexts: Record<string, ContextPackage>
    operations: Record<string, OperationReceipt>
  }
  session: Session | null
  messages: Message[]
  /** Streaming assistant message currently accepting parts, if any. */
  streamingMessageId: string | null
  activeTurnId: string | null
  status: SessionStatus | 'unknown'
  /**
   * Approvals awaiting an answer, with the choices their provider offered.
   * The options ride along so an answer can be checked against what was
   * actually on the table — two grants may share a kind, so the id is the
   * only thing that names one.
   */
  pendingApprovals: {
    approvalId: string
    providerThreadId?: string
    providerTurnId?: string
    providerItemId?: string
    /** The native sub-agent that asked, as its background task id. */
    taskId?: string
    toolName: string
    summaryJson: string
    options: ApprovalOption[]
  }[]
  /** Agent questions awaiting an `input.respond` answer. */
  pendingInputs: { inputId: string; prompt: string; choicesJson: string | null }[]
  /** User messages queued behind the active turn (survives reload via replay). */
  queuedMessages: QueuedMessage[]
  checkpoints: { turnId: string; gitRef: string; endRef?: string; endError?: string }[]
  sessionBaselineRef?: string
  /** Provider-native session/thread id to resume, when one was observed. */
  providerSessionId: string | null
  /** Journal sequence of the latest switch; scopes native refs to one fresh context. */
  providerContextSeq?: number
  providerHandoffPending?: boolean
  usage: UsageTotals
  lastSeq: number
  lastTurn?: {
    turnId: string
    stopReason: 'completed' | 'interrupted' | 'error'
    settledAt: number
    /** Provider failure text for an `error` settle; absent on older folds. */
    errorMessage?: string | null
  }
  childEvents?: Extract<JournalEvent, { type: `child.session.${string}` }>[]
  /**
   * Latest turn outcome per live child and whether this session has seen it.
   * Kept apart from the capped `childEvents` so an old completion can never
   * resurface as undelivered once its acknowledgment scrolls out of the cap.
   */
  childCompletions?: Record<string, ChildCompletion>
  /**
   * Sub-agents and background shells of the agent's own harness. Absent until
   * the first is reported, which older journals never do.
   */
  backgroundTasks?: BackgroundTask[]
}

export interface ChildCompletion {
  turnId: string
  acknowledged: boolean
  /** Absent while only the acknowledgment has been journaled. */
  stopReason?: 'completed' | 'interrupted' | 'error'
  settledAt?: number
  /** A turn acknowledged before its settle was journaled here. */
  earlyAck?: string
}

export function initialReadModel(): SessionReadModel {
  return {
    session: null,
    messages: [],
    streamingMessageId: null,
    activeTurnId: null,
    status: 'unknown',
    pendingApprovals: [],
    pendingInputs: [],
    queuedMessages: [],
    checkpoints: [],
    providerSessionId: null,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
    lastSeq: -1,
  }
}

/**
 * Pure left-fold: state = apply(apply(initial, e1), e2)... Deterministic,
 * side-effect free, and unit-testable without any I/O.
 */
export function applyEvent(state: SessionReadModel, event: JournalEvent): SessionReadModel {
  const next: SessionReadModel = {
    ...state,
    lastObservedAt: event.at,
    lastSeq: Math.max(state.lastSeq, event.seq),
  }

  switch (event.type) {
    case 'coordination.updated': {
      const previous = next.inbox?.[event.message.messageId]
      const request =
        previous?.request?.resolvedAt != null ? previous.request : event.message.request
      next.inbox = {
        ...next.inbox,
        [event.message.messageId]: {
          ...event.message,
          ...(previous?.status === 'consumed' ||
          (previous?.status === 'delivered' && event.message.status !== 'consumed') ||
          (previous?.status === 'uncertain' &&
            ['pending', 'delivering'].includes(event.message.status))
            ? { status: previous.status, consumedAt: previous.consumedAt, turnId: previous.turnId }
            : {}),
          ...(request ? { request } : {}),
        },
      }
      break
    }
    case 'orchestration.task.updated':
    case 'orchestration.context.created':
    case 'orchestration.operation.updated': {
      const previous = state.orchestration ?? { tasks: {}, contexts: {}, operations: {} }
      next.orchestration = { ...previous }
      if (event.type === 'orchestration.task.updated')
        next.orchestration.tasks = { ...previous.tasks, [event.task.taskId]: event.task }
      if (event.type === 'orchestration.context.created')
        next.orchestration.contexts = {
          ...previous.contexts,
          [event.context.contextId]: event.context,
        }
      if (event.type === 'orchestration.operation.updated')
        next.orchestration.operations = {
          ...previous.operations,
          [event.operation.operationId]: event.operation,
        }
      break
    }
    case 'child.session.spawned':
    case 'child.session.settled':
    case 'child.session.integrated':
    case 'child.session.stopped':
    case 'child.session.destroyed':
    case 'child.session.acknowledged':
      next.childEvents = [...(state.childEvents ?? []), event].slice(-200)
      next.childCompletions = foldCompletion(state.childCompletions ?? {}, event)
      break
    case 'session.created':
      // Normalize the optional sidebar flags so every read model carries
      // concrete booleans even when folding pre-M18.2 journals.
      next.session = {
        ...event.session,
        title: sessionName(event.session),
        archived: event.session.archived ?? false,
        pinned: event.session.pinned ?? false,
      }
      next.status = event.session.status
      break

    case 'session.status.changed':
      next.status = event.to
      if (next.session) next.session = { ...next.session, status: event.to }
      break

    case 'user.message.added':
      next.messages = [...next.messages, event.message]
      next.streamingMessageId = null
      // A session's age and its place in the lists follow its latest prompt,
      // not the moment it was created.
      if (next.session && event.at > next.session.updatedAt)
        next.session = { ...next.session, updatedAt: event.at }
      break

    case 'assistant.parts.appended': {
      const existing = next.messages.find((m) => m.id === event.messageId)
      if (!existing) {
        const parts: MessagePart[] = []
        pushMessageParts(parts, event.parts)
        const message: Message = {
          id: event.messageId,
          sessionId: event.sessionId,
          turnId: next.activeTurnId,
          role: 'assistant',
          parts,
          createdAt: event.at,
        }
        next.messages = [...next.messages, message]
      } else {
        next.messages = next.messages.map((m) => {
          if (m.id !== event.messageId) return m
          const parts = [...m.parts]
          pushMessageParts(parts, event.parts)
          return { ...m, parts }
        })
      }
      next.streamingMessageId = event.messageId
      break
    }

    case 'turn.started':
      next.activeTurnId = event.turnId
      next.streamingMessageId = null
      break

    case 'turn.settled':
      next.lastTurn = {
        turnId: event.turnId,
        stopReason: event.stopReason,
        settledAt: event.at,
        errorMessage: event.errorMessage ?? null,
      }
      next.activeTurnId = null
      next.streamingMessageId = null
      // Parent prompts end with the turn. A running native child still owns
      // its permission callback on the parked provider connection.
      next.pendingInputs = []
      next.pendingApprovals = state.pendingApprovals.filter((approval) =>
        hasRunningNativeTask(state.backgroundTasks ?? [], approval.taskId),
      )
      break

    case 'usage.recorded':
      next.usageObserved = true
      next.usage = {
        inputTokens: state.usage.inputTokens + event.inputTokens,
        outputTokens: state.usage.outputTokens + event.outputTokens,
        costUsd:
          event.costUsd === null ? state.usage.costUsd : (state.usage.costUsd ?? 0) + event.costUsd,
      }
      break

    case 'approval.requested':
      next.pendingApprovals = [
        ...next.pendingApprovals.filter((entry) => entry.approvalId !== event.approvalId),
        {
          approvalId: event.approvalId,
          ...(event.providerThreadId !== undefined
            ? { providerThreadId: event.providerThreadId }
            : {}),
          ...(event.providerTurnId !== undefined ? { providerTurnId: event.providerTurnId } : {}),
          ...(event.providerItemId !== undefined ? { providerItemId: event.providerItemId } : {}),
          ...(event.taskId !== undefined ? { taskId: event.taskId } : {}),
          toolName: event.toolName,
          summaryJson: event.summaryJson,
          options: event.options,
        },
      ]
      break

    case 'approval.responded':
      next.pendingApprovals = next.pendingApprovals.filter((a) => a.approvalId !== event.approvalId)
      break

    case 'input.requested':
      next.pendingInputs = [
        ...next.pendingInputs.filter((entry) => entry.inputId !== event.inputId),
        { inputId: event.inputId, prompt: event.prompt, choicesJson: event.choicesJson },
      ]
      break

    case 'input.responded':
      next.pendingInputs = next.pendingInputs.filter((i) => i.inputId !== event.inputId)
      break

    case 'message.enqueued':
      next.queuedMessages = [
        ...next.queuedMessages,
        // Pre-attachment journals carry no attachments field.
        {
          text: event.text,
          attachments: event.attachments ?? [],
          ...(event.origin ? { origin: event.origin } : {}),
          ...(event.externalSource ? { externalSource: event.externalSource } : {}),
          ...(event.held === true ? { held: true } : {}),
          ...(event.priority ? { priority: event.priority } : {}),
        },
      ]
      break

    case 'message.dequeued': {
      // Matches the oldest entry with the same text and image set; legacy
      // dequeues (text only) match the first same-text entry.
      const idsOf = (ids: readonly { id: string }[]): string => ids.map((a) => a.id).join(',')
      const want = idsOf(event.attachments ?? [])
      const idx = next.queuedMessages.findIndex(
        (m) =>
          m.text === event.text &&
          JSON.stringify(m.origin) === JSON.stringify(event.origin) &&
          (event.externalSource === undefined ||
            m.externalSource?.requestId === event.externalSource.requestId) &&
          (event.attachments === undefined || idsOf(m.attachments) === want),
      )
      if (idx === -1) break
      next.queuedMessages = [
        ...next.queuedMessages.slice(0, idx),
        ...next.queuedMessages.slice(idx + 1),
      ]
      break
    }

    case 'checkpoint.captured':
      if (event.baselineRef && !next.sessionBaselineRef) next.sessionBaselineRef = event.baselineRef
      next.checkpoints = [
        ...next.checkpoints.filter((c) => c.turnId !== event.turnId),
        { turnId: event.turnId, gitRef: event.gitRef },
      ]
      break

    case 'checkpoint.completed':
      next.checkpoints = next.checkpoints.map((checkpoint) =>
        checkpoint.turnId === event.turnId
          ? event.gitRef
            ? { ...checkpoint, endRef: event.gitRef, endError: undefined }
            : { ...checkpoint, endError: event.error ?? 'Turn-end snapshot is unavailable.' }
          : checkpoint,
      )
      break

    case 'checkpoint.reverted':
      next.checkpoints = next.checkpoints.filter((c) => c.turnId !== event.turnId)
      break

    case 'checkpoint.pruned':
      next.checkpoints = next.checkpoints.filter((c) => c.turnId !== event.turnId)
      break

    case 'session.ref.observed':
      // A running turn may still report its old thread after a switch. It
      // belongs to that turn, never to the provider selected for the next one.
      if ((event.contextSeq ?? 0) === (state.providerContextSeq ?? 0)) {
        next.providerSessionId = event.ref
      }
      break

    case 'session.provider.context.started':
      if (event.contextSeq === state.providerContextSeq) next.providerHandoffPending = false
      break

    case 'session.provider.switched':
      if (!next.session) break
      next.session = {
        ...next.session,
        driverKind: event.driverKind,
        modelId: event.modelId,
        effort: event.effort,
        ...(next.session.speed && !event.reason ? { speed: null } : {}),
      }
      next.providerSessionId = null
      next.providerContextSeq = event.seq
      next.providerHandoffPending = true
      break

    case 'background.task.updated': {
      next.backgroundTasks = foldBackgroundTask(state.backgroundTasks ?? [], event, event.at)
      const task = next.backgroundTasks.find((entry) => entry.id === event.taskId)
      if (task && task.status !== 'running')
        next.pendingApprovals = state.pendingApprovals.filter(
          (approval) =>
            approval.taskId === undefined ||
            ![task.id, task.providerItemId, task.nativeTaskId].includes(approval.taskId),
        )
      break
    }

    // A sub-agent's transcript is read from the journal by its own view; the
    // parent's messages never carry it.
    case 'background.task.parts.appended':
      break

    case 'session.updated': {
      if (!next.session) break
      next.session = {
        ...next.session,
        ...(event.driverKind !== undefined ? { driverKind: event.driverKind } : {}),
        ...(event.modelId !== undefined ? { modelId: event.modelId } : {}),
        ...(event.permissionMode !== undefined ? { permissionMode: event.permissionMode } : {}),
        ...(event.effort !== undefined ? { effort: event.effort } : {}),
        ...(event.speed !== undefined ? { speed: event.speed } : {}),
        ...(event.title !== undefined
          ? { title: sessionName({ projectId: next.session.projectId, title: event.title }) }
          : {}),
        ...(event.archived !== undefined ? { archived: event.archived } : {}),
        ...(event.pinned !== undefined ? { pinned: event.pinned } : {}),
      }
      break
    }
  }

  return next
}

/**
 * An acknowledgment and its settle race: a parent blocked in `session wait`
 * can learn the outcome before the engine journals the settle onto it. The
 * fold is therefore order-independent per `(child, turn)`.
 */
function foldCompletion(
  completions: Record<string, ChildCompletion>,
  event: Extract<JournalEvent, { type: `child.session.${string}` }>,
): Record<string, ChildCompletion> {
  const current = completions[event.childSessionId]
  switch (event.type) {
    case 'child.session.settled':
      if (current?.settledAt !== undefined && (event.settledAt ?? event.at) < current.settledAt)
        return completions
      // A stop does not erase a result the parent has not seen yet: a child
      // prompted again and then interrupted still owes its earlier report.
      if (
        event.stopReason === 'interrupted' &&
        current !== undefined &&
        !current.acknowledged &&
        current.turnId !== event.turnId &&
        (current.stopReason === 'completed' || current.stopReason === 'error')
      )
        return completions
      return {
        ...completions,
        [event.childSessionId]: {
          turnId: event.turnId,
          acknowledged:
            current?.earlyAck === event.turnId ||
            (current?.turnId === event.turnId && current.acknowledged),
          stopReason: event.stopReason,
          settledAt: event.settledAt ?? event.at,
        },
      }
    case 'child.session.acknowledged':
      if (current?.turnId === event.turnId)
        return { ...completions, [event.childSessionId]: { ...current, acknowledged: true } }
      // Not the recorded turn: either its settle is still on the way, or the
      // acknowledgment is stale. Remembering the id serves the first and is
      // inert for the second, since a settled turn never settles again.
      return {
        ...completions,
        [event.childSessionId]: {
          ...(current ?? { turnId: event.turnId, acknowledged: true }),
          earlyAck: event.turnId,
        },
      }
    case 'child.session.destroyed': {
      const { [event.childSessionId]: _gone, ...rest } = completions
      return rest
    }
    default:
      return completions
  }
}

/**
 * Replay fold: same result as {@link applyEvent}, but transcript events grow
 * `draft` in place instead of copying every message and part per event, which
 * made a full replay quadratic in transcript length. `draft` must be owned
 * exclusively by the caller — start from {@link initialReadModel} and share
 * nothing until the replay finishes.
 */
export function applyEventToDraft(draft: SessionReadModel, event: JournalEvent): SessionReadModel {
  draft.lastObservedAt = event.at
  switch (event.type) {
    case 'user.message.added':
      draft.lastSeq = Math.max(draft.lastSeq, event.seq)
      draft.messages.push({ ...event.message, parts: [...event.message.parts] })
      draft.streamingMessageId = null
      // Same as applyEvent: the latest prompt dates the session.
      if (draft.session && event.at > draft.session.updatedAt)
        draft.session = { ...draft.session, updatedAt: event.at }
      return draft
    case 'assistant.parts.appended': {
      draft.lastSeq = Math.max(draft.lastSeq, event.seq)
      const last = draft.messages[draft.messages.length - 1]
      const existing =
        last?.id === event.messageId ? last : draft.messages.find((m) => m.id === event.messageId)
      if (existing) {
        pushMessageParts(existing.parts, event.parts)
      } else {
        const parts: MessagePart[] = []
        pushMessageParts(parts, event.parts)
        draft.messages.push({
          id: event.messageId,
          sessionId: event.sessionId,
          turnId: draft.activeTurnId,
          role: 'assistant',
          parts,
          createdAt: event.at,
        })
      }
      draft.streamingMessageId = event.messageId
      return draft
    }
    default:
      return applyEvent(draft, event)
  }
}

/** Folds a full event list into a read model (boot replay path). */
export function projectEvents(events: JournalEvent[]): SessionReadModel {
  return events.reduce(
    (draft: SessionReadModel, event) => applyEventToDraft(draft, event),
    initialReadModel(),
  )
}
