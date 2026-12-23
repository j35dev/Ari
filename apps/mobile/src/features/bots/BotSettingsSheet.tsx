import { useState, type ReactNode } from 'react'
import { RotateCcw, Trash2 } from 'lucide-react'
import type { RemoteBotDetails } from '@ari/contracts/remote'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import type { BotMode } from './BotScreen'
import { BotForm } from './BotsScreen'

/** Changing a bot from the phone: its name, job, instructions and model; clearing its chat; deleting it. */
export function BotSettingsSheet({
  bot,
  details,
  onClose,
}: {
  bot: BotMode
  details: RemoteBotDetails
  onClose: () => void
}): ReactNode {
  const app = useApp()
  const [confirm, setConfirm] = useState<'reset' | 'delete' | null>(null)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const can = (op: string): boolean =>
    app.session?.supports(op) === true && app.connection === 'connected'
  const act = (op: 'bots.resetChat' | 'bots.delete'): void => {
    setBusy(true)
    setFailure(null)
    bot
      .send({ op })
      .then(() => {
        onClose()
        if (op === 'bots.delete') bot.onDeleted()
        else bot.onReset()
      })
      .catch((error: unknown) => {
        setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
        setBusy(false)
      })
  }
  if (confirm !== null)
    return (
      <BottomSheet
        title={confirm === 'delete' ? `Delete ${bot.bot.name}?` : 'Clear this chat?'}
        onClose={() => setConfirm(null)}
      >
        <p className="py-3 text-sm leading-relaxed text-fg-muted">
          {confirm === 'delete'
            ? 'Its chat, memory and routines go too, on your computer as well. This cannot be undone.'
            : 'The bot starts a fresh chat. It keeps its memory, routines and Inbox state.'}
        </p>
        {failure !== null && (
          <p role="alert" className="error-banner">
            {failure}
          </p>
        )}
        <div className="mt-2 flex gap-3">
          <button
            type="button"
            className="secondary-button flex-1"
            disabled={busy}
            onClick={() => setConfirm(null)}
          >
            Keep it
          </button>
          <button
            type="button"
            className={`primary-button flex-1 ${confirm === 'delete' ? '!bg-danger' : ''}`}
            disabled={busy}
            onClick={() => act(confirm === 'delete' ? 'bots.delete' : 'bots.resetChat')}
          >
            {busy ? 'Working…' : confirm === 'delete' ? 'Delete' : 'Clear chat'}
          </button>
        </div>
      </BottomSheet>
    )
  return (
    <BottomSheet title={`Edit ${bot.bot.name}`} onClose={onClose}>
      <BotForm
        submitLabel="Save"
        initial={{
          name: bot.bot.name,
          role: bot.bot.role,
          instructions: details.instructions,
          driverKind: bot.bot.driverKind,
          modelId: bot.bot.modelId ?? '',
        }}
        onSubmit={async (fields) => {
          await bot.send({
            op: 'bots.update',
            patch: {
              name: fields.name,
              role: fields.role,
              instructions: fields.instructions,
              driverKind: fields.driverKind,
              modelId: fields.modelId || null,
            },
          })
          onClose()
        }}
      >
        <div className="flex gap-2 pt-1">
          <button
            type="button"
            className="secondary-button flex-1"
            disabled={!can('bots.resetChat')}
            onClick={() => setConfirm('reset')}
          >
            <RotateCcw size={15} aria-hidden />
            Clear chat
          </button>
          <button
            type="button"
            className="secondary-button flex-1 text-danger"
            disabled={!can('bots.delete')}
            onClick={() => setConfirm('delete')}
          >
            <Trash2 size={15} aria-hidden />
            Delete bot
          </button>
        </div>
      </BotForm>
    </BottomSheet>
  )
}
