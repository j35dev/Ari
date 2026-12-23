import { useEffect, useState, type ReactNode } from 'react'
import { elapsed } from '../lib/days'

/** A running clock. Only this text renders each second, never the row around it. */
export function Elapsed({
  since,
  paused = false,
  className,
}: {
  since: number
  paused?: boolean
  className?: string
}): ReactNode {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (paused) return
    setNow(Date.now())
    const tick = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(tick)
  }, [paused, since])
  return (
    <span aria-hidden className={`tabular-nums ${className ?? ''}`}>
      {elapsed(since, now)}
    </span>
  )
}
