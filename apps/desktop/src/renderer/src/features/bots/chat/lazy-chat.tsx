import type { RefObject } from 'react'
import { useLazyRows, type LazyRows } from '../../transcript/use-lazy-rows'

/** A bot's row is a whole reply, so mounting even a few dozen of them is felt. */
const LAZY_MIN_REPLIES = 24
/** What a chat opens with: a tall window's worth. The rest follows once that is on screen. */
const TAIL_PX = 1_800
const LINE_PX = 24
const LINE_CHARS = 72

/** Roughly how tall text is in a chat's column, for a reply that is not drawn yet. */
export function textHeight(text: string): number {
  let lines = 0
  for (const line of text.split('\n')) lines += Math.max(1, Math.ceil(line.length / LINE_CHARS))
  return lines * LINE_PX
}

/** Opens a long chat with its newest messages; older ones are drawn as the reader nears them. */
export function useLazyChat<T extends { key: string }>(
  viewport: RefObject<HTMLElement | null>,
  items: readonly T[],
  chatId: string,
  heightOf: (item: T) => number,
): LazyChat<T> {
  const rows = useLazyRows(
    viewport,
    items,
    chatId,
    (index) => {
      const item = items[index]
      return item === undefined ? 0 : heightOf(item)
    },
    { minRows: LAZY_MIN_REPLIES, tailPx: TAIL_PX },
  )
  return { rows, heightOf }
}

export interface LazyChat<T> {
  rows: LazyRows
  heightOf: (item: T) => number
}

/** Holds the place of a message until it is near enough to draw. */
export function ChatPlaceholder({
  rowKey,
  height,
  observe,
}: {
  rowKey: string
  height: number
  observe: LazyRows['observe']
}) {
  return <div ref={observe} data-lazy-row={rowKey} aria-hidden style={{ height }} />
}
