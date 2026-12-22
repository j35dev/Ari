import { cx } from '../../lib/recipes'
import { effortLevels } from '../session/effort-level'
import { sentenceCase } from '../session/TextPicker'

/** How hard the model thinks, as the picker needs it. */
export interface EffortControl {
  options: readonly { id: string; label: string; description?: string }[]
  /** The level in force; null leaves it to the agent. */
  value: string | null
  /** What to call it when no option names it. */
  label: string
  onChange: (id: string | null) => void
  /** Offers a way back to the agent's own level. */
  resettable?: boolean
  disabled?: boolean
  title?: string
}

/** What the model button says about effort. */
export function effortName(effort: EffortControl): string {
  const option = effort.options.find((entry) => entry.id === effort.value)
  return option ? sentenceCase(option.label) : effort.label
}

/**
 * The effort levels as one track of steps, lowest first, under the models they
 * belong to. Every level is one click away and the filled part says how far up
 * the current one is.
 */
export function EffortSteps({ effort }: { effort: EffortControl }) {
  const levels = effortLevels(effort.options)
  const steps = effort.options
    .map((option, index) => ({ option, filled: levels[index]?.filled ?? index }))
    .sort((a, b) => a.filled - b.filled)
  if (steps.length === 0) return null
  const at = steps.findIndex((step) => step.option.id === effort.value)

  return (
    <div className="shrink-0 border-t border-border px-2.5 pb-1 pt-2.5" title={effort.title}>
      <div className="flex h-5 items-center gap-2 text-[12.5px]">
        <span className="text-fg-subtle">Effort</span>
        <span className="min-w-0 flex-1 truncate font-medium text-fg">{effortName(effort)}</span>
        {effort.resettable && effort.value !== null ? (
          <button
            type="button"
            onClick={() => effort.onChange(null)}
            disabled={effort.disabled}
            className="rounded-sm text-xs text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            Use default
          </button>
        ) : null}
      </div>
      <div
        role="radiogroup"
        aria-label="Effort"
        className="-mx-0.5 flex"
        onKeyDown={(event) => {
          const step = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[event.key]
          if (step === undefined) return
          event.preventDefault()
          event.stopPropagation()
          const next = steps[Math.min(steps.length - 1, Math.max(0, at + step))]
          if (!next || next.option.id === effort.value) return
          effort.onChange(next.option.id)
          const rows = event.currentTarget.querySelectorAll<HTMLElement>('[role=radio]')
          rows[steps.indexOf(next)]?.focus()
        }}
      >
        {steps.map(({ option }, index) => (
          <button
            key={option.id}
            type="button"
            role="radio"
            aria-checked={index === at}
            aria-label={sentenceCase(option.label)}
            title={
              option.description
                ? `${sentenceCase(option.label)}: ${option.description}`
                : sentenceCase(option.label)
            }
            disabled={effort.disabled}
            tabIndex={index === Math.max(0, at) ? 0 : -1}
            onClick={() => effort.onChange(option.id)}
            className="group flex h-6 flex-1 items-center px-0.5 focus-visible:outline-none disabled:opacity-50"
          >
            <span
              className={cx(
                'h-1.5 w-full rounded-full transition-colors duration-[var(--ari-dur-fast)] group-focus-visible:ring-2 group-focus-visible:ring-accent-ring',
                index <= at ? 'bg-accent' : 'bg-fg/12 group-hover:bg-fg/25',
              )}
            />
          </button>
        ))}
      </div>
    </div>
  )
}
