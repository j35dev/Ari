import { useEffect, useRef, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import type { WorkRow } from './types'

/** A step's words stay at least this long, so quick steps do not strobe past. */
const MIN_LABEL_MS = 700

/** `label`, held back while the one before it has not been up long enough to read. */
export function useSteadyLabel(label: string | null): string | null {
  const [shown, setShown] = useState(label)
  const shownAtRef = useRef(0)
  useEffect(() => {
    if (label === shown) return
    const show = (): void => {
      shownAtRef.current = performance.now()
      setShown(label)
    }
    const wait = MIN_LABEL_MS - (performance.now() - shownAtRef.current)
    if (label === null || shown === null || wait <= 0) {
      show()
      return
    }
    const timer = setTimeout(show, wait)
    return () => clearTimeout(timer)
  }, [label, shown])
  return label === null ? null : (shown ?? label)
}

export function WorkChevron({ open }: { open: boolean }) {
  return (
    <ChevronRight
      size={14}
      aria-hidden="true"
      className={`shrink-0 opacity-70 transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
    />
  )
}

/**
 * A stretch of work, or a finished turn's whole way to its answer, as one
 * quiet line. It opens to the detailed rows, which the transcript places
 * beneath it.
 */
export function WorkLine({ row, onToggle }: { row: WorkRow; onToggle: (row: WorkRow) => void }) {
  const steady = useSteadyLabel(row.live ? row.label : null)
  return (
    <div data-ari-part="tool-call" className="my-1.5">
      <button
        type="button"
        onClick={() => onToggle(row)}
        aria-expanded={row.open}
        className="-mx-2 flex h-7 max-w-[calc(100%+1rem)] items-center gap-1 rounded-lg px-2 text-left text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        <span className={`min-w-0 truncate ${row.live ? 'ari-shimmer' : ''}`}>
          {steady ?? row.label}
        </span>
        <WorkChevron open={row.open} />
      </button>
    </div>
  )
}
