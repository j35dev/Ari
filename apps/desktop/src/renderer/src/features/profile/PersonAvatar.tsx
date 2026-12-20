import type { CSSProperties } from 'react'
import { cx } from '../../lib/recipes'

/** Eight person colours, used when someone has no picture. */
export const PERSON_COLOURS = [
  'oklch(0.82 0.08 250)',
  'oklch(0.83 0.09 350)',
  'oklch(0.85 0.1 150)',
  'oklch(0.87 0.1 90)',
  'oklch(0.8 0.1 300)',
  'oklch(0.84 0.09 200)',
  'oklch(0.82 0.11 40)',
  'oklch(0.86 0.07 120)',
] as const

export function initial(name: string): string {
  return (name.trim()[0] ?? '?').toUpperCase()
}

/** A person: their picture, or their initial on their colour. */
export function PersonAvatar({
  name,
  colour,
  picture,
  size = 22,
  online,
  className,
  style,
}: {
  name: string
  colour: number
  picture?: string | null
  size?: number
  /** Draws a presence dot; omitted when presence does not matter here. */
  online?: boolean
  className?: string
  style?: CSSProperties
}) {
  return (
    <span
      aria-hidden
      className={cx(
        'relative inline-grid shrink-0 place-items-center rounded-full font-semibold text-[#141416]',
        className,
      )}
      style={{
        ...style,
        width: size,
        height: size,
        fontSize: Math.max(9, Math.round(size * 0.42)),
        background: picture ? undefined : PERSON_COLOURS[colour % PERSON_COLOURS.length],
      }}
    >
      {picture ? (
        <img
          src={picture}
          alt=""
          draggable={false}
          className="size-full rounded-full object-cover"
        />
      ) : size >= 12 ? (
        // Too small for a letter, the colour alone says who.
        initial(name)
      ) : null}
      {online !== undefined ? (
        <span
          className={cx(
            'absolute -bottom-0.5 -right-0.5 size-[7px] rounded-full ring-2 ring-surface-0',
            online ? 'bg-success' : 'bg-fg-subtle/60',
          )}
        />
      ) : null}
    </span>
  )
}
