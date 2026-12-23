import { useEffect, useState, type ReactNode } from 'react'
import { useApp } from '../lib/app-state'
import { connectionLabel, relativeTime } from '../lib/format'

/**
 * One thin line under a screen's header while the computer cannot be
 * reached: what is happening, how old the data on screen is, and a retry.
 * It says nothing at all while connected.
 */
export function ConnectionStrip({ detail }: { detail?: string }): ReactNode {
  const app = useApp()
  const [, tick] = useState(0)
  const connected = app.connection === 'connected'
  useEffect(() => {
    if (connected) return
    // Keeps "synced 2m ago" honest while the strip is up.
    const timer = setInterval(() => tick((count) => count + 1), 30_000)
    return () => clearInterval(timer)
  }, [connected])
  if (connected) return null
  const trying = app.connection === 'connecting' || app.connection === 'reconnecting'
  const seen = typeof app.lastSyncedAt === 'number' ? relativeTime(app.lastSyncedAt) : null
  return (
    <div
      role="status"
      aria-live="polite"
      className="relative z-10 flex min-h-11 shrink-0 items-center gap-2.5 bg-bg px-4 text-[14px] text-fg-muted"
    >
      <span
        aria-hidden
        className={`size-2 shrink-0 rounded-full ${trying ? 'status-pulse bg-warning' : 'bg-warning'}`}
      />
      <span className="min-w-0 flex-1 truncate">
        <span className="text-fg">
          {trying
            ? 'Reconnecting'
            : app.connection === 'unreachable'
              ? 'Can’t reach your computer'
              : connectionLabel(app.connection)}
        </span>
        {/* One thing at a time: how old this is once it is old, otherwise what is safe. */}
        {seen !== null && !trying ? `, seen ${seen}` : detail === undefined ? '' : `. ${detail}`}
      </span>
      {!trying && (
        <button
          type="button"
          className="-mr-2 min-h-11 shrink-0 px-2 font-medium text-fg"
          onClick={() => void app.reconnect()}
        >
          Retry
        </button>
      )}
    </div>
  )
}
