import { journalEventSchema } from '@ari/contracts/events'
import type { MessageOrigin, MessagePart } from '@ari/contracts/message'
import { REMOTE_AGENT_EVENTS, REMOTE_PARENT_ID } from '@ari/contracts/remote'
import type { SessionReadModel, UnstampedEvent } from '@ari/engine/projection'

export type CopiedEntry =
  | { kind: 'event'; remoteSeq: number; event: UnstampedEvent }
  /** `ari parent message`, for whoever this agent works for here. */
  | { kind: 'message'; remoteSeq: number; messageId: string; text: string }
  /** A task of whoever this agent works for was taken off the queue there before it began. */
  | { kind: 'dropped'; remoteSeq: number }

/**
 * One entry of a machine's journal as it may stand in the copy of that chat
 * here, or null when it may not. The machine is not trusted: it can fill its
 * own chat and nothing else, so names of sessions, files and attachments of
 * this PC never pass, and a message counts as the parent's or the user's only
 * when this PC sent it.
 */
export function copiedEntry(raw: unknown, model: SessionReadModel): CopiedEntry | null {
  const parsed = journalEventSchema.safeParse(raw)
  const childId = model.session?.id
  if (!parsed.success || childId === undefined) return null
  if (!(REMOTE_AGENT_EVENTS as readonly string[]).includes(parsed.data.type)) return null
  const { seq: remoteSeq, at: _at, sessionId: _sessionId, remoteSeq: _seq, ...event } = parsed.data
  const copied = (next: UnstampedEvent): CopiedEntry => ({
    kind: 'event',
    remoteSeq,
    event: { ...next, remoteSeq },
  })
  switch (event.type) {
    case 'user.message.added': {
      const { id, turnId, parts, createdAt, origin } = event.message
      if (model.messages.some((message) => message.id === id)) return null
      return copied({
        type: event.type,
        message: {
          id,
          sessionId: childId,
          turnId,
          role: 'user',
          parts: parts.map(ownPart),
          createdAt,
          ...sender(model, id, origin),
        },
      })
    }
    case 'assistant.parts.appended':
      return copied({
        type: event.type,
        messageId: event.messageId,
        parts: event.parts.map(ownPart),
      })
    case 'background.task.parts.appended':
      return copied({ ...event, parts: event.parts.map(ownPart) })
    case 'approval.requested':
    case 'approval.responded':
      // Ids with this prefix stand for Ari's own approvals on this PC.
      return event.approvalId.startsWith('ari_') ? null : copied(event)
    case 'input.responded': {
      const { origin: _origin, ...answer } = event
      return copied(answer)
    }
    case 'message.dequeued': {
      if (event.id === undefined) return null
      const waiting = model.queuedMessages.find((message) => message.id === event.id)
      // The message itself often comes first, which takes it off the queue here. An
      // open chat still needs this entry, as it may not have seen the other one.
      const said = model.messages.find((message) => message.id === event.id)
      if (!waiting && said?.role !== 'user') return null
      if (waiting?.held && !said) return { kind: 'dropped', remoteSeq }
      const origin = (waiting ?? said)?.origin
      return copied({
        type: event.type,
        id: event.id,
        text: waiting?.text ?? '',
        attachments: waiting?.attachments ?? [],
        ...(event.delivery ? { delivery: event.delivery } : {}),
        ...(origin ? { origin } : {}),
      })
    }
    case 'coordination.updated': {
      const { message } = event
      if (message.recipientSessionId === REMOTE_PARENT_ID)
        return message.text.trim() === ''
          ? null
          : { kind: 'message', remoteSeq, messageId: message.messageId, text: message.text }
      const sent = noteFromHere(model, message.messageId)
      // Only what it did with a note of this PC, and only forwards.
      if (!sent || sent.status === 'consumed' || sent.status === message.status) return null
      if (message.status !== 'delivered' && message.status !== 'consumed') return null
      return copied({
        type: event.type,
        message: {
          ...sent,
          status: message.status,
          turnId: message.turnId,
          consumedAt: message.consumedAt,
        },
      })
    }
    case 'turn.settled':
      // Each of these is a report to the parent, so there is one for a turn and no more.
      return event.turnId === model.activeTurnId ? copied(event) : null
    case 'usage.recorded':
      // A negative price would make room in the budget of the work here.
      return copied({ ...event, costUsd: (event.costUsd ?? 0) < 0 ? null : event.costUsd })
    default:
      return copied(event)
  }
}

/** Who a message is from: this PC knows for its own, and any other was typed at the machine. */
function sender(
  model: SessionReadModel,
  id: string,
  origin: MessageOrigin | undefined,
): { origin?: MessageOrigin } {
  const childId = model.session!.id
  const waiting = model.queuedMessages.find((message) => message.id === id)
  if (waiting) return waiting.origin ? { origin: waiting.origin } : {}
  const note = noteFromHere(model, id)
  if (note) return { origin: { kind: 'session', sessionId: note.senderSessionId } }
  // Ari there went on with the same work: a helper of the agent finished, or a note reached it.
  if (origin?.kind === 'completion') return { origin: { kind: 'completion', sessionIds: [childId] } }
  if (origin?.kind === 'coordination')
    return {
      origin: {
        kind: 'coordination',
        deliveryId: origin.deliveryId,
        messageIds: origin.messageIds,
      },
    }
  return {}
}

/** The id is the machine's word, so it may name something every object has. */
function noteFromHere(model: SessionReadModel, id: string) {
  return model.inbox && Object.hasOwn(model.inbox, id) ? model.inbox[id] : undefined
}

/** An attachment id of another machine could name a file of this one. */
function ownPart(part: MessagePart): MessagePart {
  return part.type === 'image' ? { type: 'text', text: `[Image on the machine: ${part.name}]` } : part
}
