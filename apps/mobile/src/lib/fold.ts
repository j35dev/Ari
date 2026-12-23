/**
 * Folding an answered card shut. The card is a sheet: its lower half comes up
 * over the upper half, and the back of that half carries the answer. Folded
 * means "on its way", sent means "your computer has it", and a refusal unfolds
 * the same card again, so the motion always says what is true.
 *
 * Only transforms and opacity move. The live card stays in place underneath,
 * hidden, and keeps its size, so nothing around it is laid out until it goes.
 */

const FOLD_MS = 340
const SEND_MS = 300
const EASE_FOLD = 'cubic-bezier(0.5, 0, 0.15, 1)'
const EASE_SEND = 'cubic-bezier(0.5, 0, 0.8, 0.4)'

export interface FoldedCard {
  /** Resolves once the card is shut. */
  shut: Promise<void>
  /** Puts the slip away, toward what is running. */
  send: () => Promise<void>
  /** Opens the card again and gives it back. */
  unfold: () => Promise<void>
}

export function motionAllowed(): boolean {
  return (
    typeof Element.prototype.animate === 'function' &&
    window.matchMedia?.('(prefers-reduced-motion: reduce)').matches !== true
  )
}

function piece(className: string, parent: HTMLElement): HTMLDivElement {
  const element = document.createElement('div')
  element.className = className
  parent.append(element)
  return element
}

/** A lifeless copy of the card, for one side of the crease. */
function copyOf(card: HTMLElement): HTMLElement {
  const copy = card.cloneNode(true) as HTMLElement
  copy.removeAttribute('id')
  copy.style.height = `${card.offsetHeight}px`
  copy.style.width = `${card.offsetWidth}px`
  return copy
}

/** Folds `card` shut under `stamp`, the element that says what was answered. */
export function foldCard(card: HTMLElement, stamp: HTMLElement): FoldedCard | null {
  const holder = card.parentElement
  if (holder === null || !motionAllowed()) return null
  const height = card.offsetHeight
  const half = height / 2
  const stage = piece('fold-stage', holder)
  stage.setAttribute('aria-hidden', 'true')
  stage.inert = true
  const upper = piece('fold-half', stage)
  upper.style.height = `${half}px`
  upper.append(copyOf(card))
  const flap = piece('fold-flap', stage)
  flap.style.height = `${half}px`
  flap.style.top = `${half}px`
  const front = piece('fold-face fold-half', flap)
  const lower = copyOf(card)
  lower.style.marginTop = `${-half}px`
  front.append(lower)
  const shade = piece('fold-shade', front)
  const back = piece('fold-face fold-back', flap)
  back.append(stamp)
  card.style.visibility = 'hidden'

  const timing: KeyframeAnimationOptions = { duration: FOLD_MS, easing: EASE_FOLD, fill: 'both' }
  const turn = flap.animate(
    [{ transform: 'rotateX(0deg)' }, { transform: 'rotateX(180deg)' }],
    timing,
  )
  const dim = shade.animate([{ opacity: 0 }, { opacity: 0.5 }], timing)
  const restore = (): void => {
    stage.remove()
    card.style.visibility = ''
  }
  const settled = (animation: Animation): Promise<void> =>
    animation.finished.then(
      () => undefined,
      () => undefined,
    )
  return {
    shut: settled(turn),
    send: async () => {
      await settled(turn)
      await settled(
        stage.animate(
          [
            { transform: 'none', opacity: 1 },
            { transform: `translateY(${half * 0.9}px) scale(0.9)`, opacity: 0 },
          ],
          { duration: SEND_MS, easing: EASE_SEND, fill: 'both' },
        ),
      )
      stage.remove()
    },
    unfold: async () => {
      await settled(turn)
      dim.reverse()
      turn.reverse()
      await settled(turn)
      restore()
    },
  }
}

/** Lets what was laid out `offset` pixels away glide to its new place. */
export function glide(target: HTMLElement | null, offset: number): void {
  if (target === null || offset === 0 || !motionAllowed()) return
  target.animate([{ transform: `translateY(${offset}px)` }, { transform: 'none' }], {
    duration: 380,
    easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
  })
}
