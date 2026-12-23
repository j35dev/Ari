import { useLayoutEffect, useRef, type RefObject } from 'react'

/** Rows that travel further than this simply appear; a long flight says nothing. */
const FURTHEST = 900

/**
 * Rows slide to their new places when the order changes, so a chat that moves
 * up is seen moving. Rows are the `data-row` elements inside `list`; `order`
 * changes exactly when their places may have.
 */
export function useReorder(list: RefObject<HTMLElement | null>, order: string): void {
  const places = useRef<ReadonlyMap<string, number>>(new Map())
  useLayoutEffect(() => {
    const box = list.current
    // Behind another screen of the bar nothing is laid out, so nothing is measured.
    if (box === null || box.getClientRects().length === 0) return
    const top = box.getBoundingClientRect().top
    const next = new Map<string, number>()
    const moves: [HTMLElement, number][] = []
    for (const row of box.querySelectorAll<HTMLElement>('[data-row]')) {
      const id = row.dataset['row']!
      const at = row.getBoundingClientRect().top - top
      const was = places.current.get(id)
      next.set(id, at)
      if (was !== undefined && Math.abs(was - at) > 1 && Math.abs(was - at) < FURTHEST)
        moves.push([row, was - at])
    }
    places.current = next
    if (window.matchMedia?.('(prefers-reduced-motion: reduce)').matches === true) return
    for (const [row, by] of moves)
      row.animate?.([{ transform: `translateY(${by}px)` }, { transform: 'none' }], {
        duration: 320,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
      })
  }, [list, order])
}
