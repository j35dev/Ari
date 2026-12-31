import { memo, useId, type CSSProperties } from 'react'
import { BOT_HUES, type BotLook, type BotMood } from '@ari/contracts/bots'
import {
  SHAPES,
  browserHitTest,
  ditherCells,
  eyeMarks,
  pixelBody,
  pixelEyes,
  styleAt,
  type EyeMark,
} from './bot-look'
import './bot-face.css'

/** The hue a look wears, as an oklch angle. */
export function botHue(colour: number): number {
  return BOT_HUES[colour] ?? BOT_HUES[0]
}

/** Sets the bot's hue on an element so `--bot-tint` resolves under it. */
export function botTint(colour: number): CSSProperties {
  return { '--bot-h': botHue(colour) } as CSSProperties
}

/** One eye of a face, bot or Chief. */
export function Eye({ mark }: { mark: EyeMark }) {
  if (mark.kind === 'circle')
    return <circle className="bot-eye" cx={mark.cx} cy={mark.cy} r={mark.r} />
  if (mark.kind === 'arc')
    return <path className="bot-eye-line" d={mark.d} strokeWidth={5.5} strokeLinecap="round" />
  return (
    <rect
      className="bot-eye"
      x={mark.x}
      y={mark.y}
      width={mark.width}
      height={mark.height}
      rx={mark.rx}
    />
  )
}

/**
 * A bot's face: one of ten shapes in one of four styles and eight colours,
 * with eyes that show its mood. Flat colour only; the soft style's top-to-foot
 * shade is the one gradient. Decorative unless `label` names it.
 */
export const BotAvatar = memo(function BotAvatar({
  look,
  size,
  mood = 'idle',
  label,
  className,
}: {
  look: BotLook
  size: number
  mood?: BotMood
  /** Accessible name; without it the face is hidden from assistive tech. */
  label?: string
  className?: string
}) {
  const id = useId()
  const shape = SHAPES[look.shape]
  let style = styleAt(look.style, size)
  const inside = style === 'pixel' ? browserHitTest() : null
  if (style === 'pixel' && inside === null) style = 'flat'

  const frame = {
    className: ['bot-face bot-tint', className].filter(Boolean).join(' '),
    width: size,
    height: size,
    viewBox: '0 0 100 100',
    style: botTint(look.colour),
    'data-shape': look.shape,
    'data-style': style,
    'data-mood': mood,
    ...(label === undefined
      ? { 'aria-hidden': true as const }
      : { role: 'img' as const, 'aria-label': label }),
  }

  if (style === 'pixel' && inside !== null) {
    return (
      <svg {...frame} shapeRendering="crispEdges">
        {pixelBody(look.shape, inside).map((cell) => (
          <rect
            key={`${cell.x}:${cell.y}`}
            className="bot-body"
            strokeWidth={0}
            x={cell.x}
            y={cell.y}
            width={cell.width}
            height={cell.height}
          />
        ))}
        <g className="bot-eyes">
          {pixelEyes(look.shape, mood).map((cell) => (
            <rect
              key={`${cell.x}:${cell.y}`}
              className="bot-eye"
              x={cell.x}
              y={cell.y}
              width={cell.width}
              height={cell.height}
            />
          ))}
        </g>
      </svg>
    )
  }

  const outline = { d: shape.d, strokeWidth: shape.sw ?? 0, strokeLinejoin: 'round' as const }
  const gradientId = `${id}-shade`
  const maskId = `${id}-mask`
  return (
    <svg {...frame}>
      {style === 'soft' ? (
        <>
          <defs>
            <linearGradient
              id={gradientId}
              gradientUnits="userSpaceOnUse"
              x1="0"
              y1="8"
              x2="0"
              y2="92"
            >
              <stop offset="0" className="bot-stop-top" />
              <stop offset="1" className="bot-stop-foot" />
            </linearGradient>
          </defs>
          <path {...outline} fill={`url(#${gradientId})`} stroke={`url(#${gradientId})`} />
        </>
      ) : style === 'dither' ? (
        <>
          <defs>
            <mask id={maskId}>
              <path {...outline} fill="#fff" stroke="#fff" />
            </mask>
          </defs>
          <g
            className="bot-body"
            strokeWidth={0}
            mask={`url(#${maskId})`}
            shapeRendering="crispEdges"
          >
            {ditherCells(shape.bottom).map((cell) => (
              <rect
                key={`${cell.x}:${cell.y}`}
                x={cell.x}
                y={cell.y}
                width={cell.width}
                height={cell.height}
              />
            ))}
          </g>
        </>
      ) : (
        <path {...outline} className="bot-body" />
      )}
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

const TEAM_DOTS: readonly (readonly [number, number])[] = [
  [2.2, 2.2],
  [5.4, 2.2],
  [2.2, 5.4],
  [5.4, 5.4],
]

/** A team's mark: its members' colours as four dots on a tile. */
export function TeamMark({ colours, size }: { colours: readonly number[]; size: number }) {
  const shown = colours.length > 0 ? colours : [0, 1, 2, 3]
  return (
    <svg
      className="bot-face bot-team-mark"
      width={size}
      height={size}
      viewBox="0 0 10 10"
      aria-hidden
    >
      <rect className="bot-team-tile" width="10" height="10" rx="3" />
      {TEAM_DOTS.map(([x, y], index) => (
        <rect
          key={index}
          className="bot-tint bot-team-dot"
          style={botTint(shown[index % shown.length] ?? 0)}
          x={x}
          y={y}
          width="2.4"
          height="2.4"
          rx="1.2"
        />
      ))}
    </svg>
  )
}
