import { useCallback, useEffect, useRef, useState, type ReactNode } from 'react'
import { ChevronLeft } from 'lucide-react'
import type { ChiefBoard as Board } from '@ari/contracts/chiefs'
import type { RemoteChief, RemoteChiefDetails } from '@ari/contracts/remote'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { useApp } from '../../lib/app-state'
import { SessionScreen } from '../session/SessionScreen'
import { ChiefSheet } from './ChiefSheet'

const POLL_MS = 5000

/** What the chat screen needs to be a Chief's: who it is, its board, and how to change it. */
export interface ChiefMode {
  chief: RemoteChief
  /** Null until the computer has sent it. */
  board: Board | null
  /** The board could not be read again. */
  failed: boolean
  /** Null while it cannot be changed from here. */
  onEdit: (() => void) | null
}

/**
 * A Chief on the phone: the ordinary chat of its session under the Chief's
 * name and face, with its board beside it. The board is read again every few
 * seconds while this shows.
 */
export function ChiefScreen({
  chiefId,
  onBack,
  onOpenSession,
}: {
  chiefId: string
  onBack: () => void
  onOpenSession: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const { session, connection, wake, refresh } = app
  const [details, setDetails] = useState<RemoteChiefDetails | null>(null)
  const [missing, setMissing] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [editing, setEditing] = useState(false)
  const listed = app.chiefs.find((entry) => entry.id === chiefId) ?? null
  const chief = details?.chief ?? listed
  // The session list knows who it is before the Chiefs are read.
  const mark = chief ?? app.sessions.find((entry) => entry.chief?.id === chiefId)?.chief ?? null
  const connected = connection === 'connected'
  const off = app.chiefsOff
  const leave = useRef(onBack)
  leave.current = onBack
  useEffect(() => {
    if (off) leave.current()
  }, [off])
  /** Counts reads, so one that comes back late never covers a newer one. */
  const reads = useRef(0)
  const load = useCallback(async (): Promise<void> => {
    if (session === null || !session.supports('chiefs.get')) return
    const read = ++reads.current
    try {
      const next = await session.query<RemoteChiefDetails | null>('chiefs.get', { chiefId })
      // Gone, or Chiefs were turned off: the list tells which, and that closes this screen.
      if (next === null) await refresh().catch(() => undefined)
      if (read !== reads.current) return
      setMissing(next === null)
      if (next !== null) setDetails(next)
      setFailure(null)
    } catch (error) {
      if (read === reads.current)
        setFailure(error instanceof Error ? error.message : 'Could not read this Chief.')
    }
  }, [session, chiefId, refresh])
  useEffect(() => {
    if (!connected) return
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState === 'visible') void load()
    }, POLL_MS)
    return () => clearInterval(timer)
  }, [connected, load, wake])
  // A chat that was deleted or archived comes back as the Chief is opened. One put away
  // while this shows stays away until it is asked for.
  const [stuck, setStuck] = useState<string | null>(null)
  const [opening, setOpening] = useState(false)
  const [entered, setEntered] = useState(false)
  const openChat = useCallback(async (): Promise<void> => {
    if (session === null) return
    setStuck(null)
    setOpening(true)
    try {
      await session.send({ op: 'chiefs.open', chiefId })
      await load()
      void refresh().catch(() => undefined)
    } catch (error) {
      setStuck(error instanceof Error ? error.message : 'Could not open this chat.')
    } finally {
      setOpening(false)
    }
  }, [session, chiefId, load, refresh])
  const chatless = chief !== null && chief.sessionId === null
  // The list may be older than what the computer just said.
  const read = details !== null
  useEffect(() => {
    if (!read || entered || (chatless && !connected)) return
    setEntered(true)
    if (chatless) void openChat()
  }, [read, entered, chatless, connected, openChat])

  const sheet =
    editing && details !== null ? (
      <ChiefSheet
        details={details}
        onClose={() => setEditing(false)}
        onSaved={() => {
          setEditing(false)
          void load()
        }}
        onRemoved={() => {
          setEditing(false)
          onBack()
        }}
      />
    ) : null
  const canEdit = connected && details !== null && session?.supports('chiefs.update') === true
  const problem =
    stuck ??
    failure ??
    (chatless && entered && !opening ? 'This chat was put away on your computer.' : null)
  if (chief === null || missing || chief.sessionId === null)
    return (
      <div className="mobile-shell">
        <header className="flex shrink-0 items-center gap-1 px-2 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]">
          <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
            <ChevronLeft size={24} />
          </button>
          <h1 className="min-w-0 truncate text-[16px] font-semibold tracking-tight">
            {mark?.name ?? 'Chief'}
          </h1>
        </header>
        <div className="flex min-h-0 flex-1 flex-col items-center justify-center gap-4 px-8 text-center">
          {mark !== null && <ChiefAvatar look={mark.look} size={64} />}
          {missing ? (
            <p role="alert" className="text-sm text-fg-muted">
              This Chief is no longer on your computer.
            </p>
          ) : problem !== null ? (
            <>
              <p role="alert" className="text-sm leading-relaxed text-fg-muted">
                {problem}
              </p>
              <div className="flex gap-3">
                <button
                  type="button"
                  className="secondary-button"
                  disabled={!connected}
                  onClick={() => void (chatless ? openChat() : load())}
                >
                  {chatless ? 'Open the chat' : 'Try again'}
                </button>
                {canEdit && (
                  <button
                    type="button"
                    className="secondary-button"
                    onClick={() => setEditing(true)}
                  >
                    Edit Chief
                  </button>
                )}
              </div>
            </>
          ) : (
            <p role="status" className="text-sm text-fg-muted">
              {connected ? 'Opening…' : 'Reconnect to reach your Chiefs.'}
            </p>
          )}
        </div>
        {sheet}
      </div>
    )
  return (
    <>
      <SessionScreen
        sessionId={chief.sessionId}
        onBack={onBack}
        onForked={onOpenSession}
        onOpenSession={onOpenSession}
        chief={{
          chief,
          board: details?.board ?? null,
          failed: failure !== null,
          onEdit: canEdit ? () => setEditing(true) : null,
        }}
      />
      {sheet}
    </>
  )
}
