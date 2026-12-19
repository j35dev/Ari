import { coworkTaskLabel, type CoworkEvent, type CoworkSnapshot } from '@ari/contracts/cowork'

export interface CoworkNotice {
  title: string
  body: string
  threadId: string | null
}

const BODY_CHARS = 180

function oneLine(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > BODY_CHARS ? `${flat.slice(0, BODY_CHARS - 1)}…` : flat
}

/**
 * What in a team is worth an OS notification: someone called on you, or your
 * agent is waiting for your word. Ordinary messages are not; the thread shows
 * those. Your own agent's progress is announced by its session like any other.
 */
export function coworkNotice(event: CoworkEvent, snapshot: CoworkSnapshot): CoworkNotice | null {
  const { me } = snapshot
  const name = (memberId: string) =>
    snapshot.members.find((member) => member.id === memberId)?.name ?? 'A teammate'

  if (event.kind === 'run') {
    const { run } = event
    if (run.status !== 'asked' || run.ownerId !== me || run.askedBy === me) return null
    return {
      title: `${name(run.askedBy)} asked your agent`,
      body: oneLine(run.prompt),
      threadId: run.threadId,
    }
  }
  if (event.kind === 'message') {
    const { message } = event
    if (message.author.kind === 'system' || message.author.memberId === me) return null
    // A plan being added re-sends its message; only a fresh one is news.
    if (!message.mentions?.includes(me) || message.plan?.addedBy) return null
    const author =
      message.author.kind === 'agent' ? message.author.agent.name : name(message.author.memberId)
    return {
      title: `${author} mentioned you`,
      body: oneLine(message.text || (message.files ?? []).map((file) => file.name).join(', ')),
      threadId: message.threadId,
    }
  }
  return null
}

/** A task that just became yours to do in person, given the snapshot before it changed. */
export function assignedNotice(
  event: CoworkEvent,
  before: CoworkSnapshot | null,
  snapshot: CoworkSnapshot,
): CoworkNotice | null {
  if (event.kind !== 'task' || !before) return null
  const { task } = event
  if (task.assigneeId !== snapshot.me || task.agent || task.status === 'done') return null
  if (before.tasks.find((entry) => entry.id === task.id)?.assigneeId === snapshot.me) return null
  const project = snapshot.projects.find((entry) => entry.id === task.projectId)
  return {
    title: project ? `${coworkTaskLabel(project, task)} is yours` : 'A task is yours',
    body: oneLine(task.title),
    threadId: task.threadId,
  }
}
