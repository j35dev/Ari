import { useState } from 'react'
import { ChevronRight, Clock, Folder, Image as ImageIcon, Workflow } from 'lucide-react'
import type { Bot, BotMood } from '@ari/contracts/bots'
import { encodeAnswers, optionValue, parseQuestionPayload } from '@ari/contracts/questions'
import { cx, outlineButton } from '../../../lib/recipes'
import { ApprovalCard, type ApprovalAnswer } from '../../approvals/ApprovalCard'
import { QuestionPanel } from '../../approvals/QuestionPanel'
import { ActivityBurst } from '../../transcript/ActivityBurst'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { BotAvatar, botTint } from '../BotAvatar'
import { duration, plural } from '../bot-format'
import type { BotGroup, BotPiece, ChatItem } from './chat-items'
import type { PendingApproval, PendingQuestion } from './use-bot-session'

const BUBBLE = 'bot-bubble max-w-[86%] rounded-[18px] bg-surface-1 px-3.5 py-[9px] text-fg'
const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

/** What a session the bot started is doing, for its card. */
export interface WorkingSession {
  projectName: string | null
}

function Typing() {
  return (
    <span
      className="bot-typing inline-flex gap-[3px] rounded-xl bg-surface-1 px-2.5 py-2"
      aria-hidden
    >
      <i />
      <i />
      <i />
    </span>
  )
}

/** The bot's tool work for one stretch: one quiet line that opens to the usual step list. */
function StepsLine({ group }: { group: BotGroup }) {
  const [open, setOpen] = useState(false)
  if (group.stepCount === 0) return null
  const label = [
    plural(group.stepCount, 'step'),
    group.durationMs !== null ? duration(group.durationMs) : null,
  ]
    .filter(Boolean)
    .join(', ')
  if (group.steps.length === 0)
    return <p className="ml-1 mt-0.5 text-[12.5px] text-fg-subtle">{label}</p>
  return (
    <div className="w-full">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen((next) => !next)}
        className={cx(
          'ml-1 mt-0.5 inline-flex items-center gap-1 rounded-sm text-[12.5px] text-fg-subtle transition-colors hover:text-fg',
          FOCUS,
        )}
      >
        {label}
        <ChevronRight
          size={13}
          strokeWidth={1.8}
          aria-hidden
          className={cx('transition-transform motion-reduce:transition-none', open && 'rotate-90')}
        />
      </button>
      {open ? (
        <div className="mt-1.5 flex flex-col gap-1 pl-1 text-[13.5px]">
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

function Piece({
  piece,
  first,
  last,
  working,
  onOpenSession,
}: {
  piece: BotPiece
  first: boolean
  last: boolean
  working: ReadonlyMap<string, WorkingSession>
  onOpenSession: (sessionId: string) => void
}) {
  // Bubbles in a run share a flattened left edge, like a messaging thread.
  const corners = cx(!first && 'rounded-tl-md', !last && 'rounded-bl-md')
  if (piece.kind === 'session') {
    const live = working.get(piece.sessionId)
    return (
      <div
        className={cx(
          'flex max-w-[86%] items-center gap-3 rounded-[18px] border border-border bg-surface-0 py-2.5 pl-3.5 pr-2.5',
          corners,
        )}
      >
        <Folder size={16} strokeWidth={1.7} aria-hidden className="shrink-0 text-fg-muted" />
        <span className="flex min-w-0 flex-col leading-snug">
          <span className="truncate text-sm font-medium text-fg">
            {piece.title || 'New session'}
          </span>
          <span className="truncate text-[12.5px] text-fg-subtle">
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
          className={outlineButton}
        >
          Open
        </button>
      </div>
    )
  }
  if (piece.kind === 'note')
    return (
      <div
        className={cx(
          BUBBLE,
          corners,
          piece.tone === 'error' ? 'bg-danger-subtle text-danger' : 'text-fg-muted',
        )}
      >
        {piece.text}
      </div>
    )
  return (
    <div className={cx(BUBBLE, corners)}>
      <MarkdownBlock text={piece.text} streaming={piece.streaming} />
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
    <div className="mt-1 flex flex-wrap gap-1.5">
      {choices.map((choice) => (
        <button
          key={choice.value}
          type="button"
          onClick={() => onPick(choice.value)}
          className={cx(
            'bot-quick h-8 rounded-full px-3.5 text-[13.5px] font-medium transition-colors',
            FOCUS,
          )}
        >
          {choice.label}
        </button>
      ))}
    </div>
  )
}

/** A question in the flow: the bot's words as a bubble, short choices as quick replies. */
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
        {payload.prompt ? <div className={BUBBLE}>{payload.prompt}</div> : null}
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
        <div className={BUBBLE}>{only.question || payload.prompt}</div>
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
        <div className={BUBBLE}>{payload.prompt}</div>
        <p className="ml-1 text-[11.5px] text-fg-subtle">Reply below to answer.</p>
      </>
    )
  return (
    <div className="w-full max-w-[86%] rounded-[18px] border border-border bg-surface-0 p-2">
      <QuestionPanel
        prompt={question.prompt}
        choicesJson={question.choicesJson}
        onRespond={onAnswer}
        onCancel={() => onAnswer('')}
      />
    </div>
  )
}

/**
 * A bot's conversation as a messaging thread: its bubbles on the left with its
 * face beside the last of each run, the user's on the right in the bot's
 * colour, and small centred lines for things that happened around them.
 */
export function BotThread({
  bot,
  mood,
  items,
  approvals = [],
  question = null,
  working = new Map(),
  onRespondApproval,
  onAnswer,
  onOpenSession,
}: {
  bot: Bot
  mood: BotMood
  items: readonly ChatItem[]
  approvals?: readonly PendingApproval[]
  question?: PendingQuestion | null
  working?: ReadonlyMap<string, WorkingSession>
  onRespondApproval?: (approvalId: string, answer: ApprovalAnswer) => void
  onAnswer?: (value: string) => void
  onOpenSession: (sessionId: string) => void
}) {
  const asking = approvals.length > 0 || question !== null
  const lastBot = [...items].reverse().find((item) => item.kind === 'bot')
  return (
    <div className="bot-tint flex flex-col gap-2.5 pb-4 pt-6" style={botTint(bot.look.colour)}>
      {items.map((item) => {
        if (item.kind === 'event') {
          const Icon = item.icon === 'routine' ? Clock : item.icon === 'session' ? Folder : Workflow
          return (
            <p
              key={item.key}
              title={item.detail}
              className="flex items-center gap-1.5 self-center py-1.5 text-[12.5px] text-fg-subtle"
            >
              <Icon size={13} strokeWidth={1.7} aria-hidden />
              {item.text}
            </p>
          )
        }
        if (item.kind === 'me')
          return (
            <div
              key={item.key}
              data-from="me"
              className="bot-me bot-bubble max-w-[74%] self-end whitespace-pre-wrap rounded-[18px] rounded-br-md px-3.5 py-[9px] text-fg"
            >
              {item.text}
              {item.images.length > 0 ? (
                <span className={cx('flex flex-wrap gap-1.5', item.text && 'mt-1.5')}>
                  {item.images.map((image) => (
                    <span
                      key={image.attachmentId}
                      className="inline-flex items-center gap-1.5 text-[12.5px] text-fg-muted"
                    >
                      <ImageIcon size={13} strokeWidth={1.7} aria-hidden />
                      {image.name}
                    </span>
                  ))}
                </span>
              ) : null}
            </div>
          )
        const current = item === lastBot
        return (
          <div
            key={item.key}
            data-from="bot"
            className="grid grid-cols-[30px_minmax(0,1fr)] items-end gap-x-2.5"
          >
            <BotAvatar look={bot.look} size={30} mood={current && !asking ? mood : 'idle'} />
            <div className="flex min-w-0 flex-col items-start gap-1">
              {item.pieces.map((piece, index) => (
                <Piece
                  key={piece.key}
                  piece={piece}
                  first={index === 0}
                  last={index === item.pieces.length - 1}
                  working={working}
                  onOpenSession={onOpenSession}
                />
              ))}
              {item.live && item.pieces.length === 0 && item.stepCount === 0 ? (
                <span
                  role="status"
                  className="flex items-center gap-2 text-[12.5px] text-fg-subtle"
                >
                  <Typing />
                  {bot.name} is working
                </span>
              ) : null}
              <StepsLine group={item} />
            </div>
          </div>
        )
      })}
      {asking ? (
        <div data-from="bot" className="grid grid-cols-[30px_minmax(0,1fr)] items-end gap-x-2.5">
          <BotAvatar look={bot.look} size={30} mood="need" />
          <div className="flex min-w-0 flex-col items-start gap-1">
            {approvals.map((approval, index) => (
              <div
                key={approval.approvalId}
                className="w-full max-w-[86%] rounded-[18px] border border-border bg-surface-0 p-1"
              >
                <ApprovalCard
                  approvalId={approval.approvalId}
                  toolName={approval.toolName}
                  summaryJson={approval.summaryJson}
                  options={approval.options}
                  position={index + 1}
                  total={approvals.length}
                  onRespond={(answer) => onRespondApproval?.(approval.approvalId, answer)}
                />
              </div>
            ))}
            {question !== null ? (
              <Question question={question} onAnswer={(value) => onAnswer?.(value)} />
            ) : null}
          </div>
        </div>
      ) : null}
    </div>
  )
}
