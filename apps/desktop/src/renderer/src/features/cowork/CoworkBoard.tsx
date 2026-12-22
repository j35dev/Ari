import { useState, type DragEvent } from 'react'
import { Plus } from 'lucide-react'
import {
  coworkTaskLabel,
  type CoworkProject,
  type CoworkSnapshot,
  type CoworkTask,
  type CoworkTaskStatus,
} from '@ari/contracts/cowork'
import { cx, iconButton, tab, tabSelected } from '../../lib/recipes'
import { TextPicker } from '../session/TextPicker'
import { runWords } from './CoworkRuns'
import { NewTask, TaskDialog } from './TaskDialog'
import { coworkOp, errorText, setCoworkRoute } from './cowork-store'
import { TASK_STATUSES, TaskAssignee, TaskGlyph, liveRun } from './cowork-tasks'

const TASK_MIME = 'application/x-ari-team-task'
/** Finished tasks shown before the older ones are left out. */
const DONE_SHOWN = 20

function TaskCard({
  task,
  project,
  snapshot,
  onOpen,
}: {
  task: CoworkTask
  project: CoworkProject | undefined
  snapshot: CoworkSnapshot
  onOpen: () => void
}) {
  const run = liveRun(snapshot, task.id)
  return (
    <button
      type="button"
      draggable
      onDragStart={(event) => {
        event.dataTransfer.setData(TASK_MIME, task.id)
        event.dataTransfer.effectAllowed = 'move'
      }}
      onClick={onOpen}
      className="ari-theme-panel flex w-full shrink-0 flex-col gap-2 rounded-xl border border-border bg-surface-1 px-3 py-2.5 text-left transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      <span
        className={cx(
          'line-clamp-3 text-[13px] leading-snug',
          task.status === 'done' ? 'text-fg-muted' : 'text-fg',
        )}
      >
        {task.title}
      </span>
      <span className="flex w-full items-center gap-2 text-[12px] text-fg-subtle">
        {project ? (
          <span className="tabular-nums shrink-0 text-[11px]">
            {coworkTaskLabel(project, task)}
          </span>
        ) : null}
        {run ? (
          <span
            className={cx(
              'min-w-0 truncate',
              run.status === 'running' ? 'ari-working-pulse text-accent' : 'text-warning',
            )}
          >
            {run.status === 'running'
              ? (run.activity ?? 'Working')
              : `Agent ${runWords(run, snapshot)}`}
          </span>
        ) : null}
        <span className="ml-auto flex shrink-0">
          <TaskAssignee task={task} snapshot={snapshot} />
        </span>
      </span>
    </button>
  )
}

/** The team's work as four columns; a card moves by dragging or from its details. */
export function CoworkBoard({
  teamId,
  snapshot,
  projectId,
}: {
  teamId: string
  snapshot: CoworkSnapshot
  projectId: string | null
}) {
  const [mine, setMine] = useState(false)
  const [adding, setAdding] = useState<CoworkTaskStatus | null>(null)
  const [over, setOver] = useState<CoworkTaskStatus | null>(null)
  const [openId, setOpenId] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const project = snapshot.projects.find((entry) => entry.id === projectId)
  const target = project ?? snapshot.projects[0]
  const tasks = snapshot.tasks
    .filter((task) => (project ? task.projectId === project.id : true))
    .filter((task) => !mine || task.assigneeId === snapshot.me)
    .sort((a, b) => b.updatedAt - a.updatedAt)
  const open = snapshot.tasks.find((task) => task.id === openId)

  const drop = (status: CoworkTaskStatus) => (event: DragEvent<HTMLElement>) => {
    setOver(null)
    const task = snapshot.tasks.find((entry) => entry.id === event.dataTransfer.getData(TASK_MIME))
    if (!task || task.status === status) return
    event.preventDefault()
    setError(null)
    coworkOp(teamId, { op: 'task.update', taskId: task.id, status }).catch((reason: unknown) =>
      setError(errorText(reason)),
    )
  }

  return (
    <section aria-label="Board" className="ari-stage flex min-w-0 flex-1 flex-col">
      <header className="flex h-[50px] shrink-0 items-center gap-2 border-b border-border px-5">
        <h1 className="text-[14.5px] font-semibold text-fg">Board</h1>
        <TextPicker
          label="Project"
          value={project?.id ?? ''}
          options={[
            { value: '', label: 'All projects' },
            ...snapshot.projects.map((entry) => ({ value: entry.id, label: entry.name })),
          ]}
          onChange={(value) => setCoworkRoute({ kind: 'board', projectId: value || null })}
        />
        <span className="flex-1" />
        {error ? <span className="truncate text-[12.5px] text-danger">{error}</span> : null}
        <div role="group" aria-label="Whose tasks" className="flex items-center gap-0.5">
          <button
            type="button"
            aria-pressed={!mine}
            onClick={() => setMine(false)}
            className={cx(tab, !mine && tabSelected)}
          >
            Everyone
          </button>
          <button
            type="button"
            aria-pressed={mine}
            onClick={() => setMine(true)}
            className={cx(tab, mine && tabSelected)}
          >
            Mine
          </button>
        </div>
      </header>
      {snapshot.projects.length === 0 ? (
        <p className="m-auto max-w-sm text-center text-[13px] text-fg-subtle">
          Tasks belong to a project. Add a project first.
        </p>
      ) : (
        <div className="ari-scroll min-h-0 flex-1 overflow-x-auto">
          <div className="grid h-full min-w-[860px] grid-cols-4 gap-1 p-3">
            {TASK_STATUSES.map(({ value: status, label }) => {
              const all = tasks.filter((task) => task.status === status)
              const shown = status === 'done' ? all.slice(0, DONE_SHOWN) : all
              return (
                <section
                  key={status}
                  aria-label={label}
                  onDragOver={(event) => {
                    if (!event.dataTransfer.types.includes(TASK_MIME)) return
                    event.preventDefault()
                    setOver(status)
                  }}
                  onDragLeave={(event) => {
                    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
                      setOver((current) => (current === status ? null : current))
                  }}
                  onDrop={drop(status)}
                  className={cx(
                    'flex min-h-0 min-w-0 flex-col rounded-xl transition-colors',
                    over === status && 'bg-fg/[0.045]',
                  )}
                >
                  <div className="flex h-9 shrink-0 items-center gap-2 px-2 text-[13px]">
                    <TaskGlyph status={status} />
                    <h2 className="font-medium text-fg">{label}</h2>
                    <span className="tabular-nums text-fg-subtle">{all.length}</span>
                    <span className="flex-1" />
                    <button
                      type="button"
                      aria-label={`New task in ${label}`}
                      title="New task"
                      onClick={() => setAdding(status)}
                      className={cx(iconButton, 'size-6')}
                    >
                      <Plus size={14} aria-hidden />
                    </button>
                  </div>
                  <div className="ari-scroll flex min-h-0 flex-1 flex-col gap-1.5 overflow-y-auto px-1 pb-2 pt-0.5">
                    {adding === status && target ? (
                      <NewTask
                        teamId={teamId}
                        projectId={target.id}
                        status={status}
                        onClose={() => setAdding(null)}
                      />
                    ) : null}
                    {shown.map((task) => (
                      <TaskCard
                        key={task.id}
                        task={task}
                        project={snapshot.projects.find((entry) => entry.id === task.projectId)}
                        snapshot={snapshot}
                        onOpen={() => setOpenId(task.id)}
                      />
                    ))}
                    {all.length > shown.length ? (
                      <p className="px-2 py-1 text-[12px] text-fg-subtle">
                        {all.length - shown.length} older
                      </p>
                    ) : null}
                  </div>
                </section>
              )
            })}
          </div>
        </div>
      )}
      {open ? (
        <TaskDialog
          key={open.id}
          teamId={teamId}
          task={open}
          snapshot={snapshot}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </section>
  )
}
