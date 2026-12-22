import { useLayoutEffect, useRef } from 'react'
import { readerScrolledUp } from '../../transcript/transcript-pin'

/** Follow layout growth from word reveal, prompt cards, and the composer. */
export function useChatScroll(ready: boolean) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const lastTop = useRef(0)
  const lowestTail = useRef(Infinity)

  useLayoutEffect(() => {
    if (!ready) return
    const element = viewport.current
    const column = content.current
    if (element === null || column === null) return
    const follow = (): void => {
      lowestTail.current = Math.min(lowestTail.current, element.scrollHeight - element.clientHeight)
      if (pinned.current) element.scrollTop = element.scrollHeight
    }
    follow()
    const observer = new ResizeObserver(follow)
    observer.observe(column)
    observer.observe(element)
    return () => observer.disconnect()
  }, [ready])

  return {
    viewport,
    content,
    onScroll: () => {
      const element = viewport.current
      if (!element) return
      const top = element.scrollTop
      const tail = element.scrollHeight - element.clientHeight
      const near = tail - top < 80
      // This event arrives a frame late. If the chat grew meanwhile (an approval
      // came in) the end is far away though nobody scrolled: only a move up lets go.
      if (near) pinned.current = true
      else if (readerScrolledUp(top, lastTop.current, Math.min(lowestTail.current, tail)))
        pinned.current = false
      lastTop.current = top
      lowestTail.current = tail
    },
    followLatest: () => {
      pinned.current = true
      const element = viewport.current
      if (element) element.scrollTop = element.scrollHeight
    },
  }
}
