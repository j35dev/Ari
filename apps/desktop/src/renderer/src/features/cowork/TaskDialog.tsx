import { useEffect, useRef, useState } from 'react'
import { Dialog } from '@ari/ui/dialog'
import {
  COWORK_NOTES_MAX,
  COWORK_TITLE_MAX,
  coworkTaskLabel,
  type CoworkSnapshot,
  type CoworkTask,
  type CoworkTaskStatus,
} from '@ari/contracts/cowork'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { TextPicker } from '../session/TextPicker'
import { runWords } from './CoworkRuns'
import { coworkOp, errorText, openCoworkThread } from './cowork-store'
import {
  AssigneePicker,
  TASK_STATUSES,
  TaskGlyph,
  canStart,
  liveRun,
  startTask,
} from './cowork-tasks'
import { FIELD, LABEL, memberById } from './cowork-parts'

/** One line that becomes a task; stays open so several can be added in a row. */
export function NewTask({
  teamId,
  projectId,
  status,
  threadId,
  onClose,
}: {
  teamId: string
  projectId: string
  status: CoworkTaskStatus
  threadId?: string
  onClose: () => void
}) {
  const [title, setTitle] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const ref = useRef<HTMLInputElement>(null)
  async function add(): Promise<void> {
    if (!title.trim() || busy) return
    setBusy(true)
    setError(null)
    try {
      await coworkOp(teamId, {
        op: 'task.create',
        projectId,
        title: title.trim(),
        status,
        ...(threadId ? { threadId } : {}),
      })
      setTitle('')
      ref.current?.focus()
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        void add()
      }}
    >
      <input
        ref={ref}
        autoFocus
        value={title}
        maxLength={COWORK_TITLE_MAX}
        onChange={(event) => setTitle(event.target.value)}
        onBlur={() => {
          if (!title.trim()) onClose()
        }}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onClose()
        }}
        aria-label="New task"
        placeholder="What needs doing?"
        className={FIELD}
      />
      {error ? <p className="mt-1 text-[12px] text-danger">{error}</p> : null}
    </form>
  )
}

/** Everything about one task. Changes save as they are made. */
export function TaskDialog({
  teamId,
  task,
  snapshot,
  onClose,
}: {
  teamId: string
  task: CoworkTask
  snapshot: CoworkSnapshot
  onClose: () => void
}) {
  const [title, setTitle] = useState(task.title)
  const [notes, setNotes] = useState(task.notes)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [removing, setRemoving] = useState(false)
  const project = snapshot.projects.find((entry) => entry.id === task.projectId)
  const thread = snapshot.threads.find((entry) => entry.id === task.threadId)
  const run = liveRun(snapshot, task.id)
  const assignee = task.assigneeId ? memberById(snapshot, task.assigneeId) : undefined

  // A teammate's edit shows up, unless that field is being edited here.
  const editing = useRef<'title' | 'notes' | null>(null)
  useEffect(() => {
    if (editing.current !== 'title') setTitle(task.title)
    if (editing.current !== 'notes') setNotes(task.notes)
  }, [task.title, task.notes])

  const attempt = (work: () => Promise<unknown>): Promise<unknown> => {
    setError(null)
    return work().catch((reason: unknown) => setError(errorText(reason)))
  }
  const update = (
    patch: Partial<Pick<CoworkTask, 'title' | 'notes' | 'status' | 'assigneeId' | 'agent'>>,
  ) => coworkOp(teamId, { op: 'task.update', taskId: task.id, ...patch })
  const saveText = async (): Promise<void> => {
    editing.current = null
    if (!title.trim()) setTitle(task.title)
    const patch = {
      ...(title.trim() && title.trim() !== task.title ? { title: title.trim() } : {}),
      ...(notes !== task.notes ? { notes } : {}),
    }
    if (Object.keys(patch).length > 0) await update(patch)
  }
  const close = () => {
    void attempt(saveText)
    onClose()
  }

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <Dialog.Content>
        <Dialog.Title>
          <span className="tabular-nums text-[12px] font-normal text-fg-subtle">
            {project ? coworkTaskLabel(project, task) : 'Task'}
          </span>
        </Dialog.Title>
        <input
          aria-label="Title"
          value={title}
          maxLength={COWORK_TITLE_MAX}
          onFocus={() => {
            editing.current = 'title'
          }}
          onChange={(event) => setTitle(event.target.value)}
          onBlur={() => void attempt(saveText)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') event.currentTarget.blur()
          }}
          className="mt-1 w-full rounded-md bg-transparent text-[17px] font-semibold text-fg outline-none"
        />
        <textarea
          aria-label="Notes"
          value={notes}
          rows={4}
          maxLength={COWORK_NOTES_MAX}
          placeholder="What done looks like, links, anything an agent should know"
          onFocus={() => {
            editing.current = 'notes'
          }}
          onChange={(event) => setNotes(event.target.value)}
          onBlur={() => void attempt(saveText)}
          className={cx(FIELD, 'mt-3 h-auto resize-y py-2 leading-relaxed')}
        />
        <div className="mt-3 grid grid-cols-[80px_1fr] items-center gap-y-1 text-[13px]">
          <span className={LABEL}>Status</span>
          <TextPicker
            label="Status"
            value={task.status}
            mark={<TaskGlyph status={task.status} />}
            options={TASK_STATUSES.map((entry) => ({
              ...entry,
              mark: <TaskGlyph status={entry.value} size={15} />,
            }))}
            onChange={(value) => void attempt(() => update({ status: value as CoworkTaskStatus }))}
          />
          <span className={LABEL}>Assignee</span>
          <AssigneePicker
            task={task}
            snapshot={snapshot}
            onChange={(next) => void attempt(() => update(next))}
          />
          <span className={LABEL}>Thread</span>
          {thread ? (
            <button
              type="button"
              onClick={() => {
                close()
                openCoworkThread(teamId, thread.id)
              }}
              className={cx(quietButton, 'max-w-full justify-self-start px-2')}
            >
              <span className="truncate">{thread.title}</span>
            </button>
          ) : (
            <span className="px-2 text-[12.5px] text-fg-subtle">
              {task.agent ? 'Opens when the agent starts' : 'None'}
            </span>
          )}
        </div>
        {run ? (
          <p className="mt-3 text-[12.5px] text-fg-subtle">
            {assignee ? `${assignee.name}’s agent` : 'The agent'}{' '}
            {run.status === 'running' ? 'is at work' : runWords(run, snapshot)}.
          </p>
        ) : null}
        {error ? <p className="mt-3 text-[12.5px] text-danger">{error}</p> : null}
        <div className="mt-5 flex items-center gap-2">
          {removing ? (
            <>
              <span className="text-[12.5px] text-fg-muted">Delete this task?</span>
              <button
                type="button"
                onClick={() =>
                  void attempt(async () => {
                    await coworkOp(teamId, { op: 'task.remove', taskId: task.id })
                    onClose()
                  })
                }
                className={cx(outlineButton, 'border-danger/40 text-danger hover:bg-danger-subtle')}
              >
                Delete
              </button>
              <button type="button" onClick={() => setRemoving(false)} className={quietButton}>
                Keep
              </button>
            </>
          ) : (
            <button
              type="button"
              onClick={() => setRemoving(true)}
              className={cx(quietButton, '-ml-2.5')}
            >
              Delete
            </button>
          )}
          <span className="flex-1" />
          {canStart(snapshot, task) && !removing ? (
            <button
              type="button"
              disabled={busy}
              onClick={() => {
                setBusy(true)
                void attempt(async () => {
                  await saveText()
                  await startTask(teamId, snapshot, task)
                }).finally(() => setBusy(false))
              }}
              className={primaryButton}
            >
              {task.assigneeId === snapshot.me
                ? 'Start your agent'
                : `Ask ${assignee?.name ?? 'their'}’s agent`}
            </button>
          ) : (
            <button type="button" onClick={close} className={outlineButton}>
              Close
            </button>
          )}
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
