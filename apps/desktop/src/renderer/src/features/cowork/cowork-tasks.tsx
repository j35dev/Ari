import { Check, Circle, CircleDashed, CircleDot, Eye } from 'lucide-react'
import {
  coworkRunFinished,
  type CoworkRun,
  type CoworkSnapshot,
  type CoworkTask,
  type CoworkTaskStatus,
} from '@ari/contracts/cowork'
import { TextPicker, type TextPickerOption } from '../session/TextPicker'
import { AgentMark, MemberAvatar, memberById } from './cowork-parts'
import { coworkOp, ensureAgentSetup, openCoworkThread } from './cowork-store'

export const TASK_STATUSES: { value: CoworkTaskStatus; label: string }[] = [
  { value: 'todo', label: 'To do' },
  { value: 'in_progress', label: 'In progress' },
  { value: 'review', label: 'Review' },
  { value: 'done', label: 'Done' },
]

const GLYPH = {
  todo: { icon: Circle, tone: 'text-fg-subtle' },
  in_progress: { icon: CircleDot, tone: 'text-accent' },
  review: { icon: Eye, tone: 'text-warning' },
  done: { icon: Check, tone: 'text-success' },
} satisfies Record<CoworkTaskStatus, { icon: typeof Circle; tone: string }>

export function TaskGlyph({ status, size = 14 }: { status: CoworkTaskStatus; size?: number }) {
  const { icon: Icon, tone } = GLYPH[status]
  return <Icon size={size} strokeWidth={1.9} aria-hidden className={`shrink-0 ${tone}`} />
}

/** Who has a task: a person, or their agent. */
export function TaskAssignee({
  task,
  snapshot,
  size = 18,
}: {
  task: Pick<CoworkTask, 'assigneeId' | 'agent'>
  snapshot: CoworkSnapshot
  size?: number
}) {
  const member = task.assigneeId ? memberById(snapshot, task.assigneeId) : undefined
  if (!member)
    return (
      <span title="Nobody yet" className="inline-flex text-fg-subtle/70">
        <CircleDashed size={size} strokeWidth={1.4} aria-hidden />
        <span className="sr-only">Nobody yet</span>
      </span>
    )
  const name = task.agent ? `${member.name}’s agent` : member.name
  return (
    <span title={name} className="inline-flex">
      {task.agent ? (
        <AgentMark owner={member} size={size} />
      ) : (
        <MemberAvatar member={member} size={size} />
      )}
      <span className="sr-only">{name}</span>
    </span>
  )
}

function assigneeValue(task: Pick<CoworkTask, 'assigneeId' | 'agent'>): string {
  return task.assigneeId ? `${task.agent ? 'agent' : 'person'}:${task.assigneeId}` : 'nobody'
}

export function AssigneePicker({
  task,
  snapshot,
  onChange,
}: {
  task: Pick<CoworkTask, 'assigneeId' | 'agent'>
  snapshot: CoworkSnapshot
  onChange: (next: { assigneeId: string | null; agent: boolean }) => void
}) {
  const options: TextPickerOption[] = [
    { value: 'nobody', label: 'Nobody' },
    ...snapshot.members.flatMap((member) => [
      {
        value: `person:${member.id}`,
        label: member.id === snapshot.me ? `${member.name} (you)` : member.name,
        mark: <MemberAvatar member={member} size={16} />,
      },
      {
        value: `agent:${member.id}`,
        label: member.id === snapshot.me ? 'Your agent' : `${member.name}’s agent`,
        mark: <AgentMark owner={member} size={16} />,
      },
    ]),
  ]
  return (
    <TextPicker
      label="Assignee"
      value={assigneeValue(task)}
      options={options}
      onChange={(value) => {
        const [kind, id] = value.split(':')
        onChange(
          id ? { assigneeId: id, agent: kind === 'agent' } : { assigneeId: null, agent: false },
        )
      }}
    />
  )
}

/** The agent run at work on a task right now, if there is one. */
export function liveRun(snapshot: CoworkSnapshot, taskId: string): CoworkRun | undefined {
  return snapshot.runs.find((run) => run.taskId === taskId && !coworkRunFinished(run))
}

/** An agent has the task and nothing is running for it yet. */
export function canStart(snapshot: CoworkSnapshot, task: CoworkTask): boolean {
  return (
    task.agent &&
    task.assigneeId !== null &&
    task.status !== 'done' &&
    liveRun(snapshot, task.id) === undefined
  )
}

/** Asks the assignee's agent to do the task, and shows the thread it answers in. */
export async function startTask(
  teamId: string,
  snapshot: CoworkSnapshot,
  task: CoworkTask,
): Promise<void> {
  if (!task.assigneeId) return
  if (task.assigneeId === snapshot.me && !(await ensureAgentSetup(teamId, task.projectId))) return
  const { message } = await coworkOp(teamId, {
    op: 'task.start',
    taskId: task.id,
    ownerId: task.assigneeId,
  })
  openCoworkThread(teamId, message.threadId)
}
