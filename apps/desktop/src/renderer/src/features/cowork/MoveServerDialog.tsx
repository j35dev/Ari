import { useState, type FormEvent } from 'react'
import { Dialog } from '@ari/ui/dialog'
import type { CoworkConnectionView } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, primaryButton, quietButton } from '../../lib/recipes'
import { errorText } from './cowork-store'
import { FIELD } from './cowork-parts'

/**
 * The team's server moved. Ari asks the new address which server it is, and
 * only sends this computer's pass there if it is the same one.
 */
export function MoveServerDialog({
  connection,
  onClose,
}: {
  connection: CoworkConnectionView
  onClose: () => void
}) {
  const [server, setServer] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!server.trim()) return setError('Paste the new address, or a new invite link.')
    setError(null)
    setBusy(true)
    try {
      await rpc.invoke('cowork.move', { teamId: connection.teamId, server: server.trim() })
      onClose()
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Change server address</Dialog.Title>
        <Dialog.Description>
          If {connection.teamName}’s server moved, paste its new address or a new invite link. Ari
          checks it is the same server before connecting.
        </Dialog.Description>
        <form className="mt-4 flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
          <input
            aria-label="New server address"
            value={server}
            onChange={(e) => setServer(e.target.value)}
            placeholder={connection.server}
            autoFocus
            className={cx(FIELD, 'font-mono text-[12px]')}
          />
          {error ? <p className="text-[12.5px] text-danger">{error}</p> : null}
          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={busy || !server.trim()} className={primaryButton}>
              {busy ? 'Checking…' : 'Connect'}
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
