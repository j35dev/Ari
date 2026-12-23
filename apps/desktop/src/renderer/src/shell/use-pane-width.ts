import { useCallback, useEffect, useRef, useState } from 'react'

/** One resizable shell pane: where it sits, how wide it may get, where it persists. */
export interface PaneWidthConfig {
  storageKey: string
  min: number
  max: number
  default: number
  /**
   * Which window edge the pane is docked to. A right-docked pane grows when its
   * handle is dragged left, so the pointer delta is inverted.
   */
  edge: 'left' | 'right'
  /** The largest share of the window the pane is drawn at, however wide it was dragged. */
  maxShare?: number
}

export interface PaneWidth {
  width: number
  dragging: boolean
  handleProps: {
    onPointerDown: (e: React.PointerEvent<HTMLElement>) => void
    onDoubleClick: () => void
    onKeyDown: (e: React.KeyboardEvent<HTMLElement>) => void
  }
}

/** Matches the `max-width: 60vw` both trailing panes are drawn with. */
const PANEL_MAX_SHARE = 0.6

const SIDEBAR: PaneWidthConfig = {
  storageKey: 'ari.sidebar.width',
  min: 200,
  max: 520,
  default: 280,
  edge: 'left',
}

/** The trailing rail: wide enough for ~80 columns of shell output by default. */
const DOCK: PaneWidthConfig = {
  storageKey: 'ari.dock.width',
  min: 320,
  max: 900,
  default: 520,
  edge: 'right',
  maxShare: PANEL_MAX_SHARE,
}

/** The panel beside a bot or team chat: mostly lists, so it starts narrower than the dock. */
const BOT_PANEL: PaneWidthConfig = {
  storageKey: 'ari.bot-panel.width',
  min: 300,
  max: 900,
  default: 380,
  edge: 'right',
  maxShare: PANEL_MAX_SHARE,
}

/**
 * Drag-to-resize pane width, persisted in localStorage (ephemeral UI state,
 * like the sidebar collapse flag). Pointer capture keeps the drag alive over
 * the transcript; double-click on the handle restores the default.
 */
export function usePaneWidth(config: PaneWidthConfig): PaneWidth {
  const { storageKey, min, max, default: fallback, edge, maxShare } = config
  const clamp = useCallback(
    (value: number): number => {
      // Past the drawn limit the handle would have to be dragged back over
      // nothing before the pane moved again.
      const limit = maxShare ? Math.min(max, window.innerWidth * maxShare) : max
      return Math.round(Math.max(min, Math.min(limit, value)))
    },
    [max, maxShare, min],
  )

  const [width, setWidth] = useState(() => {
    const raw = Number(localStorage.getItem(storageKey))
    return Number.isFinite(raw) && raw > 0
      ? Math.min(max, Math.max(min, Math.round(raw)))
      : fallback
  })
  const [dragging, setDragging] = useState(false)
  const frameRef = useRef<number | null>(null)

  useEffect(() => {
    localStorage.setItem(storageKey, String(width))
  }, [storageKey, width])

  useEffect(
    () => () => {
      if (frameRef.current !== null) cancelAnimationFrame(frameRef.current)
    },
    [],
  )

  const sign = edge === 'right' ? -1 : 1

  const onPointerDown = useCallback(
    (e: React.PointerEvent<HTMLElement>): void => {
      e.preventDefault()
      e.currentTarget.setPointerCapture(e.pointerId)
      setDragging(true)
      const startX = e.clientX
      const startWidth = clamp(width)

      const onMove = (move: PointerEvent): void => {
        // One update per frame: pointermove fires far faster than we can paint.
        if (frameRef.current !== null) return
        frameRef.current = requestAnimationFrame(() => {
          frameRef.current = null
          setWidth(clamp(startWidth + sign * (move.clientX - startX)))
        })
      }
      const onUp = (): void => {
        setDragging(false)
        window.removeEventListener('pointermove', onMove)
        window.removeEventListener('pointerup', onUp)
      }
      window.addEventListener('pointermove', onMove)
      window.addEventListener('pointerup', onUp)
    },
    [clamp, sign, width],
  )

  const onKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLElement>): void => {
      if (e.key !== 'ArrowLeft' && e.key !== 'ArrowRight') return
      e.preventDefault()
      const delta = (e.key === 'ArrowRight' ? 16 : -16) * sign
      setWidth((w) => clamp(clamp(w) + delta))
    },
    [clamp, sign],
  )

  return {
    width,
    dragging,
    handleProps: { onPointerDown, onDoubleClick: () => setWidth(fallback), onKeyDown },
  }
}

/** The session sidebar on the leading edge. */
export function useSidebarWidth(): PaneWidth {
  return usePaneWidth(SIDEBAR)
}

/** The inspector rail on the trailing edge: terminal, files, changes. */
export function useDockWidth(): PaneWidth {
  return usePaneWidth(DOCK)
}

/** The panel beside a bot or team chat. */
export function useBotPanelWidth(): PaneWidth {
  return usePaneWidth(BOT_PANEL)
}

export const SIDEBAR_WIDTH_BOUNDS = { min: SIDEBAR.min, max: SIDEBAR.max, default: SIDEBAR.default }
export const DOCK_WIDTH_BOUNDS = { min: DOCK.min, max: DOCK.max, default: DOCK.default }
export const BOT_PANEL_WIDTH_BOUNDS = {
  min: BOT_PANEL.min,
  max: BOT_PANEL.max,
  default: BOT_PANEL.default,
}
