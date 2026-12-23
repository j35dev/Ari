import { useEffect, useEffectEvent } from 'react'

/**
 * One history entry for whatever is drawn over a screen, so the system's Back
 * puts that away before it leaves the screen underneath.
 */
let holder: (() => void) | null = null
let entered = false

function popped(): void {
  if (!entered) return
  entered = false
  const close = holder
  holder = null
  close?.()
}

export function useBackCloses(onClose: () => void): void {
  const close = useEffectEvent(onClose)
  useEffect(() => {
    const mine = (): void => close()
    holder = mine
    if (!entered) {
      entered = true
      const state = history.state as Record<string, unknown> | null
      history.pushState({ ...state, ariMobile: true, over: true }, '', location.href)
      window.addEventListener('popstate', popped)
    }
    return () => {
      if (holder === mine) holder = null
      // Another picture or a remount in the same breath keeps the entry.
      setTimeout(() => {
        if (holder !== null) return
        window.removeEventListener('popstate', popped)
        if (!entered) return
        entered = false
        history.back()
      }, 0)
    }
  }, [])
}
