import type { Command } from '@ari/contracts/commands'
import type { ExternalSource } from '@ari/contracts/external'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessagePart, MessageOrigin } from '@ari/contracts/message'
import type { AttachmentRef, QueuedMessage } from '@ari/contracts/attachments'
import type { Session } from '@ari/contracts/session'
import {
  applyEvent,
  initialReadModel,
  type DistributiveOmit,
  type SessionReadModel,
} from './projection'
import { deriveSliceTitle, isThinPrompt } from './title'
import { canSwitchProvider, isCoordinatorSession, isHelmSession } from '@ari/contracts/helm'
import { hasProviderContext } from '@ari/contracts/session'

export type UnstampedJournalEvent = DistributiveOmit<JournalEvent, 'seq' | 'at' | 'sessionId'>

export interface DispatchDecision {
  accepted: boolean
  reason?: string
  /**
   * True when the decided events open a new turn. `message.enqueue` arriving
   * with no active turn is decided as one, so turn-lifecycle callers key off
   * this rather than the command type.
   */
  startsTurn?: boolean
  /** Events to persist, in order, when accepted. */
  events: UnstampedJournalEvent[]
}

export interface DispatchIds {
  turnId: string
  messageId: string
}

/**
 * Pure command decider (T3-style): given the current read model and a
 * command, decides which journal events should be appended — or why the
 * command is rejected. No I/O; fully unit-testable.
 */
export function decideCommand(
  model: SessionReadModel,
  command: Command,
  ids: DispatchIds,
  origin?: MessageOrigin,
): DispatchDecision {
  if (!model.session) {
    return reject('unknown session')
  }

  switch (command.type) {
    case 'session.create':
      // Sessions are created through SessionStore directly.
      return reject('session.create is handled by the store')

    case 'turn.start': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (model.activeTurnId) return reject('a turn is already active')
      return startTurn(
        model,
        command.text,
        command.attachments ?? [],
        ids,
        origin,
        undefined,
        command.externalSource,
      )
    }

    case 'message.enqueue': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      // Held work is delegated: it queues even on an idle session so the
      // root's concurrency gate, not this command, decides when it starts.
      if (command.hold === true) {
        return accept([
          {
            type: 'message.enqueued',
            text: command.text,
            attachments: command.attachments ?? [],
            ...(origin ? { origin } : {}),
            ...(command.externalSource ? { externalSource: command.externalSource } : {}),
            held: true,
            ...(command.priority ? { priority: command.priority } : {}),
          },
        ])
      }
      // A send that races a settle must never be lost. With no active turn the
      // message simply *is* the next turn, so decide it as one instead of
      // rejecting a command the user has no way to retry.
      if (!model.activeTurnId) {
        return startTurn(
          model,
          command.text,
          command.attachments ?? [],
          ids,
          origin,
          command.priority,
          command.externalSource,
        )
      }
      return accept([
        ...restoreEvents(model.session, origin, command.priority),
        {
          type: 'message.enqueued',
          text: command.text,
          attachments: command.attachments ?? [],
          ...(origin ? { origin } : {}),
          ...(command.externalSource ? { externalSource: command.externalSource } : {}),
          ...(command.priority ? { priority: command.priority } : {}),
        },
      ])
    }

    case 'message.steer': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (!model.activeTurnId) return reject('no active turn to steer into')
      if (findQueued(model, command.text, command.attachments ?? []) === undefined) {
        return reject('message is no longer queued')
      }
      // Whether the adapter takes the text is only known at execution time, so
      // the engine appends the dequeue — the decider gates preconditions only.
      return accept([])
    }

    case 'message.dequeue': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      const queued = findQueued(model, command.text, command.attachments ?? [])
      if (queued === undefined) return reject('message is no longer queued')
      // Echo the stored message rather than the command so the projection's
      // origin-aware match always lands (commands from the UI carry none).
      return accept([
        {
          type: 'message.dequeued',
          text: queued.text,
          attachments: queued.attachments,
          ...(queued.origin ? { origin: queued.origin } : {}),
          ...(queued.externalSource ? { externalSource: queued.externalSource } : {}),
        },
      ])
    }

    case 'turn.interrupt': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (!model.activeTurnId) return reject('no active turn to interrupt')
      return accept([
        {
          type: 'turn.settled',
          turnId: model.activeTurnId,
          stopReason: 'interrupted',
          errorMessage: null,
        },
        {
          type: 'session.status.changed',
          from: model.session.status,
          to: 'idle',
          reason: 'interrupted',
        },
      ])
    }

    case 'approval.respond': {
      if (command.expectedTurnId !== undefined && model.activeTurnId !== command.expectedTurnId)
        return reject('approval turn changed; refresh current context before answering')
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      const pending = model.pendingApprovals.find((a) => a.approvalId === command.approvalId)
      if (!pending) return reject('unknown or already-answered approval')
      // An answer naming an option this approval never offered is stale or
      // forged; journaling it would record a choice the user could not have
      // made. Pre-option clients send only the coarse decision, which has no
      // ids to check.
      if (
        command.optionId !== undefined &&
        !pending.options.some((option) => option.optionId === command.optionId)
      ) {
        return reject('option not offered by this approval')
      }
      return accept([
        {
          type: 'approval.responded',
          approvalId: command.approvalId,
          ...(command.optionId !== undefined ? { optionId: command.optionId } : {}),
          ...(command.decision !== undefined ? { decision: command.decision } : {}),
        },
      ])
    }

    case 'input.respond': {
      if (command.expectedTurnId !== undefined && model.activeTurnId !== command.expectedTurnId)
        return reject('question turn changed; refresh current context before answering')
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      // The host checks the live callback. Native background agents can ask
      // a question after the turn that started them has already settled.
      const pending = model.pendingInputs.find((i) => i.inputId === command.inputId)
      if (!pending) return reject('unknown or already-answered input')
      return accept([
        {
          type: 'input.responded',
          inputId: command.inputId,
          value: command.value,
          ...(origin ? { origin } : {}),
        },
      ])
    }

    case 'checkpoint.revert': {
      return reject(
        'Checkpoint undo has been removed. Use source control to review or restore files.',
      )
    }

    case 'session.provider.switch': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (!canSwitchProvider(model.session))
        return reject(
          'provider switching is only available to Aria and the project sessions it launched',
        )
      return accept(providerSwitch(model, command))
    }

    case 'session.provider.restart': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (model.activeTurnId !== null) return reject('wait for the current turn to finish')
      if (!sessionHasContext(model)) return accept([])
      return accept([restartedConversation(model, 'restarted')])
    }

    case 'session.update': {
      if (command.sessionId !== model.session.id) return reject('session id mismatch')
      if (command.title !== undefined && isHelmSession(model.session))
        return reject('Aria’s chat is always called Aria')
      const switched =
        command.driverKind !== undefined && command.driverKind !== model.session.driverKind
      if (switched && sessionHasContext(model)) {
        return reject(
          canSwitchProvider(model.session)
            ? 'use session.provider.switch to change the provider'
            : 'provider switching is only available to Aria and the project sessions it launched',
        )
      }
      const patch: UnstampedJournalEvent = {
        type: 'session.updated',
        ...(command.driverKind !== undefined ? { driverKind: command.driverKind } : {}),
        ...(command.modelId !== undefined ? { modelId: command.modelId } : {}),
        ...(command.permissionMode !== undefined ? { permissionMode: command.permissionMode } : {}),
        ...(command.effort !== undefined ? { effort: command.effort } : {}),
        // One provider's speeds mean nothing to another, and may cost more there.
        ...(command.speed !== undefined
          ? { speed: command.speed }
          : switched && model.session.speed
            ? { speed: null }
            : {}),
        ...(command.title !== undefined ? { title: command.title } : {}),
        ...(command.archived !== undefined ? { archived: command.archived } : {}),
        ...(command.pinned !== undefined ? { pinned: command.pinned } : {}),
      }
      return accept([patch])
    }

    case 'session.destroy':
      // Destruction bypasses the decider — the rpc layer calls the store
      // directly (journals are removed wholesale; no event survives).
      return reject('session.destroy is handled by the store')
  }
}

function providerSwitch(
  model: SessionReadModel,
  next: {
    driverKind: NonNullable<SessionReadModel['session']>['driverKind']
    modelId: string | null
    effort: string | null
  },
): UnstampedJournalEvent[] {
  const { driverKind, modelId, effort } = next
  if (driverKind === model.session?.driverKind || !sessionHasContext(model))
    return [
      {
        type: 'session.updated',
        driverKind,
        modelId,
        effort,
        ...(driverKind !== model.session?.driverKind && model.session?.speed
          ? { speed: null }
          : {}),
      },
    ]
  return [
    { type: 'session.provider.switched', driverKind, modelId, effort, ...switchPosition(model) },
  ]
}

function switchPosition(model: SessionReadModel): {
  afterTurnId: string | null
  afterMessageId: string | null
} {
  return {
    afterTurnId: model.activeTurnId ?? model.lastTurn?.turnId ?? null,
    afterMessageId:
      model.messages.findLast(
        (message) =>
          !message.origin ||
          !['completion', 'question', 'coordination'].includes(message.origin.kind),
      )?.id ?? null,
  }
}

/** The same provider and settings with a new conversation, which Ari's history is handed to. */
export function restartedConversation(
  model: SessionReadModel,
  reason: 'conversation-missing' | 'restarted',
): Extract<UnstampedJournalEvent, { type: 'session.provider.switched' }> {
  const session = model.session
  if (!session) throw new Error('a session is required to restart its conversation')
  return {
    type: 'session.provider.switched',
    driverKind: session.driverKind,
    modelId: session.modelId,
    effort: session.effort ?? null,
    ...switchPosition(model),
    reason,
  }
}

function sessionHasContext(model: SessionReadModel): boolean {
  return hasProviderContext({
    hasMessages: model.messages.length > 0,
    hasTurns: model.activeTurnId !== null || model.lastTurn !== undefined,
    providerSessionId: model.providerSessionId,
  })
}

/**
 * The one way a turn begins, shared by `turn.start` and by a `message.enqueue`
 * that found no active turn. Direct dispatches (tests, engine internals)
 * bypass zod defaults, so `attachments` is always passed resolved.
 */
function startTurn(
  model: SessionReadModel,
  text: string,
  attachments: AttachmentRef[],
  ids: DispatchIds,
  origin?: MessageOrigin,
  priority?: QueuedMessage['priority'],
  externalSource?: ExternalSource,
): DispatchDecision {
  const session = model.session
  if (!session) return reject('unknown session')
  const parts: MessagePart[] = attachments.map((a) => ({
    type: 'image',
    attachmentId: a.id,
    name: a.name,
    mimeType: a.mimeType,
    size: a.size,
  }))
  if (text.length > 0) parts.push({ type: 'text', text })
  const events: UnstampedJournalEvent[] = [
    ...restoreEvents(session, origin, priority),
    { type: 'turn.started', turnId: ids.turnId },
    {
      type: 'user.message.added',
      message: {
        id: ids.messageId,
        sessionId: session.id,
        turnId: ids.turnId,
        role: 'user',
        ...(origin ? { origin } : {}),
        ...(externalSource ? { externalSource } : {}),
        parts,
        createdAt: Date.now(),
      },
    },
    {
      type: 'session.status.changed',
      from: session.status,
      to: 'running',
      reason: null,
    },
  ]
  // Auto-title: the first prompt that asks for something names an untouched
  // session; a greeting or "continue" leaves it unnamed for the next one.
  // A spawned child already has the title its parent chose. Replacing it with
  // the prompt would throw away the only name a person sees. Aria's and a bot's
  // chats go by their own names.
  if (
    !session.parentSessionId &&
    !isCoordinatorSession(session) &&
    session.title === 'New session' &&
    !isThinPrompt(text)
  ) {
    events.push({
      type: 'session.updated',
      title: deriveSliceTitle(text),
    })
  }
  return { accepted: true, startsTurn: true, events }
}

function restoreEvents(
  session: Session,
  origin?: MessageOrigin,
  priority?: QueuedMessage['priority'],
): UnstampedJournalEvent[] {
  return session.archived &&
    (origin === undefined || origin.kind === 'human') &&
    (priority === undefined || priority === 'human')
    ? [{ type: 'session.updated', archived: false }]
    : []
}

/**
 * Matches a queued message by text and image set — the projection's own rule.
 * The origin is deliberately not part of the match: commands from the UI carry
 * none, so requiring it would make an origin-bearing row unreachable. Callers
 * that journal a dequeue must echo the returned entry's origin instead.
 */
export function findQueued(
  model: SessionReadModel,
  text: string,
  attachments: readonly AttachmentRef[],
): QueuedMessage | undefined {
  const idsOf = (ids: readonly AttachmentRef[]): string => ids.map((a) => a.id).join(',')
  const want = idsOf(attachments)
  return model.queuedMessages.find((m) => m.text === text && idsOf(m.attachments) === want)
}

function accept(events: DispatchDecision['events'], startsTurn = false): DispatchDecision {
  return startsTurn ? { accepted: true, startsTurn, events } : { accepted: true, events }
}

function reject(reason: string): DispatchDecision {
  return { accepted: false, reason, events: [] }
}

/** Derives a sidebar title from the first user prompt (max 48 chars). */
export { deriveSliceTitle as deriveTitle } from './title'

/**
 * Convenience: folds decided events onto a copy of the model so callers can
 * validate the post-state without touching the store.
 */
export function previewDispatch(
  model: SessionReadModel,
  decision: DispatchDecision,
): SessionReadModel {
  let next = model
  for (const event of decision.events) {
    next = applyEvent(next, {
      ...event,
      seq: next.lastSeq + 1,
      at: Date.now(),
      sessionId: model.session?.id ?? '',
    })
  }
  return next
}

export { initialReadModel }
