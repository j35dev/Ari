import { useState, type ReactNode } from 'react'
import { Archive, ArchiveRestore, Gauge, GitFork, Pin, PinOff, Trash2 } from 'lucide-react'
import type { Session } from '@ari/contracts/session'
import { providerName } from '../../components/ModelPicker'
import { RenameField, SheetRow } from '../../components/SheetRow'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { UsageGlance } from '../usage/UsageGlance'
import { ForkSheet } from './ForkSheet'

/** Everything a session offers besides talking to it. Its model and permissions are in the composer. */
export function SessionDetails({
  session,
  onClose,
  onChanged,
  onArchive,
  onRestore,
  onDelete,
  onForked,
  onUsage,
}: {
  session: Session
  onClose: () => void
  onChanged: () => Promise<void>
  onArchive?: () => void
  onRestore?: () => void
  onDelete?: () => void
  onForked?: (id: string) => void
  onUsage?: () => void
}): ReactNode {
  const app = useApp()
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const [forking, setForking] = useState(false)
  const pinned = session.pinned === true
  const editable =
    app.connection === 'connected' && app.session?.supports('session.update') === true
  async function update(change: { title: string } | { pinned: boolean }): Promise<void> {
    setBusy(true)
    setFailure(null)
    try {
      await app.session?.send({ op: 'session.update', sessionId: session.id, ...change })
      await onChanged()
      await app.refresh()
      onClose()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
      setBusy(false)
    }
  }
  if (forking && onForked !== undefined)
    return <ForkSheet parent={session} onClose={() => setForking(false)} onForked={onForked} />
  return (
    <BottomSheet title="Chat" onClose={onClose}>
      <RenameField
        name={session.title}
        disabled={!editable || busy}
        onRename={(title) => void update({ title })}
      />
      <ul className="py-1">
        {session.archived !== true && (
          <SheetRow
            icon={pinned ? PinOff : Pin}
            label={pinned ? 'Unpin' : 'Pin'}
            disabled={!editable || busy}
            onPress={() => void update({ pinned: !pinned })}
          />
        )}
        {onForked !== undefined && app.session?.supports('session.fork') === true && (
          <SheetRow
            icon={GitFork}
            label="Fork chat"
            disabled={busy || app.connection !== 'connected'}
            onPress={() => setForking(true)}
          />
        )}
        {onUsage !== undefined && (
          <SheetRow
            icon={Gauge}
            label="Usage"
            detail={<UsageGlance kind={session.driverKind} />}
            onPress={onUsage}
          />
        )}
        {onArchive !== undefined && (
          <SheetRow icon={Archive} label="Archive" danger disabled={busy} onPress={onArchive} />
        )}
        {onRestore !== undefined && (
          <SheetRow icon={ArchiveRestore} label="Restore" disabled={busy} onPress={onRestore} />
        )}
        {onDelete !== undefined && (
          <SheetRow icon={Trash2} label="Delete" danger disabled={busy} onPress={onDelete} />
        )}
      </ul>
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      <p className="pb-2 pt-1 text-[13px] text-fg-subtle">
        {providerName(session.driverKind)} works{' '}
        {session.workspace?.kind === 'managed-worktree'
          ? 'in a copy of the project'
          : 'in the project’s own folder'}
        .
      </p>
    </BottomSheet>
  )
}
