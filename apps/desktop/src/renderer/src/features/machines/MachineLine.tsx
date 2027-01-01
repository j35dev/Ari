import { outlineButton } from '../../lib/recipes'
import { reachingText } from './reaching'
import { useMachines } from './use-machines'

/** One quiet line about a machine that is not connected, with the way back to it. */
export function MachineLine({
  machineId,
  action,
  onAction,
  className,
}: {
  machineId: string
  action: string
  onAction: () => void
  className: string
}) {
  const machine = useMachines().machines.find((item) => item.id === machineId)
  const name = machine?.name ?? 'this machine'
  return (
    <div className={className}>
      <span role="status" className="min-w-0 flex-1 text-fg-muted">
        {machine?.reaching
          ? reachingText(name, machine.reaching)
          : (machine?.error ?? `Not connected to ${name}.`)}
      </span>
      {machine?.reaching ? null : (
        <button type="button" onClick={onAction} className={`${outlineButton} shrink-0`}>
          {action}
        </button>
      )}
    </div>
  )
}
