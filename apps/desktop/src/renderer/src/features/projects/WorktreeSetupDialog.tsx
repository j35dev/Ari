import { useState } from 'react'
import { Button } from '@ari/ui/button'
import { Dialog } from '@ari/ui/dialog'
import { Input } from '@ari/ui/input'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'

const log = createLogger('ui:worktree-setup')

/** Edits the command a project runs in each worktree Ari creates for a session. */
export function WorktreeSetupDialog({
  project,
  onSaved,
  onClose,
}: {
  project: { id: string; name: string; setupCommand?: string }
  onSaved: () => void
  onClose: () => void
}) {
  const [command, setCommand] = useState(project.setupCommand ?? '')
  const [error, setError] = useState<string | null>(null)
  const save = (): void => {
    void rpc
      .invoke('project.setSetupCommand', { id: project.id, command })
      .then(() => {
        onSaved()
        onClose()
      })
      .catch((cause: unknown) => {
        log.warn('could not save the setup command', { error: String(cause) })
        setError('Could not save the command. Try again.')
      })
  }
  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>Worktree setup</Dialog.Title>
        <Dialog.Description>
          Runs in a terminal when a session in {project.name} gets its own worktree. The agent does
          not wait for it.
        </Dialog.Description>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            save()
          }}
        >
          <Input
            autoFocus
            aria-label="Setup command"
            value={command}
            maxLength={2000}
            spellCheck={false}
            placeholder="pnpm install"
            onChange={(event) => setCommand(event.target.value)}
            className="mt-3 font-mono"
          />
          {error ? (
            <p role="alert" className="mt-2 text-xs text-danger">
              {error}
            </p>
          ) : null}
          <div className="mt-4 flex justify-end gap-2">
            <Button size="sm" variant="ghost" type="button" onClick={onClose}>
              Cancel
            </Button>
            <Button size="sm" variant="primary" type="submit">
              Save
            </Button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
