import { useEffect, useRef } from 'react'
import { ditherThreshold } from '../scene/dither'
import { botTint } from '@ari/ui/bot-avatar'

/** CSS pixels per dither cell. */
const CELL = 3

function paint(canvas: HTMLCanvasElement): void {
  const width = canvas.clientWidth
  const height = canvas.clientHeight
  if (width === 0 || height === 0) return
  const ctx = canvas.getContext('2d')
  if (ctx === null) return
  canvas.width = width
  canvas.height = height
  // The stylesheet resolves the bot's colour for the theme, alpha included.
  ctx.fillStyle = getComputedStyle(canvas).color
  for (let cellY = 0; cellY * CELL < height; cellY++) {
    const cover = Math.pow(1 - (cellY * CELL) / height, 1.7) * 0.3
    for (let cellX = 0; cellX * CELL < width; cellX++) {
      if (cover > ditherThreshold(cellX, cellY))
        ctx.fillRect(cellX * CELL, cellY * CELL, CELL, CELL)
    }
  }
}

/**
 * The Bots space's mark on the stage: a wash of the bot's colour across the
 * top, dissolving downward on the same ordered dither the scene art uses.
 * Repainted when the stage resizes or the theme changes.
 */
export function BotWash({ colour, tall = false }: { colour: number; tall?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const canvas = ref.current
    if (!canvas) return
    paint(canvas)
    const resize = new ResizeObserver(() => paint(canvas))
    resize.observe(canvas)
    const theme = new MutationObserver(() => paint(canvas))
    theme.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ari-theme', 'style', 'class'],
    })
    return () => {
      resize.disconnect()
      theme.disconnect()
    }
  }, [colour])
  return (
    <canvas
      ref={ref}
      aria-hidden
      className="bot-tint bot-wash"
      data-tall={tall ? '' : undefined}
      style={botTint(colour)}
    />
  )
}
