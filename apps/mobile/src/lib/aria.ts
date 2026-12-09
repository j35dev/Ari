import { isHelmSession } from '@ari/contracts/helm'
import type { RemoteAttention, RemoteSessionSummary } from '@ari/contracts/remote'
import { isRunning } from './shelves'

type AttentionItem = RemoteAttention['items'][number]
type Summary = RemoteSessionSummary

/**
 * Only Aria starts a top-level session on another session's behalf, and the
 * mark survives her chat being replaced, so work she began keeps her name.
 */
export function startedByAria(session: Pick<Summary, 'parentSessionId' | 'createdBy'>): boolean {
  return !session.parentSessionId && session.createdBy?.kind === 'session'
}

/** Aria's one chat on a computer: the newest live session in her home. */
export function ariaThread(sessions: readonly Summary[]): Summary | null {
  return (
    sessions
      .filter((session) => isHelmSession(session) && session.archived !== true)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0] ?? null
  )
}

export type DeskState = 'needs-you' | 'working' | 'failed' | 'idle'
export interface DeskItem {
  session: Summary
  state: DeskState
  /** What the row says under its title. */
  detail: string
}
export interface AriaDesk {
  needsYou: DeskItem[]
  working: DeskItem[]
  recent: DeskItem[]
}

/** How many quiet sessions the desk keeps in view. */
const RECENT_LIMIT = 6

function pendingOf(item: AttentionItem | undefined): string | null {
  if (item === undefined) return null
  const [approval] = item.pendingApprovals
  if (approval !== undefined) return 'Waiting for your approval'
  return item.pendingInputs.length > 0 ? 'Waiting for your answer' : null
}

/** Every session below `id`, at any depth. */
function below(sessions: readonly Summary[], id: string): Summary[] {
  return sessions
    .filter((session) => session.parentSessionId === id)
    .flatMap((child) => [child, ...below(sessions, child.id)])
}

/**
 * Aria's desk: the sessions she started and everything delegated beneath
 * them, the ones waiting on the user first, so the phone answers "what needs
 * me" without opening each one.
 */
export function ariaDesk(
  sessions: readonly Summary[],
  attention: readonly AttentionItem[] | null,
): AriaDesk {
  const live = sessions.filter((session) => session.archived !== true && !isHelmSession(session))
  const waiting = new Map((attention ?? []).map((item) => [item.sessionId, item]))
  const led = new Map<string, Summary>()
  for (const session of live) {
    if (!startedByAria(session)) continue
    led.set(session.id, session)
    for (const child of below(live, session.id)) led.set(child.id, child)
  }
  const desk: AriaDesk = { needsYou: [], working: [], recent: [] }
  for (const session of [...led.values()].sort((a, b) => b.updatedAt - a.updatedAt)) {
    const pending =
      pendingOf(waiting.get(session.id)) ??
      (attention === null && session.status === 'waiting-approval'
        ? 'Waiting for your approval'
        : null)
    if (pending !== null) desk.needsYou.push({ session, state: 'needs-you', detail: pending })
    else if (isRunning(session)) desk.working.push({ session, state: 'working', detail: 'Working' })
    else if (desk.recent.length < RECENT_LIMIT)
      desk.recent.push(
        session.status === 'error'
          ? { session, state: 'failed', detail: 'Stopped with an error' }
          : { session, state: 'idle', detail: 'Idle' },
      )
  }
  return desk
}

export interface AriaStatus {
  /** The pose her mark takes. */
  state: 'idle' | 'thinking' | 'working' | 'attention'
  /** Things waiting on the user: her own questions, and those of sessions she leads. */
  attention: number
  /** Sessions she leads that are running now. */
  working: number
}

/** What Aria's row on the home screen says at a glance. */
export function ariaStatus(
  thread: Summary | null,
  sessions: readonly Summary[],
  attention: readonly AttentionItem[] | null,
): AriaStatus {
  const desk = ariaDesk(sessions, attention)
  const own =
    thread !== null && (attention ?? []).some((item) => item.sessionId === thread.id) ? 1 : 0
  const waiting = desk.needsYou.length + own
  const working = desk.working.length
  const thinking = thread !== null && isRunning(thread)
  return {
    attention: waiting,
    working,
    state: waiting > 0 ? 'attention' : thinking ? 'thinking' : working > 0 ? 'working' : 'idle',
  }
}

/** Where Aria stands in one short line, for under her name. */
export function ariaLine(status: AriaStatus): string {
  if (status.attention > 0)
    return status.attention === 1 ? '1 thing needs you' : `${status.attention} things need you`
  if (status.state === 'thinking') return 'Thinking'
  if (status.working > 0)
    return status.working === 1 ? '1 session running' : `${status.working} sessions running`
  return 'Ask about anything across your projects'
}
