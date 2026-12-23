import { useEffect, useEffectEvent, useRef, type ReactNode } from 'react'
import { FoldMark } from '@ari/ui/fold-mark'
import { motionAllowed } from '../../lib/fold'

const MARK_PX = 84
/** The mark is drawn, and the words are read, before anything moves. */
const HOLD_MS = 1500
const FLY_MS = 620
const EASE = 'cubic-bezier(0.6, 0, 0.1, 1)'

/**
 * The phone is connected: Ari's mark folds itself together, then flies to its
 * place in the bar as the desk appears behind it.
 */
export function Arrival({ computer, onDone }: { computer: string; onDone: () => void }): ReactNode {
  const mark = useRef<HTMLDivElement>(null)
  const ground = useRef<HTMLDivElement>(null)
  const words = useRef<HTMLParagraphElement>(null)
  const done = useEffectEvent(onDone)
  useEffect(() => {
    let live = true
    navigator.vibrate?.([12, 60, 18])
    const fly = async (): Promise<void> => {
      const from = mark.current?.getBoundingClientRect()
      const to = document.querySelector('[data-home-mark]')?.getBoundingClientRect()
      if (!motionAllowed() || mark.current === null || from === undefined) return done()
      const timing: KeyframeAnimationOptions = { duration: FLY_MS, easing: EASE, fill: 'forwards' }
      words.current?.animate([{ opacity: 1 }, { opacity: 0 }], {
        duration: 180,
        fill: 'forwards',
      })
      ground.current?.animate([{ opacity: 1 }, { opacity: 0 }], timing)
      const flight = mark.current.animate(
        [
          { transform: 'none' },
          {
            transform:
              to === undefined || to.width === 0
                ? 'scale(0.6)'
                : `translate(${to.left + to.width / 2 - (from.left + from.width / 2)}px, ${to.top + to.height / 2 - (from.top + from.height / 2)}px) scale(${to.width / from.width})`,
          },
        ],
        timing,
      )
      await flight.finished.catch(() => undefined)
      if (live) done()
    }
    const timer = setTimeout(() => void fly(), HOLD_MS)
    return () => {
      live = false
      clearTimeout(timer)
    }
  }, [])
  return (
    <div className="arrival">
      <div ref={ground} className="arrival-ground" />
      <div ref={mark} className="relative">
        <FoldMark width={MARK_PX} pace="once" />
      </div>
      <p
        ref={words}
        role="status"
        className="arrival-words relative px-6 text-center text-[22px] font-semibold tracking-[-0.035em]"
      >
        Connected to {computer}
      </p>
    </div>
  )
}
