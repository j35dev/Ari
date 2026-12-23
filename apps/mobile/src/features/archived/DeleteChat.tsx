import { useState, type ReactNode } from 'react'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { agentsUnder } from '../../lib/archive'

/** Asks before something is deleted for good, and stays open to say so when it was not. */
export function DeleteSheet({
  title,
  children,
  onDelete,
  onClose,
}: {
  title: string
  children: ReactNode
  /** Closes the sheet itself once it is done. */
  onDelete: () => Promise<void>
  onClose: () => void
}): ReactNode {
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  return (
    <BottomSheet title={title} onClose={onClose}>
      <p className="break-words py-2 text-[16px] leading-relaxed text-fg-muted">{children}</p>
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      <div className="mt-3 flex gap-2.5 pb-1">
        <button type="button" className="answer-button flex-1" onClick={onClose} disabled={busy}>
          Keep
        </button>
        <button
          type="button"
          className="answer-button answer-primary flex-1 bg-danger"
          disabled={busy}
          onClick={() => {
            setBusy(true)
            setFailure(null)
            void onDelete().catch((error: unknown) => {
              setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
              setBusy(false)
            })
          }}
        >
          {busy ? 'Deleting…' : 'Delete'}
        </button>
      </div>
    </BottomSheet>
  )
}

export function DeleteChat({
  session,
  onClose,
  onDeleted,
}: {
  session: { id: string; title: string }
  onClose: () => void
  onDeleted: () => void
}): ReactNode {
  const app = useApp()
  const agents = agentsUnder(app.sessions, session.id)
  return (
    <DeleteSheet
      title="Delete this chat?"
      onClose={onClose}
      onDelete={async () => {
        if (app.session === null) throw new Error('Reconnect before deleting.')
        await app.session.send({ op: 'session.destroy', sessionId: session.id })
        await app.refresh()
        onDeleted()
      }}
    >
      “{session.title || 'Untitled session'}”
      {agents > 0 && ` and the ${agents === 1 ? 'agent' : `${agents} agents`} it started`} will be
      deleted from your computer for good.
    </DeleteSheet>
  )
}
