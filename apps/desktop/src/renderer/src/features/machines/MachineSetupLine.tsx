import { outlineButton, quietButton } from '../../lib/recipes'
import { cloneProgress } from './machine-projects'
import type { MachineSetup } from './machine-setup'
import { reachingText, useReaching } from './reaching'

const NOT_PUSHED = 'Only pushed work is there, and this PC has changes that are not pushed.'

/** What the chosen machine is doing before it can run the draft, in one or two quiet lines. */
export function MachineSetupLine({
  setup,
  onCancel,
}: {
  setup: MachineSetup
  /** Absent once there is nothing left to stop. */
  onCancel?: () => void
}) {
  const { hostName, status, clone } = setup
  const reaching = useReaching(setup.hostId)
  const notes = [
    setup.held && status !== 'ready' ? 'Your message goes out when it is ready.' : null,
    setup.unpushed ? NOT_PUSHED : null,
    setup.existing ? `${hostName} already had this repository, so Ari uses that folder.` : null,
  ].filter((note) => note !== null)
  const doing = {
    connecting: reachingText(hostName, reaching),
    checking: `Looking for the project on ${hostName}…`,
    cloning: `Cloning the project on ${hostName}`,
    ready: null,
    failed: null,
  }[status]
  if (doing === null && notes.length === 0) return null
  return (
    <div className="mb-3 flex items-start gap-3 px-1 text-[13px] leading-5 text-fg-subtle">
      <div className="min-w-0 flex-1">
        {doing === null ? null : (
          <p className="text-fg-muted">
            <span role="status">{doing}</span>
            {/* Not announced: it changes every second. */}
            {status === 'cloning' && clone ? (
              <span aria-live="off" className="tabular-nums">
                {' · '}
                {cloneProgress(clone)}
              </span>
            ) : null}
          </p>
        )}
        {notes.map((note) => (
          <p key={note}>{note}</p>
        ))}
      </div>
      {onCancel && doing !== null ? (
        <button type="button" onClick={onCancel} className={quietButton}>
          Cancel
        </button>
      ) : null}
    </div>
  )
}

export function MachineSetupFailure({
  setup,
  onRetry,
  onUseThisPc,
}: {
  setup: MachineSetup
  onRetry: () => void
  /** Absent when this PC cannot run the draft either. */
  onUseThisPc?: () => void
}) {
  return (
    <div className="mb-3 flex items-start gap-3 rounded-xl border border-border bg-surface-1 px-3.5 py-3">
      <span aria-hidden className="ari-status mt-[3px]" data-status="attention" />
      <div className="min-w-0 flex-1">
        <p role="status" className="text-[13px] text-fg">
          {setup.error}
        </p>
        <div className="mt-2 flex flex-wrap gap-2">
          <button type="button" className={outlineButton} onClick={onRetry}>
            Try again
          </button>
          {onUseThisPc ? (
            <button type="button" className={outlineButton} onClick={onUseThisPc}>
              Use This PC
            </button>
          ) : null}
        </div>
      </div>
    </div>
  )
}
