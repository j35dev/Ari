import './fresh-ink.css'

/** How long a word takes to reach its full colour. */
const SETTLE_MS = 360
const BANDS = 4
const FRAME_MS = 32

export interface FreshInk {
  /** The text in the element may have grown: what is new fades in. */
  grew: () => void
  /** Shows everything at full colour and lets go of the element. */
  stop: () => void
}

interface Mark {
  /** Text up to here had been written by `at`. */
  end: number
  at: number
}

/**
 * Where each fading band of a text of `length` starts and ends, newest first.
 * `settled` is the length already at full colour.
 */
export function inkBands(
  marks: readonly Mark[],
  settled: number,
  length: number,
  now: number,
): { band: number; from: number; to: number }[] {
  const bands: { band: number; from: number; to: number }[] = []
  let from = settled
  for (const { end, at } of marks) {
    const to = Math.min(end, length)
    const band = Math.max(0, Math.floor(((now - at) / SETTLE_MS) * BANDS))
    if (to > from && band < BANDS) {
      const last = bands.at(-1)
      if (last?.band === band) last.to = to
      else bands.push({ band, from, to })
    }
    from = Math.max(from, to)
  }
  return bands
}

function registry(): HighlightRegistry | null {
  if (typeof CSS === 'undefined' || !('highlights' in CSS)) return null
  if (typeof Highlight !== 'function' || typeof matchMedia !== 'function') return null
  if (document.documentElement.hasAttribute('data-ari-reduced-motion')) return null
  return matchMedia('(prefers-reduced-motion: reduce)').matches ? null : CSS.highlights
}

function highlightOf(inks: HighlightRegistry, band: number): Highlight {
  const name = `ari-ink-${band + 1}`
  const held = inks.get(name)
  if (held !== undefined) return held
  const made = new Highlight()
  inks.set(name, made)
  return made
}

/** The ranges of `root` between two offsets of its text, walked from its end. */
function rangesIn(root: Node, length: number, from: number, to: number): Range[] {
  const ranges: Range[] = []
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let node: Node | null = root
  while (node.lastChild !== null) node = node.lastChild
  walker.currentNode = node
  let end = length
  for (
    let text: Node | null = node.nodeType === Node.TEXT_NODE ? node : walker.previousNode();
    text !== null && end > from;
    text = walker.previousNode()
  ) {
    const size = text.nodeValue?.length ?? 0
    const start = end - size
    if (start < to && size > 0) {
      const range = document.createRange()
      range.setStart(text, Math.max(0, from - start))
      range.setEnd(text, Math.min(size, to - start))
      ranges.push(range)
    }
    end = start
  }
  return ranges
}

/**
 * Lets the words of a reply come up out of the page as they are written. They
 * are coloured through the browser's highlights, so the text itself, its
 * layout and a selection in it are never touched. Without them, or with less
 * motion asked for, words simply appear.
 */
export function freshInk(root: HTMLElement): FreshInk {
  const inks = registry()
  if (inks === null) return { grew: () => undefined, stop: () => undefined }
  let length = root.textContent.length
  let settled = length
  let marks: Mark[] = []
  let drawn: [Highlight, Range][] = []
  let frame: number | null = null
  let last = 0

  const clear = (): void => {
    for (const [highlight, range] of drawn) highlight.delete(range)
    drawn = []
  }
  const draw = (now: number): void => {
    last = now
    clear()
    while (marks[0] !== undefined && now - marks[0].at >= SETTLE_MS)
      settled = Math.max(settled, marks.shift()!.end)
    for (const { band, from, to } of inkBands(marks, settled, length, now)) {
      const highlight = highlightOf(inks, band)
      for (const range of rangesIn(root, length, from, to)) {
        highlight.add(range)
        drawn.push([highlight, range])
      }
    }
  }
  const step = (now: number): void => {
    frame = null
    if (now - last >= FRAME_MS) draw(now)
    if (marks.length > 0) frame = requestAnimationFrame(step)
  }
  return {
    grew: () => {
      const next = root.textContent.length
      const now = performance.now()
      if (next > length) marks.push({ end: next, at: now })
      // Markers that closed took characters with them.
      settled = Math.min(settled, next)
      length = next
      // Drawn at once, so a new word is never seen at full colour first.
      if (marks.length === 0) return
      draw(now)
      frame ??= requestAnimationFrame(step)
    },
    stop: () => {
      if (frame !== null) cancelAnimationFrame(frame)
      frame = null
      marks = []
      clear()
    },
  }
}
