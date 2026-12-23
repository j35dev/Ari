import { useEffect, useRef, useState } from 'react'
import { motionAllowed } from './fold'

/** What has arrived is shown within about this long, however unevenly it came. */
const CATCH_UP_MS = 260
const FRAME_MS = 32
/** Further behind than this is a reconnect, not a stream. */
const FAR_BEHIND = 1600

/** Text that arrives in bursts, let out at an even pace. */
export function useSteadyText(text: string, streaming: boolean): string {
  const [shown, setShown] = useState(text.length)
  const target = useRef(text)
  useEffect(() => {
    target.current = text
  })
  useEffect(() => {
    if (!streaming || !motionAllowed()) return
    let last = performance.now()
    let frame = requestAnimationFrame(function step(now) {
      frame = requestAnimationFrame(step)
      if (now - last < FRAME_MS) return
      const share = Math.min(1, (now - last) / CATCH_UP_MS)
      last = now
      setShown((at) => {
        const { length } = target.current
        const behind = length - at
        if (behind <= 0 || behind > FAR_BEHIND) return length
        const next = Math.min(length, at + Math.max(2, Math.ceil(behind * share)))
        // Never half of an emoji.
        const code = target.current.charCodeAt(next - 1)
        return code >= 0xd800 && code <= 0xdbff ? Math.min(length, next + 1) : next
      })
    })
    return () => cancelAnimationFrame(frame)
  }, [streaming])
  return streaming && motionAllowed() ? text.slice(0, shown) : text
}

/** A value that changes in quick succession, held long enough to be read. */
export function useCalm<T>(value: T, key: string, ms: number): T {
  const [held, setHeld] = useState({ value, key })
  const since = useRef(0)
  const latest = useRef(value)
  useEffect(() => {
    latest.current = value
  })
  useEffect(() => {
    if (held.key === key) return
    const show = (): void => {
      since.current = performance.now()
      setHeld({ value: latest.current, key })
    }
    const wait = since.current + ms - performance.now()
    if (wait <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [held.key, key, ms])
  return held.key === key ? value : held.value
}

/**
 * Markdown cut where a new block surely starts, so that only the last piece of
 * a reply being written is drawn again. Lists and code stay in one piece.
 */
export function markdownPieces(text: string): string[] {
  const pieces: string[] = []
  let from = 0
  let at = 0
  let fence: string | null = null
  let blank = false
  for (const line of text.split('\n')) {
    const mark = /^ {0,3}(`{3,}|~{3,})/.exec(line)?.[1]
    if (
      fence === null &&
      blank &&
      at > from &&
      /^\S/.test(line) &&
      !/^([-*+]|\d+[.)])(\s|$)/.test(line)
    ) {
      pieces.push(text.slice(from, at))
      from = at
    }
    if (mark !== undefined) {
      if (fence === null) fence = mark
      else if (mark[0] === fence[0] && mark.length >= fence.length) fence = null
    }
    blank = line.trim() === ''
    at += line.length + 1
  }
  pieces.push(text.slice(from))
  return pieces
}
