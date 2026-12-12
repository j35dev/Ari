import { useCallback, useState } from 'react'
import { ChevronRight, Clock, Folder, Image as ImageIcon, Square, Workflow } from 'lucide-react'
import { writtenReply } from '@ari/contracts/aria-voice'
import type { Bot } from '@ari/contracts/bots'
import { encodeAnswers, optionValue, parseQuestionPayload } from '@ari/contracts/questions'
import { cx, outlineButton, textButton } from '../../../lib/recipes'
import { ApprovalCard, type ApprovalAnswer } from '../../approvals/ApprovalCard'
import { QuestionPanel } from '../../approvals/QuestionPanel'
import { ActivityBurst } from '../../transcript/ActivityBurst'
import { CopyButton } from '../../transcript/CopyButton'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { useSmoothText } from '../../transcript/use-smooth-text'
import { duration, plural } from '../bot-format'
import { ChatEvent, ChatNotice, ChatPresence, ChatRequestHeading, ChatTime } from './chat-parts'
import { replyHasWork, type BotGroup, type BotPiece, type ChatItem } from './chat-items'
import type { PendingApproval, PendingQuestion } from './use-bot-session'

export interface WorkingSession {
  projectName: string | null
}

function ReplyDetails({
  group,
  settled,
  text,
}: {
  group: BotGroup
  settled: boolean
  text: string
}) {
  const [open, setOpen] = useState(false)
  const at = settled ? group.at : null
  const reply = settled ? writtenReply(text).trim() : ''
  if (group.stepCount === 0 && at === null && !reply) return null

  const label = [
    plural(group.stepCount, 'step'),
    group.durationMs !== null ? duration(group.durationMs) : null,
  ]
    .filter(Boolean)
    .join(', ')

  return (
    <div
      className="bot-chat-details"
      data-floating={reply && group.stepCount === 0 ? '' : undefined}
    >
      <div className="bot-chat-details-row">
        {group.steps.length > 0 ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((next) => !next)}
            className={cx(textButton, '-ml-1.5 h-6 gap-1 px-1.5 text-xs')}
          >
            <ChevronRight
              size={13}
              strokeWidth={1.8}
              aria-hidden
              className={cx(
                'transition-transform motion-reduce:transition-none',
                open && 'rotate-90',
              )}
            />
            {label}
          </button>
        ) : group.stepCount > 0 ? (
          <span>{label}</span>
        ) : null}
        {reply ? (
          <span className="bot-chat-reply-actions">
            <CopyButton text={reply} />
            {at === null ? null : <ChatTime at={at} />}
          </span>
        ) : at === null ? null : (
          <ChatTime at={at} />
        )}
      </div>
      {open ? (
        <div className="mt-1.5 flex flex-col gap-1">
          {group.steps.map((row, index) => (
            <ActivityBurst
              key={row.key}
              row={row}
              active={group.live && index === group.steps.length - 1}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}

function SessionLink({
  piece,
  working,
  onOpenSession,
}: {
  piece: Extract<BotPiece, { kind: 'session' }>
  working: ReadonlyMap<string, WorkingSession>
  onOpenSession: (sessionId: string) => void
}) {
  const live = working.get(piece.sessionId)
  return (
    <div className="flex min-w-0 max-w-full items-center gap-2.5 justify-self-start rounded-lg border border-border bg-surface-0 p-2.5">
      <Folder size={16} strokeWidth={1.7} aria-hidden className="shrink-0 text-fg-muted" />
      <span className="flex min-w-0 flex-col leading-snug">
        <span className="truncate text-sm font-medium text-fg">{piece.title || 'New session'}</span>
        <span className="truncate text-xs text-fg-muted">
          {live === undefined
            ? 'Session'
            : live.projectName
              ? `Session in ${live.projectName}, working`
              : 'Session, working'}
        </span>
      </span>
      <button
        type="button"
        aria-label={`Open ${piece.title || 'session'}`}
        onClick={() => onOpenSession(piece.sessionId)}
        className={cx(outlineButton, 'ml-1 shrink-0')}
      >
        Open
      </button>
    </div>
  )
}

function BotReply({
  group,
  bot,
  asking,
  latest,
  working,
  onOpenSession,
}: {
  group: BotGroup
  bot: Bot
  asking: boolean
  latest: boolean
  working: ReadonlyMap<string, WorkingSession>
  onOpenSession: (sessionId: string) => void
}) {
  const [initiallyLive] = useState(group.live)
  const [hasContent, setHasContent] = useState(false)
  const acknowledgeContent = useCallback(() => setHasContent(true), [])
  // Pace the turn as one prefix so later bubbles cannot overtake earlier ones.
  const text = group.pieces
    .flatMap((piece) => (piece.kind === 'bubble' ? [piece.text] : []))
    .join('\n\n')
  const visibleText = useSmoothText(
    text,
    group.live,
    initiallyLive || group.live || group.startedLive,
    { initiallyVisible: group.startedLive ? 0 : text.length, skipLargeBacklogs: false },
  )
  const streaming = group.live || visibleText.length < text.length
  const waiting = !hasContent && streaming
  let offset = 0
  const pieces =
    visibleText === text
      ? group.pieces
      : group.pieces.map((piece) => {
          if (piece.kind !== 'bubble') return piece
          const end = offset + piece.text.length
          const partial = { ...piece, text: visibleText.slice(offset, end) }
          offset = end + 2
          return partial
        })
  const livePiece = streaming
    ? pieces.findLast((piece) => piece.kind === 'bubble' && piece.text.length > 0)
    : undefined
  const terminal = group.pieces.some((piece) => piece.kind === 'note' && piece.tone !== 'notice')

  return (
    <div data-from="bot" className="bot-chat-reply" data-latest={latest ? '' : undefined}>
      {pieces.map((piece) => {
        if (piece.kind === 'session')
          return (
            <SessionLink
              key={piece.key}
              piece={piece}
              working={working}
              onOpenSession={onOpenSession}
            />
          )
        if (piece.kind === 'note')
          return (
            <ChatNotice key={piece.key} tone={piece.tone}>
              {piece.text}
            </ChatNotice>
          )
        if (piece.text.length === 0) return null
        const live = piece === livePiece
        return (
          <div
            key={piece.key}
            data-bot-answer
            hidden={waiting}
            className="bot-bubble bot-chat-answer"
            data-live={live ? '' : undefined}
          >
            <MarkdownBlock
              text={piece.text}
              streaming={live}
              onContent={waiting ? acknowledgeContent : undefined}
            />
          </div>
        )
      })}
      <ReplyDetails group={group} settled={!streaming} text={text} />
      {group.live && !asking && !terminal ? (
        <ChatPresence
          bot={bot}
          mood={hasContent || replyHasWork(group) ? 'work' : 'think'}
          activity={group.toolStatus}
        />
      ) : null}
    </div>
  )
}

function QuickReplies({
  choices,
  onPick,
}: {
  choices: { label: string; value: string }[]
  onPick: (value: string) => void
}) {
  return (
    <div className="flex flex-wrap gap-1.5">
      {choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          onClick={() => onPick(choice.value)}
          className={cx(
            outlineButton,
            'h-auto min-h-7 max-w-full whitespace-normal py-1 text-left',
          )}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}

function Question({
  question,
  onAnswer,
}: {
  question: PendingQuestion
  onAnswer: (value: string) => void
}) {
  const payload = parseQuestionPayload(question.prompt, question.choicesJson)
  if (payload.kind === 'choices')
    return (
      <>
        {payload.prompt ? <p className="bot-bubble">{payload.prompt}</p> : null}
        <QuickReplies
          choices={payload.choices.map((choice) => ({ label: choice, value: choice }))}
          onPick={onAnswer}
        />
      </>
    )
  const only =
    payload.kind === 'questionnaire' && payload.questions.length === 1 ? payload.questions[0] : null
  if (payload.kind === 'questionnaire' && only && !only.multiSelect && only.options.length > 0)
    return (
      <>
        <p className="bot-bubble">{only.question || payload.prompt}</p>
        <QuickReplies
          choices={only.options.map((option) => ({
            label: option.label,
            value: encodeAnswers(payload.questions, { [only.id]: optionValue(option) }),
          }))}
          onPick={onAnswer}
        />
      </>
    )
  if (payload.kind === 'free-text')
    return (
      <>
        <p className="bot-bubble">{payload.prompt}</p>
        <p className="text-xs text-fg-muted">Reply below to answer.</p>
      </>
    )
  return (
    <QuestionPanel
      prompt={question.prompt}
      choicesJson={question.choicesJson}
      onRespond={onAnswer}
      onCancel={() => onAnswer('')}
    />
  )
}

export function BotThread({
  bot,
  items,
  approvals = [],
  question = null,
  working = new Map(),
  onRespondApproval,
  onAnswer,
  onOpenSession,
}: {
  bot: Bot
  items: readonly ChatItem[]
  approvals?: readonly PendingApproval[]
  question?: PendingQuestion | null
  working?: ReadonlyMap<string, WorkingSession>
  onRespondApproval?: (approvalId: string, answer: ApprovalAnswer) => void
  onAnswer?: (value: string) => void
  onOpenSession: (sessionId: string) => void
}) {
  const asking = approvals.length > 0 || question !== null
  const latest = items.findLast((item) => item.kind === 'bot')?.key
  return (
    <div className="bot-chat-thread" data-awaiting-input={asking ? '' : undefined}>
      {items.map((item) => {
        if (item.kind === 'event') {
          if (item.icon === 'stopped')
            return (
              <ChatEvent key={item.key} icon={Square}>
                {item.text}
              </ChatEvent>
            )
          const Icon = item.icon === 'routine' ? Clock : item.icon === 'session' ? Folder : Workflow
          return (
            <ChatEvent key={item.key} icon={Icon} detail={item.detail}>
              {item.text}
            </ChatEvent>
          )
        }
        if (item.kind === 'me')
          return (
            <div key={item.key} data-from="me" className="bot-me bot-bubble">
              {item.text}
              {item.images.length > 0 ? (
                <span className={cx('flex flex-wrap gap-1.5', item.text && 'mt-1.5')}>
                  {item.images.map((image) => (
                    <span
                      key={image.attachmentId}
                      className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg-muted"
                    >
                      <ImageIcon size={13} strokeWidth={1.7} aria-hidden className="shrink-0" />
                      {image.name}
                    </span>
                  ))}
                </span>
              ) : null}
              {item.queued ? (
                <span className="mt-1 flex items-center gap-1 text-xs text-fg-muted">
                  <Clock size={12} strokeWidth={1.7} aria-hidden />
                  Queued
                </span>
              ) : null}
            </div>
          )
        return (
          <BotReply
            key={item.key}
            group={item}
            bot={bot}
            asking={asking}
            latest={item.key === latest}
            working={working}
            onOpenSession={onOpenSession}
          />
        )
      })}
      {asking ? (
        <section aria-label="Needs your input" className="bot-chat-request">
          <ChatRequestHeading>Needs your input</ChatRequestHeading>
          {approvals.map((approval, index) => (
            <ApprovalCard
              key={approval.approvalId}
              approvalId={approval.approvalId}
              toolName={approval.toolName}
              summaryJson={approval.summaryJson}
              options={approval.options}
              position={index + 1}
              total={approvals.length}
              onRespond={(answer) => onRespondApproval?.(approval.approvalId, answer)}
            />
          ))}
          {question !== null ? (
            <Question
              key={question.inputId}
              question={question}
              onAnswer={(value) => onAnswer?.(value)}
            />
          ) : null}
        </section>
      ) : null}
    </div>
  )
}
