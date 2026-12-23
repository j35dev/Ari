import { useEffect, useLayoutEffect, useRef, useState, type ReactNode, type RefObject } from 'react'
import { ChevronRight } from 'lucide-react'
import { isHelmSession } from '@ari/contracts/helm'
import { AriaMark } from '@ari/ui/aria-mark'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { useApp } from '../../lib/app-state'
import { useArmed } from '../../lib/arm'
import { tapFeedback } from '../../lib/attention-signals'
import { shortAge } from '../../lib/days'
import { foldCard, glide, type FoldedCard } from '../../lib/fold'
import { placeOf } from '../../lib/places'
import { describeApproval, parseChoices, type DeckCard } from '../../lib/requests'
import { PlaceTag } from '../../components/PlaceTag'

/** How long the answer stays readable on the folded card. */
const STAMP_MS = 260
const CLAMP_LINES = 5
const CLAMP_CHARS = 210

type Send = (card: DeckCard, value: string) => Promise<void>

/**
 * What needs the user, one request at a time, with the next one showing
 * behind it. Answers are deliberate taps on the card's own buttons.
 */
export function NeedsYouDeck({
  cards: listed,
  disabled,
  below,
  onAnswer,
  onSettled,
  onOpen,
}: {
  cards: readonly DeckCard[]
  /** The computer cannot take an answer now. */
  disabled: boolean
  /** What follows the deck, which closes up as cards leave. */
  below?: RefObject<HTMLElement | null>
  onAnswer: Send
  /** The card has left: stop listing it. */
  onSettled: (cardId: string) => void
  onOpen: (sessionId: string) => void
}): ReactNode {
  // The card in hand stays in front whatever arrives, so nothing slides under a finger.
  const [frontId, setFrontId] = useState<string | null>(null)
  // An answered card stays until its fold is done, even once the computer stops listing it.
  const [held, setHeld] = useState<DeckCard | null>(null)
  const cards =
    held === null || listed.some((card) => card.id === held.id) ? listed : [held, ...listed]
  const at = Math.max(
    0,
    cards.findIndex((card) => card.id === frontId),
  )
  const front = cards[at]
  const next = cards.length > 1 ? cards[(at + 1) % cards.length] : undefined
  useEffect(() => {
    if (front !== undefined && front.id !== frontId) setFrontId(front.id)
  }, [front, frontId])

  const root = useRef<HTMLDivElement>(null)
  const height = useRef<number | null>(null)
  /** Remembers how tall the pile is before it changes. */
  const mark = (): void => {
    height.current = root.current?.offsetHeight ?? null
  }
  useLayoutEffect(() => {
    if (height.current === null || root.current === null) return
    glide(below?.current ?? null, height.current - root.current.offsetHeight)
    height.current = null
  }, [front?.id, cards.length, below])

  return (
    <div ref={root}>
      {front !== undefined && (
        <section aria-label="Needs you" className="px-3 pb-2 pt-5">
          <div className="deck">
            <RequestCard
              key={front.id}
              card={front}
              disabled={disabled}
              onAnswer={onAnswer}
              onHold={setHeld}
              onSettled={() => {
                mark()
                setHeld(null)
                // The next card in the pile, not the newest one, comes to the front.
                setFrontId(next?.id ?? null)
                onSettled(front.id)
              }}
              onOpen={onOpen}
            />
            {next !== undefined && (
              <button
                type="button"
                className="deck-next"
                aria-label={`Show next: ${next.title || 'Untitled session'}`}
                onClick={() => {
                  mark()
                  setFrontId(next.id)
                }}
              >
                <span className="min-w-0 flex-1 truncate text-left">
                  {next.title || 'Untitled session'}
                </span>
                {cards.length > 2 && (
                  <span className="shrink-0 tabular-nums">{cards.length - 1} more</span>
                )}
              </button>
            )}
            {cards.length > 2 && <div aria-hidden className="deck-last" />}
          </div>
        </section>
      )}
    </div>
  )
}

/** The word on the back of the folded card. */
function stampFor(word: string): HTMLElement {
  const stamp = document.createElement('span')
  stamp.className = 'fold-stamp'
  stamp.textContent = word
  return stamp
}

/** One request on a card of its own, which folds shut when it is answered. */
export function RequestCard({
  card,
  disabled,
  onAnswer,
  onHold,
  onSettled,
  onOpen,
}: {
  card: DeckCard
  disabled: boolean
  onAnswer: Send
  /** This card is being answered, or, with null, was handed back. */
  onHold: (card: DeckCard | null) => void
  onSettled: () => void
  onOpen: (sessionId: string) => void
}): ReactNode {
  const element = useRef<HTMLDivElement>(null)
  // Taps that sent the last card cannot also answer this one.
  const armed = useArmed(card.id)
  const [said, setSaid] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const answer = (value: string, sending: string, sent: string): void => {
    if (!armed || said !== null || disabled) return
    tapFeedback()
    setFailure(null)
    setSaid(sending)
    onHold(card)
    const stamp = stampFor(sending)
    const folded: FoldedCard | null =
      element.current === null ? null : foldCard(element.current, stamp)
    void onAnswer(card, value).then(
      async () => {
        await folded?.shut
        stamp.textContent = sent
        stamp.dataset['sent'] = ''
        tapFeedback()
        if (alive.current) setSaid(sent)
        if (folded !== null) {
          await new Promise((resolve) => setTimeout(resolve, STAMP_MS))
          await folded.send()
        }
        if (alive.current) onSettled()
      },
      async (error: unknown) => {
        await folded?.unfold()
        if (!alive.current) return
        setSaid(null)
        onHold(null)
        setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
      },
    )
  }
  const busy = disabled || said !== null
  return (
    <div className="deck-front">
      <div ref={element} className="deck-card">
        <Asker card={card} onOpen={() => onOpen(card.sessionId)} />
        {card.request.kind === 'approval' ? (
          <ApprovalBody
            approval={card.request.approval}
            title={card.title}
            busy={busy}
            onAnswer={answer}
            onOpen={() => onOpen(card.sessionId)}
          />
        ) : (
          <QuestionBody input={card.request.input} busy={busy} onAnswer={answer} />
        )}
        {failure !== null && (
          <p role="alert" className="mt-3 text-[13px] leading-snug text-danger">
            {failure}
          </p>
        )}
      </div>
      <p role="status" className="sr-only">
        {said}
      </p>
    </div>
  )
}

/** Who is asking: a session in its project, a bot, or Aria. The way into its chat. */
export function Asker({ card, onOpen }: { card: DeckCard; onOpen: () => void }): ReactNode {
  const app = useApp()
  const bot = app.bots.find((entry) => entry.sessionId === card.sessionId)
  const aria = isHelmSession(card)
  const place = placeOf(app.projects, card.projectId)
  const name = bot?.name ?? (aria ? 'Aria' : card.title || 'Untitled session')
  return (
    <button
      type="button"
      aria-label={`Open ${name}`}
      onClick={onOpen}
      className="-mx-1 -mt-1 flex min-h-11 w-[calc(100%+0.5rem)] items-center gap-2 px-1 text-left text-[13px] text-fg-muted"
    >
      {bot !== undefined ? (
        <BotAvatar look={bot.look} size={22} mood="need" className="shrink-0" />
      ) : aria ? (
        <AriaMark size={18} state="attention" className="shrink-0" />
      ) : (
        <span aria-hidden className="mx-0.5 size-2 shrink-0 rounded-full bg-warning" />
      )}
      <span className="min-w-0 truncate font-medium text-fg">{name}</span>
      {bot === undefined && !aria && place !== null && (
        <span className="flex min-w-0 max-w-[36%] shrink-0 text-fg-subtle">
          <PlaceTag place={place} />
        </span>
      )}
      <span className="ml-auto shrink-0 tabular-nums text-fg-subtle">
        {shortAge(card.updatedAt)}
      </span>
      <ChevronRight size={15} aria-hidden className="-ml-1 shrink-0 text-fg-subtle" />
    </button>
  )
}

/** The command or file being asked about. All of it is one tap away, and says when it is not all there. */
export function Subject({ text }: { text: string }): ReactNode {
  const [open, setOpen] = useState(false)
  const long = text.length > CLAMP_CHARS || text.split('\n').length > CLAMP_LINES
  return (
    <div className="well mt-3 px-3 py-2.5">
      <pre
        className={`whitespace-pre-wrap break-words font-mono text-[13px] leading-[1.5] text-fg [overflow-wrap:anywhere] ${open ? 'max-h-[40dvh] overflow-y-auto overscroll-contain' : 'line-clamp-5'}`}
      >
        {text}
      </pre>
      {long && (
        <button
          type="button"
          aria-expanded={open}
          className="-mb-2 -ml-3 min-h-11 px-3 text-[13px] font-medium text-fg-muted"
          onClick={() => setOpen((shown) => !shown)}
        >
          {open ? 'Show less' : 'Show all of it'}
        </button>
      )}
    </div>
  )
}

type Answer = (value: string, sending: string, sent: string) => void

function ApprovalBody({
  approval,
  title,
  busy,
  onAnswer,
  onOpen,
}: {
  approval: Extract<DeckCard['request'], { kind: 'approval' }>['approval']
  title: string
  busy: boolean
  onAnswer: Answer
  onOpen: () => void
}): ReactNode {
  const { question, subject, reason } = describeApproval(approval)
  const allow = approval.options.find((option) => option.kind === 'allow_once')
  const deny = approval.options.find((option) => option.kind === 'reject_once')
  return (
    <>
      <h2 className="ask-title">{question}</h2>
      {reason !== null && <p className="mt-1 text-[15px] leading-snug text-fg-muted">{reason}</p>}
      {subject !== null && <Subject text={subject} />}
      <div className="mt-4 flex gap-2.5">
        {/* A standing permission is never one tap away here: it is read in the chat. */}
        {deny !== undefined && (
          <button
            type="button"
            aria-label={`${deny.name}: ${title}`}
            disabled={busy}
            className="answer-button flex-1"
            onClick={() => onAnswer(deny.optionId, 'Denying', 'Denied')}
          >
            {deny.name}
          </button>
        )}
        {allow !== undefined && (
          <button
            type="button"
            aria-label={`${allow.name}: ${title}`}
            disabled={busy}
            className="answer-button answer-primary flex-[1.35]"
            onClick={() => onAnswer(allow.optionId, 'Allowing', 'Allowed')}
          >
            {allow.name}
          </button>
        )}
        {allow === undefined && deny === undefined && (
          <button type="button" className="answer-button answer-primary flex-1" onClick={onOpen}>
            Open to answer
          </button>
        )}
      </div>
    </>
  )
}

function QuestionBody({
  input,
  busy,
  onAnswer,
}: {
  input: Extract<DeckCard['request'], { kind: 'question' }>['input']
  busy: boolean
  onAnswer: Answer
}): ReactNode {
  const [value, setValue] = useState('')
  const choices = parseChoices(input.choicesJson)
  const reply = (text: string): void => onAnswer(text, 'Sending', 'Answered')
  return (
    <>
      <h2 className="ask-title whitespace-pre-wrap">{input.prompt}</h2>
      {choices.length > 0 ? (
        <div className="mt-4 space-y-2">
          {choices.map((choice) => (
            <button
              key={choice}
              type="button"
              disabled={busy}
              onClick={() => reply(choice)}
              className="answer-button w-full justify-start text-left"
            >
              {choice}
            </button>
          ))}
        </div>
      ) : (
        <form
          className="mt-4 flex gap-2"
          onSubmit={(event) => {
            event.preventDefault()
            if (value.trim() !== '') reply(value)
          }}
        >
          <input
            value={value}
            onChange={(event) => setValue(event.target.value)}
            aria-label="Your answer"
            placeholder="Your answer"
            enterKeyHint="send"
            disabled={busy}
            className="min-h-12 min-w-0 flex-1 well rounded-[14px] px-3.5 placeholder:text-fg-subtle"
          />
          <button
            type="submit"
            className="answer-button answer-primary"
            disabled={busy || value.trim() === ''}
          >
            Send answer
          </button>
        </form>
      )}
    </>
  )
}
