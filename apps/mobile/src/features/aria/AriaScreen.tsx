import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import { AriaMark } from '@ari/ui/aria-mark'
import { useApp } from '../../lib/app-state'

const SessionScreen = lazy(async () => {
  const module = await import('../session/SessionScreen')
  return { default: module.SessionScreen }
})

/**
 * Aria's chat on this computer. The list already names it when she has one;
 * otherwise opening her is what starts it, exactly as on the desktop.
 */
export function AriaScreen({
  onBack,
  onOpenSession,
}: {
  onBack: () => void
  /** Leaves Aria for one of the sessions she started. */
  onOpenSession: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const known = app.aria?.id ?? null
  const [opened, setOpened] = useState<string | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const { openAria } = app
  const connected = app.connection === 'connected'
  useEffect(() => {
    if (known !== null || opened !== null || !connected) return
    let cancelled = false
    setFailure(null)
    openAria()
      .then((id) => {
        if (!cancelled) setOpened(id)
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(error instanceof Error ? error.message : 'Could not open Aria.')
      })
    return () => {
      cancelled = true
    }
  }, [known, opened, connected, openAria])
  // A new chat replaces the old one: follow the list, which names the live one.
  const sessionId = known ?? opened
  if (sessionId === null)
    return (
      <div className="mobile-shell">
        <header className="flex shrink-0 items-center gap-1 px-2 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
            <ChevronLeft size={24} />
          </button>
          <h1 className="text-[16px] font-semibold tracking-tight">Aria</h1>
        </header>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
          <AriaMark size={44} state={failure === null && connected ? 'thinking' : 'idle'} />
          {failure !== null ? (
            <p role="alert" className="text-sm leading-relaxed text-fg-muted">
              {failure}
            </p>
          ) : (
            <p role="status" className="text-sm text-fg-muted">
              {connected ? 'Opening Aria…' : 'Reconnect to reach Aria on your computer.'}
            </p>
          )}
        </div>
      </div>
    )
  return (
    <Suspense fallback={null}>
      <SessionScreen
        aria
        sessionId={sessionId}
        onBack={onBack}
        onForked={onOpenSession}
        onOpenSession={onOpenSession}
        onAriaReplaced={setOpened}
      />
    </Suspense>
  )
}
