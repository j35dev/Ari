import { useCallback, useRef, useState } from 'react'

/** How far a finger moves the text one way before the header follows. */
const TURN_PX = 28
/** Near the top the header is always whole. */
const TOP_PX = 48

/**
 * Whether the user is reading down through a page, which is when a header
 * should get out of the way. Scrolling back up brings it back.
 */
export function useReading(): {
  reading: boolean
  onScrolled: (element: HTMLElement) => void
  /** The page moved by itself (a reply streaming in), which is not reading. */
  placed: (element: HTMLElement) => void
  show: () => void
} {
  const [reading, setReading] = useState(false)
  const last = useRef(0)
  const run = useRef(0)
  const placed = useCallback((element: HTMLElement): void => {
    last.current = element.scrollTop
    run.current = 0
  }, [])
  const onScrolled = useCallback((element: HTMLElement): void => {
    // iOS bounces past both ends; that is not a turn.
    const top = Math.min(
      Math.max(0, element.scrollTop),
      Math.max(0, element.scrollHeight - element.clientHeight),
    )
    const moved = top - last.current
    last.current = top
    if (moved === 0) return
    run.current = Math.sign(moved) === Math.sign(run.current) ? run.current + moved : moved
    if (top < TOP_PX || run.current < -TURN_PX) setReading(false)
    else if (run.current > TURN_PX) setReading(true)
  }, [])
  return { reading, onScrolled, placed, show: useCallback(() => setReading(false), []) }
}
