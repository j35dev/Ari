import { useLayoutEffect, useRef } from 'react'

/** Follow layout growth from word reveal, prompt cards, and the composer. */
export function useChatScroll(ready: boolean) {
  const viewport = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)

  useLayoutEffect(() => {
    if (!ready) return
    const element = viewport.current
    const column = content.current
    if (element === null || column === null) return
    const follow = (): void => {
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
      if (element)
        pinned.current = element.scrollHeight - element.scrollTop - element.clientHeight < 80
    },
    followLatest: () => {
      pinned.current = true
      const element = viewport.current
      if (element) element.scrollTop = element.scrollHeight
    },
  }
}
