import { useSyncExternalStore } from 'react'

/** localStorage key holding the sidebar presentation. */
export const SIDEBAR_VIEW_STORAGE_KEY = 'ari.sidebar.view'

/**
 * `projects` nests sessions under their project; `sessions` is one flat recency
 * list; `bots` swaps the list for the bot roster and the stage for the Bots space;
 * `team` swaps them for a shared team's projects and threads.
 */
export type SidebarView = 'projects' | 'sessions' | 'bots' | 'team'

/** Views that replace the session list with a place of their own. */
type PlaceView = 'bots' | 'team'
function isPlace(view: SidebarView): view is PlaceView {
  return view === 'bots' || view === 'team'
}

const listeners = new Set<() => void>()

/**
 * In-memory override when localStorage writes fail (quota, private mode).
 * Without it a failed persist notifies subscribers while reads still return
 * the old value, so the view controls silently stop responding.
 */
let memoryView: SidebarView | null = null

/** The session list shown before Bots or Team was chosen; leaving returns to it. */
let lastListView: Exclude<SidebarView, PlaceView> = 'projects'

/** The persisted view; localStorage is the single source so tests reset it with `clear()`. */
export function sidebarView(): SidebarView {
  if (memoryView !== null) return memoryView
  if (typeof localStorage === 'undefined') return 'projects'
  const stored = localStorage.getItem(SIDEBAR_VIEW_STORAGE_KEY)
  return stored === 'sessions' || stored === 'bots' || stored === 'team' ? stored : 'projects'
}

export function setSidebarView(next: SidebarView): void {
  const current = sidebarView()
  if (!isPlace(current)) lastListView = current
  try {
    localStorage.setItem(SIDEBAR_VIEW_STORAGE_KEY, next)
    memoryView = null
  } catch {
    // Quota or private-mode failures must never break sidebar rendering:
    // hold the choice in memory so reads agree with the notified view.
    memoryView = next
  }
  for (const listener of listeners) listener()
}

/** The place standing in for the session list right now, if any. */
export function openPlace(): PlaceView | null {
  const view = sidebarView()
  return isPlace(view) ? view : null
}

/** Opening a session from anywhere puts the session list back; a no-op outside Bots and Team. */
export function leaveBotsView(): void {
  if (isPlace(sidebarView())) setSidebarView(lastListView)
}

/**
 * Sidebar presentation, shared with keyboard navigation so Mod+1..9 / Ctrl+Tab
 * walk the same order the user sees. Persisted across restarts.
 */
export function useSidebarView(): { view: SidebarView; setView: (next: SidebarView) => void } {
  const view = useSyncExternalStore((listener) => {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  }, sidebarView)
  return { view, setView: setSidebarView }
}
