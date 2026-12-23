import { useEffect, useEffectEvent, useRef, useState, type ReactNode } from 'react'
import type { RemoteIntegrationPreview } from '@ari/contracts/remote'
import { GitMerge } from 'lucide-react'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { outcomeOf } from '../../lib/command-outcome'
import { RemoteError } from '../../lib/gateway-client'
import {
  readIntegration,
  writeIntegration,
  type ReviewedIntegration,
} from '../../lib/integration-review'
import type { MobileSession } from '../../lib/session'

/** Adds a fork's changes to the folder it came from: exactly the two sides that were reviewed. */
export function ReviewIntegration({
  sessionId,
  onChanged,
}: {
  sessionId: string
  onChanged: () => Promise<void>
}): ReactNode {
  const app = useApp()
  const deviceId = app.session?.deviceId ?? null
  const [restored] = useState(() => readIntegration(app.origin, deviceId, sessionId))
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState(false)
  const [reviewed, setReviewed] = useState<ReviewedIntegration | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [added, setAdded] = useState<string | null>(null)
  /** Sent, and nobody has said yet how it ended. */
  const [unconfirmed, setUnconfirmed] = useState(restored !== null)
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const supported =
    app.session?.supports('changes.preview') === true && app.session.supports('changes.integrate')

  async function review(): Promise<void> {
    if (app.session === null || busy) return
    setOpen(true)
    setBusy(true)
    setFailure(null)
    setAdded(null)
    setReviewed(null)
    try {
      const result = await app.session.query<{
        preview: RemoteIntegrationPreview | null
        error: string | null
      } | null>('changes.preview', { sessionId })
      if (!alive.current) return
      if (result === null || result.preview === null)
        throw new Error(result?.error ?? 'These changes can’t be added from here.')
      // A new look at both sides replaces the one whose end nobody could confirm.
      writeIntegration(app.origin, deviceId, sessionId, null)
      setUnconfirmed(false)
      setReviewed({ preview: result.preview, key: crypto.randomUUID() })
    } catch (error) {
      if (alive.current) setFailure(messageOf(error))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  async function integrate(): Promise<void> {
    const { session } = app
    if (session === null || reviewed === null || busy) return
    if (!writeIntegration(app.origin, deviceId, sessionId, reviewed)) {
      setFailure('This phone is out of space, so nothing was added. Free some, then try again.')
      return
    }
    setBusy(true)
    setFailure(null)
    try {
      const outcome = await session.send(
        {
          op: 'changes.integrate',
          sessionId,
          snapshotCommit: reviewed.preview.snapshotCommit,
          expectedParentSnapshot: reviewed.preview.expectedParentSnapshot,
        },
        reviewed.key,
      )
      if (endOf(outcome) === null) await find(session, reviewed, null)
      else await settle(outcome)
    } catch (error) {
      // Even a plain refusal can come after the files were written, so only the
      // computer's own record of how it ended is believed.
      await find(session, reviewed, error)
    }
  }
  /** Looks up how it ended. The same request is never sent again. */
  async function find(
    session: MobileSession,
    sent: ReviewedIntegration,
    error: unknown,
  ): Promise<void> {
    if (alive.current) setBusy(true)
    const outcome = await outcomeOf(session, sent.key, {
      valid: (result) => endOf(result) !== null,
    })
    if (!alive.current) return
    if (outcome.is === 'done') {
      await settle(outcome.result)
      return
    }
    setBusy(false)
    setReviewed(null)
    setUnconfirmed(true)
    const reason =
      error instanceof RemoteError && error.code !== 'unreachable' ? `${error.message} ` : ''
    setFailure(
      `${reason}Couldn’t confirm whether these changes were added. Look at the folder on your computer, then review them again.`,
    )
  }
  async function settle(outcome: unknown): Promise<void> {
    const end = endOf(outcome)
    writeIntegration(app.origin, deviceId, sessionId, null)
    if (!alive.current || end === null) return
    setBusy(false)
    setUnconfirmed(false)
    setReviewed(null)
    if (end.status === 'conflict') {
      setFailure(
        `Nothing was added. These files changed in both places: ${end.files.join(', ') || 'see the folder on your computer'}. Sort them out on your computer first.`,
      )
      return
    }
    setAdded(
      end.status === 'already_integrated'
        ? 'These changes were already added.'
        : 'The changes were added.',
    )
    await onChanged().catch((error: unknown) =>
      console.warn('Changes added; reading them again failed', error),
    )
  }

  // One left behind by a reload is looked up by itself.
  const resume = useEffectEvent((): void => {
    if (busy || !unconfirmed || restored === null || app.session === null) return
    setFailure(null)
    void find(app.session, restored, null)
  })
  useEffect(() => {
    if (supported && app.connection === 'connected') resume()
  }, [supported, app.connection, app.session, app.wake])
  if (!supported) return null
  return (
    <>
      <button
        type="button"
        disabled={app.connection !== 'connected' || (busy && !open)}
        className="secondary-button mb-4 w-full gap-2"
        onClick={() => {
          void review()
        }}
      >
        <GitMerge size={16} />
        {busy && !open ? 'Checking the last time…' : 'Review and add changes'}
      </button>
      {!open && failure !== null && (
        <p role="alert" className="error-banner mb-3">
          {failure}
        </p>
      )}
      {!open && added !== null && (
        <p role="status" className="mb-3 text-sm text-success">
          {added}
        </p>
      )}
      {open && (
        <BottomSheet
          title="Add these changes"
          onClose={() => {
            setOpen(false)
            setAdded(null)
            setFailure(null)
          }}
        >
          <p className="py-3 text-sm leading-relaxed text-fg-muted">
            Puts what this fork changed into the folder it came from. Both chats need to be idle.
          </p>
          {busy && (
            <p role="status" className="py-3 text-sm text-fg-muted">
              {reviewed === null ? 'Reading the changes…' : 'Adding the changes…'}
            </p>
          )}
          {reviewed !== null && (
            <>
              <ol className="mb-3 divide-y divide-border">
                {reviewed.preview.files.map((file) => (
                  <li key={file.path} className="flex items-baseline gap-3 py-3 text-xs">
                    <span className="min-w-0 flex-1 break-words font-mono">{file.path}</span>
                    <span className="shrink-0 tabular-nums text-fg-muted">
                      {file.binary ? file.status : `+${file.additions} −${file.deletions}`}
                    </span>
                  </li>
                ))}
              </ol>
              {reviewed.preview.files.length === 0 ? (
                <p className="py-3 text-sm text-fg-muted">There is nothing to add.</p>
              ) : (
                <button
                  type="button"
                  className="primary-button mb-3 w-full"
                  disabled={busy || app.connection !== 'connected'}
                  onClick={() => void integrate()}
                >
                  Add these changes
                </button>
              )}
            </>
          )}
          {failure !== null && (
            <p role="alert" className="error-banner mb-3">
              {failure}
            </p>
          )}
          {added !== null && (
            <p role="status" className="mb-3 text-sm text-success">
              {added}
            </p>
          )}
          {reviewed === null && !busy && added === null && (
            <button
              type="button"
              className="secondary-button mb-3 w-full"
              onClick={() => void review()}
            >
              Review again
            </button>
          )}
        </BottomSheet>
      )}
    </>
  )
}
/** How the computer says it ended, or null when the answer does not say. */
function endOf(
  outcome: unknown,
): { status: 'conflict' | 'integrated' | 'already_integrated'; files: string[] } | null {
  if (typeof outcome !== 'object' || outcome === null) return null
  const { status, files, result } = outcome as {
    status?: unknown
    files?: unknown
    result?: unknown
  }
  if (status === 'conflict' || status === 'integrated' || status === 'already_integrated')
    return { status, files: Array.isArray(files) ? files.map(String) : [] }
  return result === undefined ? null : endOf(result)
}
function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : 'Your computer could not read these changes.'
}
