import { useState, type ReactNode } from 'react'
import { ChevronRight, GitBranch } from 'lucide-react'
import type { ChildTask } from '@ari/contracts/agent-control'
import type { RemoteWorker } from '@ari/contracts/remote'
import { FoldMark } from '@ari/ui/fold-mark'
import { BottomSheet } from '../../components/ui'
import {
  AGENT_LABEL,
  agentState,
  agentsSummary,
  byUrgency,
  isLive,
  type AgentState,
} from '../../lib/delegation'

const TONE: Record<AgentState, string> = {
  working: 'text-fg',
  queued: 'text-fg-subtle',
  'needs-lead': 'text-warning',
  starting: 'text-fg-muted',
  stopping: 'text-fg-muted',
  unknown: 'text-fg-subtle',
  'needs-you': 'text-warning',
  waiting: 'text-fg-muted',
  done: 'text-fg-muted',
  failed: 'text-danger',
  stopped: 'text-fg-subtle',
  idle: 'text-fg-subtle',
}
const DOT: Record<Exclude<AgentState, 'working'>, string> = {
  queued: 'bg-fg-subtle',
  'needs-lead': 'bg-warning',
  starting: 'bg-fg-subtle',
  stopping: 'bg-fg-subtle',
  unknown: 'bg-fg-subtle',
  'needs-you': 'bg-warning',
  waiting: 'bg-fg-subtle',
  done: 'bg-success',
  failed: 'bg-danger',
  stopped: 'bg-fg-subtle',
  idle: 'bg-fg-subtle',
}

/**
 * The work a session handed to other agents: one line above the composer that
 * says how it is going, and a sheet with each agent, what it reported, and a
 * way into it. A phone has no room for the desktop's inline task cards, and
 * the question on a phone is the one this answers at a glance — is anything
 * still running, and does any of it need me.
 */
export function Agents({
  tasks,
  workers,
  onOpen,
  onStopAll,
  note,
}: {
  tasks: readonly ChildTask[]
  /** The agent's own sub-agents still running. They have no chat of their own to open. */
  workers: readonly RemoteWorker[]
  onOpen: (sessionId: string) => void
  /** Stops every agent still running. Omitted when stopping is not possible. */
  onStopAll?: () => Promise<void>
  /** Why there is nothing to stop them with just now. */
  note?: string
}): ReactNode {
  const [open, setOpen] = useState(false)
  const [stopping, setStopping] = useState(false)
  if (tasks.length + workers.length === 0) return null
  const states = tasks.map(agentState)
  const live = workers.length > 0 || states.some(isLive)
  const needsYou = states.includes('needs-you')
  return (
    <>
      <button
        type="button"
        aria-label={`Delegated agents: ${agentsSummary(tasks, workers.length)}`}
        aria-haspopup="dialog"
        onClick={() => setOpen(true)}
        className="mx-4 mb-2 flex min-h-11 shrink-0 items-center gap-2 rounded-xl bg-surface-1 px-3 text-left text-xs text-fg-muted"
      >
        <GitBranch size={14} aria-hidden className="shrink-0 text-accent" />
        <span className={`min-w-0 flex-1 truncate ${needsYou ? 'text-warning' : ''}`}>
          {agentsSummary(tasks, workers.length)}
        </span>
        {needsYou ? (
          <span aria-hidden className="size-2 shrink-0 rounded-full bg-warning" />
        ) : (
          live && <FoldMark width={15} />
        )}
        <ChevronRight size={14} aria-hidden className="shrink-0 text-fg-subtle" />
      </button>
      {open && (
        <BottomSheet title="Delegated agents" onClose={() => setOpen(false)}>
          <ul className="pb-2">
            {byUrgency(tasks).map((task) => {
              const state = agentState(task)
              return (
                <li key={task.sessionId}>
                  <button
                    type="button"
                    aria-label={`Open ${task.title}: ${AGENT_LABEL[state]}`}
                    className="flex min-h-16 w-full items-start gap-3 py-2.5 text-left"
                    onClick={() => {
                      setOpen(false)
                      onOpen(task.sessionId)
                    }}
                  >
                    <span
                      aria-hidden
                      className="mt-[6px] flex h-3 w-4 shrink-0 items-center justify-center"
                    >
                      {state === 'working' ? (
                        <FoldMark width={16} />
                      ) : (
                        <span className={`size-2 rounded-full ${DOT[state]}`} />
                      )}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline gap-2">
                        <span className="min-w-0 flex-1 truncate text-[15px] font-medium tracking-tight">
                          {task.title}
                        </span>
                        <span className={`shrink-0 text-xs ${TONE[state]}`}>
                          {AGENT_LABEL[state]}
                        </span>
                      </span>
                      <span className="mt-0.5 block truncate text-xs text-fg-subtle">
                        {[task.role && task.role !== 'general' ? task.role : null, task.driverKind]
                          .filter((part) => part !== null)
                          .join(' · ')}
                      </span>
                      {task.report !== null && task.report.trim() !== '' && (
                        <span className="mt-1 line-clamp-3 block text-[13px] leading-snug text-fg-muted">
                          {task.report}
                        </span>
                      )}
                    </span>
                  </button>
                </li>
              )
            })}
            {workers.map((worker) => (
              <li key={worker.id} className="flex min-h-12 items-center gap-3 py-1.5">
                <span aria-hidden className="flex w-4 shrink-0 justify-center">
                  <FoldMark width={16} />
                </span>
                <span className="min-w-0 flex-1 truncate text-[15px] font-medium tracking-tight">
                  {worker.label || 'Agent'}
                </span>
                <span className="shrink-0 text-xs text-fg">{AGENT_LABEL.working}</span>
              </li>
            ))}
          </ul>
          {note !== undefined && <p className="pb-3 text-[13px] text-fg-muted">{note}</p>}
          {live && onStopAll !== undefined && (
            <button
              type="button"
              className="mb-2 min-h-11 w-full rounded-xl border border-border text-sm text-fg-muted disabled:opacity-40"
              disabled={stopping}
              onClick={() => {
                setStopping(true)
                void onStopAll().finally(() => setStopping(false))
              }}
            >
              {stopping ? 'Stopping…' : 'Stop all agents'}
            </button>
          )}
        </BottomSheet>
      )}
    </>
  )
}
