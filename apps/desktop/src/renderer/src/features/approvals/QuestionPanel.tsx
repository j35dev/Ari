import { useEffect, useRef, useState } from 'react'
import type { FormEvent, KeyboardEvent } from 'react'
import { Button } from '@ari/ui/button'
import { Input } from '@ari/ui/input'
import { Textarea } from '@ari/ui/textarea'
import { Checkbox } from '@ari/ui/checkbox'
import { Check } from 'lucide-react'
import { cx } from '../../lib/recipes'
import { destructiveButton } from './buttons'
import {
  encodeAnswers,
  optionValue,
  parseQuestionPayload,
  type AnswerMap,
  type AnswerValue,
  type QuestionItem,
} from './questionnaire'

const AUTO_ADVANCE_MS = 180
const OTHER_LABEL = 'Other'

/**
 * One answer: a 32px row that grows only when a description wraps. `shrink-0`
 * because the list is a height-capped flex column: once wrapped options and the
 * custom-answer box overflow it, flex-shrink squeezes each row back to its
 * 32px minimum and the wrapped text spills over the rows below.
 */
const OPTION_ROW =
  'flex min-h-8 w-full min-w-0 shrink-0 items-center rounded-md px-2.5 py-1 transition-colors'

/** The row as a button: number key, label, and a check once it is the answer. */
const OPTION_BUTTON =
  'gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring disabled:pointer-events-none disabled:opacity-50'

/** The digit that picks the row from the keyboard. */
const OPTION_KEY =
  'flex size-[18px] shrink-0 items-center justify-center rounded-sm bg-fg/9 font-mono text-[11px] text-fg-subtle'

/** The same mark the permission row wears: something here waits on the user. */
function NeedsYouDot() {
  return (
    <span
      aria-hidden="true"
      className="mx-[3.5px] mt-[6px] size-[7px] shrink-0 rounded-full bg-warning ring-[3px] ring-warning-subtle"
    />
  )
}

/** The values picked so far in a multi select. */
function selectedValues(value: AnswerValue | undefined): string[] {
  if (Array.isArray(value)) return value
  return value === undefined || value === '' ? [] : [value]
}

/** `set` minus `key`, without mutating the original. */
function without(set: ReadonlySet<string>, key: string): ReadonlySet<string> {
  if (!set.has(key)) return set
  const next = new Set(set)
  next.delete(key)
  return next
}

export interface QuestionPanelProps {
  /** Question text asked by the agent/provider. */
  prompt: string
  /** JSON string containing choices, a questionnaire, or a plan-approval. */
  choicesJson: string | null
  /** Called with the chosen option, submitted free-text, or encoded answers. */
  onRespond: (value: string) => void
  /**
   * Called when the user skips the question (Skip button or Esc). The host
   * answers with an empty value so the agent proceeds with its best judgment
   * instead of parking on the question forever. Absent hides the Skip button.
   */
  onCancel?: () => void
}

/**
 * One-question-at-a-time interview. Options are full-width rows with a
 * number key, label, and description — not a stacked multi-question grid.
 * Every choice list ends with Other so the user can type their own answer.
 */
export function QuestionPanel({ prompt, choicesJson, onRespond, onCancel }: QuestionPanelProps) {
  const payload = parseQuestionPayload(prompt, choicesJson)
  if (payload.kind === 'plan-approval') {
    return (
      <PlanApproval
        prompt={payload.prompt}
        planContent={payload.planContent}
        onRespond={onRespond}
      />
    )
  }
  if (payload.kind === 'questionnaire') {
    return <Interview questions={payload.questions} onRespond={onRespond} onCancel={onCancel} />
  }
  if (payload.kind === 'choices') {
    return (
      <Interview
        questions={[
          {
            id: 'choice',
            question: payload.prompt,
            options: payload.choices.map((label) => ({ id: label, label })),
            multiSelect: false,
          },
        ]}
        onRespond={(value) => {
          try {
            const parsed = JSON.parse(value) as { answers?: Record<string, AnswerValue> }
            const choice = parsed.answers?.['choice']
            onRespond(typeof choice === 'string' ? choice : value)
          } catch {
            onRespond(value)
          }
        }}
        onCancel={onCancel}
      />
    )
  }
  return <FreeText prompt={payload.prompt} onRespond={onRespond} onCancel={onCancel} />
}

function Interview({
  questions,
  onRespond,
  onCancel,
}: {
  questions: QuestionItem[]
  onRespond: (value: string) => void
  onCancel?: () => void
}) {
  const [index, setIndex] = useState(0)
  const [answers, setAnswers] = useState<AnswerMap>({})
  /**
   * The questions answered from the Other box rather than from the list.
   * Whether an answer is custom is a fact about the action the user took, and
   * only the panel sees it — `encodeAnswers` cannot recover it from the text,
   * because a multi select's values match no single option and a typed answer
   * may spell one.
   */
  const [typed, setTyped] = useState<ReadonlySet<string>>(() => new Set())
  const [otherOpen, setOtherOpen] = useState(false)
  const [otherDraft, setOtherDraft] = useState('')
  const [busy, setBusy] = useState(false)
  const advanceTimer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const question = questions[index]

  const clearAdvance = (): void => {
    if (advanceTimer.current !== null) {
      clearTimeout(advanceTimer.current)
      advanceTimer.current = null
    }
  }

  useEffect(
    () => () => {
      if (advanceTimer.current !== null) clearTimeout(advanceTimer.current)
    },
    [],
  )

  if (question === undefined) return null

  const total = questions.length
  const last = index === total - 1
  const answer: AnswerValue | undefined = answers[question.id]
  const picked = selectedValues(answer)
  const text = typeof answer === 'string' ? answer : ''
  /**
   * A question with no options is an ordinary free-text question. Without
   * this it renders as an empty list plus the "Other" row the panel always
   * appends — an Other-only selector for a question that never had choices.
   */
  const choiceLess = question.options.length === 0
  const custom = choiceLess || otherOpen

  const restoreOther = (at: number, map: AnswerMap, typedIds: ReadonlySet<string>): void => {
    const q = questions[at]
    const value = q === undefined ? undefined : map[q.id]
    const restored = typeof value === 'string' ? value : ''
    // A choice-less question always answers through the box, so its draft is
    // the answer; a question with options reopens the box only when the answer
    // was typed rather than picked.
    const reopens = q !== undefined && (q.options.length === 0 || typedIds.has(q.id))
    if (reopens && restored.length > 0) {
      setOtherOpen(true)
      setOtherDraft(restored)
      return
    }
    setOtherOpen(false)
    setOtherDraft('')
  }

  const goTo = (nextIndex: number, map: AnswerMap, typedIds: ReadonlySet<string>): void => {
    clearAdvance()
    setIndex(nextIndex)
    restoreOther(nextIndex, map, typedIds)
  }

  const finish = (next: AnswerMap, typedIds: ReadonlySet<string>): void => {
    if (busy) return
    setBusy(true)
    onRespond(encodeAnswers(questions, next, typedIds))
  }

  const commit = (value: string, advance: boolean): void => {
    if (busy) return
    const next = { ...answers, [question.id]: value }
    const nextTyped = without(typed, question.id)
    setAnswers(next)
    setTyped(nextTyped)
    setOtherOpen(false)
    if (!advance) return
    if (last) {
      finish(next, nextTyped)
      return
    }
    clearAdvance()
    advanceTimer.current = setTimeout(() => goTo(index + 1, next, nextTyped), AUTO_ADVANCE_MS)
  }

  const continueNext = (): void => {
    if (busy) return
    const next = { ...answers }
    let nextTyped: ReadonlySet<string>
    if (custom) {
      const typedText = otherDraft.trim()
      if (typedText === '') return
      next[question.id] = typedText
      nextTyped = new Set(typed).add(question.id)
    } else {
      if (question.multiSelect) {
        if (picked.length === 0) return
        next[question.id] = picked
      } else if (text.trim() === '') {
        return
      }
      nextTyped = without(typed, question.id)
    }
    setAnswers(next)
    setTyped(nextTyped)
    if (last) {
      finish(next, nextTyped)
      return
    }
    goTo(index + 1, next, nextTyped)
  }

  const toggleMulti = (value: string): void => {
    if (busy) return
    const next = picked.includes(value) ? picked.filter((s) => s !== value) : [...picked, value]
    setAnswers({ ...answers, [question.id]: next })
  }

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>): void => {
    if (busy) return
    if (event.key === 'Escape') {
      // Focus inside the custom-answer box only closes the box (handled on
      // the textarea); anywhere else Esc skips the whole question. A
      // choice-less question has no box to close — its textarea *is* the
      // answer — so Esc skips there too, as the Skip tooltip promises.
      const inField =
        event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement
      if (inField && !choiceLess) return
      event.preventDefault()
      onCancel?.()
      return
    }
    if (event.target instanceof HTMLInputElement || event.target instanceof HTMLTextAreaElement)
      return
    if (event.key === 'Enter') {
      event.preventDefault()
      continueNext()
      return
    }
    const digit = '123456789'.indexOf(event.key)
    if (digit === -1) return
    if (digit === question.options.length && !choiceLess) {
      event.preventDefault()
      setOtherOpen(true)
      return
    }
    const option = question.options[digit]
    if (option === undefined) return
    event.preventDefault()
    if (question.multiSelect) {
      toggleMulti(optionValue(option))
      return
    }
    commit(optionValue(option), true)
  }

  const canContinue = custom
    ? otherDraft.trim() !== ''
    : question.multiSelect
      ? picked.length > 0
      : text.trim() !== ''

  // The panel is one entry in the tab on the composer's top edge, alongside
  // approval rows, not a card of its own. So it carries no border, surface or
  // shadow: the tab already supplies those, and a second frame inside the
  // first is what made it read as a separate window rather than something the
  // composer grew.
  return (
    <section
      role="region"
      aria-label="Agent question"
      tabIndex={0}
      onKeyDown={handleKeyDown}
      className="px-3.5 py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring"
    >
      <div className="flex items-baseline gap-3">
        <h2
          className="flex min-w-0 flex-1 items-start gap-2.5 text-sm font-medium leading-snug text-fg"
          aria-live="polite"
        >
          <NeedsYouDot />
          <span className="min-w-0">{question.question}</span>
        </h2>
        {question.header ? (
          <p className="max-w-[30%] shrink-0 truncate text-xs text-fg-subtle">{question.header}</p>
        ) : null}
        {total > 1 ? (
          <p className="shrink-0 text-xs tabular-nums text-fg-subtle">
            Question {index + 1} of {total}
          </p>
        ) : null}
      </div>
      <div className="ari-scroll mt-2 flex max-h-56 flex-col overflow-y-auto">
        {question.multiSelect
          ? question.options.map((option) => {
              const selected = picked.includes(optionValue(option))
              return (
                <div
                  key={option.id}
                  className={cx(OPTION_ROW, selected ? 'bg-fg/9' : 'hover:bg-fg/5')}
                >
                  <Checkbox
                    className="w-full min-w-0"
                    checked={selected}
                    disabled={busy}
                    onChange={() => toggleMulti(optionValue(option))}
                  >
                    <span className="flex min-w-0 flex-wrap items-baseline gap-x-2.5">
                      <span className="text-[13px] text-fg">{option.label}</span>
                      {option.description ? (
                        <span className="text-xs text-fg-subtle">{option.description}</span>
                      ) : null}
                    </span>
                  </Checkbox>
                </div>
              )
            })
          : question.options.map((option, i) => {
              const selected = !custom && answer === optionValue(option)
              return (
                <button
                  key={option.id}
                  type="button"
                  disabled={busy}
                  aria-pressed={selected}
                  onClick={() => commit(optionValue(option), true)}
                  className={cx(OPTION_ROW, OPTION_BUTTON, selected ? 'bg-fg/9' : 'hover:bg-fg/5')}
                >
                  <kbd className={OPTION_KEY}>{i + 1}</kbd>
                  <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
                    <span className="text-[13px] text-fg">{option.label}</span>
                    {option.description ? (
                      <span className="text-xs text-fg-subtle">{option.description}</span>
                    ) : null}
                  </span>
                  {selected ? (
                    <Check size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-fg" />
                  ) : null}
                </button>
              )
            })}
        {choiceLess ? null : (
          <button
            type="button"
            disabled={busy}
            aria-pressed={otherOpen}
            aria-expanded={otherOpen}
            onClick={() => setOtherOpen((open) => !open)}
            className={cx(OPTION_ROW, OPTION_BUTTON, otherOpen ? 'bg-fg/9' : 'hover:bg-fg/5')}
          >
            <kbd className={OPTION_KEY}>{question.options.length + 1}</kbd>
            <span className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-2.5">
              <span className="text-[13px] text-fg-muted">{OTHER_LABEL}</span>
              <span className="text-xs text-fg-subtle">Describe your own answer</span>
            </span>
            {otherOpen ? (
              <Check size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-fg" />
            ) : null}
          </button>
        )}
        {custom ? (
          <div className="mt-1.5 px-0.5 pb-0.5">
            <label htmlFor="question-other-input" className="mb-1 block text-xs text-fg-subtle">
              {choiceLess ? 'Your answer' : 'Custom answer'}
            </label>
            <Textarea
              id="question-other-input"
              autoFocus
              autoGrow
              value={otherDraft}
              disabled={busy}
              onChange={(event) => setOtherDraft(event.target.value)}
              onKeyDown={(event) => {
                // Esc backs out of the custom box without skipping the
                // question. A choice-less question has no box to back out of,
                // so Esc falls through to the section handler and skips.
                if (event.key !== 'Escape' || choiceLess) return
                event.stopPropagation()
                setOtherOpen(false)
              }}
              placeholder={choiceLess ? 'Type your answer…' : 'Describe what you want instead…'}
            />
            <p className="mt-1 text-xs leading-relaxed text-fg-subtle">
              Your text is sent as the answer when you press {last ? 'Submit' : 'Continue'}.
            </p>
          </div>
        ) : null}
      </div>
      <div className="mt-2.5 flex items-center gap-1.5">
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={busy}
            onClick={onCancel}
            title="Skip this question — the agent proceeds with its best judgment (Esc)"
          >
            Skip
          </Button>
        ) : null}
        <span className="flex-1" />
        {index > 0 ? (
          <Button
            type="button"
            variant="secondary"
            size="sm"
            disabled={busy}
            onClick={() => goTo(index - 1, answers, typed)}
          >
            Back
          </Button>
        ) : null}
        {/* Picking from a single-choice list answers by itself. */}
        {custom || question.multiSelect || canContinue ? (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={busy || !canContinue}
            onClick={continueNext}
          >
            {last ? 'Submit' : 'Continue'}
          </Button>
        ) : null}
      </div>
    </section>
  )
}

function PlanApproval({
  prompt,
  planContent,
  onRespond,
}: {
  prompt: string
  planContent: string
  onRespond: (value: string) => void
}) {
  const [mode, setMode] = useState<'idle' | 'changes'>('idle')
  const [feedback, setFeedback] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)

  const pick = (value: string): void => {
    if (chosen != null) return
    setChosen(value)
    onRespond(value)
  }

  return (
    <section role="region" aria-label="Plan approval" className="px-3.5 py-2.5">
      <p className="flex items-start gap-2.5 text-sm leading-snug text-fg">
        <NeedsYouDot />
        {prompt}
      </p>
      <p className="mt-1 ps-6 text-xs text-fg-subtle">The full plan is in the side panel.</p>
      {planContent.length > 0 ? (
        <pre className="ari-scroll mt-2.5 max-h-24 overflow-auto whitespace-pre-wrap rounded-lg border border-border bg-surface-0 px-3 py-2 font-mono text-[12.5px] leading-relaxed text-fg-muted">
          {planContent.slice(0, 280)}
          {planContent.length > 280 ? '…' : ''}
        </pre>
      ) : null}
      {mode === 'changes' ? (
        <form
          className="mt-2.5 flex flex-col gap-2"
          onSubmit={(event: FormEvent) => {
            event.preventDefault()
            const text = feedback.trim()
            pick(
              JSON.stringify({
                outcome: 'cancelled',
                ...(text.length > 0 ? { feedback: text } : {}),
              }),
            )
          }}
        >
          <Textarea
            aria-label="Requested changes"
            autoFocus
            value={feedback}
            onChange={(event) => setFeedback(event.target.value)}
            placeholder="What should change?"
          />
          <div className="flex justify-end gap-2">
            <Button type="button" variant="secondary" size="sm" onClick={() => setMode('idle')}>
              Back
            </Button>
            <Button type="submit" variant="primary" size="sm" disabled={chosen != null}>
              Send feedback
            </Button>
          </div>
        </form>
      ) : (
        <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
          <Button
            variant="primary"
            size="sm"
            disabled={chosen != null}
            onClick={() => pick('approved')}
          >
            Approve
          </Button>
          <Button
            variant="secondary"
            size="sm"
            disabled={chosen != null}
            onClick={() => setMode('changes')}
          >
            Request changes
          </Button>
          <button
            type="button"
            className={destructiveButton}
            disabled={chosen != null}
            onClick={() => pick('abandoned')}
          >
            Abandon
          </button>
        </div>
      )}
    </section>
  )
}

function FreeText({
  prompt,
  onRespond,
  onCancel,
}: {
  prompt: string
  onRespond: (value: string) => void
  onCancel?: () => void
}) {
  const [draft, setDraft] = useState('')
  const [chosen, setChosen] = useState<string | null>(null)
  const submit = (): void => {
    const value = draft.trim()
    if (value === '' || chosen != null) return
    setChosen(value)
    onRespond(value)
  }
  return (
    <section
      role="region"
      aria-label="Agent question"
      className="px-3.5 py-2.5"
      onKeyDown={(event) => {
        if (event.key === 'Escape' && chosen == null) {
          event.preventDefault()
          onCancel?.()
        }
      }}
    >
      <p className="flex items-start gap-2.5 text-sm leading-snug text-fg">
        <NeedsYouDot />
        {prompt}
      </p>
      <form
        className="mt-2 flex items-center gap-1.5"
        onSubmit={(event) => {
          event.preventDefault()
          submit()
        }}
      >
        <Input
          aria-label="Answer"
          autoFocus
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') {
              event.preventDefault()
              submit()
            }
          }}
          className="flex-1"
        />
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={chosen != null}
            onClick={onCancel}
            title="Skip this question — the agent proceeds with its best judgment (Esc)"
          >
            Skip
          </Button>
        ) : null}
        <Button
          type="submit"
          variant="primary"
          size="sm"
          disabled={draft.trim() === '' || chosen != null}
        >
          Submit
        </Button>
      </form>
    </section>
  )
}
