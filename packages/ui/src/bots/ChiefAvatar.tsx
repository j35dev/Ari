import { memo, useId, type CSSProperties } from 'react'
import type { BotMood } from '@ari/contracts/bots'
import type { ChiefLook } from '@ari/contracts/chiefs'
import { Eye, botTint } from './BotAvatar'
import { SHAPES, eyeMarks, type ShapeSpec } from './bot-look'
import './chief-face.css'

/** Where the sectors end: a ring of points outside every shape. */
const FACET_RIM: readonly (readonly [number, number])[] = [
  [50, -5],
  [105, 8],
  [105, 62],
  [82, 105],
  [50, 105],
  [18, 105],
  [-5, 62],
  [-5, 8],
]
/** How much lighter or deeper each sector is than the Chief's colour, lit from the top left. */
const FACET_SHADE = [0.07, 0.01, -0.06, -0.13, -0.17, -0.1, -0.02, 0.1] as const

/**
 * The one style every Chief wears and no bot can pick. To give Chiefs another,
 * change what this draws; it fills the 100 by 100 field and the shape cuts it out.
 */
function ChiefTexture({ shape }: { shape: ShapeSpec }) {
  return FACET_RIM.map(([x, y], index) => {
    const [nextX, nextY] = FACET_RIM[(index + 1) % FACET_RIM.length]!
    return (
      <path
        key={index}
        className="chief-facet"
        style={{ '--facet-l': FACET_SHADE[index] } as CSSProperties}
        d={`M50 ${shape.ey + 8}L${x} ${y}L${nextX} ${nextY}Z`}
        strokeWidth={0.6}
      />
    )
  })
}

/**
 * A Chief's face: a bot's shape, colour and eyes in the style only Chiefs wear.
 * The style holds at every size, so a small Chief is never mistaken for a bot.
 * Decorative unless `label` names it.
 */
export const ChiefAvatar = memo(function ChiefAvatar({
  look,
  size,
  mood = 'idle',
  label,
  className,
}: {
  look: ChiefLook
  size: number
  mood?: BotMood
  /** Accessible name; without it the face is hidden from assistive tech. */
  label?: string
  className?: string
}) {
  const maskId = `${useId()}-chief`
  const shape = SHAPES[look.shape]
  return (
    <svg
      className={['bot-face bot-tint', className].filter(Boolean).join(' ')}
      width={size}
      height={size}
      viewBox="0 0 100 100"
      style={botTint(look.colour)}
      data-shape={look.shape}
      data-style="chief"
      data-mood={mood}
      {...(label === undefined ? { 'aria-hidden': true } : { role: 'img', 'aria-label': label })}
    >
      <defs>
        <mask id={maskId}>
          <path
            d={shape.d}
            fill="#fff"
            stroke="#fff"
            strokeWidth={shape.sw ?? 0}
            strokeLinejoin="round"
          />
        </mask>
      </defs>
      <g mask={`url(#${maskId})`}>
        <ChiefTexture shape={shape} />
      </g>
      <g transform={`translate(0 ${shape.ey - 45})`}>
        <g className="bot-eyes">
          {eyeMarks(mood, shape.dx).map((mark, index) => (
            <Eye key={index} mark={mark} />
          ))}
        </g>
      </g>
    </svg>
  )
})
