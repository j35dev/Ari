import type { BOT_SHAPES, BOT_STYLES, BotMood } from '@ari/contracts/bots'

export type BotShape = (typeof BOT_SHAPES)[number]
export type BotStyle = (typeof BOT_STYLES)[number]

/** What each of `BOT_HUES` is called, in the same order. */
export const BOT_COLOUR_NAMES = [
  'Blue',
  'Orange',
  'Pink',
  'Green',
  'Yellow',
  'Cyan',
  'Violet',
  'Red',
] as const

/** A face is drawn on a 100 by 100 field. */
export interface ShapeSpec {
  /** The silhouette. */
  d: string
  /** Stroke that rounds a polygon's corners; absent for shapes that are round already. */
  sw?: number
  /** Where the eyes sit, top to bottom. */
  ey: number
  /** Half the distance between the eyes. */
  dx?: number
  /** The lowest painted row, where the dither style finishes dissolving. */
  bottom: number
}

const rr = (x: number, y: number, w: number, h: number, r: number): string =>
  `M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`
const circ = (cx: number, cy: number, r: number): string =>
  `M${cx - r} ${cy}a${r} ${r} 0 1 1 ${2 * r} 0a${r} ${r} 0 1 1 ${-2 * r} 0z`

export const SHAPES: Record<BotShape, ShapeSpec> = {
  pebble: { d: rr(7, 13, 86, 76, 33), ey: 45, bottom: 89 },
  round: { d: circ(50, 51, 41), ey: 46, bottom: 92 },
  block: { d: rr(11, 13, 78, 76, 17), ey: 45, bottom: 89 },
  dome: { d: 'M10 79V52a40 40 0 0 1 80 0v27a9 9 0 0 1-9 9H19a9 9 0 0 1-9-9z', ey: 50, bottom: 88 },
  tri: { d: 'M50 24 83 79H17z', sw: 22, ey: 61, dx: 11, bottom: 90 },
  hex: { d: 'M50 17 80 34v33L50 84 20 67V34z', sw: 15, ey: 47, bottom: 91.5 },
  cloud: {
    d: circ(32, 45, 21) + circ(56, 38, 25) + circ(74, 55, 17) + rr(9, 45, 82, 43, 21),
    ey: 58,
    bottom: 88,
  },
  gem: { d: 'M50 19 81 50 50 81 19 50z', sw: 18, ey: 48, dx: 11, bottom: 90 },
  pill: { d: rr(4, 24, 92, 54, 27), ey: 50, dx: 15, bottom: 78 },
  ghost: {
    d: 'M13 84V50a37 37 0 0 1 74 0v34l-12.3-9-12.4 9L50 75l-12.3 9-12.4-9z',
    sw: 7,
    ey: 47,
    bottom: 87.5,
  },
}

export interface Rect {
  x: number
  y: number
  width: number
  height: number
  rx?: number
}

/** One eye, as the primitive that draws it. The pair is this, mirrored about x = 50. */
export type EyeMark =
  | ({ kind: 'rect' } & Rect)
  | { kind: 'circle'; cx: number; cy: number; r: number }
  | { kind: 'arc'; d: string }

/**
 * The eyes say what the bot is doing: tall and open when idle, raised when
 * thinking, looking down at its work, wide when it needs you, smiling when
 * done and shut when resting. Drawn for an eye line at y = 45; the face shifts them.
 */
export function eyeMarks(mood: BotMood, dx = 12.5): EyeMark[] {
  const pair = (one: (side: -1 | 1) => EyeMark): EyeMark[] => [one(-1), one(1)]
  switch (mood) {
    case 'think':
      return pair((s) => ({
        kind: 'rect',
        x: 50 + s * dx - 5,
        y: 29,
        width: 10,
        height: 17,
        rx: 5,
      }))
    case 'work':
      return pair((s) => ({
        kind: 'rect',
        x: 50 + s * dx - 5.5,
        y: 42,
        width: 11,
        height: 14,
        rx: 5.5,
      }))
    case 'need':
      return pair((s) => ({ kind: 'circle', cx: 50 + s * dx, cy: 45, r: 8 }))
    case 'done':
      return pair((s) => ({ kind: 'arc', d: `M${50 + s * dx - 7.5} 50q7.5-12 15 0` }))
    case 'sleep':
      return pair((s) => ({
        kind: 'rect',
        x: 50 + s * dx - 7,
        y: 46,
        width: 14,
        height: 4.5,
        rx: 2.25,
      }))
    default:
      return pair((s) => ({
        kind: 'rect',
        x: 50 + s * dx - 5,
        y: 34,
        width: 10,
        height: 22,
        rx: 5,
      }))
  }
}

/** The style a face is drawn in at a size: fine styles fall back to flat when too small to read. */
export function styleAt(style: BotStyle, size: number): BotStyle {
  if (style === 'dither' && size < 48) return 'flat'
  if (style === 'pixel' && size < 22) return 'flat'
  return style
}

const BAYER_4 = [0, 8, 2, 10, 12, 4, 14, 6, 3, 11, 1, 9, 15, 7, 13, 5] as const
const DITHER_COLUMNS = 28
const DITHER_ROWS = 10

const ditherCache = new Map<number, Rect[]>()

/**
 * The dither style's mask: solid down to the last rows, which thin out on an
 * ordered 4x4 pattern so the body ends as scattered squares. Cells in a row
 * that touch are merged into one rect.
 */
export function ditherCells(bottom: number): Rect[] {
  const cached = ditherCache.get(bottom)
  if (cached !== undefined) return cached
  const cell = 100 / DITHER_COLUMNS
  const start = Math.round((bottom - DITHER_ROWS * cell) / cell) * cell
  const cells: Rect[] = [{ x: 0, y: 0, width: 100, height: start + 0.1 }]
  for (let row = 0; row < DITHER_ROWS + 1; row++) {
    const cover = 1 - (row + 0.5) / (DITHER_ROWS + 0.4)
    let runStart: number | null = null
    for (let column = 0; column <= DITHER_COLUMNS; column++) {
      const on =
        column < DITHER_COLUMNS && cover > (BAYER_4[(row & 3) * 4 + (column & 3)]! + 0.5) / 16
      if (on && runStart === null) runStart = column
      if (!on && runStart !== null) {
        cells.push({
          x: runStart * cell,
          y: start + row * cell,
          width: (column - runStart) * cell + 0.05,
          height: cell + 0.05,
        })
        runStart = null
      }
    }
  }
  ditherCache.set(bottom, cells)
  return cells
}

/** Whether a point of the 100 by 100 field is inside a shape, stroke included. */
export type HitTest = (shape: ShapeSpec, x: number, y: number) => boolean

let hitTest: HitTest | null | undefined

/**
 * Hit-tests a silhouette with the browser's own path engine. Null where there
 * is no canvas to ask (a test environment); the pixel style then draws flat.
 */
export function browserHitTest(): HitTest | null {
  if (hitTest !== undefined) return hitTest
  hitTest = null
  if (typeof document === 'undefined' || typeof Path2D === 'undefined') return hitTest
  const canvas = document.createElement('canvas')
  canvas.width = 100
  canvas.height = 100
  const ctx = canvas.getContext('2d')
  if (ctx === null) return hitTest
  hitTest = (shape, x, y) => {
    const path = new Path2D(shape.d)
    if (ctx.isPointInPath(path, x, y)) return true
    if (shape.sw === undefined) return false
    ctx.lineWidth = shape.sw
    ctx.lineJoin = 'round'
    return ctx.isPointInStroke(path, x, y)
  }
  return hitTest
}

/** Forgets the cached hit tester and pixel grids; tests swap the canvas underneath. */
export function resetBotLookCache(): void {
  hitTest = undefined
  pixelCache.clear()
}

export const PIXEL_GRID = 12
const PIXEL_CELL = 100 / PIXEL_GRID
/** The two columns the pixel eyes occupy. */
const PIXEL_EYE_COLUMNS = [4, 7] as const

const pixelCache = new Map<BotShape, Rect[]>()

/**
 * The silhouette rasterised onto a 12 by 12 grid, as one rect per horizontal
 * run. A single cell above the top row is an antenna: it keeps a round shape
 * from reading as a blob.
 */
export function pixelBody(id: BotShape, inside: HitTest): Rect[] {
  const cached = pixelCache.get(id)
  if (cached !== undefined) return cached
  const shape = SHAPES[id]
  const on: boolean[][] = []
  for (let y = 0; y < PIXEL_GRID; y++) {
    const row: boolean[] = []
    for (let x = 0; x < PIXEL_GRID; x++)
      row.push(inside(shape, (x + 0.5) * PIXEL_CELL, (y + 0.5) * PIXEL_CELL))
    on.push(row)
  }
  const top = on.findIndex((row) => row[8])
  const above = on[top - 1]
  if (top > 0 && above !== undefined) above[8] = true
  const cells: Rect[] = []
  on.forEach((row, y) => {
    let x = 0
    while (x < PIXEL_GRID) {
      if (!row[x]) {
        x++
        continue
      }
      let end = x
      while (end < PIXEL_GRID && row[end]) end++
      cells.push({
        x: x * PIXEL_CELL,
        y: y * PIXEL_CELL,
        width: (end - x) * PIXEL_CELL,
        height: PIXEL_CELL + 0.1,
      })
      x = end
    }
  })
  pixelCache.set(id, cells)
  return cells
}

/** Pixel eyes: a column of cells each, taller the more awake the bot is. */
export function pixelEyes(id: BotShape, mood: BotMood): Rect[] {
  const row = Math.round(SHAPES[id].ey / PIXEL_CELL - 0.5)
  const rows =
    mood === 'sleep'
      ? [row]
      : mood === 'work'
        ? [row, row + 1]
        : mood === 'need' || mood === 'done'
          ? [row - 1, row]
          : [row - 1, row, row + 1]
  const cells: Rect[] = []
  for (const x of PIXEL_EYE_COLUMNS)
    for (const y of rows)
      cells.push({
        x: x * PIXEL_CELL,
        y: y * PIXEL_CELL,
        width: PIXEL_CELL,
        height: PIXEL_CELL + 0.1,
      })
  return cells
}
