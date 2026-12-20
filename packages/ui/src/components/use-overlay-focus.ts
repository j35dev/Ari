import { useEffect, useRef } from 'react'
import type { RefObject } from 'react'

// Controls taken out of the tab order (a roving radio group's unchecked items)
// are focusable but not tabbable, so they neither take first focus nor wrap.
const FOCUSABLE_SELECTOR = [
  'a[href]',
  'button:not([disabled])',
  'input:not([disabled])',
  'select:not([disabled])',
  'textarea:not([disabled])',
  '[tabindex]',
]
  .map((selector) => `${selector}:not([tabindex="-1"])`)
  .join(', ')

export interface OverlayFocusOptions {
  /** Whether the overlay is currently open. */
  active: boolean
  /** Ref to the panel that focus should be trapped within. */
  panelRef: RefObject<HTMLElement | null>
  /** The panel and the menus opened from it; focus may be in either. */
  layer: HTMLElement | null
  /** Called when Escape is pressed; must be referentially stable while open. */
  onEscape: () => void
}

/**
 * Shared keyboard/focus machinery for Dialog and Sheet: moves focus to the
 * first focusable element in the panel on open, cycles Tab within it, reports
 * Escape presses and restores focus to the previously focused element on
 * close or unmount.
 */
export function useOverlayFocus({ active, panelRef, layer, onEscape }: OverlayFocusOptions): void {
  // Read through a ref so a new callback identity does not tear the effect
  // down and run it again: re-running would restore the pre-open focus and
  // then focus the first control, yanking the caret out of whatever the user
  // selected after opening.
  const escape = useRef(onEscape)
  escape.current = onEscape
  const layerRef = useRef(layer)
  layerRef.current = layer

  useEffect(() => {
    if (!active) return
    const panel = panelRef.current
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null

    const focusables = () =>
      panel ? Array.from(panel.querySelectorAll<HTMLElement>(FOCUSABLE_SELECTOR)) : []

    ;(focusables()[0] ?? panel)?.focus()

    const onKeyDown = (event: KeyboardEvent) => {
      const openMenu = layerRef.current?.querySelector('[data-ari-part="popover"]')
      if (event.key === 'Escape') {
        // The first press closes the menu on top, the next one this panel.
        if (!openMenu) escape.current()
        return
      }
      if (event.key !== 'Tab') return
      if (openMenu?.contains(document.activeElement)) return
      const items = focusables()
      if (items.length === 0) {
        event.preventDefault()
        return
      }
      const first = items[0]
      const last = items[items.length - 1]
      if (!first || !last) return
      const current = document.activeElement
      const inside = current instanceof HTMLElement && panel?.contains(current)
      if (event.shiftKey) {
        if (!inside || current === first) {
          event.preventDefault()
          last.focus()
        }
        return
      }
      if (!inside || current === last) {
        event.preventDefault()
        first.focus()
      }
    }

    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('keydown', onKeyDown)
      previous?.focus()
    }
  }, [active, panelRef])
}
