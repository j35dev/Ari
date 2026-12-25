import type { ViewRow } from '../transcript/types'

/** Text a reader sees that is not part of the message. */
const CHROME = 'button, svg, .sr-only, .ari-code-header'
const BLOCKS = 'p, li, pre, blockquote, td, th, h1, h2, h3, h4, h5, h6, div'

/** The query as a pattern: case-insensitive, with any run of spaces matching any other. */
export function findPattern(query: string): RegExp | null {
  const words = query.trim().split(/\s+/).filter(Boolean)
  if (words.length === 0) return null
  const escaped = words.map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, '\\$&'))
  return new RegExp(escaped.join('\\s+'), 'giu')
}

const cache = new WeakMap<ViewRow, string>()

/**
 * What a message row shows, near enough to search without rendering it: rows
 * far from the viewport have no DOM. Tool calls and thinking are folded away,
 * so a match inside them could not be shown and is not counted.
 */
export function searchableText(row: ViewRow): string {
  if (row.kind !== 'markdown' && row.kind !== 'error-note' && row.kind !== 'notice') return ''
  const known = cache.get(row)
  if (known !== undefined) return known
  const raw = row.text ?? ''
  const text =
    row.kind === 'markdown' && row.role !== 'user'
      ? raw
          .replace(/!?\[([^\]]*)\]\([^)\s]*(?:\s+"[^"]*")?\)/g, '$1')
          .replace(/^\s*(?:`{3,}|~{3,}).*$/gm, '')
          .replace(/\*\*|__|~~|`/g, '')
      : raw
  cache.set(row, text)
  return text
}

/** The messages in a row that match: itself, or those folded behind a closed line of work. */
export function matchingKeys(row: ViewRow, pattern: RegExp): string[] {
  const candidates = row.kind !== 'work' ? [row] : row.open ? [] : row.rows
  return candidates
    .filter((candidate) => searchableText(candidate).search(pattern) >= 0)
    .map((candidate) => candidate.key)
}

/** Where `pattern` occurs in an element's shown text, crossing inline markup but not blocks. */
export function findRanges(root: Element, pattern: RegExp): Range[] {
  const ranges: Range[] = []
  let block: Element | null = null
  let nodes: { node: Text; start: number }[] = []
  let text = ''
  const at = (offset: number, end: boolean): [Text, number] | null => {
    for (let i = nodes.length - 1; i >= 0; i--) {
      const entry = nodes[i]!
      if (end ? entry.start < offset : entry.start <= offset)
        return [entry.node, offset - entry.start]
    }
    return null
  }
  const flush = (): void => {
    for (const match of text.matchAll(pattern)) {
      const start = at(match.index, false)
      const end = at(match.index + match[0].length, true)
      if (!start || !end) continue
      const range = document.createRange()
      range.setStart(...start)
      range.setEnd(...end)
      ranges.push(range)
    }
    nodes = []
    text = ''
  }
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    const parent = node.parentElement
    if (!parent || parent.closest(CHROME)) continue
    const owner = parent.closest(BLOCKS)
    if (owner !== block) flush()
    block = owner
    nodes.push({ node, start: text.length })
    text += node.data
  }
  flush()
  return ranges
}
