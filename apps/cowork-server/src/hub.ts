import {
  COWORK_PAGE_MAX,
  COWORK_PROTOCOL,
  coworkRunFinished,
  type CoworkCloseReason,
  type CoworkEvent,
  type CoworkMember,
  type CoworkOp,
  type CoworkOpResults,
  type CoworkPresence,
  type CoworkServerFrame,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { CoworkError, type CoworkChange, type CoworkStore } from './store'

/** One open socket, already past `hello`. */
export interface CoworkConnection {
  readonly teamId: string
  readonly memberId: string
  send(frame: CoworkServerFrame): void
  close(reason: CoworkCloseReason): void
}

interface Live {
  connection: CoworkConnection
  threadId: string | null
  typing: boolean
  /** When this socket last said where it is, so the newest of a member's sockets wins. */
  seenAt: number
}

/** Ops one socket may send in a window before it is told to slow down. */
const BURST = 40
const WINDOW_MS = 10_000

/**
 * The live side of a team: who is connected, applying their operations and
 * telling everyone else what changed. The store is the only state that lasts.
 */
export class CoworkHub {
  readonly #store: CoworkStore
  readonly #now: () => number
  readonly #teams = new Map<string, Set<Live>>()
  readonly #budget = new WeakMap<CoworkConnection, { start: number; count: number }>()

  constructor(store: CoworkStore, now: () => number = Date.now) {
    this.#store = store
    this.#now = now
  }

  attach(connection: CoworkConnection): void {
    let live = this.#teams.get(connection.teamId)
    if (!live) {
      live = new Set()
      this.#teams.set(connection.teamId, live)
    }
    live.add({ connection, threadId: null, typing: false, seenAt: this.#now() })
    connection.send({
      type: 'snapshot',
      snapshot: this.snapshot(connection.teamId, connection.memberId),
    })
    this.#broadcastPresence(connection.teamId)
  }

  detach(connection: CoworkConnection): void {
    const live = this.#teams.get(connection.teamId)
    if (!live) return
    for (const entry of live) if (entry.connection === connection) live.delete(entry)
    if (live.size === 0) this.#teams.delete(connection.teamId)
    this.#broadcastPresence(connection.teamId)
  }

  /** Every member's merged presence: online if any socket is, at the newest socket's thread. */
  presence(teamId: string): CoworkPresence[] {
    const newest = new Map<string, Live>()
    for (const entry of this.#teams.get(teamId) ?? []) {
      const current = newest.get(entry.connection.memberId)
      if (!current || entry.seenAt >= current.seenAt) newest.set(entry.connection.memberId, entry)
    }
    return [...newest.values()].map((entry) => ({
      memberId: entry.connection.memberId,
      threadId: entry.threadId,
      typing: entry.typing,
    }))
  }

  snapshot(teamId: string, memberId: string): CoworkSnapshot {
    const team = this.#store.team(teamId)
    if (!team) throw new CoworkError('That team is gone.')
    return {
      protocol: COWORK_PROTOCOL,
      team,
      me: memberId,
      members: this.#store.members(teamId),
      projects: this.#store.projects(teamId),
      threads: this.#store.threads(teamId),
      tasks: this.#store.tasks(teamId),
      runs: this.#store.runs(teamId),
      recap: this.#store.recap(teamId),
      presence: this.presence(teamId),
    }
  }

  /** A member just joined over HTTP; tell whoever is online. */
  joined(teamId: string, member: CoworkMember): void {
    this.#broadcast(teamId, { kind: 'member', member })
  }

  /** A member changed outside the live connection, such as their picture. */
  memberChanged(teamId: string, member: CoworkMember): void {
    this.#broadcast(teamId, { kind: 'member', member })
  }

  #broadcast(teamId: string, event: CoworkEvent): void {
    for (const entry of this.#teams.get(teamId) ?? []) {
      entry.connection.send({ type: 'event', event })
    }
  }

  #broadcastChange(teamId: string, change: CoworkChange): void {
    this.#broadcast(teamId, { kind: 'thread', thread: change.thread })
    this.#broadcast(teamId, { kind: 'message', message: change.message })
    for (const run of change.runs) this.#broadcast(teamId, { kind: 'run', run })
    for (const task of change.tasks) this.#broadcast(teamId, { kind: 'task', task })
  }

  #broadcastPresence(teamId: string): void {
    this.#broadcast(teamId, { kind: 'presence', presence: this.presence(teamId) })
  }

  #withinBudget(connection: CoworkConnection): boolean {
    const now = this.#now()
    const budget = this.#budget.get(connection)
    if (!budget || now - budget.start > WINDOW_MS) {
      this.#budget.set(connection, { start: now, count: 1 })
      return true
    }
    budget.count++
    return budget.count <= BURST
  }

  /** Applies one operation from a connected member and replies to that socket. */
  handle(connection: CoworkConnection, requestId: string, op: CoworkOp): void {
    if (!this.#withinBudget(connection)) {
      connection.send({
        type: 'reply',
        id: requestId,
        ok: false,
        error: 'Too many changes at once. Try again in a moment.',
      })
      return
    }
    try {
      // A member removed while connected loses the socket on their next move.
      if (!this.#store.member(connection.teamId, connection.memberId)) {
        connection.close('removed')
        return
      }
      const result = this.#apply(connection, op)
      connection.send({ type: 'reply', id: requestId, ok: true, result })
    } catch (error) {
      const message =
        error instanceof CoworkError ? error.message : 'The team server could not do that.'
      if (!(error instanceof CoworkError)) console.error('[cowork] operation failed', op.op, error)
      connection.send({ type: 'reply', id: requestId, ok: false, error: message })
    }
  }

  #apply(connection: CoworkConnection, op: CoworkOp): CoworkOpResults[CoworkOp['op']] {
    const { teamId, memberId } = connection
    const store = this.#store
    switch (op.op) {
      case 'project.create': {
        const project = store.createProject(teamId, memberId, op)
        this.#broadcast(teamId, { kind: 'project', project })
        return project
      }
      case 'project.update': {
        const project = store.updateProject(teamId, op.projectId, op)
        this.#broadcast(teamId, { kind: 'project', project })
        return project
      }
      case 'thread.create': {
        const created = store.createThread(teamId, memberId, op)
        this.#broadcast(teamId, { kind: 'thread', thread: created.thread })
        if (created.message) this.#broadcast(teamId, { kind: 'message', message: created.message })
        return created
      }
      case 'thread.rename': {
        const thread = store.renameThread(teamId, op.threadId, op.title)
        this.#broadcast(teamId, { kind: 'thread', thread })
        return thread
      }
      case 'thread.archive': {
        const thread = store.archiveThread(teamId, op.threadId, op.archived)
        this.#broadcast(teamId, { kind: 'thread', thread })
        return thread
      }
      case 'message.send': {
        const author = op.agent
          ? ({ kind: 'agent', memberId, agent: op.agent } as const)
          : ({ kind: 'member', memberId } as const)
        if (op.agent && op.ask?.length)
          throw new CoworkError('Agents cannot start other people’s agents.')
        if (!op.agent && (op.runId || op.plan || op.receipt))
          throw new CoworkError('Only an agent can answer a run.')
        const change = store.sendMessage(teamId, op.threadId, author, op.text, op)
        // A person sending ends their typing on every device they have open.
        let stoppedTyping = false
        if (!op.agent) {
          for (const entry of this.#teams.get(teamId) ?? []) {
            if (entry.connection.memberId !== memberId || !entry.typing) continue
            entry.typing = false
            stoppedTyping = true
          }
        }
        this.#broadcastChange(teamId, change)
        if (stoppedTyping) this.#broadcastPresence(teamId)
        return { message: change.message, runs: change.runs }
      }
      case 'run.claim': {
        const { run, task } = store.claimRun(teamId, memberId, op.runId, op.agent)
        this.#broadcast(teamId, { kind: 'run', run })
        if (task) this.#broadcast(teamId, { kind: 'task', task })
        return run
      }
      case 'run.update': {
        const run = store.updateRun(teamId, memberId, op.runId, op)
        this.#broadcast(teamId, { kind: 'run', run })
        return run
      }
      case 'run.stop': {
        const run = store.stopRun(teamId, memberId, op.runId)
        this.#broadcast(teamId, { kind: 'run', run })
        return run
      }
      case 'plan.add': {
        const { message, tasks } = store.addPlan(teamId, memberId, op.messageId)
        this.#broadcast(teamId, { kind: 'message', message })
        for (const task of tasks) this.#broadcast(teamId, { kind: 'task', task })
        return tasks
      }
      case 'recap.set': {
        const recap = store.setRecap(teamId, memberId, op.text)
        this.#broadcast(teamId, { kind: 'recap', recap })
        return recap
      }
      case 'messages.page':
        return store.messages(
          teamId,
          op.threadId,
          op.before,
          Math.min(op.limit ?? 50, COWORK_PAGE_MAX),
        )
      case 'task.create': {
        const task = store.createTask(teamId, memberId, op)
        this.#broadcast(teamId, { kind: 'task', task })
        return task
      }
      case 'task.update': {
        const task = store.updateTask(teamId, op.taskId, op)
        this.#broadcast(teamId, { kind: 'task', task })
        return task
      }
      case 'task.remove':
        store.removeTask(teamId, op.taskId)
        this.#broadcast(teamId, { kind: 'task.removed', taskId: op.taskId })
        return { taskId: op.taskId }
      case 'task.start': {
        const change = store.startTask(teamId, memberId, op.taskId, op.ownerId)
        this.#broadcastChange(teamId, change)
        return { message: change.message, runs: change.runs, task: change.task }
      }
      case 'invite.create':
        return store.createInvite(teamId, memberId)
      case 'member.rename': {
        const member = store.renameMember(teamId, memberId, op.name)
        this.#broadcast(teamId, { kind: 'member', member })
        return member
      }
      case 'member.activity': {
        if (!store.member(teamId, op.memberId))
          throw new CoworkError('That person is no longer in the team.')
        return store.activity(teamId, op.memberId, op.offset)
      }
      case 'member.remove': {
        const held = store
          .tasks(teamId)
          .filter((task) => task.assigneeId === op.memberId && task.status !== 'done')
        const working = store
          .runs(teamId)
          .filter((run) => run.ownerId === op.memberId && !coworkRunFinished(run))
        store.removeMember(teamId, memberId, op.memberId)
        // Their agents leave with them; nobody else could finish those runs.
        for (const run of working) {
          this.#broadcast(teamId, { kind: 'run', run: store.stopRun(teamId, op.memberId, run.id) })
        }
        this.#broadcast(teamId, { kind: 'member.removed', memberId: op.memberId })
        // Their open tasks went back to the pool.
        for (const task of held) {
          this.#broadcast(teamId, { kind: 'task', task: store.task(teamId, task.id) })
        }
        for (const entry of [...(this.#teams.get(teamId) ?? [])]) {
          if (entry.connection.memberId === op.memberId) entry.connection.close('removed')
        }
        return { memberId: op.memberId }
      }
      case 'member.role': {
        const member = store.setRole(teamId, memberId, op.memberId, op.role)
        this.#broadcast(teamId, { kind: 'member', member })
        return member
      }
      case 'team.rename': {
        const actor = store.member(teamId, memberId)
        if (actor?.role !== 'owner') throw new CoworkError('Only a team owner can rename the team.')
        const team = store.renameTeam(teamId, op.name)
        this.#broadcast(teamId, { kind: 'team', team })
        return team
      }
      case 'presence': {
        if (op.threadId) store.thread(teamId, op.threadId)
        for (const entry of this.#teams.get(teamId) ?? []) {
          if (entry.connection !== connection) continue
          entry.threadId = op.threadId
          entry.typing = op.typing
          entry.seenAt = this.#now()
        }
        this.#broadcastPresence(teamId)
        return { ok: true }
      }
    }
  }

  /** Tells every socket the server is going away. */
  shutdown(): void {
    for (const live of this.#teams.values()) {
      for (const entry of live) entry.connection.close('shutdown')
    }
    this.#teams.clear()
  }
}
