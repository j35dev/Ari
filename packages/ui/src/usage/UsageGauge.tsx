import { headlineLimit, limitLevel, type LimitLevel, type UsageWindow } from './limits'

export const LEVEL_TEXT: Record<LimitLevel, string> = {
  calm: 'text-fg-muted',
  near: 'text-warning',
  critical: 'text-danger',
}
export const LEVEL_BAR: Record<LimitLevel, string> = {
  // Not the accent: in a red or amber theme a healthy limit would look like a warning.
  calm: 'bg-fg/60',
  near: 'bg-warning',
  critical: 'bg-danger',
}

function Ring({ radius, used, tone }: { radius: number; used: number; tone: string }) {
  const circle = {
    cx: 8,
    cy: 8,
    r: radius,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
  }
  return (
    <g className={tone}>
      <circle {...circle} opacity="0.2" />
      {used > 0 ? (
        <circle
          {...circle}
          pathLength="100"
          strokeDasharray={`${Math.min(100, used)} 100`}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </g>
  )
}

/**
 * An account's everyday limits at a glance: the 5-hour one inside, the longer
 * one around it. Limits on a single model are left to the list.
 */
export function UsageGauge({
  windows,
  outdated = false,
  className = 'size-4',
}: {
  windows: readonly UsageWindow[]
  /** The numbers are old: drawn without their warning colours. */
  outdated?: boolean
  className?: string
}) {
  const everyday = windows.filter((window) => !window.label.includes(' · '))
  // Read as if nothing were used, so a filling week never swaps the rings.
  const inner = headlineLimit(everyday.map((window) => ({ ...window, usedPercent: 0 })))?.label
  const rings = [
    ...everyday.filter((window) => window.label === inner),
    ...everyday.filter((window) => window.label !== inner),
  ]
    .slice(0, 2)
    .map((window) => window.usedPercent)
  return (
    <svg viewBox="0 0 16 16" className={`shrink-0 ${className}`} aria-hidden="true">
      {(rings.length > 0 ? rings : [0]).map((used, index, all) => (
        <Ring
          key={index}
          radius={all.length === 1 ? 6 : index === 0 ? 3.5 : 6.75}
          used={used}
          tone={outdated ? 'text-fg-subtle' : LEVEL_TEXT[limitLevel(used)]}
        />
      ))}
    </svg>
  )
}
