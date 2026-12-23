import { useState, type ReactNode } from 'react'
import type { RemoteApproval, RemoteInput } from '@ari/contracts/remote'
import { summarizeToolDetail } from '../../lib/format'
import { useArmed } from '../../lib/arm'
import { tapFeedback } from '../../lib/attention-signals'
import { describeApproval, parseChoices } from '../../lib/requests'
import { Subject } from '../home/NeedsYouDeck'

/**
 * What the agent is waiting on, in place of the composer: one request at a
 * time, the provider's own choices, and nothing else to tap by mistake.
 */
export function AttentionDock({
  approvals,
  inputs,
  onApprove,
  onAnswer,
  disabled = false,
}: {
  approvals: readonly RemoteApproval[]
  inputs: readonly RemoteInput[]
  onApprove: (approvalId: string, optionId: string) => Promise<void>
  onAnswer: (inputId: string, value: string) => Promise<void>
  disabled?: boolean
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const total = approvals.length + inputs.length
  // It rises where Send and Stop were: a tap already on its way must not answer it.
  const armed = useArmed(approvals[0]?.approvalId ?? inputs[0]?.inputId)
  const send = (answer: () => Promise<void>): void => {
    if (busy || disabled || !armed) return
    tapFeedback()
    setBusy(true)
    setFailure(null)
    void answer()
      .catch((error: unknown) =>
        setFailure(error instanceof Error ? error.message : 'The computer refused that.'),
      )
      .finally(() => setBusy(false))
  }
  const [approval] = approvals
  const [input] = inputs
  return (
    <section
      aria-label="The agent is waiting for you"
      className="mobile-composer dock-rise relative z-10 flex max-h-[78%] shrink-0 flex-col px-3 pt-1"
    >
      <div className="dock-card min-h-0 overflow-y-auto overscroll-contain p-4 shadow-[var(--ari-shadow-2)]">
        <p className="flex items-center gap-2 text-[13px] font-medium text-warning">
          <span aria-hidden className="size-2 rounded-full bg-warning" />
          {approval !== undefined ? 'Needs your approval' : 'Needs your answer'}
          {total > 1 && <span className="ml-auto font-normal text-fg-subtle">1 of {total}</span>}
        </p>
        {approval !== undefined ? (
          <Approval
            key={approval.approvalId}
            approval={approval}
            busy={busy || disabled}
            onPick={(optionId) => send(() => onApprove(approval.approvalId, optionId))}
          />
        ) : input !== undefined ? (
          <Question
            key={input.inputId}
            input={input}
            busy={busy || disabled}
            onAnswer={(value) => send(() => onAnswer(input.inputId, value))}
          />
        ) : null}
        {failure !== null && (
          <p role="alert" className="mt-3 text-[13px] text-danger">
            {failure}
          </p>
        )}
      </div>
    </section>
  )
}

function Approval({
  approval,
  busy,
  onPick,
}: {
  approval: RemoteApproval
  busy: boolean
  onPick: (optionId: string) => void
}): ReactNode {
  const [full, setFull] = useState(false)
  const { question, subject, reason } = describeApproval(approval)
  const primary = approval.options.find((option) => option.kind?.startsWith('allow') === true)
  const reject = approval.options.find((option) => option.kind?.startsWith('reject') === true)
  // The two answers people give sit side by side, in the order the home deck has them;
  // standing grants go beneath them.
  const rest = approval.options.filter((option) => option !== primary && option !== reject)
  return (
    <>
      <h2 className="ask-title">{question}</h2>
      {reason !== null && <p className="mt-1 text-[15px] leading-snug text-fg-muted">{reason}</p>}
      {subject !== null && <Subject text={subject} />}
      {full && (
        <pre className="step-detail well mt-2 max-h-48">
          {pretty(approval.summaryJson) || summarizeToolDetail(approval.summaryJson)}
        </pre>
      )}
      <button
        type="button"
        aria-expanded={full}
        className="min-h-11 text-[13px] text-fg-subtle"
        onClick={() => setFull((shown) => !shown)}
      >
        {full ? 'Hide full request' : 'Show full request'}
      </button>
      <div className="flex gap-2.5">
        {reject !== undefined && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onPick(reject.optionId)}
            className="answer-button flex-1"
          >
            {reject.name}
          </button>
        )}
        {primary !== undefined && (
          <button
            type="button"
            disabled={busy}
            onClick={() => onPick(primary.optionId)}
            className="answer-button answer-primary flex-[1.35]"
          >
            {primary.name}
          </button>
        )}
      </div>
      {rest.length > 0 && (
        <div className="-mb-2 mt-4 border-t border-border pt-1">
          {rest.map((option) => (
            <button
              key={option.optionId}
              type="button"
              disabled={busy}
              onClick={() => onPick(option.optionId)}
              className="flex min-h-12 w-full items-center py-2 text-left text-[14.5px] leading-snug tracking-[-0.01em] text-fg-muted disabled:opacity-40"
            >
              {option.name}
            </button>
          ))}
        </div>
      )}
    </>
  )
}

function Question({
  input,
  busy,
  onAnswer,
}: {
  input: RemoteInput
  busy: boolean
  onAnswer: (value: string) => void
}): ReactNode {
  const [value, setValue] = useState('')
  const choices = parseChoices(input.choicesJson)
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
              onClick={() => onAnswer(choice)}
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
            if (value.trim() !== '') onAnswer(value)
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

function pretty(json: string): string {
  try {
    return JSON.stringify(JSON.parse(json) as unknown, null, 2)
  } catch {
    return ''
  }
}
