import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, GitPullRequest, MessageSquare, X } from 'lucide-react'
import type { RoomSnapshot } from '@ari/contracts/rooms'
import type { RoomCommand } from './RoomContent'
import { memberName, providerNames } from './room-presentation'

export type RoomTarget = { taskId?: string; draftId?: string }
interface Props {
  room: RoomSnapshot
  target: RoomTarget
  onTarget: (target: RoomTarget) => void
  openDraft: (id: string) => void
  command: RoomCommand
  disabled: boolean
}
const time = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' })
const day = new Intl.DateTimeFormat(undefined, { month: 'long', day: 'numeric', year: 'numeric' })

export function RoomConversation({ room, target, onTarget, openDraft, command, disabled }: Props) {
  const [message, setMessage] = useState('')
  const scroll = useRef<HTMLDivElement>(null)
  const atBottom = useRef(true)
  const lastId = room.messages.at(-1)?.id
  useLayoutEffect(() => {
    if (atBottom.current && scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
  }, [lastId])

  return (
    <div className="room-conversation">
      <div
        className="room-transcript"
        ref={scroll}
        onScroll={(e) => {
          const pane = e.currentTarget
          atBottom.current = pane.scrollHeight - pane.clientHeight - pane.scrollTop < 100
        }}
        aria-label="Room messages"
        role="log"
      >
        {room.messages.length === 0 && (
          <div className="room-empty">
            <MessageSquare size={24} />
            <h2>Start a conversation</h2>
            <p>Ask a question, share a draft, or direct a message to a task’s agent.</p>
          </div>
        )}
        {room.messages.map((row, index) => {
          const sender = memberName(room, row.memberId)
          const senderTask = room.tasks.find((task) => task.id === row.agentTaskId)
          const recipient = room.tasks.find((task) => task.id === row.toTaskId)
          const draft = room.drafts.find((entry) => entry.id === row.draftId)
          const previous = room.messages[index - 1]
          const today = day.format(row.at)
          return (
            <div key={row.id}>
              {(!previous || day.format(previous.at) !== today) && (
                <div className="room-day">{today}</div>
              )}
              <article className="room-message">
                <span className="room-avatar" aria-hidden>
                  {sender.slice(0, 1).toUpperCase()}
                </span>
                <div>
                  <div className="room-byline">
                    <strong>{sender}</strong>
                    {row.agentTaskId && (
                      <small className="room-agent-badge">
                        {senderTask?.driver
                          ? (providerNames[senderTask.driver] ?? senderTask.driver)
                          : 'Agent'}
                      </small>
                    )}
                    <time dateTime={new Date(row.at).toISOString()}>{time.format(row.at)}</time>
                  </div>
                  {row.kind === 'changes_requested' ? (
                    <small className="room-review-note">Changes requested</small>
                  ) : (
                    recipient && <small className="room-muted">To {recipient.title}</small>
                  )}
                  <p>{row.text}</p>
                  {draft && (
                    <button
                      type="button"
                      className="room-reference"
                      onClick={() => openDraft(draft.id)}
                    >
                      <GitPullRequest size={14} />
                      {draft.title}
                      <code>{draft.commit.slice(0, 7)}</code>
                    </button>
                  )}
                </div>
              </article>
            </div>
          )
        })}
      </div>
      <form
        className="room-composer"
        onSubmit={(e) => {
          e.preventDefault()
          if (disabled || !message.trim()) return
          void command({
            op: 'message',
            text: message,
            ...(target.taskId ? { toTaskId: target.taskId } : {}),
            ...(target.draftId ? { draftId: target.draftId } : {}),
          }).then((sent) => {
            if (sent) {
              setMessage('')
              atBottom.current = true
              if (scroll.current) scroll.current.scrollTop = scroll.current.scrollHeight
            }
          })
        }}
      >
        <textarea
          aria-label="Room message"
          value={message}
          onChange={(e) => setMessage(e.target.value)}
          maxLength={6000}
          placeholder="Message the room…"
          onKeyDown={(e) => {
            if ((e.ctrlKey || e.metaKey) && e.key === 'Enter' && !disabled) {
              e.preventDefault()
              e.currentTarget.form?.requestSubmit()
            }
          }}
        />
        <div className="room-composer-tools">
          <select
            aria-label="Message recipient"
            value={target.taskId ?? ''}
            onChange={(e) =>
              onTarget({
                ...(target.draftId ? { draftId: target.draftId } : {}),
                ...(e.target.value ? { taskId: e.target.value } : {}),
              })
            }
          >
            <option value="">Everyone</option>
            {room.tasks.map((task) => (
              <option value={task.id} key={task.id}>
                {task.title}
              </option>
            ))}
          </select>
          {!!room.drafts.length && (
            <select
              aria-label="Attach draft"
              value={target.draftId ?? ''}
              onChange={(e) =>
                onTarget({
                  ...(target.taskId ? { taskId: target.taskId } : {}),
                  ...(e.target.value ? { draftId: e.target.value } : {}),
                })
              }
            >
              <option value="">Attach draft</option>
              {room.drafts.map((draft) => (
                <option value={draft.id} key={draft.id}>
                  {draft.title}
                </option>
              ))}
            </select>
          )}
          {(target.taskId || target.draftId) && (
            <button
              type="button"
              className="room-icon"
              title="Clear message context"
              aria-label="Clear message context"
              onClick={() => onTarget({})}
            >
              <X size={14} />
            </button>
          )}
          <button
            type="submit"
            className="room-button room-primary room-send"
            disabled={disabled || !message.trim()}
            title="Send message"
          >
            <ArrowUp size={16} /> Send
          </button>
        </div>
      </form>
    </div>
  )
}
