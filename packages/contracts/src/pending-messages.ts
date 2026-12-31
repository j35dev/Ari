import type { AttachmentRef, MessageDelivery, QueuedMessage } from './attachments'
import type { JournalEvent } from './events'

/** Messages the agent has not read: the queue, and what waits for the person to decide. */
export interface PendingMessages {
  queued: readonly QueuedMessage[]
  unsent: readonly QueuedMessage[]
}

type MessageEvent<T extends JournalEvent['type']> = Omit<
  Extract<JournalEvent, { type: T }>,
  'seq' | 'at' | 'sessionId'
>

const imagesOf = (images: readonly { id: string }[]): string => images.map(({ id }) => id).join()

/**
 * Folds one event into the pending messages, for the engine and every client.
 * Returns the same object when the event changes nothing.
 */
export function foldPending(
  pending: PendingMessages,
  event:
    | MessageEvent<'message.enqueued'>
    | MessageEvent<'message.dequeued'>
    | MessageEvent<'user.message.added'>,
): PendingMessages {
  const { queued, unsent } = pending
  if (event.type === 'message.enqueued')
    return {
      queued: [
        ...queued,
        {
          text: event.text,
          // Pre-attachment journals carry no attachments field.
          attachments: event.attachments ?? [],
          ...(event.id ? { id: event.id } : {}),
          ...(event.delivery ? { delivery: event.delivery } : {}),
          ...(event.origin ? { origin: event.origin } : {}),
          ...(event.externalSource ? { externalSource: event.externalSource } : {}),
          ...(event.held === true ? { held: true } : {}),
          ...(event.priority ? { priority: event.priority } : {}),
        },
      ],
      unsent,
    }
  if (event.type === 'user.message.added') {
    // In the chat it is no longer pending, whichever of the two events comes first.
    const without = (list: readonly QueuedMessage[]): readonly QueuedMessage[] =>
      list.some(({ id }) => id === event.message.id)
        ? list.filter(({ id }) => id !== event.message.id)
        : list
    const next = { queued: without(queued), unsent: without(unsent) }
    return next.queued === queued && next.unsent === unsent ? pending : next
  }
  const matches = (message: QueuedMessage): boolean =>
    event.id !== undefined
      ? message.id === event.id
      : // The oldest entry with the same words, sender and images; dequeues
        // from before attachments match on the words alone.
        message.text === event.text &&
        JSON.stringify(message.origin) === JSON.stringify(event.origin) &&
        (event.externalSource === undefined ||
          message.externalSource?.requestId === event.externalSource.requestId) &&
        (event.attachments === undefined ||
          imagesOf(message.attachments) === imagesOf(event.attachments))
  const at = queued.findIndex(matches)
  if (at < 0) {
    const held = unsent.findIndex(matches)
    return held < 0 ? pending : { queued, unsent: unsent.toSpliced(held, 1) }
  }
  const { delivery } = event
  if (delivery === undefined) return { queued: queued.toSpliced(at, 1), unsent }
  const moved = { ...queued[at]!, delivery }
  return delivery === 'sending' || delivery === 'waiting'
    ? { queued: queued.toSpliced(at, 1, moved), unsent }
    : { queued: queued.toSpliced(at, 1), unsent: [...unsent, moved] }
}

/**
 * The pending message a person means. Older clients name no id, so the words and
 * images identify it; the sender is not part of the match, as clients send none.
 */
export function findPending(
  { queued, unsent }: PendingMessages,
  wanted: { messageId?: string; text: string; attachments?: readonly AttachmentRef[] },
): QueuedMessage | undefined {
  const all = [...queued, ...unsent]
  return wanted.messageId !== undefined
    ? all.find(({ id }) => id === wanted.messageId)
    : all.find(
        ({ text, attachments }) =>
          text === wanted.text && imagesOf(attachments) === imagesOf(wanted.attachments ?? []),
      )
}

const STATUS: Record<MessageDelivery, PendingStatus> = {
  sending: { label: 'Sending', hint: 'The agent reads this at its next step' },
  waiting: { label: 'Will run next', hint: 'Starts when the current turn ends' },
  stopped: { label: 'Not sent', hint: 'The turn ended before the agent read this', resend: 'Send' },
  uncertain: {
    label: 'May not have arrived',
    hint: 'The connection ended before the agent confirmed this',
    resend: 'Send again',
  },
}

export interface PendingStatus {
  label: string
  /** What the label means, for a tooltip. */
  hint: string
  /** The action that sends it, when nothing else will. */
  resend?: string
}

/** What every surface says about a message the agent has not read. */
export function pendingStatus(
  { delivery }: Pick<QueuedMessage, 'delivery'>,
  running: boolean,
): PendingStatus {
  // Saved by an older Ari, with no turn left for it to follow.
  if (delivery === undefined && !running)
    return { ...STATUS.waiting, hint: 'Starts after your next message', resend: 'Send' }
  return STATUS[delivery ?? 'waiting']
}
