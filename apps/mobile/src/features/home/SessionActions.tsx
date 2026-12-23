import { useState, type ReactNode } from 'react'
import { Archive, Pin, PinOff } from 'lucide-react'
import type { SessionSummary } from '@ari/contracts/rpc'
import { RenameField, SheetRow } from '../../components/SheetRow'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'

/** What a session row offers when it is pressed and held. */
export function SessionActions({
  session,
  onClose,
}: {
  session: SessionSummary
  onClose: () => void
}): ReactNode {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const pinned = session.pinned === true
  async function run(command: { op: string; [field: string]: unknown }): Promise<void> {
    if (busy || app.session === null) return
    setBusy(true)
    setFailure(null)
    try {
      await app.session.send({ ...command, sessionId: session.id })
      await app.refresh()
      onClose()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
      setBusy(false)
    }
  }
  return (
    <BottomSheet title="Session" onClose={onClose}>
      <RenameField
        name={session.title}
        disabled={busy}
        onRename={(title) => void run({ op: 'session.update', title })}
      />
      <ul className="py-1">
        <SheetRow
          icon={pinned ? PinOff : Pin}
          label={pinned ? 'Unpin' : 'Pin'}
          disabled={busy}
          onPress={() => void run({ op: 'session.update', pinned: !pinned })}
        />
        {session.archived !== true && app.session?.supports('session.archive') === true && (
          <SheetRow
            icon={Archive}
            label="Archive"
            danger
            disabled={busy}
            onPress={() => void run({ op: 'session.archive' })}
          />
        )}
      </ul>
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
    </BottomSheet>
  )
}
