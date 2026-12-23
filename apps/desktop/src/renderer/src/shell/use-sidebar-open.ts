import { useCallback, useEffect, useState } from 'react'

const KEY = 'ari.sidebar.open'
/** Below this the sidebar leaves too little room for a chat, as in a third of a tiled screen. */
const NARROW = '(max-width: 759px)'

const wanted = (): boolean => localStorage.getItem(KEY) !== '0'
const narrow = (): boolean => window.matchMedia?.(NARROW).matches === true

/**
 * Whether the sidebar shows. Ctrl+B toggles it, and that choice is remembered in localStorage as
 * the ephemeral UI state it is. A narrow window folds the sidebar away without forgetting the
 * choice, and it can still be opened there.
 */
export function useSidebarOpen(): { sidebarOpen: boolean; toggleSidebar: () => void } {
  const [sidebarOpen, setSidebarOpen] = useState(() => wanted() && !narrow())

  useEffect(() => {
    const query = window.matchMedia?.(NARROW)
    if (!query?.addEventListener) return
    const fit = (): void => setSidebarOpen(wanted() && !query.matches)
    query.addEventListener('change', fit)
    return () => query.removeEventListener('change', fit)
  }, [])

  const toggleSidebar = useCallback(() => {
    setSidebarOpen((open) => {
      if (!narrow()) localStorage.setItem(KEY, open ? '0' : '1')
      return !open
    })
  }, [])

  return { sidebarOpen, toggleSidebar }
}
