import { useEffect, useMemo, useRef, useState, type RefObject } from 'react'
import type { TranscriptRow } from '../transcript/types'
import { FindBar } from './FindBar'
import { onFindRequested } from './find-requests'
import { findPattern, findRanges, searchableText } from './find-text'

const MATCH = 'ari-find'
const ACTIVE = 'ari-find-active'

/** `CSS.highlights`, absent in jsdom. */
function registry(): HighlightRegistry | null {
  return typeof CSS !== 'undefined' && 'highlights' in CSS ? CSS.highlights : null
}

/**
 * Find in conversation. It steps message by message and marks every occurrence
 * in the messages on screen. Matching reads the rows' own text, because rows
 * far from the viewport are not in the document until they are visited.
 */
export function TranscriptFind({
  sessionId,
  rows,
  hidden,
  scrollRef,
  columnRef,
  mountRow,
  onJump,
}: {
  sessionId: string
  rows: readonly TranscriptRow[]
  hidden: boolean
  scrollRef: RefObject<HTMLElement | null>
  /** Holds one child per row, in order. */
  columnRef: RefObject<HTMLElement | null>
  mountRow: (key: string) => void
  /** Called before scrolling to a match, so the transcript stops following its tail. */
  onJump: () => void
}) {
  const [open, setOpen] = useState(false)
  const [focusRequest, setFocusRequest] = useState(0)
  const [query, setQuery] = useState('')
  const [activeKey, setActiveKey] = useState<string | null>(null)
  const scrollPending = useRef(false)

  useEffect(() => {
    if (hidden) return
    return onFindRequested(sessionId, () => {
      setOpen(true)
      setFocusRequest((count) => count + 1)
    })
  }, [sessionId, hidden])
  useEffect(() => {
    setOpen(false)
    setQuery('')
    setActiveKey(null)
  }, [sessionId])

  const pattern = useMemo(() => (open ? findPattern(query) : null), [open, query])
  const matches = useMemo(() => {
    if (pattern === null) return []
    return rows.flatMap((row, index) =>
      searchableText(row).search(pattern) >= 0 ? [{ key: row.key, index }] : [],
    )
  }, [rows, pattern])
  const position = matches.findIndex((match) => match.key === activeKey)

  const go = (key: string | undefined): void => {
    if (key === undefined) return
    scrollPending.current = true
    onJump()
    mountRow(key)
    setActiveKey(key)
  }

  // A new query starts at the first match from where the reader is, else the last one.
  useEffect(() => {
    if (matches.length === 0) return
    const top = scrollRef.current?.getBoundingClientRect().top ?? 0
    const column = columnRef.current
    const ahead = matches.find(
      ({ index }) => (column?.children[index]?.getBoundingClientRect().bottom ?? 0) > top,
    )
    go((ahead ?? matches.at(-1))?.key)
    // Only a new query moves the reader; rows streaming in must not.
  }, [pattern])

  useEffect(() => {
    const highlights = registry()
    const column = columnRef.current
    if (pattern === null || column === null) return
    let frame = 0
    const paint = (): void => {
      frame = 0
      const others: Range[] = []
      let current: Range[] = []
      for (const { key, index } of matches) {
        const row = column.children[index]
        if (!row || row.hasAttribute('data-lazy-row')) continue
        const ranges = findRanges(row, pattern)
        if (key !== activeKey) {
          others.push(...ranges)
          continue
        }
        current = ranges
        if (!scrollPending.current) continue
        scrollPending.current = false
        const target = ranges[0]?.startContainer.parentElement ?? row
        target.scrollIntoView({ block: 'center' })
      }
      highlights?.set(MATCH, new Highlight(...others))
      highlights?.set(ACTIVE, new Highlight(...current))
    }
    const schedule = (): void => {
      if (frame === 0) frame = requestAnimationFrame(paint)
    }
    // Rows mounting, replies streaming and code gaining its colors all replace text nodes.
    const observer = new MutationObserver(schedule)
    observer.observe(column, { childList: true, subtree: true, characterData: true })
    schedule()
    return () => {
      observer.disconnect()
      cancelAnimationFrame(frame)
      highlights?.delete(MATCH)
      highlights?.delete(ACTIVE)
    }
  }, [matches, activeKey, pattern, columnRef])

  if (!open || hidden) return null
  return (
    <FindBar
      label="Find in conversation"
      query={query}
      status={
        pattern === null
          ? ''
          : matches.length === 0
            ? 'No matches'
            : `${Math.max(position, 0) + 1} of ${matches.length}`
      }
      matched={matches.length > 0}
      focusRequest={focusRequest}
      onQueryChange={setQuery}
      onStep={(direction) =>
        go(matches[(Math.max(position, 0) + direction + matches.length) % matches.length]?.key)
      }
      onClose={() => setOpen(false)}
    />
  )
}
