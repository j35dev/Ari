import { memo, useEffect, useMemo, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import type { Message } from '@ari/contracts/message'
import { parseSlashCommand } from '@ari/contracts/slash-commands'
import type { z } from 'zod'
import type { remoteAttachmentSchema } from '@ari/contracts/remote'
import { Markdown } from '../../components/Markdown'
import { useApp } from '../../lib/app-state'
import { changedFiles, changedLine } from '../../lib/changed-files'
import { formatClock } from '../../lib/format'
import { conversationBlocks, conversationParts } from '../../lib/conversation-parts'
import { ActivityRun } from './ActivityRun'
import { BotCard, cardSegments, useBotCards } from '../bots/BotCard'
import type { OutboxEntry } from './Composer'
import { WorkingIndicator } from './WorkingIndicator'

/** A pause this long between messages is worth marking with the time. */
const PAUSE_MS = 10 * 60 * 1000

/** The user's words in bubbles, the agent's unboxed, and its work as one-line steps between. */
export function Conversation({
  messages,
  sessionId,
  running = false,
  workingSince,
  onOpenChanges,
  titleOf,
  onOpenSession,
  outbox = null,
}: {
  messages: Message[]
  sessionId: string
  /** Whether the agent is working, which keeps its newest run of steps open. */
  running?: boolean
  /** When the turn in progress began. */
  workingSince?: number
  /** Shows what the session changed; without it a finished turn does not name its files. */
  onOpenChanges?: () => void
  /** The current title of another session, for naming who sent a relayed message. */
  titleOf?: (sessionId: string) => string | undefined
  onOpenSession?: (sessionId: string) => void
  /** A message sent from this phone that the conversation does not show yet. */
  outbox?: OutboxEntry | null
}): ReactNode {
  const changes = useMemo(() => changesByTurn(messages, running), [messages, running])
  if (messages.length === 0 && outbox === null && !running)
    return (
      <div className="pt-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.04em] [word-spacing:0.07em]">
          What should we work on?
        </h2>
        <p className="mt-1.5 text-[16px] text-fg-muted">It happens on your computer.</p>
      </div>
    )
  return (
    <>
      <ol className="space-y-5">
        {messages.map((message, index) => {
          const previous = messages[index - 1]
          return (
            <MessageItem
              key={message.id}
              message={message}
              sessionId={sessionId}
              showTime={previous === undefined || message.createdAt - previous.createdAt > PAUSE_MS}
              active={running && index === messages.length - 1}
              changed={changes.get(message.id) ?? null}
              onOpenChanges={onOpenChanges}
              titleOf={titleOf}
              onOpenSession={onOpenSession}
            />
          )
        })}
        {outbox !== null && <Outgoing entry={outbox} />}
      </ol>
      {running && (
        <WorkingIndicator {...(workingSince === undefined ? {} : { since: workingSince })} />
      )}
    </>
  )
}

/** For the last reply of each finished turn, the files that turn changed, in words. */
function changesByTurn(messages: readonly Message[], running: boolean): Map<string, string> {
  const lines = new Map<string, string>()
  let files = new Set<string>()
  let last: Message | null = null
  const close = (): void => {
    const line = changedLine([...files])
    if (last !== null && line !== null) lines.set(last.id, line)
    files = new Set()
    last = null
  }
  for (const message of messages) {
    if (message.role === 'user') close()
    if (message.role !== 'assistant') continue
    for (const file of changedFiles(message)) files.add(file)
    last = message
  }
  if (!running) close()
  return lines
}

/** The phone's own message, before the computer's copy arrives. */
function Outgoing({ entry }: { entry: OutboxEntry }): ReactNode {
  return (
    <li
      data-role="user"
      data-outbox={entry.state}
      className="flex w-full min-w-0 flex-col items-end"
    >
      <div
        className={`message-bubble max-w-[85%] rounded-[20px] bg-surface-2 px-3.5 py-2.5 transition-opacity ${entry.state === 'sending' ? 'opacity-70' : ''}`}
      >
        <p className="whitespace-pre-wrap break-words text-[16px] leading-[1.45]">{entry.text}</p>
      </div>
      <p
        role="status"
        className={`mt-1 text-[11px] ${entry.state === 'uncertain' ? 'text-warning' : 'text-fg-subtle'}`}
      >
        {entry.state === 'sending'
          ? 'Sending…'
          : entry.state === 'accepted'
            ? 'Sent'
            : 'Not confirmed. Check its receipt below before sending again.'}
      </p>
    </li>
  )
}

const MessageItem = memo(function MessageItem({
  message,
  sessionId,
  showTime,
  active,
  changed,
  onOpenChanges,
  titleOf,
  onOpenSession,
}: {
  message: Message
  sessionId: string
  showTime: boolean
  /** The newest message while the agent works: its last block is still streaming. */
  active: boolean
  /** The files the turn this message ends has changed. */
  changed: string | null
  onOpenChanges: (() => void) | undefined
  titleOf: ((sessionId: string) => string | undefined) | undefined
  onOpenSession: ((sessionId: string) => void) | undefined
}): ReactNode {
  const presentation = useMemo(() => conversationParts(message.parts), [message.parts])
  const blocks = useMemo(() => conversationBlocks(presentation.parts), [presentation])
  const user = message.role === 'user'
  // The parent agent still receives these wakes. They are not part of the chat.
  if (
    user &&
    (message.origin?.kind === 'completion' ||
      message.origin?.kind === 'question' ||
      message.origin?.kind === 'coordination')
  )
    return null
  const sender = message.origin?.kind === 'session' ? message.origin.sessionId : null
  const senderTitle = sender === null ? undefined : titleOf?.(sender)
  return (
    <li
      data-role={message.role}
      className={user ? 'flex w-full min-w-0 flex-col items-end' : 'w-full min-w-0'}
    >
      {showTime && (
        <time
          dateTime={new Date(message.createdAt).toISOString()}
          className="mb-3 block w-full text-center text-[11px] text-fg-subtle"
        >
          {formatClock(message.createdAt)}
        </time>
      )}
      {sender !== null &&
        (senderTitle !== undefined && onOpenSession !== undefined ? (
          <button
            type="button"
            className="mb-1 min-h-6 text-[11px] text-fg-subtle"
            onClick={() => onOpenSession(sender)}
          >
            From {senderTitle}
          </button>
        ) : (
          <p className="mb-1 text-[11px] text-fg-subtle">
            From {senderTitle ?? 'a linked session'}
          </p>
        ))}
      {message.role === 'system' && <p className="mb-1 text-[11px] text-fg-subtle">System</p>}
      <div
        className={
          user ? 'message-bubble max-w-[85%] rounded-[20px] bg-surface-2 px-3.5 py-2.5' : 'min-w-0'
        }
      >
        {blocks.map((block, position) =>
          block.kind === 'content' ? (
            <Part
              key={`${message.id}:${block.sourceIndex}`}
              part={block.part}
              user={user}
              sessionId={sessionId}
              streaming={active && !user && position === blocks.length - 1}
            />
          ) : (
            <ActivityRun
              key={`${message.id}:${block.sourceIndex}`}
              parts={block.parts}
              live={active && position === blocks.length - 1}
            />
          ),
        )}
      </div>
      {message.role === 'assistant' && !active && (
        <div className="-mb-2 flex min-w-0 items-center gap-1">
          {changed !== null && onOpenChanges !== undefined && (
            <button
              type="button"
              className="flex min-h-11 min-w-0 items-center gap-1 text-left text-[14px] text-fg-muted"
              onClick={onOpenChanges}
            >
              <span className="min-w-0 truncate">
                Changed <span className="font-medium text-fg">{changed}</span>
              </span>
              <ChevronRight size={15} aria-hidden className="shrink-0 text-fg-subtle" />
            </button>
          )}
          {presentation.copyText.trim() !== '' && (
            <CopyMessage text={presentation.copyText} aside={changed !== null} />
          )}
        </div>
      )}
    </li>
  )
})

function Part({
  part,
  user = false,
  sessionId,
  streaming,
}: {
  part: Extract<Message['parts'][number], { type: 'text' | 'image' }>
  user?: boolean
  sessionId: string
  streaming: boolean
}): ReactNode {
  if (part.type === 'text') {
    const command = user ? parseSlashCommand(part.text) : null
    if (command) return <CommandChip name={command.name} args={command.args} />
    if (!user && NOTICE_MARKER.test(part.text))
      return <Notice text={part.text.replace(NOTICE_MARKER, '')} />
    if (!user) return <AgentText text={part.text} streaming={streaming} />
    return <Markdown text={part.text} streaming={streaming} />
  }
  return <ImageAttachment sessionId={sessionId} id={part.attachmentId} name={part.name} />
}
/** An agent's words; in a bot's chat, the work it hands over is drawn as cards. */
function AgentText({ text, streaming }: { text: string; streaming: boolean }): ReactNode {
  const cards = useBotCards()
  const segments = useMemo(
    () => (cards === null ? null : cardSegments(text, cards.platform, streaming)),
    [cards, text, streaming],
  )
  if (cards === null || segments === null || segments.every((segment) => segment.kind === 'text'))
    return <Markdown text={text} streaming={streaming} />
  return segments.map((segment, index) =>
    segment.kind === 'text' ? (
      <Markdown key={index} text={segment.text} streaming={streaming} />
    ) : (
      <BotCard key={`${index}:${segment.card.id}`} card={segment.card} cards={cards} />
    ),
  )
}
/** What Ari or a command reported, marked by the engine with a leading ℹ. */
const NOTICE_MARKER = /^\s*ℹ\s?/
const FOLD_CHARS = 400

/** A slash command the user sent: its name, then its arguments, folded when long. */
function CommandChip({ name, args }: { name: string; args: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const long = args.length > FOLD_CHARS || args.includes('\n')
  return (
    <p data-slash-command={name} className="whitespace-pre-wrap break-words text-[14px]">
      <span className="font-medium">/{name}</span>
      {args ? (
        <span className="text-fg-muted">
          {' '}
          {long && !open ? `${args.slice(0, FOLD_CHARS).split('\n')[0]}…` : args}
        </span>
      ) : null}
      {long ? (
        <button
          type="button"
          className="ml-1.5 text-[12px] text-fg-subtle underline"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </p>
  )
}

/** A notice row: muted, wrapped, and folded past a few lines. */
function Notice({ text }: { text: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const body = text.trim()
  const long = body.length > FOLD_CHARS || body.split('\n').length > 6
  return (
    <div role="note" className="my-1 text-[13px] text-fg-muted">
      <p className="whitespace-pre-wrap break-words [overflow-wrap:anywhere]">
        {long && !open ? `${body.split('\n').slice(0, 6).join('\n').slice(0, FOLD_CHARS)}…` : body}
      </p>
      {long ? (
        <button
          type="button"
          className="mt-0.5 text-[12px] text-fg-subtle underline"
          onClick={() => setOpen((value) => !value)}
        >
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </div>
  )
}

function CopyMessage({ text, aside }: { text: string; aside: boolean }): ReactNode {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  return (
    <button
      type="button"
      aria-label="Copy reply"
      className={`flex size-11 shrink-0 items-center justify-center text-fg-subtle ${aside ? 'ml-auto -mr-3' : '-ml-3'}`}
      onClick={() => {
        void navigator.clipboard
          .writeText(text)
          .then(() => setState('copied'))
          .catch(() => setState('failed'))
      }}
    >
      {state === 'copied' ? <Check size={15} /> : <Copy size={15} />}
      {state === 'failed' && <span className="sr-only">Clipboard unavailable</span>}
    </button>
  )
}
function ImageAttachment({
  sessionId,
  id,
  name,
}: {
  sessionId: string
  id: string
  name: string
}): ReactNode {
  const app = useApp()
  const [image, setImage] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  useEffect(() => {
    const session = app.session
    if (session === null || !session.supports('attachments.read')) return
    let cancelled = false
    void session
      .query<z.infer<typeof remoteAttachmentSchema>>('attachments.read', {
        sessionId,
        attachmentId: id,
      })
      .then((result) => {
        if (cancelled) return
        if (result.attachment === null) {
          setFailure(result.error ?? 'Image unavailable')
          return
        }
        if (
          !['image/png', 'image/jpeg', 'image/gif', 'image/webp'].includes(
            result.attachment.mimeType,
          )
        ) {
          setFailure('Unsupported image format')
          return
        }
        setImage(`data:${result.attachment.mimeType};base64,${result.attachment.dataBase64}`)
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(error instanceof Error ? error.message : 'Image unavailable')
      })
    return () => {
      cancelled = true
    }
  }, [app.session, sessionId, id])
  return image === null ? (
    <p className="py-2 text-xs text-fg-muted">
      {failure === null ? `Loading ${name}…` : `${name}: ${failure}`}
    </p>
  ) : (
    <figure className="my-2">
      <img
        src={image}
        alt={name}
        loading="lazy"
        className="max-h-96 max-w-full rounded-xl border border-border object-contain"
      />
      <figcaption className="mt-1 text-[11px] text-fg-subtle">{name}</figcaption>
    </figure>
  )
}
