import type { ReactNode } from 'react'
import { SegmentedControl } from '../components/SegmentedControl'
import { Switch } from '../components/Switch'

export interface SpeedOption {
  id: string
  label: string
  /** What it gives and costs, in the provider's terms. */
  description?: string | undefined
}

const STANDARD = 'standard'

/**
 * The faster speeds a model offers above its standard one: a switch for one, a
 * short choice for more. Nothing for a model that has only the standard speed.
 */
export function SpeedChoice({
  options,
  selected,
  onSelect,
  size = 'touch',
  disabled = false,
}: {
  options: readonly SpeedOption[]
  /** Null is the standard speed. */
  selected: string | null
  onSelect: (speed: string | null) => void
  size?: 'touch' | 'compact'
  disabled?: boolean
}): ReactNode {
  const first = options[0]
  if (first === undefined) return null
  const compact = size === 'compact'
  const chosen = options.find((option) => option.id === selected)
  const single = options.length === 1
  const note = (single ? first : chosen)?.description
  const noteText = `min-w-0 truncate text-fg-subtle ${compact ? 'text-[11px]' : 'text-[13px]'}`
  const heading = (
    <span
      className={`flex shrink-0 items-center gap-1.5 ${compact ? 'text-[12.5px]' : 'text-[14px]'} ${chosen ? 'text-fg' : 'text-fg-muted'}`}
    >
      <svg
        viewBox="0 0 24 24"
        width={compact ? 12 : 14}
        height={compact ? 12 : 14}
        fill={chosen ? 'currentColor' : 'none'}
        stroke="currentColor"
        strokeWidth={1.75}
        strokeLinejoin="round"
        aria-hidden
        className={chosen ? 'text-accent' : 'text-fg-subtle'}
      >
        {/* lucide FastForward: a bolt already means "Full access" beside the model button. */}
        <path d="M12 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 12 18z" />
        <path d="M2 6a2 2 0 0 1 3.414-1.414l6 6a2 2 0 0 1 0 2.828l-6 6A2 2 0 0 1 2 18z" />
      </svg>
      {single ? first.label : 'Speed'}
    </span>
  )
  if (single)
    return (
      <div className={`flex items-center gap-2 ${compact ? 'h-9' : 'h-11'}`}>
        {heading}
        <span className={`flex-1 ${noteText}`} title={note}>
          {note}
        </span>
        <Switch
          checked={chosen !== undefined}
          onCheckedChange={(on) => onSelect(on ? first.id : null)}
          disabled={disabled}
          aria-label={`${first.label} speed`}
          {...(note === undefined ? {} : { 'aria-description': note })}
        />
      </div>
    )
  return (
    <div className="py-1">
      <div className="flex items-center justify-between gap-2">
        {heading}
        <fieldset disabled={disabled} className="contents">
          <SegmentedControl
            size="sm"
            role="group"
            aria-label="Speed"
            className={disabled ? 'opacity-50' : ''}
            options={[
              { value: STANDARD, label: 'Standard' },
              ...options.map((option) => ({ value: option.id, label: option.label })),
            ]}
            value={chosen?.id ?? STANDARD}
            onChange={(next) => onSelect(next === STANDARD ? null : next)}
          />
        </fieldset>
      </div>
      {/* Keeps its line at standard speed, so a choice never moves the menu. */}
      <p className={`mt-0.5 h-4 text-end ${noteText}`} title={note}>
        {note}
      </p>
    </div>
  )
}
