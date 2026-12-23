import { useState, type ReactNode } from 'react'
import { ChevronDown, X } from 'lucide-react'
import type { QueuedMessage } from '@ari/contracts/attachments'
import type { OutboxEntry } from '../../lib/outbox'

/** More rows than this fold into one line, so the queue never crowds out the chat. */
const MOST_ROWS = 2

/** What waits for the turn in progress, on the composer's own card. */
export function QueueTray({
  queued,
  sending,
  titleOf,
  onSendNow,
  onRemove,
}: {
  queued: readonly QueuedMessage[]
  /** Messages for the queue the computer does not list yet. */
  sending: readonly OutboxEntry[]
  titleOf?: (sessionId: string) => string | undefined
  /** Puts one into the turn in progress; absent when this computer cannot. */
  onSendNow?: (message: QueuedMessage) => Promise<void>
  onRemove?: (message: QueuedMessage) => Promise<void>
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [moving, setMoving] = useState<QueuedMessage | null>(null)
  const count = queued.length + sending.length
  if (count === 0) return null
  const folds = count > MOST_ROWS
  const act = (message: QueuedMessage, what: (message: QueuedMessage) => Promise<void>): void => {
    setMoving(message)
    void what(message).finally(() => setMoving(null))
  }
  return (
    <section aria-label="Waiting messages" className="border-b border-border px-4 py-1">
      {folds && (
        <button
          type="button"
          aria-expanded={open}
          className="flex min-h-11 w-full items-center gap-2 text-left text-[14px]"
          onClick={() => setOpen((value) => !value)}
        >
          <span className="shrink-0 font-medium tabular-nums">{count} waiting</span>
          <span className="min-w-0 flex-1 truncate text-fg-subtle">
            {open ? '' : wordsOf(queued[0]?.text ?? sending[0]?.text ?? '', 0)}
          </span>
          <ChevronDown
            size={16}
            aria-hidden
            className={`shrink-0 text-fg-subtle transition-transform ${open ? 'rotate-180' : ''}`}
          />
        </button>
      )}
      {(!folds || open) && (
        <ul className="-mr-3 max-h-48 overflow-y-auto overscroll-contain">
          {queued.map((message, index) => {
            // Another chat's words are not this user's to hurry or to throw away.
            const own = message.origin === undefined || message.origin.kind === 'human'
            const words = wordsOf(message.text, message.attachments.length)
            const sender =
              message.origin?.kind === 'session' ? titleOf?.(message.origin.sessionId) : undefined
            return (
              <li
                key={`${index}:${message.text}`}
                className={`flex min-h-11 items-center gap-2 text-[14px] transition-opacity ${own && onRemove !== undefined ? '' : 'pr-3'} ${moving === message ? 'opacity-40' : ''}`}
              >
                {index === 0 && <span className="shrink-0 font-medium text-fg-subtle">Next</span>}
                <span className="min-w-0 flex-1 truncate">
                  {!own && (
                    <span className="mr-1.5 text-fg-subtle">{sender ?? 'Another chat'}</span>
                  )}
                  {words}
                </span>
                {own && onSendNow !== undefined && (
                  <button
                    type="button"
                    aria-label={`Send now: ${words}`}
                    disabled={moving !== null}
                    className="min-h-11 shrink-0 pl-1.5 text-[13px] font-medium text-fg-muted"
                    onClick={() => act(message, onSendNow)}
                  >
                    Send now
                  </button>
                )}
                {own && onRemove !== undefined && (
                  <button
                    type="button"
                    aria-label={`Remove: ${words}`}
                    disabled={moving !== null}
                    className="flex size-11 shrink-0 items-center justify-center text-fg-subtle"
                    onClick={() => act(message, onRemove)}
                  >
                    <X size={17} strokeWidth={1.9} />
                  </button>
                )}
              </li>
            )
          })}
          {sending.map((entry) => (
            <li key={entry.key} className="flex min-h-11 items-center gap-2 pr-3 text-[14px]">
              <span className="min-w-0 flex-1 truncate text-fg-muted">
                {wordsOf(entry.text, entry.attachmentIds.length)}
              </span>
              <span role="status" className="shrink-0 text-[13px] text-fg-subtle">
                {entry.state === 'sending' ? 'Sending…' : 'Waiting its turn'}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}

function wordsOf(text: string, pictures: number): string {
  const words = text.trim()
  if (words !== '') return words
  return pictures > 1 ? `${pictures} pictures` : 'A picture'
}
