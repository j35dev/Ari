import { useEffect, useState, type ReactNode } from 'react'
import { Bell } from 'lucide-react'
import { useApp } from '../../lib/app-state'
import {
  disablePush,
  enablePush,
  pushEnabled,
  pushUnavailableReason,
  syncPush,
} from '../../lib/push'

/**
 * The phone's one switch for notifications from the paired computer. Off
 * until the person turns it on here; when it cannot be turned on, the card
 * says exactly what stands in the way.
 */
export function NotificationsCard(): ReactNode {
  const app = useApp()
  const session = app.session
  const origin = app.origin
  /** Null until the browser has been asked what it holds. */
  const [enabled, setEnabled] = useState<boolean | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const supported = session?.supports('push.subscribe') === true
  const deviceId = session?.deviceId ?? null

  useEffect(() => {
    let current = true
    setEnabled(null)
    if (origin === null || session === null) return
    void (async () => {
      // A phone that already opted in is re-filed first, so the switch reads true.
      await syncPush(origin, session)
      const on = await pushEnabled(origin, session).catch(() => false)
      if (current) setEnabled(on)
    })()
    return () => {
      current = false
    }
    // `supported` and `deviceId` change when the connection comes up.
  }, [origin, session, supported, deviceId])

  const reason = pushUnavailableReason(session)
  // Turning it off stays possible whatever has since become unavailable.
  const locked = busy || origin === null || (enabled !== true && reason !== null)

  async function toggle(): Promise<void> {
    if (origin === null) return
    setBusy(true)
    setFailure(null)
    try {
      if (enabled === true) {
        await disablePush(origin, session)
        setEnabled(false)
      } else if (session !== null) {
        await enablePush(origin, session)
        setEnabled(true)
      }
    } catch (error) {
      setFailure(
        error instanceof Error && error.message.length > 0
          ? error.message
          : 'Could not turn on notifications.',
      )
    } finally {
      setBusy(false)
    }
  }

  return (
    <section className="rounded-2xl bg-surface-1 px-4 py-3">
      <div className="flex items-center gap-3">
        <Bell size={18} className="shrink-0 text-fg-muted" aria-hidden />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium">Notifications</p>
          <p className="mt-1 text-xs leading-relaxed text-fg-muted">
            Hear from this computer when a session needs you, finishes or fails.
          </p>
        </div>
        <button
          type="button"
          role="switch"
          aria-checked={enabled === true}
          aria-label="Notifications"
          disabled={locked}
          onClick={() => void toggle()}
          className="flex min-h-11 shrink-0 items-center disabled:opacity-40"
        >
          <span
            className={`flex h-7 w-12 items-center rounded-full border px-0.5 transition-colors ${
              enabled === true ? 'border-accent bg-accent' : 'border-border bg-surface-2'
            }`}
          >
            <span
              className={`size-5 rounded-full transition-transform ${
                enabled === true ? 'translate-x-5 bg-fg-on-accent' : 'bg-fg-subtle'
              }`}
            />
          </span>
        </button>
      </div>
      {reason !== null && failure === null && (
        <p className="mt-3 border-t border-border pt-3 text-xs text-fg-muted">{reason}</p>
      )}
      {failure !== null && (
        <p role="alert" className="mt-3 border-t border-border pt-3 text-xs text-danger">
          {failure}
        </p>
      )}
    </section>
  )
}
