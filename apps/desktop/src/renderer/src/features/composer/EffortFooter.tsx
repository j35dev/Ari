import { EffortSlider, type EffortLevel } from '@ari/ui/effort-slider'
import { sentenceCase } from '../session/TextPicker'

/** How hard the model thinks, as the picker needs it. */
export interface EffortControl {
  options: readonly EffortLevel[]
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
 * The effort slider under the models it belongs to. It keeps its height where
 * a model offers no choice, so a pick never moves the rows under the pointer.
 */
export function EffortFooter({
  effort,
  none = 'No effort levels for this model',
}: {
  effort: EffortControl | null
  /** Said where there is nothing to set. */
  none?: string | undefined
}) {
  if (effort === null || effort.options.length < 2)
    return (
      <p className="flex h-24 shrink-0 items-center justify-center border-t border-border px-2.5 text-xs text-fg-subtle">
        {none}
      </p>
    )
  return (
    <div className="h-24 shrink-0 border-t border-border px-2.5 pt-2" title={effort.title}>
      <EffortSlider
        size="compact"
        options={effort.options.map((option) => ({
          ...option,
          label: sentenceCase(option.label),
        }))}
        selected={effort.value}
        unsetLabel={effort.label}
        onSelect={effort.onChange}
        disabled={effort.disabled ?? false}
        action={
          effort.resettable && effort.value !== null ? (
            <button
              type="button"
              onClick={() => effort.onChange(null)}
              disabled={effort.disabled}
              className="ms-auto shrink-0 rounded-sm text-xs text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              Use default
            </button>
          ) : null
        }
      />
    </div>
  )
}
