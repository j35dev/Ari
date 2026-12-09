import { rpc } from '../../../lib/rpc'
import { refreshBots, useBotsState } from '../bots-store'
import { TeamFormDialog } from './TeamForm'

/** Makes a team: a name, two to six bots, and optionally the one that answers by default. */
export function NewTeamDialog({
  open,
  onClose,
  onCreated,
}: {
  open: boolean
  onClose: () => void
  onCreated?: (teamId: string) => void
}): React.JSX.Element | null {
  const { bots } = useBotsState()
  // Mounted only while open, so each opening starts from an empty form.
  if (!open) return null
  return (
    <TeamFormDialog
      title="New team"
      description="A team is a shared chat for a few bots. Name a bot with @ to ask it; bots hand work to each other the same way."
      submitLabel="Create team"
      fields={['name', 'bots', 'lead']}
      bots={bots ?? []}
      onSubmit={async (team) => {
        const created = await rpc.invoke('bots.teams.create', team)
        // The Bots space sends a team it does not know back to home, so the
        // list has the new team before anything opens it.
        await refreshBots()
        onCreated?.(created.team.id)
      }}
      onClose={onClose}
    />
  )
}
