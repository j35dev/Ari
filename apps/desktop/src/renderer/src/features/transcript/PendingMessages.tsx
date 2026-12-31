import { Pencil, X } from 'lucide-react'
import type { QueuedMessage } from '@ari/contracts/attachments'
import { pendingStatus } from '@ari/contracts/pending-messages'
import { cx, iconButton, quietButton } from '../../lib/recipes'
import { ImageRow, UserBubble } from './TranscriptView'

/** A message sent to the agent that it has not read yet. */
export interface PendingMessage extends QueuedMessage {
  /** Who sent it, when it was not the person in this chat. */
  senderLabel?: string
}

interface PendingActions {
  onSend: (message: QueuedMessage) => void
  onEdit: (message: QueuedMessage) => void
  onRemove: (message: QueuedMessage) => void
}

/**
 * Where an unread message stands, under its bubble, and what can still be done
 * about it. Edit and Remove wait for the pointer over a `group/pending`, unless
 * the message needs a decision.
 */
export function PendingLine({
  message,
  running,
  onSend,
  onEdit,
  onRemove,
  className,
}: PendingActions & { message: QueuedMessage; running: boolean; className?: string }) {
  const status = pendingStatus(message, running)
  const action = cx(
    iconButton,
    'size-6',
    status.resend === undefined &&
      'opacity-0 transition-opacity focus-visible:opacity-100 group-hover/pending:opacity-100',
  )
  return (
    <div
      className={cx('flex h-6 items-center justify-end gap-0.5 text-xs text-fg-subtle', className)}
    >
      {/* An edit draft is text, so a message with images can only be removed. */}
      {message.attachments.length === 0 ? (
        <button
          type="button"
          aria-label="Edit unread message"
          title="Edit"
          onClick={() => onEdit(message)}
          className={action}
        >
          <Pencil size={13} aria-hidden />
        </button>
      ) : null}
      <button
        type="button"
        aria-label="Remove unread message"
        title="Remove"
        onClick={() => onRemove(message)}
        className={action}
      >
        <X size={13} aria-hidden />
      </button>
      {status.resend ? (
        <button
          type="button"
          onClick={() => onSend(message)}
          className={cx(quietButton, 'h-6 px-2 text-xs')}
        >
          {status.resend}
        </button>
      ) : null}
      <span role="status" title={status.hint} className="ms-1 pe-1">
        {status.label}
      </span>
    </div>
  )
}

/**
 * Your messages that have not reached the agent, as bubbles under the live
 * reply. Each one joins the conversation once the agent reads it.
 */
export function PendingMessages({
  messages,
  running,
  onSend,
  onEdit,
  onRemove,
}: PendingActions & { messages: readonly PendingMessage[]; running: boolean }) {
  if (messages.length === 0) return null
  return (
    <ul className="ari-chat-column" aria-label="Messages the agent has not read yet">
      {messages.map((message, index) => {
        // Ari's own hand-offs are only announced; they are not the person's to change.
        if (message.senderLabel)
          return (
            <li
              key={message.id ?? index}
              title={message.text}
              className="mt-2 truncate text-right text-xs text-fg-subtle"
            >
              {message.senderLabel} · {pendingStatus(message, running).label.toLowerCase()}
            </li>
          )
        return (
          <li
            key={message.id ?? index}
            className="group/pending"
            data-delivery={message.delivery ?? 'waiting'}
          >
            {message.attachments.length > 0 ? (
              <ImageRow
                images={message.attachments.map(({ id, ...image }) => ({
                  attachmentId: id,
                  ...image,
                }))}
                right
              />
            ) : null}
            {message.text ? (
              <div data-prompt={message.attachments.length > 0 ? 'more' : undefined}>
                <UserBubble text={message.text} />
              </div>
            ) : null}
            <PendingLine
              message={message}
              running={running}
              onSend={onSend}
              onEdit={onEdit}
              onRemove={onRemove}
              className="-mt-3 mb-4"
            />
          </li>
        )
      })}
    </ul>
  )
}
