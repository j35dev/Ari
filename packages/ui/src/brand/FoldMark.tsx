import { useState } from 'react'
import { ARI_MARK_PATH } from './ari-mark'
import './fold-mark.css'

export type FoldPace = 'slow' | 'steady' | 'quick' | 'once'

const CYCLE_MS: Record<FoldPace, number> = { slow: 2600, steady: 1900, quick: 1400, once: 1700 }

function Shape() {
  return (
    <svg viewBox="0 0 100 63" fill="currentColor">
      <path d={ARI_MARK_PATH} />
    </svg>
  )
}

/**
 * Ari at work: the app's mark folding itself. The near leg draws up to the
 * crease, the far leg comes down from it, and both leave the way they came, so
 * the shape keeps being made for as long as the agent is making something. It
 * is the launch drawing (launch.css), looped.
 *
 * Paced `once` it is drawn in and stays, for a page that opens with the mark.
 * Held still it is the finished mark, for a turn that waits on the user.
 */
export function FoldMark({
  width,
  pace = 'steady',
  still = false,
  className,
}: {
  /** Drawn width in px; the mark is 0.63 as tall. */
  width: number
  pace?: FoldPace
  still?: boolean
  className?: string
}) {
  // Every mark on screen folds in step, whenever it appeared.
  const [now] = useState(() => performance.now())
  const cycle = CYCLE_MS[pace]
  return (
    <span
      aria-hidden="true"
      data-fold={still ? 'still' : pace}
      className={['ari-fold', className].filter(Boolean).join(' ')}
      style={
        {
          width,
          height: width * 0.63,
          '--fold-cycle': `${cycle}ms`,
          '--fold-delay': pace === 'once' ? '0ms' : `${-(now % cycle)}ms`,
        } as React.CSSProperties
      }
    >
      <span className="ari-fold-ground">
        <Shape />
      </span>
      {(['near', 'far'] as const).map((leg) => (
        <span key={leg} className="ari-fold-half" data-leg={leg}>
          <span className="ari-fold-window">
            <span className="ari-fold-face">
              <Shape />
            </span>
          </span>
        </span>
      ))}
    </span>
  )
}
