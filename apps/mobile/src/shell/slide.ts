import { motionAllowed } from '../lib/fold'

/**
 * Moves one screen over another by hand: the top one from the right, the one
 * beneath a little to the left and darker. The finger and the button drive the
 * same three properties, so a swipe can be picked up or let go anywhere.
 */
export interface SlideParts {
  top: HTMLElement
  under: HTMLElement | null
  shade: HTMLElement | null
}

const UNDER = 0.24
const SETTLE = 'cubic-bezier(0.22, 1, 0.36, 1)'

const topAt = (gone: number): string => `translate3d(${gone * 100}%, 0, 0)`
const underAt = (gone: number): string => `translate3d(${(gone - 1) * UNDER * 100}%, 0, 0)`

/** `gone` is 0 with the top screen fully over, and 1 with it fully away. */
export function placeSlide({ top, under, shade }: SlideParts, gone: number): void {
  top.style.transform = topAt(gone)
  if (under !== null) {
    under.style.visibility = 'visible'
    under.style.transform = underAt(gone)
  }
  if (shade !== null) shade.style.opacity = String(1 - gone)
}

/** Clears what a swipe left behind, so the screens are plain again. */
export function clearSlide({ top, under, shade }: SlideParts): void {
  top.style.transform = ''
  if (under !== null) {
    under.style.visibility = ''
    under.style.transform = ''
  }
  if (shade !== null) shade.style.opacity = ''
}

export async function runSlide(
  parts: SlideParts,
  from: number,
  to: number,
  duration = 340,
): Promise<void> {
  if (!motionAllowed()) return
  const { top, under, shade } = parts
  const timing: KeyframeAnimationOptions = { duration, easing: SETTLE, fill: 'both' }
  if (under !== null) under.style.visibility = 'visible'
  const moves = [
    top.animate([{ transform: topAt(from) }, { transform: topAt(to) }], timing),
    under?.animate([{ transform: underAt(from) }, { transform: underAt(to) }], timing),
    shade?.animate([{ opacity: 1 - from }, { opacity: 1 - to }], timing),
  ].filter((move) => move !== undefined)
  await Promise.all(moves.map((move) => move.finished)).catch(() => undefined)
  placeSlide(parts, to)
  for (const move of moves) move.cancel()
}
