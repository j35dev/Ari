import type { RunningSession } from '@ari/contracts/rpc'
import { forEachOutline } from '@ari/engine/session-outline'
import type { SessionStore } from '@ari/engine/session-store'

/**
 * The sessions in which something goes on right now, for a window that could
 * not follow it live. An agent on another machine works on while Ari is closed,
 * so its saved state counts. Here only a turn this process runs does: whatever
 * else a chat on this PC has open was left by a turn that is gone. Reads the
 * store alone, so it reaches no machine.
 */
export async function runningSessions(
  store: Pick<SessionStore, 'listSessions' | 'loadOutline' | 'turnStartedAt'>,
  engine: {
    liveTurnId: (sessionId: string) => string | null
    worksBetweenTurns: (sessionId: string) => boolean
  },
): Promise<RunningSession[]> {
  const running: RunningSession[] = []
  const rows = (await store.listSessions()).filter(
    ({ id, machine }) => machine || engine.liveTurnId(id) !== null || engine.worksBetweenTurns(id),
  )
  await forEachOutline(store, rows, async (outline, { id }) => {
    const turnId = outline.activeTurnId
    const session: RunningSession = {
      sessionId: id,
      lastSeq: outline.lastSeq,
      turn: turnId === null ? null : { startedAt: await store.turnStartedAt(id, turnId) },
      approvals: outline.pendingApprovals.map(({ approvalId }) => approvalId),
      inputs: outline.pendingInputs.map(({ inputId }) => inputId),
      queued: outline.queuedMessages.map((message) => message.id ?? ''),
      subagents: (outline.backgroundTasks ?? [])
        .filter(({ kind, status }) => kind === 'subagent' && status === 'running')
        .map((task) => ({ taskId: task.id, startedAt: task.startedAt })),
      betweenTurns: engine.worksBetweenTurns(id),
    }
    if (
      session.turn ||
      session.betweenTurns ||
      [session.approvals, session.inputs, session.queued, session.subagents].some(
        (list) => list.length > 0,
      )
    )
      running.push(session)
  })
  return running
}
