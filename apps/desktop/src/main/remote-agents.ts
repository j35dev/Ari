import { createReadStream } from 'node:fs'
import { appendFile, mkdir, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { ControlFailure } from '@ari/contracts/agent-control'
import type { JournalEvent } from '@ari/contracts/events'
import {
  AGENT_CODE_CHUNK_BYTES,
  MAX_AGENT_CODE_BYTES,
  REMOTE_AGENT_EVENTS,
  REMOTE_AGENT_OPERATIONS,
  REMOTE_PARENT_ID,
  remoteAgentCommandResultSchemas,
  remoteAgentQuerySchema,
  type RemoteAgentCommand,
  type RemoteAgentQuery,
  type RemoteAgentQueryResult,
  type RemoteCommand,
  type RemoteOperation,
} from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import {
  knownCommits,
  readCodeBundle,
  writeCodeBundle,
  type ManagedWorkspaces,
} from '@ari/engine/git'
import type { SessionStore } from '@ari/engine/session-store'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import { createLogger } from '@ari/shared/logger'
import type { Engine } from './engine'

const log = createLogger('desktop:remote-agents')
const MAX_UPLOADS = 8
const UPLOAD_IDLE_MS = 30 * 60_000
/** Well below the 10 seconds after which the computer that asked gives up on an answer. */
const ANSWER_MS = 5_000
/** Entries that follow one another closely, such as text being written, travel together. */
const GATHER_MS = 150
const MAX_EVENTS = 500
const MAX_EVENT_TEXT = 200_000
const MAX_ANSWER_TEXT = 1024 * 1024

export interface RemoteAgentsDeps {
  /** For code on its way; emptied when Ari starts. */
  dir: string
  store: SessionStore
  engine: Pick<
    Engine,
    'createSession' | 'dispatch' | 'hasLiveTurn' | 'quiesce' | 'replaySessionFrom'
  >
  workspaces: ManagedWorkspaces
  /** The folder of a project that is there, or null. */
  projectPath: (projectId: string) => Promise<string | null>
  /** Ends a session and deletes it with everything below it. */
  destroy: (sessionId: string) => Promise<unknown>
  /** Puts a message of the session it works for into an agent's inbox. */
  note: (sessionId: string, messageId: string, text: string) => Promise<void>
}

type Outcome = { ok: true; result: unknown } | { ok: false; code: string; message: string }
type Start = Extract<RemoteAgentCommand, { op: 'agent.start' }>
type Upload = { deviceId: string; projectId: string; received: number; at: number }
type Started = { deviceId: string; projectId: string; failure: ControlFailure | null }
type Result = Exclude<RemoteAgentQueryResult<'agent.result'>, null>

/** What the host knows about the device that asks, checked anew for every request. */
export interface RemoteAgentAccess {
  granted: (projectId: string) => boolean
  select: (
    kind: Start['driverKind'],
    modelId: string | null,
    effort: string | null,
  ) => Promise<{ ok: true; modelId: string | null } | Extract<Outcome, { ok: false }>>
}

export function isRemoteAgentOperation(op: RemoteOperation): boolean {
  return (REMOTE_AGENT_OPERATIONS as readonly string[]).includes(op)
}
export function isRemoteAgentCommand(command: RemoteCommand): command is RemoteAgentCommand {
  return isRemoteAgentOperation(command.op)
}

const refuse = (code: string, message: string): Extract<Outcome, { ok: false }> => ({
  ok: false,
  code,
  message,
})
const missing = refuse('not_found', 'That agent is not on this machine.')
const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Agents that sessions of other computers run on this machine. Each is an
 * ordinary session here, in a worktree of its own, and answers only to the
 * device that started it.
 */
export class RemoteAgents {
  readonly #deps: RemoteAgentsDeps
  readonly #ready: Promise<void>
  readonly #uploads = new Map<string, Upload>()
  readonly #starts = new Map<string, Started>()
  readonly #results = new Map<string, { outcome: Promise<Result>; taken: boolean }>()
  /** One thing at a time for each agent, so that a repeated request finds what the first did. */
  readonly #chains = new Map<string, Promise<unknown>>()

  constructor(deps: RemoteAgentsDeps) {
    this.#deps = deps
    this.#ready = rm(deps.dir, { recursive: true, force: true }).then(async () => {
      await mkdir(deps.dir, { recursive: true, mode: 0o700 })
    })
    this.#ready.catch((error: unknown) =>
      log.warn('agent transfer folder unavailable', { error: String(error) }),
    )
  }

  async execute(
    caller: RemoteCaller,
    command: RemoteAgentCommand,
    access: RemoteAgentAccess,
  ): Promise<Outcome> {
    await this.#ready
    const outcome = await this.#execute(caller, command, access)
    return outcome.ok
      ? {
          ok: true,
          result: remoteAgentCommandResultSchemas[command.op].parse(outcome.result),
        }
      : outcome
  }

  async #execute(
    caller: RemoteCaller,
    command: RemoteAgentCommand,
    access: RemoteAgentAccess,
  ): Promise<Outcome> {
    const { sessionId } = command
    if (command.op === 'agent.code')
      return access.granted(command.projectId)
        ? this.#serial(sessionId, () => this.#receive(caller.deviceId, command))
        : refuse('not_found', 'That project is not open to this device.')
    if (command.op === 'agent.start') {
      if (!access.granted(command.projectId))
        return refuse('not_found', 'That project is not open to this device.')
      const selected = await access.select(command.driverKind, command.modelId, command.effort)
      if (!selected.ok) return selected
      return this.#start(caller.deviceId, { ...command, modelId: selected.modelId }, access)
    }
    if (command.op === 'agent.remove') return this.#remove(caller.deviceId, command, access)
    const session = await this.#mine(caller.deviceId, sessionId, access)
    if (!session) return missing
    if (command.kind === 'note') {
      await this.#deps.note(sessionId, command.messageId, command.text)
      return { ok: true, result: { accepted: true } }
    }
    const sent = await this.#deps.engine.dispatch(
      {
        type: 'message.enqueue',
        sessionId,
        text: command.text,
        attachments: [],
        ...(command.from === 'parent' ? { hold: true } : { live: true }),
      },
      command.from === 'parent' ? { kind: 'session', sessionId: REMOTE_PARENT_ID } : undefined,
      undefined,
      command.messageId,
    )
    return sent.accepted
      ? { ok: true, result: { accepted: true } }
      : refuse('conflict', sent.reason ?? 'The agent cannot take a message now.')
  }

  async query(
    caller: RemoteCaller,
    op: RemoteOperation,
    params: Record<string, unknown>,
    access: RemoteAgentAccess,
  ): Promise<unknown> {
    await this.#ready
    const query = remoteAgentQuerySchema.parse({ op, ...params })
    if (query.op === 'agent.commits') {
      const cwd = access.granted(query.projectId)
        ? await this.#deps.projectPath(query.projectId)
        : null
      return cwd === null ? null : { known: await knownCommits(cwd, query.commits) }
    }
    if (query.op === 'agent.get') return this.#get(caller.deviceId, query.sessionId, access)
    const session = await this.#mine(caller.deviceId, query.sessionId, access)
    if (!session) return null
    if (query.op === 'agent.events') return this.#events(query)
    if (query.op === 'agent.result') return this.#result(session)
    return this.#readResult(query)
  }

  async #mine(
    deviceId: string,
    sessionId: string,
    access: RemoteAgentAccess,
  ): Promise<Session | null> {
    const session = (await this.#deps.store.loadExisting(sessionId))?.session
    return session?.delegatedBy?.deviceId === deviceId && access.granted(session.projectId)
      ? session
      : null
  }

  #serial<T>(sessionId: string, run: () => Promise<T>): Promise<T> {
    const next = (this.#chains.get(sessionId) ?? Promise.resolve()).catch(() => undefined).then(run)
    this.#chains.set(sessionId, next)
    void next
      .catch(() => undefined)
      .then(() => {
        if (this.#chains.get(sessionId) === next) this.#chains.delete(sessionId)
      })
    return next
  }

  #uploadFile(sessionId: string): string {
    return join(this.#deps.dir, `${sessionId}.in`)
  }

  async #dropUpload(sessionId: string): Promise<void> {
    this.#uploads.delete(sessionId)
    await rm(this.#uploadFile(sessionId), { force: true })
  }

  async #receive(
    deviceId: string,
    command: Extract<RemoteAgentCommand, { op: 'agent.code' }>,
  ): Promise<Outcome> {
    const { sessionId, projectId, offset } = command
    for (const [id, upload] of this.#uploads)
      if (id !== sessionId && Date.now() - upload.at > UPLOAD_IDLE_MS) await this.#dropUpload(id)
    const known = this.#uploads.get(sessionId)
    if (known && known.deviceId !== deviceId) return missing
    if (!known && this.#uploads.size >= MAX_UPLOADS)
      return refuse('rate_limited', 'This machine is receiving code for other agents. Try again.')
    const data = Buffer.from(command.dataBase64, 'base64')
    const file = this.#uploadFile(sessionId)
    if (offset === 0) await writeFile(file, data, { mode: 0o600 })
    else {
      if (!known || offset > known.received)
        return refuse('conflict', 'The code arrived out of order. Send it again from the start.')
      // A piece whose answer was lost comes twice.
      if (offset < known.received)
        return { ok: true, result: { received: known.received } }
      if (offset + data.length > MAX_AGENT_CODE_BYTES) {
        await this.#dropUpload(sessionId)
        return refuse('unsupported_capability', 'The code is larger than this machine takes.')
      }
      await appendFile(file, data)
    }
    const received = offset + data.length
    this.#uploads.set(sessionId, { deviceId, projectId, received, at: Date.now() })
    return { ok: true, result: { received } }
  }

  /** Answers before the work is done: a large project takes longer to check out than a request may. */
  async #start(
    deviceId: string,
    command: Start,
    access: RemoteAgentAccess,
  ): Promise<Outcome> {
    const { sessionId, projectId } = command
    const answer: Outcome = { ok: true, result: { sessionId } }
    const existing = (await this.#deps.store.loadExisting(sessionId))?.session
    if (existing) return existing.delegatedBy?.deviceId === deviceId ? answer : missing
    const running = this.#starts.get(sessionId)
    if (running && running.deviceId !== deviceId) return missing
    if (running && running.failure === null) return answer
    const start: Started = { deviceId, projectId, failure: null }
    this.#starts.set(sessionId, start)
    void this.#serial(sessionId, () => this.#prepare(deviceId, command, access)).then(
      () => this.#starts.delete(sessionId),
      (error: unknown) => {
        log.warn('agent could not be set up', { sessionId, error: String(error) })
        start.failure =
          error instanceof ControlFailure && /^code_|^workspace_not_git$/.test(error.code)
            ? error
            : // Other reasons can name folders of this machine.
              new ControlFailure(
                'worktree_create_failed',
                'The project could not be checked out for the agent on this machine.',
              )
      },
    )
    return answer
  }

  async #prepare(deviceId: string, command: Start, access: RemoteAgentAccess): Promise<void> {
    const { store, workspaces, engine } = this.#deps
    const { sessionId, projectId, baseCommit } = command
    if (await store.exists(sessionId)) return
    try {
      const cwd = await this.#deps.projectPath(projectId)
      if (cwd === null)
        throw new ControlFailure('code_refused', 'The project folder is unavailable there.')
      // What an attempt left behind when Ari ended in the middle of it.
      await workspaces.release(sessionId)
      if (command.codeBytes === undefined) {
        if ((await knownCommits(cwd, [baseCommit])).length === 0)
          throw new ControlFailure('code_transfer_failed', 'The code did not arrive completely.')
      } else {
        const upload = this.#uploads.get(sessionId)
        if (
          upload?.deviceId !== deviceId ||
          upload.projectId !== projectId ||
          upload.received !== command.codeBytes
        )
          throw new ControlFailure('code_transfer_failed', 'The code did not arrive completely.')
        await readCodeBundle(cwd, {
          file: this.#uploadFile(sessionId),
          commit: baseCommit,
          ref: `refs/ari/orchestration/${sessionId}/base`,
          limit: MAX_AGENT_CODE_BYTES,
        })
      }
      const workspace = await workspaces.isolate(
        { projectId },
        cwd,
        sessionId,
        command.title,
        baseCommit,
      )
      if (!access.granted(projectId))
        throw new ControlFailure('code_refused', 'This device may no longer use that project.')
      const now = Date.now()
      await engine.createSession({
        id: sessionId,
        projectId,
        title: command.title,
        driverKind: command.driverKind,
        modelId: command.modelId,
        effort: command.effort,
        permissionMode: command.permissionMode,
        workspace,
        delegatedBy: { deviceId },
        status: 'idle',
        createdAt: now,
        updatedAt: now,
      })
    } catch (error) {
      await workspaces
        .release(sessionId)
        .catch((failed: unknown) =>
          log.warn('agent worktree cleanup deferred', { sessionId, error: String(failed) }),
        )
      throw error
    } finally {
      await this.#dropUpload(sessionId)
    }
  }

  async #get(
    deviceId: string,
    sessionId: string,
    access: RemoteAgentAccess,
  ): Promise<RemoteAgentQueryResult<'agent.get'>> {
    const session = await this.#mine(deviceId, sessionId, access)
    if (session?.workspace?.kind === 'managed-worktree')
      return {
        state: 'ready',
        branch: session.workspace.branch,
        baseCommit: session.workspace.baseCommit,
      }
    const start = this.#starts.get(sessionId)
    if (start?.deviceId !== deviceId || !access.granted(start.projectId)) return null
    return start.failure
      ? { state: 'failed', code: start.failure.code, message: start.failure.message.slice(0, 1000) }
      : { state: 'working' }
  }

  #busyFor(deviceId: string, sessionId: string): boolean {
    const owner = (this.#starts.get(sessionId) ?? this.#uploads.get(sessionId))?.deviceId
    return owner !== undefined && owner !== deviceId
  }

  /** One that is gone already is removed; so is what a start that never finished left. */
  #remove(
    deviceId: string,
    { sessionId, integrated }: Extract<RemoteAgentCommand, { op: 'agent.remove' }>,
    access: RemoteAgentAccess,
  ): Promise<Outcome> {
    return this.#serial(sessionId, async () => {
      const session = (await this.#deps.store.loadExisting(sessionId))?.session
      if (session ? !(await this.#mine(deviceId, sessionId, access)) : this.#busyFor(deviceId, sessionId))
        return missing
      if (session && integrated !== undefined) await this.#markIntegrated(session, integrated)
      if (session) await this.#deps.destroy(sessionId)
      else await this.#deps.workspaces.release(sessionId)
      this.#starts.delete(sessionId)
      if (this.#uploads.get(sessionId)?.deviceId === deviceId) await this.#dropUpload(sessionId)
      this.#results.delete(sessionId)
      await rm(this.#resultFile(sessionId), { force: true })
      return { ok: true, result: { removed: true } }
    })
  }

  async #markIntegrated(session: Session, commit: string): Promise<void> {
    if (session.workspace?.kind !== 'managed-worktree') return
    const { path } = session.workspace
    try {
      if ((await knownCommits(path, [commit])).length > 0)
        await this.#deps.workspaces.keep(path, session.id, 'integrated', commit)
    } catch (error) {
      // Its branch is kept then, as for work that nobody took over.
      log.info('agent is deleted without its result marked', { error: String(error) })
    }
  }

  async #events(
    query: Extract<RemoteAgentQuery, { op: 'agent.events' }>,
  ): Promise<RemoteAgentQueryResult<'agent.events'>> {
    let wake: () => void = () => undefined
    const news = new Promise<void>((resolve) => {
      wake = resolve
    })
    const unsubscribe = this.#deps.store.subscribe((event) => {
      if (event.sessionId === query.sessionId && shared(event)) wake()
    })
    try {
      const first = await this.#read(query.sessionId, query.after)
      if (first.events.length > 0 || query.waitMs === 0) return first
      let timer: ReturnType<typeof setTimeout> | undefined
      const late = new Promise<void>((resolve) => {
        timer = setTimeout(resolve, query.waitMs)
      })
      await Promise.race([news.then(() => pause(GATHER_MS)), late])
      clearTimeout(timer)
      return await this.#read(query.sessionId, first.last)
    } finally {
      unsubscribe()
    }
  }

  async #read(sessionId: string, after: number): Promise<{ events: unknown[]; last: number; more: boolean }> {
    const events: unknown[] = []
    let last = after
    let size = 0
    for (const event of await this.#deps.engine.replaySessionFrom(sessionId, after + 1)) {
      if (events.length >= MAX_EVENTS || size >= MAX_ANSWER_TEXT) return { events, last, more: true }
      last = event.seq
      if (!shared(event)) continue
      const entry = clipped(event)
      size += JSON.stringify(entry).length
      events.push(entry)
    }
    return { events, last, more: false }
  }

  #resultFile(sessionId: string): string {
    return join(this.#deps.dir, `${sessionId}.out`)
  }

  /** The first question starts packing; one asked again after the answer packs what is there then. */
  async #result(session: Session): Promise<Result> {
    let job = this.#results.get(session.id)
    if (!job || job.taken) {
      const outcome = this.#serial(session.id, () => this.#pack(session)).catch(
        (error: unknown): Result => {
          log.warn('agent result could not be packed', {
            sessionId: session.id,
            error: String(error),
          })
          return {
            state: 'failed',
            code: error instanceof ControlFailure ? error.code : 'code_transfer_failed',
            message:
              error instanceof ControlFailure && error.code === 'code_too_large'
                ? error.message
                : 'The changes could not be packed on that machine.',
          }
        },
      )
      job = { outcome, taken: false }
      this.#results.set(session.id, job)
    }
    const asked = job
    return Promise.race([
      asked.outcome.then((result) => {
        asked.taken = true
        return result
      }),
      pause(ANSWER_MS).then((): Result => ({ state: 'working' })),
    ])
  }

  async #pack(session: Session): Promise<Result> {
    const { engine, store, workspaces } = this.#deps
    if (session.workspace?.kind !== 'managed-worktree')
      throw new ControlFailure('managed_worktree_missing', 'The agent has no worktree.')
    await engine.quiesce(session.id)
    if ((await store.load(session.id)).activeTurnId || engine.hasLiveTurn(session.id))
      return { state: 'failed', code: 'agent_busy', message: 'The agent is working again.' }
    const snapshotCommit = await workspaces.currentSnapshot(session)
    const file = this.#resultFile(session.id)
    await rm(file, { force: true })
    const bytes = await writeCodeBundle(session.workspace.path, {
      file,
      ref: `refs/ari/orchestration/${session.id}/current`,
      known: [session.workspace.baseCommit],
      limit: MAX_AGENT_CODE_BYTES,
    })
    return { state: 'ready', snapshotCommit, bytes }
  }

  async #readResult(
    query: Extract<RemoteAgentQuery, { op: 'agent.result.read' }>,
  ): Promise<RemoteAgentQueryResult<'agent.result.read'>> {
    const packed = await this.#results.get(query.sessionId)?.outcome
    if (packed?.state !== 'ready' || packed.snapshotCommit !== query.snapshotCommit) return null
    const file = this.#resultFile(query.sessionId)
    const size = await stat(file).then(
      (info) => info.size,
      () => 0,
    )
    if (query.offset >= size) return null
    const chunks: Buffer[] = []
    for await (const chunk of createReadStream(file, {
      start: query.offset,
      end: Math.min(size, query.offset + AGENT_CODE_CHUNK_BYTES) - 1,
    }))
      chunks.push(chunk as Buffer)
    return { dataBase64: Buffer.concat(chunks).toString('base64') }
  }
}

/** Requests Ari itself makes of the person at this machine are answered here and nowhere else. */
function shared(event: JournalEvent): boolean {
  if (!(REMOTE_AGENT_EVENTS as readonly string[]).includes(event.type)) return false
  if (event.type === 'approval.requested' || event.type === 'approval.responded')
    return !event.approvalId.startsWith('ari_delegate_')
  if (event.type === 'coordination.updated')
    return (
      event.message.recipientSessionId === REMOTE_PARENT_ID ||
      event.message.senderSessionId === REMOTE_PARENT_ID
    )
  return true
}

/** Cuts long texts, such as the output of a command, which stay whole in the chat here. */
function clipped(value: unknown): unknown {
  if (typeof value === 'string')
    return value.length > MAX_EVENT_TEXT
      ? `${value.slice(0, MAX_EVENT_TEXT)}\n[Ari: the rest is on the machine]`
      : value
  if (Array.isArray(value)) return value.map(clipped)
  if (value === null || typeof value !== 'object') return value
  return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, clipped(item)]))
}
