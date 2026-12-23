import {
  useEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type PointerEvent,
  type ReactNode,
} from 'react'
import { orderEfforts } from './order-efforts'
import './effort-slider.css'

export interface EffortLevel {
  id: string
  label: string
  description?: string | undefined
  /** The level the agent uses by itself. */
  current?: boolean | undefined
}

/** The thumb's middle never comes closer to an end than this. */
const PAD = { touch: 28, compact: 15 }
/** One grain of the fill, and the gap that keeps it apart from the next. */
const CELL = 4
const GRAIN = 3
/** The order in which a 4 by 4 patch of grains lights up as the fill gets denser. */
const DITHER = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5].map(
  (step) => (step + 0.5) / 16,
)
const FRAME_MS = 32

function motionAllowed(): boolean {
  return (
    typeof Element.prototype.animate === 'function' &&
    !('ariReducedMotion' in document.documentElement.dataset) &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== true
  )
}

/**
 * How hard the model thinks, as one slide from faster to smarter. The fill is
 * grain that gathers and quickens with the level, and closes up at the top.
 * The level is chosen as the finger or the mouse lets go.
 */
export function EffortSlider({
  options,
  selected,
  onSelect,
  onStep,
  size = 'touch',
  unsetLabel,
  action,
  disabled = false,
}: {
  options: readonly EffortLevel[]
  selected: string | null
  onSelect: (effort: string) => void
  /** Called as the thumb passes onto another level, for a tap under the finger. */
  onStep?: () => void
  size?: 'touch' | 'compact'
  /** What to call it while `selected` names none of the levels. */
  unsetLabel?: string
  /** Sits beside the level's name. */
  action?: ReactNode
  disabled?: boolean
}): ReactNode {
  const pad = PAD[size]
  const compact = size === 'compact'
  const steps = orderEfforts(options)
  const last = steps.length - 1
  const found = steps.findIndex((step) => step.id === selected)
  const resting =
    found < 0 && unsetLabel !== undefined ? steps.findIndex((step) => step.current) : found
  const chosen = Math.max(0, resting)
  const root = useRef<HTMLDivElement>(null)
  const canvas = useRef<HTMLCanvasElement>(null)
  /** Where the finger holds the thumb, from 0 to 1. */
  const [held, setHeld] = useState<number | null>(null)
  const at = held === null ? chosen : Math.round(held * last)
  const unset = unsetLabel !== undefined && found < 0 && held === null
  const target = held ?? chosen / last
  const aim = useRef(target)

  useEffect(() => {
    aim.current = target
    if (!motionAllowed()) paint(root.current, canvas.current, target, 0, pad)
  }, [target, pad, unset])
  useEffect(() => {
    if (!motionAllowed()) return
    let shown = aim.current
    let drawn = 0
    let frame = requestAnimationFrame(function draw(now) {
      frame = requestAnimationFrame(draw)
      if (now - drawn < FRAME_MS / 2) return
      const share = 1 - Math.exp(-(drawn === 0 ? FRAME_MS : now - drawn) / 55)
      drawn = now
      shown += (aim.current - shown) * share
      if (Math.abs(aim.current - shown) < 0.001) shown = aim.current
      paint(root.current, canvas.current, shown, now, pad)
    })
    return () => cancelAnimationFrame(frame)
  }, [pad])

  if (steps.length < 2) return null
  const level = steps[at]!
  const name = unset ? unsetLabel : level.label

  const place = (event: PointerEvent<HTMLElement>): number => {
    const box = event.currentTarget.getBoundingClientRect()
    return Math.min(1, Math.max(0, (event.clientX - box.left - pad) / (box.width - pad * 2)))
  }
  const hold = (event: PointerEvent<HTMLElement>): void => {
    const next = place(event)
    if (Math.round(next * last) !== at) onStep?.()
    setHeld(next)
  }
  const choose = (index: number): void => {
    const step = steps[Math.min(last, Math.max(0, index))]
    if (step !== undefined && step.id !== selected) onSelect(step.id)
  }
  const keys = (event: KeyboardEvent): void => {
    const next = {
      ArrowRight: chosen + 1,
      ArrowUp: chosen + 1,
      ArrowLeft: chosen - 1,
      ArrowDown: chosen - 1,
      Home: 0,
      End: last,
    }[event.key]
    if (next === undefined || disabled) return
    event.preventDefault()
    choose(next)
  }
  return (
    <section aria-label="Effort">
      <div className="flex items-baseline justify-between gap-3">
        <h3 className={compact ? 'text-[12.5px] text-fg-subtle' : 'text-[14px] text-fg-muted'}>
          Effort
        </h3>
        {action}
        <p
          key={unset ? '' : level.id}
          className={`effort-name min-w-0 truncate ${compact ? 'text-[13px] font-medium' : 'text-[17px] font-semibold'}`}
        >
          {name}
        </p>
      </div>
      <div
        ref={root}
        role="slider"
        tabIndex={disabled ? -1 : 0}
        aria-label="Effort"
        aria-valuemin={0}
        aria-valuemax={last}
        aria-valuenow={at}
        aria-valuetext={name}
        aria-disabled={disabled || undefined}
        className="effort-track"
        style={{ '--effort-pad': `${pad}px` } as CSSProperties}
        data-size={size}
        data-unset={unset ? '' : undefined}
        data-top={at === last && !unset ? '' : undefined}
        data-held={held === null ? undefined : ''}
        onKeyDown={keys}
        // The sheet would otherwise take the same finger for a pull to close it.
        onTouchStart={(event) => event.stopPropagation()}
        onPointerDown={(event) => {
          if (disabled || event.button > 0) return
          event.currentTarget.setPointerCapture?.(event.pointerId)
          hold(event)
        }}
        onPointerMove={(event) => {
          if (held !== null) hold(event)
        }}
        onPointerUp={(event) => {
          if (held === null) return
          choose(Math.round(place(event) * last))
          setHeld(null)
        }}
        onPointerCancel={() => setHeld(null)}
      >
        <canvas ref={canvas} aria-hidden className="absolute inset-0 size-full" />
        {steps.map((step, index) => (
          <span
            key={step.id}
            aria-hidden
            className="effort-stop"
            data-passed={index <= at ? '' : undefined}
            style={{ left: `calc(${pad}px + ${index / last} * (100% - ${pad * 2}px))` }}
          />
        ))}
        <span aria-hidden className="effort-thumb" />
      </div>
      <div
        className={`flex justify-between gap-4 text-fg-subtle ${compact ? 'text-[11px]' : 'text-[13px]'}`}
      >
        {level.description !== undefined && !unset ? (
          <p className="min-w-0 truncate">{level.description}</p>
        ) : (
          <>
            <span>Faster</span>
            <span>Smarter</span>
          </>
        )}
      </div>
    </section>
  )
}

/** Moves the thumb and draws the grain behind it, both from the one place. */
function paint(
  root: HTMLElement | null,
  canvas: HTMLCanvasElement | null,
  at: number,
  now: number,
  pad: number,
): void {
  root?.style.setProperty('--at', String(at))
  if (canvas === null || typeof CanvasRenderingContext2D === 'undefined') return
  const context = canvas.getContext('2d')
  if (context === null) return
  const { clientWidth: width, clientHeight: height } = canvas
  const ratio = Math.min(3, window.devicePixelRatio || 1)
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio)
    canvas.height = Math.round(height * ratio)
  }
  context.setTransform(ratio, 0, 0, ratio, 0, 0)
  context.clearRect(0, 0, width, height)
  context.fillStyle = getComputedStyle(canvas).color
  const end = pad + at * (width - pad * 2)
  const pace = now * (0.0008 + at * 0.0028)
  for (let column = 0; column * CELL < end; column++) {
    const x = column * CELL
    const along = x / end
    for (let row = 0; row * CELL < height; row++) {
      // Two slow waves drifting toward the thumb, so the grain never sits still.
      const wave =
        Math.sin(x * 0.055 - pace * 2 + row * 0.5) * 0.5 +
        Math.sin(x * 0.021 - pace + row * 0.9) * 0.5
      const density = (0.3 + at * 0.6) * along ** (1.5 - at) + at * 0.16 + wave * 0.17
      if (density > DITHER[(row % 4) * 4 + (column % 4)]!)
        context.fillRect(x, row * CELL, GRAIN, GRAIN)
    }
  }
}
