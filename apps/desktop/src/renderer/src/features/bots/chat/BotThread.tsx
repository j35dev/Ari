import { useCallback, useState, type CSSProperties } from 'react'
import { ChevronRight, Clock, Folder, Image as ImageIcon, Square, Workflow } from 'lucide-react'
import { writtenReply } from '@ari/contracts/aria-voice'
import type { QueuedMessage } from '@ari/contracts/attachments'
import type { Bot } from '@ari/contracts/bots'
import { encodeAnswers, optionValue, parseQuestionPayload } from '@ari/contracts/questions'
import { rpc } from '../../../lib/rpc'
import { cx, outlineButton, textButton } from '../../../lib/recipes'
import { ApprovalCard, type ApprovalAnswer } from '../../approvals/ApprovalCard'
import { QuestionPanel } from '../../approvals/QuestionPanel'
import { ActivityBurst } from '../../transcript/ActivityBurst'
import { CopyButton } from '../../transcript/CopyButton'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { PendingLine } from '../../transcript/PendingMessages'
import { useSmoothText } from '../../transcript/use-smooth-text'
import { duration, plural } from '@ari/contracts/bot-format'
import { ChatEvent, ChatNotice, ChatPresence, ChatTime } from './chat-parts'
import { replyHasWork, type BotGroup, type BotPiece, type ChatItem } from './chat-items'
import { CardView } from './CardView'
import { ChatPlaceholder, textHeight, type LazyChat } from './lazy-chat'
import { useBotCards, type BotCards } from './use-bot-cards'
import type { PendingApproval, PendingQuestion } from './use-bot-session'

export interface WorkingSession {
  projectName: string | null
}

/** A site's monogram, so sources read at a glance without fetching any icon. */
function SiteMark({ site }: { site: string }) {
  let hue = 0
  for (let i = 0; i < site.length; i++) hue = (hue * 31 + site.charCodeAt(i)) % 360
  return (
    <span className="bot-site-mark" style={{ '--site-hue': hue } as CSSProperties} aria-hidden>
      {site.replace(/^(api|docs|blog|developers|code|learn)\./, '')[0]?.toUpperCase() ?? '·'}
    </span>
  )
}

/**
 * What the bot did for a reply, folded to one quiet line: the sites it read
 * and how long it took. Opening it shows its own account of the work and the
 * pages, and only past that the raw steps.
 */
function WorkReceipt({
  group,
  settled,
  text,
}: {
  group: BotGroup
  settled: boolean
  text: string
}) {
  const [open, setOpen] = useState(false)
  const [raw, setRaw] = useState(false)
  const at = settled ? group.at : null
  const reply = settled ? writtenReply(text).trim() : ''
  const narration = group.pieces.flatMap((piece) =>
    piece.kind === 'bubble' && piece.narration ? [piece.text] : [],
  )
  const worked = group.stepCount > 0 || group.sources.length > 0
  if (!worked && at === null && !reply) return null
  if (!settled && !reply) return null

  const sites = [...new Set(group.sources.map((source) => source.site))]
  const label = [
    group.sources.length > 0
      ? `Read ${plural(group.sources.length, 'page')}`
      : group.stepCount > 0
        ? plural(group.stepCount, 'step')
        : null,
    group.durationMs !== null && group.durationMs >= 1000 ? duration(group.durationMs) : null,
  ]
    .filter(Boolean)
    .join(' · ')

  return (
    <div className="bot-chat-details" data-floating={reply && !worked ? '' : undefined}>
      <div className="bot-chat-details-row">
        {worked ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen((next) => !next)}
            className="bot-receipt"
          >
            {sites.length > 0 ? (
              <span className="bot-receipt-sites">
                {sites.slice(0, 5).map((site) => (
                  <SiteMark key={site} site={site} />
                ))}
              </span>
            ) : null}
            <span>{label}</span>
            <ChevronRight
              size={12}
              strokeWidth={1.8}
              aria-hidden
              className={cx(
                'transition-transform motion-reduce:transition-none',
                open && 'rotate-90',
              )}
            />
          </button>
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
        <div className="bot-receipt-body">
          {narration.length > 0 ? (
            <ol className="bot-receipt-story">
              {narration.map((line, index) => (
                <li key={index}>{line}</li>
              ))}
            </ol>
          ) : null}
          {group.sources.length > 0 ? (
            <ul className="bot-receipt-sources">
              {group.sources.map((source) => (
                <li key={source.url}>
                  <button
                    type="button"
                    title={source.url}
                    onClick={() =>
                      void rpc.invoke('shell.openUrl', { url: source.url }).catch(() => undefined)
                    }
                  >
                    <SiteMark site={source.site} />
                    <span className="truncate">{source.title ?? source.url}</span>
                    <span className="bot-receipt-site">{source.site}</span>
                  </button>
                </li>
              ))}
            </ul>
          ) : null}
          {group.steps.length > 0 ? (
            raw ? (
              <div className="mt-1.5 flex flex-col gap-1">
                {group.steps.map((row, index) => (
                  <ActivityBurst
                    key={row.key}
                    row={row}
                    active={group.live && index === group.steps.length - 1}
                  />
                ))}
              </div>
            ) : (
              <button
                type="button"
                onClick={() => setRaw(true)}
                className={cx(textButton, '-ml-1.5 h-6 px-1.5 text-xs')}
              >
                Show all {plural(group.stepCount, 'step')}
              </button>
            )
          ) : null}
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

/** Starting the provider's conversation over, offered on a failure it would solve. */
export interface StartFresh {
  start: () => void
  done: boolean
}

function BotReply({
  group,
  bot,
  asking,
  latest,
  working,
  cards,
  startFresh,
  onOpenSession,
}: {
  group: BotGroup
  bot: Bot
  asking: boolean
  latest: boolean
  working: ReadonlyMap<string, WorkingSession>
  cards: BotCards
  startFresh?: StartFresh
  onOpenSession: (sessionId: string) => void
}) {
  const [initiallyLive] = useState(group.live)
  const [hasContent, setHasContent] = useState(false)
  const acknowledgeContent = useCallback(() => setHasContent(true), [])
  const said = (piece: BotPiece): piece is Extract<BotPiece, { kind: 'bubble' }> =>
    piece.kind === 'bubble' && !piece.narration
  // Pace the turn as one prefix so later bubbles cannot overtake earlier ones.
  const text = group.pieces.flatMap((piece) => (said(piece) ? [piece.text] : [])).join('\n\n')
  const visibleText = useSmoothText(
    text,
    group.live,
    initiallyLive || group.live || group.startedLive,
    { initiallyVisible: group.startedLive ? 0 : text.length, skipLargeBacklogs: false },
  )
  const streaming = group.live || visibleText.length < text.length
  const hasCard = group.pieces.some((piece) => piece.kind === 'card')
  const waiting = !hasContent && !hasCard && streaming
  let offset = 0
  const pieces =
    visibleText === text
      ? group.pieces
      : group.pieces.map((piece) => {
          if (!said(piece)) return piece
          const end = offset + piece.text.length
          const partial = { ...piece, text: visibleText.slice(offset, end) }
          offset = end + 2
          return partial
        })
  const livePiece = streaming
    ? pieces.findLast((piece) => said(piece) && piece.text.length > 0)
    : undefined
  const terminal = group.pieces.some((piece) => piece.kind === 'note' && piece.tone !== 'notice')
  // While it works, the bot's own latest words about what it is doing are its status.
  const lastSaid = group.pieces.findLastIndex((piece) => said(piece) || piece.kind === 'card')
  const lastNarration = group.pieces.findLastIndex(
    (piece) => piece.kind === 'bubble' && piece.narration,
  )
  const narrating =
    lastNarration > lastSaid ? (group.pieces[lastNarration] as { text: string }).text : null
  const detail = [
    narrating ? group.toolStatus : null,
    group.sources.length > 0 ? `${plural(group.sources.length, 'page')} read` : null,
  ]
    .filter(Boolean)
    .join(' · ')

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
            <ChatNotice
              key={piece.key}
              tone={piece.tone}
              action={
                piece.startFresh && latest && startFresh ? (
                  startFresh.done ? (
                    <span role="status" className="ms-auto shrink-0 text-fg-muted">
                      Ready. Send your message again.
                    </span>
                  ) : (
                    <button
                      type="button"
                      onClick={startFresh.start}
                      className={cx(outlineButton, 'ms-auto shrink-0')}
                    >
                      Start fresh conversation
                    </button>
                  )
                ) : null
              }
            >
              {piece.text}
            </ChatNotice>
          )
        if (piece.kind === 'card')
          return <CardView key={piece.key} card={piece.card} cards={cards} botId={bot.id} />
        if (piece.narration || piece.text.length === 0) return null
        const live = piece === livePiece
        return (
          <div
            key={piece.key}
            data-bot-answer
            hidden={waiting}
            className="bot-bubble bot-chat-answer"
            // A card being written shows its own progress; the dot stays with the words.
            data-live={live && pieces.at(-1)?.kind !== 'card' ? '' : undefined}
          >
            <MarkdownBlock
              text={piece.text}
              streaming={live}
              onContent={waiting ? acknowledgeContent : undefined}
            />
          </div>
        )
      })}
      <WorkReceipt group={group} settled={!streaming} text={text} />
      {group.live && !asking && !terminal ? (
        <ChatPresence
          bot={bot}
          mood={hasContent || replyHasWork(group) ? 'work' : 'think'}
          activity={narrating ?? group.toolStatus}
          detail={detail || null}
        />
      ) : null}
    </div>
  )
}

function QuickReplies({
  choices,
  onPick,
}: {
  choices: { label: string; value: string; description?: string }[]
  onPick: (value: string) => void
}) {
  // Answers that explain themselves need the room; one-word answers sit side by side.
  if (choices.some((choice) => choice.description))
    return (
      <div className="flex flex-col gap-1.5">
        {choices.map((choice) => (
          <button
            key={choice.value}
            type="button"
            onClick={() => onPick(choice.value)}
            className="rounded-lg border border-border px-3 py-2 text-left transition-colors hover:border-border-strong hover:bg-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <span className="block text-sm font-medium text-fg">{choice.label}</span>
            {choice.description ? (
              <span className="mt-0.5 block text-[13px] leading-[1.45] text-fg-muted">
                {choice.description}
              </span>
            ) : null}
          </button>
        ))}
      </div>
    )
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
            ...(option.description ? { description: option.description } : {}),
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

/** Roughly how tall an item is, for its place in the thread before it is drawn. */
export function chatItemHeight(item: ChatItem): number {
  if (item.kind === 'event') return 20
  if (item.kind === 'me') return 20 + textHeight(item.text) + (item.images.length > 0 ? 24 : 0)
  let height = 28
  for (const piece of item.pieces) {
    if (piece.kind === 'card') height += 220
    else if (piece.kind === 'session') height += 60
    else if (piece.kind === 'note') height += 36
    else if (!piece.narration) height += 18 + textHeight(piece.text)
  }
  return height
}

export function BotThread({
  bot,
  items,
  lazy,
  approvals = [],
  question = null,
  working = new Map(),
  running = false,
  onRespondApproval,
  onAnswer,
  startFresh,
  onSendPending,
  onEditPending,
  onRemovePending,
  onOpenSession,
}: {
  bot: Bot
  items: readonly ChatItem[]
  /** Draws only the messages near the reader; without it the whole thread is drawn. */
  lazy?: LazyChat<ChatItem>
  approvals?: readonly PendingApproval[]
  question?: PendingQuestion | null
  working?: ReadonlyMap<string, WorkingSession>
  running?: boolean
  onRespondApproval?: (approvalId: string, answer: ApprovalAnswer) => void
  onAnswer?: (value: string) => void
  startFresh?: StartFresh
  onSendPending?: (message: QueuedMessage) => void
  onEditPending?: (message: QueuedMessage) => void
  onRemovePending?: (message: QueuedMessage) => void
  onOpenSession: (sessionId: string) => void
}) {
  const asking = approvals.length > 0 || question !== null
  const latest = items.findLast((item) => item.kind === 'bot')?.key
  const cards = useBotCards(bot.id)
  return (
    <div className="bot-chat-thread" data-awaiting-input={asking ? '' : undefined}>
      {items.map((item) => {
        if (lazy && !lazy.rows.isMounted(item.key))
          return (
            <ChatPlaceholder
              key={item.key}
              rowKey={item.key}
              height={lazy.heightOf(item)}
              observe={lazy.rows.observe}
            />
          )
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
        if (item.kind === 'me') {
          const bubble = (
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
            </div>
          )
          if (!item.pending || !onSendPending || !onEditPending || !onRemovePending) return bubble
          return (
            <div key={item.key} className="group/pending flex flex-col">
              {bubble}
              <PendingLine
                message={item.pending}
                running={running}
                onSend={onSendPending}
                onEdit={onEditPending}
                onRemove={onRemovePending}
              />
            </div>
          )
        }
        return (
          <BotReply
            key={item.key}
            group={item}
            bot={bot}
            asking={asking}
            latest={item.key === latest}
            working={working}
            cards={cards}
            startFresh={startFresh}
            onOpenSession={onOpenSession}
          />
        )
      })}
      {asking ? (
        <section aria-label="Needs your input" className="bot-chat-request">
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
