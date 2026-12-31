import { memo, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import type { QueuedMessage } from '@ari/contracts/attachments'
import type { Message } from '@ari/contracts/message'
import { pendingStatus } from '@ari/contracts/pending-messages'
import { parseSlashCommand } from '@ari/contracts/slash-commands'
import { Markdown } from '../../components/Markdown'
import { chatPictures, PictureShelf, type Picture } from '../../lib/chat-pictures'
import { changedFiles, changedLine } from '../../lib/changed-files'
import { formatClock } from '../../lib/format'
import { activitySteps } from '../../lib/activity'
import { answerAt, joinReplies, NOTICE_MARKER, presentationOf, type Joined } from '../../lib/turns'
import { ActivityRun, FoldLine } from './ActivityRun'
import { BotCard, cardSegments, useBotCards } from '../bots/BotCard'
import { ChatFilesContext, useChatFiles, type ChatFiles } from '../media/chat-files'
import { AttachedPicture } from '../media/ChatPicture'
import { ImageViewer } from '../media/ImageViewer'
import type { OutboxEntry } from '../../lib/outbox'
import { WorkingIndicator } from './WorkingIndicator'

/** A pause this long between messages is worth marking with the time. */
const PAUSE_MS = 10 * 60 * 1000
const NOTHING: readonly never[] = []

/** The user's words in bubbles, the agent's unboxed, and its work as one-line steps between. */
export function Conversation({
  messages,
  sessionId,
  running = false,
  workingSince,
  onOpenChanges,
  titleOf,
  onOpenSession,
  pending = NOTHING,
  onPending,
  outgoing = NOTHING,
  onSendAgain,
  onRemoveOutgoing,
  following,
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
  /** Messages sent from this phone that the conversation does not show yet. */
  outgoing?: readonly OutboxEntry[]
  /** What the computer holds for the agent, which has not read it yet. */
  pending?: readonly QueuedMessage[]
  /** What the user can do about one of them; absent when this computer cannot. */
  onPending?: PendingActions
  /** Sends one nobody could confirm once more, because the user asked. */
  onSendAgain?: (entry: OutboxEntry) => void
  onRemoveOutgoing?: (entry: OutboxEntry) => void
  /** Whether the newest words are being followed; someone reading further up keeps their place. */
  following?: () => boolean
}): ReactNode {
  const [joined] = useState<Joined>(() => new Map())
  const replies = useMemo(() => joinReplies(messages, joined), [messages, joined])
  const changes = useMemo(() => changesByTurn(replies, running), [replies, running])
  const last = replies.at(-1)
  // The line of the step in progress is the sign of work; a second one under it says nothing.
  const stepping =
    last?.role === 'assistant' && presentationOf(last).blocks.at(-1)?.kind === 'activity'
  const { files, viewer } = usePictures(messages, sessionId)
  if (messages.length === 0 && outgoing.length === 0 && pending.length === 0 && !running)
    return (
      <div className="pt-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.04em] [word-spacing:0.07em]">
          What should we work on?
        </h2>
        <p className="mt-1.5 text-[16px] text-fg-muted">It happens on your computer.</p>
      </div>
    )
  return (
    <ChatFilesContext value={files}>
      <ol className="space-y-5">
        {replies.map((message, index) => {
          const previous = replies[index - 1]
          return (
            <MessageItem
              key={message.id}
              message={message}
              showTime={previous === undefined || message.createdAt - previous.createdAt > PAUSE_MS}
              active={running && index === replies.length - 1}
              since={running && index === replies.length - 1 ? workingSince : undefined}
              following={following}
              changed={changes.get(message.id) ?? null}
              onOpenChanges={onOpenChanges}
              titleOf={titleOf}
              onOpenSession={onOpenSession}
            />
          )
        })}
        {pending.map((message, index) => (
          <Pending
            key={message.id ?? `${String(index)}:${message.text}`}
            message={message}
            running={running}
            files={files}
            titleOf={titleOf}
            {...onPending}
          />
        ))}
        {outgoing.map((entry) => (
          <Outgoing
            key={entry.key}
            entry={entry}
            files={files}
            onAgain={onSendAgain}
            onRemove={onRemoveOutgoing}
          />
        ))}
      </ol>
      {running && !stepping && (
        <WorkingIndicator {...(workingSince === undefined ? {} : { since: workingSince })} />
      )}
      {viewer}
    </ChatFilesContext>
  )
}

/** The chat's pictures, each fetched once, and the viewer over them while one is open. */
function usePictures(
  messages: readonly Message[],
  sessionId: string,
): { files: ChatFiles; viewer: ReactNode } {
  const [shelf] = useState(() => new PictureShelf())
  useEffect(() => () => shelf.clear(), [shelf])
  const [open, setOpen] = useState<{ pictures: Picture[]; start: number } | null>(null)
  const latest = useRef(messages)
  useEffect(() => {
    latest.current = messages
  })
  // Stable while words stream in, so a reply being written redraws only itself.
  const files = useMemo<ChatFiles>(
    () => ({
      sessionId,
      shelf,
      openPicture: (picture) => {
        const pictures = chatPictures(latest.current)
        const start = pictures.findIndex((entry) => entry.key === picture.key)
        setOpen(start < 0 ? { pictures: [picture], start: 0 } : { pictures, start })
      },
    }),
    [sessionId, shelf],
  )
  const close = useCallback(() => setOpen(null), [])
  return {
    files,
    viewer: open !== null && <ImageViewer files={files} {...open} onClose={close} />,
  }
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

export interface PendingActions {
  onSend?: (message: QueuedMessage) => void
  onEdit?: (message: QueuedMessage) => void
  onRemove?: (message: QueuedMessage) => void
}

/** A message on the computer that the agent has not read. */
function Pending({
  message,
  running,
  files,
  titleOf,
  onSend,
  onEdit,
  onRemove,
}: PendingActions & {
  message: QueuedMessage
  running: boolean
  files: ChatFiles
  titleOf: ((sessionId: string) => string | undefined) | undefined
}): ReactNode {
  const status = pendingStatus(message, running)
  const { origin } = message
  // Another chat's words are not this user's to hurry or to throw away.
  if (origin !== undefined && origin.kind !== 'human')
    return (
      <li className="truncate text-right text-[13px] text-fg-subtle">
        {(origin.kind === 'session' ? titleOf?.(origin.sessionId) : undefined) ?? 'Another chat'} ·{' '}
        {status.label.toLowerCase()}
      </li>
    )
  const action = 'min-h-11 px-2 text-[13px] font-medium text-fg-muted'
  return (
    <li
      data-role="user"
      data-delivery={message.delivery ?? 'waiting'}
      className="flex w-full min-w-0 flex-col items-end"
    >
      <Bubble
        text={message.text}
        pictures={message.attachments.map(({ id }) => id)}
        files={files}
      />
      <div className="-mb-3 -mr-2 flex items-center">
        <span role="status" className="px-2 text-[13px] text-fg-subtle">
          {status.label}
        </span>
        {status.resend !== undefined && onSend !== undefined && (
          <button
            type="button"
            className="min-h-11 px-2 text-[13px] font-medium text-accent"
            onClick={() => onSend(message)}
          >
            {status.resend}
          </button>
        )}
        {/* An edit is words, so a message with pictures can only be removed. */}
        {onEdit !== undefined && message.attachments.length === 0 && (
          <button type="button" className={action} onClick={() => onEdit(message)}>
            Edit
          </button>
        )}
        {onRemove !== undefined && (
          <button type="button" className={action} onClick={() => onRemove(message)}>
            Remove
          </button>
        )}
      </div>
    </li>
  )
}

/** The user's words and pictures, before they are part of the conversation. */
function Bubble({
  text,
  pictures,
  files,
  faint = false,
}: {
  text: string
  pictures: readonly string[]
  files: ChatFiles
  faint?: boolean
}): ReactNode {
  return (
    <div
      className={`message-bubble max-w-[85%] rounded-[20px] bg-surface-2 px-3.5 py-2.5 transition-opacity ${faint ? 'opacity-70' : ''}`}
    >
      {pictures.map((id) => (
        <AttachedPicture key={id} files={files} id={id} name="Picture" />
      ))}
      {text !== '' && (
        <p className="whitespace-pre-wrap break-words text-[16px] leading-[1.45]">{text}</p>
      )}
    </div>
  )
}

/** The phone's own message, before the computer's copy arrives. */
function Outgoing({
  entry,
  files,
  onAgain,
  onRemove,
}: {
  entry: OutboxEntry
  files: ChatFiles
  onAgain: ((entry: OutboxEntry) => void) | undefined
  onRemove: ((entry: OutboxEntry) => void) | undefined
}): ReactNode {
  const stuck = entry.state === 'unconfirmed' || entry.state === 'refused'
  return (
    <li
      data-role="user"
      data-outbox={entry.state}
      className="flex w-full min-w-0 flex-col items-end"
    >
      <Bubble
        text={entry.text}
        pictures={entry.attachmentIds}
        files={files}
        faint={entry.state === 'sending'}
      />
      {/* One sent while the agent works still has to reach it. */}
      {(entry.state !== 'accepted' || entry.mode === 'queue') && (
        <p
          role="status"
          className={`mt-1 text-[13px] ${stuck ? 'text-fg-muted' : 'text-fg-subtle'}`}
        >
          {entry.state === 'refused'
            ? 'Your computer did not take this'
            : entry.state === 'unconfirmed'
              ? 'Couldn’t confirm this was sent'
              : 'Sending'}
        </p>
      )}
      {stuck && (
        <div className="-mr-2 flex">
          <button
            type="button"
            className="min-h-11 px-2 text-[14px] font-medium text-accent disabled:opacity-40"
            disabled={onAgain === undefined}
            onClick={() => onAgain?.(entry)}
          >
            Send again
          </button>
          <button
            type="button"
            className="min-h-11 px-2 text-[14px] font-medium text-fg-muted"
            onClick={() => onRemove?.(entry)}
          >
            Remove
          </button>
        </div>
      )}
    </li>
  )
}

const MessageItem = memo(function MessageItem({
  message,
  showTime,
  active,
  since,
  following,
  changed,
  onOpenChanges,
  titleOf,
  onOpenSession,
}: {
  message: Message
  showTime: boolean
  /** The newest message while the agent works: its last block is still streaming. */
  active: boolean
  since: number | undefined
  following: (() => boolean) | undefined
  /** The files the turn this message ends has changed. */
  changed: string | null
  onOpenChanges: (() => void) | undefined
  titleOf: ((sessionId: string) => string | undefined) | undefined
  onOpenSession: ((sessionId: string) => void) | undefined
}): ReactNode {
  const presentation = presentationOf(message)
  const { blocks } = presentation
  const user = message.role === 'user'
  // A finished reply opens on its answer, with the work behind one line.
  const [kept, setKept] = useState(false)
  const answer = user || active || kept ? 0 : answerAt(blocks)
  const work = useMemo(
    () =>
      blocks
        .slice(0, answer)
        .flatMap((block) => (block.kind === 'activity' ? activitySteps(block.parts, false) : [])),
    [blocks, answer],
  )
  const [open, setOpen] = useState(false)
  const [wasActive, setWasActive] = useState(active)
  if (wasActive !== active) {
    setWasActive(active)
    // Someone reading further up keeps the page as it was.
    setKept(!active && following?.() === false)
  }
  const words =
    answer === 0
      ? presentation.copyText
      : blocks
          .slice(answer)
          .map((block) =>
            block.kind === 'content' && block.part.type === 'text' ? block.part.text : '',
          )
          .join('')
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
        {answer > 0 && (
          <div className="-mt-2.5">
            <FoldLine steps={work} open={open} onPress={() => setOpen((shown) => !shown)} />
          </div>
        )}
        {blocks.map((block, position) =>
          position < answer && !open ? null : block.kind === 'content' ? (
            <Part
              key={`${message.id}:${block.sourceIndex}`}
              part={block.part}
              user={user}
              streaming={active && !user && position === blocks.length - 1}
            />
          ) : (
            <ActivityRun
              key={`${message.id}:${block.sourceIndex}`}
              parts={block.parts}
              live={active && position === blocks.length - 1}
              {...(since === undefined ? {} : { since })}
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
          {words.trim() !== '' && <CopyMessage text={words} aside={changed !== null} />}
        </div>
      )}
    </li>
  )
})

const Part = memo(function Part({
  part,
  user = false,
  streaming,
}: {
  part: Extract<Message['parts'][number], { type: 'text' | 'image' }>
  user?: boolean
  streaming: boolean
}): ReactNode {
  const files = useChatFiles()
  if (part.type === 'text') {
    const command = user ? parseSlashCommand(part.text) : null
    if (command) return <CommandChip name={command.name} args={command.args} />
    if (!user && NOTICE_MARKER.test(part.text))
      return <Notice text={part.text.replace(NOTICE_MARKER, '')} />
    if (!user) return <AgentText text={part.text} streaming={streaming} />
    return <Markdown text={part.text} streaming={streaming} />
  }
  return files === null ? null : (
    <AttachedPicture files={files} id={part.attachmentId} name={part.name} />
  )
})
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
