import { useState } from 'react'
import type { CoworkMessage, CoworkSnapshot } from '@ari/contracts/cowork'
import { primaryButton, quietButton } from '../../lib/recipes'
import { memberById } from './cowork-parts'
import { coworkOp, errorText, setCoworkRoute } from './cowork-store'
import { TaskAssignee } from './cowork-tasks'

/** Aria's split of the work, until someone puts it on the board. */
export function PlanCard({
  teamId,
  message,
  snapshot,
  projectId,
}: {
  teamId: string
  message: CoworkMessage
  snapshot: CoworkSnapshot
  projectId: string
}) {
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const { plan } = message
  if (!plan) return null
  const count = plan.tasks.length
  const addedBy =
    plan.addedBy === snapshot.me
      ? 'You'
      : plan.addedBy
        ? (memberById(snapshot, plan.addedBy)?.name ?? 'Someone')
        : null

  async function add(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      await coworkOp(teamId, { op: 'plan.add', messageId: message.id })
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div
      role="group"
      aria-label="Suggested tasks"
      className="ari-theme-panel mt-2.5 overflow-hidden rounded-xl border border-border-strong bg-surface-0"
    >
      <ul>
        {plan.tasks.map((task, index) => (
          <li
            key={index}
            className="flex items-start gap-2.5 border-b border-border px-3 py-2 text-[13px]"
          >
            <span className="mt-0.5">
              <TaskAssignee
                task={{ assigneeId: task.assigneeId ?? null, agent: task.agent ?? false }}
                snapshot={snapshot}
              />
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-fg">{task.title}</span>
              {task.notes ? (
                <span className="mt-0.5 line-clamp-2 block text-[12.5px] text-fg-subtle">
                  {task.notes}
                </span>
              ) : null}
            </span>
          </li>
        ))}
      </ul>
      <div className="flex h-11 items-center gap-2 px-3 text-[12.5px] text-fg-subtle">
        {error ? (
          <span className="truncate text-danger">{error}</span>
        ) : (
          <span>
            {addedBy
              ? `${addedBy} added ${count === 1 ? 'this' : 'these'} to the board`
              : `${count === 1 ? '1 task' : `${String(count)} tasks`}, not on the board yet`}
          </span>
        )}
        <span className="flex-1" />
        {addedBy ? (
          <button
            type="button"
            onClick={() => setCoworkRoute({ kind: 'board', projectId })}
            className={quietButton}
          >
            Open board
          </button>
        ) : (
          <button
            type="button"
            disabled={busy}
            onClick={() => void add()}
            className={primaryButton}
          >
            Add to board
          </button>
        )}
      </div>
    </div>
  )
}
