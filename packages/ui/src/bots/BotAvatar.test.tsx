import { render } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_HUES, BOT_SHAPES, BOT_STYLES, type BotMood } from '@ari/contracts/bots'
import { BotAvatar, TeamMark, botHue } from './BotAvatar'
import {
  SHAPES,
  ditherCells,
  eyeMarks,
  pixelBody,
  pixelEyes,
  resetBotLookCache,
  styleAt,
} from './bot-look'

const MOODS: BotMood[] = ['idle', 'think', 'work', 'need', 'done', 'sleep']

afterEach(() => {
  vi.restoreAllMocks()
  resetBotLookCache()
})

/** jsdom has no canvas: stand in a path engine that calls a centred disc "inside". */
function stubCanvas(): void {
  vi.stubGlobal('Path2D', class {})
  vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue({
    isPointInPath: (_path: unknown, x: number, y: number) => Math.hypot(x - 50, y - 50) < 40,
    isPointInStroke: () => false,
  } as unknown as CanvasRenderingContext2D)
  resetBotLookCache()
}

describe('BotAvatar', () => {
  it('draws every shape in every style', () => {
    stubCanvas()
    for (const shape of BOT_SHAPES)
      for (const style of BOT_STYLES) {
        const { container, unmount } = render(
          <BotAvatar look={{ shape, style, colour: 1 }} size={64} />,
        )
        const svg = container.querySelector('svg')
        expect(svg).toHaveAttribute('data-shape', shape)
        expect(svg).toHaveAttribute('data-style', style)
        expect(svg?.querySelectorAll('.bot-eye, .bot-eye-line').length).toBeGreaterThanOrEqual(2)
        unmount()
      }
    vi.unstubAllGlobals()
  })

  it('has a silhouette and an eye line for all ten shapes', () => {
    expect(Object.keys(SHAPES)).toEqual([...BOT_SHAPES])
  })

  it('wears each of the eight hues', () => {
    BOT_HUES.forEach((hue, colour) => {
      const { container, unmount } = render(
        <BotAvatar look={{ shape: 'round', style: 'flat', colour }} size={34} />,
      )
      expect(container.querySelector('svg')?.style.getPropertyValue('--bot-h')).toBe(String(hue))
      unmount()
    })
    expect(botHue(99)).toBe(BOT_HUES[0])
  })

  it('falls back to flat when a fine style is too small to read', () => {
    expect(styleAt('dither', 47)).toBe('flat')
    expect(styleAt('dither', 48)).toBe('dither')
    expect(styleAt('pixel', 21)).toBe('flat')
    expect(styleAt('pixel', 22)).toBe('pixel')
    expect(styleAt('soft', 12)).toBe('soft')
    const { container } = render(
      <BotAvatar look={{ shape: 'hex', style: 'dither', colour: 0 }} size={30} />,
    )
    expect(container.querySelector('svg')).toHaveAttribute('data-style', 'flat')
    expect(container.querySelector('mask')).toBeNull()
  })

  it('draws pixel flat where there is no canvas to rasterise with', () => {
    const { container } = render(
      <BotAvatar look={{ shape: 'hex', style: 'pixel', colour: 0 }} size={64} />,
    )
    expect(container.querySelector('svg')).toHaveAttribute('data-style', 'flat')
  })

  it('uses a gradient only for the soft style', () => {
    for (const style of BOT_STYLES) {
      const { container, unmount } = render(
        <BotAvatar look={{ shape: 'cloud', style, colour: 2 }} size={64} />,
      )
      expect(container.querySelectorAll('linearGradient').length).toBe(style === 'soft' ? 1 : 0)
      unmount()
    }
  })

  it('shows mood in the eyes', () => {
    const shapes = MOODS.map((mood) => JSON.stringify(eyeMarks(mood)))
    expect(new Set(shapes).size).toBe(MOODS.length)
    for (const mood of MOODS) expect(eyeMarks(mood)).toHaveLength(2)
    expect(eyeMarks('need')[0]).toMatchObject({ kind: 'circle' })
    expect(eyeMarks('done')[0]).toMatchObject({ kind: 'arc' })
    const { container } = render(
      <BotAvatar look={{ shape: 'round', style: 'flat', colour: 0 }} size={50} mood="done" />,
    )
    expect(container.querySelector('svg')).toHaveAttribute('data-mood', 'done')
    expect(container.querySelectorAll('.bot-eye-line')).toHaveLength(2)
  })

  it('is decorative unless it is given a name', () => {
    const { container, getByRole } = render(
      <>
        <BotAvatar look={{ shape: 'round', style: 'flat', colour: 0 }} size={30} />
        <BotAvatar look={{ shape: 'round', style: 'flat', colour: 0 }} size={30} label="Scout" />
      </>,
    )
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
    expect(getByRole('img', { name: 'Scout' })).toBeInTheDocument()
  })
})

describe('bot look geometry', () => {
  it('dissolves the dither mask toward the foot', () => {
    const cells = ditherCells(89)
    expect(cells[0]).toMatchObject({ x: 0, y: 0, width: 100 })
    const rows = new Map<number, number>()
    for (const cell of cells.slice(1)) rows.set(cell.y, (rows.get(cell.y) ?? 0) + cell.width)
    const widths = [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, width]) => width)
    expect(widths.length).toBeGreaterThan(4)
    expect(widths[0]).toBeGreaterThan(widths.at(-1) ?? 0)
  })

  it('rasterises a silhouette to runs on a 12 by 12 grid, with an antenna', () => {
    const inside = (_shape: unknown, x: number, y: number): boolean =>
      x > 20 && x < 80 && y > 30 && y < 80
    const cells = pixelBody('block', inside)
    const cell = 100 / 12
    // One run per filled row, plus the single antenna cell above the top row.
    expect(cells[0]).toMatchObject({ x: 8 * cell, width: cell })
    expect(cells.slice(1).every((run) => run.width > cell)).toBe(true)
    expect(pixelEyes('block', 'sleep')).toHaveLength(2)
    expect(pixelEyes('block', 'work')).toHaveLength(4)
    expect(pixelEyes('block', 'need')).toHaveLength(4)
    expect(pixelEyes('block', 'idle')).toHaveLength(6)
  })
})

describe('TeamMark', () => {
  it('draws four dots in the members’ colours', () => {
    const { container } = render(<TeamMark colours={[0, 1]} size={30} />)
    const dots = [...container.querySelectorAll<SVGElement>('.bot-team-dot')]
    expect(dots.map((dot) => dot.style.getPropertyValue('--bot-h'))).toEqual([
      '250',
      '45',
      '250',
      '45',
    ])
  })
})
