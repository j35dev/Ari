import { randomUUID } from 'node:crypto'
import { mkdir, open, rm } from 'node:fs/promises'
import { join } from 'node:path'
import { ControlFailure } from '@ari/contracts/agent-control'
import { runningBackgroundTasks } from '@ari/contracts/background-task'
import type { Command } from '@ari/contracts/commands'
import type { MachineView } from '@ari/contracts/machines'
import {
  AGENT_CODE_CHUNK_BYTES,
  MAX_AGENT_CODE_BYTES,
  REMOTE_AGENT_OPERATIONS,
  projectCloneSchema,
  remoteAgentQueryResultSchemas,
  remoteEffortOptionSchema,
  remoteModelCatalogSchema,
  remoteProjectCatalogSchema,
  type CloneSource,
  type RemoteAgentQuery,
  type RemoteAgentQueryResult,
  type RemoteCommand,
  type RemoteQuery,
} from '@ari/contracts/remote'
import { sessionSummarySchema, type Session, type SessionWorkspace } from '@ari/contracts/session'
import {
  childAtWork,
  onMachine,
  type ControlMachines,
  type MachineProvider,
  type MachineSession,
} from '@ari/engine/control-machines'
import {
  offeredCommits,
  readCodeBundle,
  writeCodeBundle,
  type ManagedWorkspaces,
} from '@ari/engine/git'
import type { LaunchEffortOption } from '@ari/engine/launch-effort'
import type { SessionReadModel, UnstampedEvent } from '@ari/engine/projection'
import type { SessionStore } from '@ari/engine/session-store'
import { RemoteError } from '@ari/remote-client'
import { createLogger } from '@ari/shared/logger'
import { z } from 'zod'
import type { MachineMessage, MachineSessions } from './engine'
import { MachineAgentFollower, abortable, hasOpenWork } from './machine-agent-follow'
import type { MachineAgentsStore } from './machine-agents-store'
import type { MachinesService } from './machines'

const log = createLogger('desktop:machine-agents')
const LAUNCH_ATTEMPTS = 3
/** How long a finished turn waits for its code before its report goes out without it. */
const COLLECT_MS = 90_000
/** How long a machine may take to pack, or to set an agent up, before it counts as stuck. */
const STUCK_MS = 10 * 60_000
const CATCH_UP_MS = 15_000
/** The same while other work of the parent waits for it. */
const HELD_MS = 20_000
const UNREACHABLE_NOTICE_MS = 3 * 60_000
const RESEND_MS = 10_000
const CLEAN_AGAIN_MS = 60_000
/** Pauses before each try to get a connection back that somebody waits for. The last one repeats. */
const RECONNECT_MS = [3_000, 10_000, 30_000, 60_000, 5 * 60_000]

type Omitted<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never
type Order = Omitted<RemoteCommand, 'clientCommandId' | 'idempotencyKey'>

export interface MachineAgentsDeps {
  /** For code on its way; emptied when Ari starts. */
  dir: string
  saved: MachineAgentsStore
  machines: Pick<MachinesService, 'list' | 'query' | 'command' | 'mayAnswerLater'> & {
    /** Connects to a machine, and waits for one that sleeps. */
    reach(machineId: string): Promise<MachineView>
  }
  store: SessionStore
  workspaces: ManagedWorkspaces
  project(projectId: string): Promise<{ name: string; path: string } | null>
  /** The repository a folder belongs to, as the project list of a machine names it. */
  repositoryKey(path: string): Promise<string | null>
  cloneSource(path: string): Promise<CloneSource>
  record(sessionId: string, event: UnstampedEvent): Promise<unknown>
  /** Passes a message of an agent on to whoever it works for. */
  tell(sessionId: string, text: string, key: string): Promise<void>
  /** The agent is gone with its chat there: ends what is open here, and says so. */
  ended(sessionId: string, reason: string): Promise<void>
  /** Its machine is connected, so what waits for it can go out. */
  connected(sessionId: string): void
  timing?: { noticeMs?: number; reconnectMs?: readonly number[]; catchUpMs?: number }
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/** Words of another machine, as one short line. */
function plain(text: string): string {
  const line = text.replace(/[\p{Cc}\p{Cf}\s]+/gu, ' ').trim()
  return line.length > 300 ? `${line.slice(0, 300)}…` : line
}

/** Agents that sessions of this PC run on its paired machines. */
export class MachineAgents implements ControlMachines, MachineSessions {
  readonly #deps: MachineAgentsDeps
  readonly #follower: MachineAgentFollower
  readonly #ready: Promise<void>
  /** Sessions on their way to a machine, which no cleanup may delete there. */
  readonly #launching = new Set<string>()
  /** Sessions whose turn this PC asked to stop. */
  readonly #stopping = new Set<string>()
  readonly #online = new Set<string>()
  #known = new Set<string>()
  readonly #fetches = new Map<string, Promise<void>>()
  /** Agents whose turn ended there, which shows here once its code has come. */
  readonly #collecting = new Set<string>()
  readonly #removals = new Map<string, Promise<void>>()
  readonly #notices = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #reconnects = new Map<
    string,
    { attempt: number; timer: ReturnType<typeof setTimeout> | null }
  >()
  #started = false
  #closed = false

  constructor(deps: MachineAgentsDeps) {
    this.#deps = deps
    this.#ready = rm(deps.dir, { recursive: true, force: true }).then(async () => {
      await mkdir(deps.dir, { recursive: true, mode: 0o700 })
    })
    this.#ready.catch((error: unknown) =>
      log.warn('agent transfer folder unavailable', { error: String(error) }),
    )
    this.#follower = new MachineAgentFollower({
      store: deps.store,
      connected: (machineId) => this.connected(machineId),
      events: (session, after, waitMs) =>
        this.#query(session.machine.id, {
          op: 'agent.events',
          sessionId: session.id,
          after,
          waitMs,
        }),
      heard: (session) => this.#answered(session),
      dropped: (session) =>
        deps.ended(
          session.id,
          `The task was taken off the queue on ${session.machine.name} before it began.`,
        ),
      record: (sessionId, event) => deps.record(sessionId, event),
      stoppedHere: (session) => this.#stopping.delete(session.id),
      collect: (session, turnId, signal) => this.#collect(session, turnId, signal),
      tell: (session, text, key) => deps.tell(session.id, text, key),
      gone: (session) => this.#gone(session),
      lost: (session) => {
        this.#warnLater(session.id)
        this.#reconnect(session.machine.id)
      },
    })
  }

  // --- machines ------------------------------------------------------------

  #view(machineId: string): MachineView | undefined {
    return this.#closed
      ? undefined
      : this.#deps.machines.list().find((view) => view.id === machineId)
  }

  connected(machineId: string): boolean {
    return this.#view(machineId)?.status === 'connected'
  }

  allowed(): boolean {
    return this.#deps.machines.list().some((view) => this.#deps.saved.allows(view.id))
  }

  find(name: string): { id: string; name: string } {
    const view = this.#named(name)
    if (!this.#deps.saved.allows(view.id))
      throw new ControlFailure(
        'machine_not_allowed',
        `Agents may not work on ${plain(view.name)}. Only the user can allow it, in Settings, Machines, ${plain(view.name)}: "Let agents work here".`,
      )
    return { id: view.id, name: plain(view.name) }
  }

  #named(name: string): MachineView {
    const views = this.#deps.machines.list()
    const wanted = plain(name).toLowerCase()
    const found =
      views.filter((view) => view.id === name).length > 0
        ? views.filter((view) => view.id === name)
        : views.filter((view) => plain(view.name).toLowerCase() === wanted)
    if (found.length === 1) return found[0]!
    throw new ControlFailure(
      found.length === 0 ? 'machine_not_found' : 'invalid_request',
      found.length === 0
        ? `No paired machine is called ${plain(name)}.`
        : `More than one machine is called ${plain(name)}. Use its id: ${found.map((view) => view.id).join(', ')}.`,
    )
  }

  async list(projectId: string | null, name?: string): Promise<unknown> {
    const views =
      name === undefined
        ? this.#deps.machines.list().filter((view) => this.#deps.saved.allows(view.id))
        : [this.#named(name)]
    return { machines: await Promise.all(views.map((view) => this.#describe(view, projectId))) }
  }

  async #describe(view: MachineView, projectId: string | null) {
    const known = { machineId: view.id, name: plain(view.name) }
    if (!this.#deps.saved.allows(view.id))
      return {
        ...known,
        agentsAllowed: false,
        note: `Only the user can allow agents here, in Settings, Machines, ${known.name}: "Let agents work here".`,
      }
    if (view.status !== 'connected')
      return {
        ...known,
        agentsAllowed: true,
        status: 'asleep or offline',
        note: 'Starting an agent here connects to it first. Its project, agents and sessions are known after that.',
      }
    const row = { ...known, agentsAllowed: true, status: 'online' }
    try {
      this.#checkVersion(view)
      const [providers, sessions, project] = await Promise.all([
        this.providers(view.id),
        this.#ask(view.id, { op: 'session.list' }, z.array(z.unknown())),
        projectId === null ? null : this.#findProject(view.id, projectId),
      ])
      const running = sessions.filter((entry) => {
        const session = sessionSummarySchema.partial().safeParse(entry)
        return session.success && session.data.status === 'running'
      })
      return {
        ...row,
        ...(projectId === null ? {} : { projectThere: project !== null }),
        runningSessions: running.length,
        agents: providers.map((provider) => ({
          driverKind: provider.driverKind,
          available: provider.available,
          ...(provider.unavailable === undefined ? {} : { reason: provider.unavailable }),
          models: provider.available ? provider.models.map((model) => model.id) : [],
        })),
      }
    } catch (error) {
      return { ...row, note: this.#failure(view.id, error).message }
    }
  }

  async reach(machineId: string): Promise<void> {
    let view = this.#view(machineId)
    if (view && view.status !== 'connected')
      try {
        view = await this.#deps.machines.reach(machineId)
      } catch (error) {
        throw this.#failure(machineId, error)
      }
    if (!view) throw this.#failure(machineId, new RemoteError('access_revoked', ''))
    if (view.status !== 'connected')
      throw this.#failure(
        machineId,
        new RemoteError(
          view.status === 'incompatible'
            ? 'unsupported_version'
            : view.status === 'revoked' || view.status === 'unpaired'
              ? 'access_revoked'
              : 'unreachable',
          view.error ?? '',
        ),
      )
    this.#checkVersion(view)
  }

  #checkVersion(view: MachineView): void {
    const offered = view.identity?.agentsExtension?.operations ?? []
    if (!REMOTE_AGENT_OPERATIONS.every((operation) => offered.includes(operation)))
      throw this.#failure(view.id, new RemoteError('unsupported_version', ''))
  }

  /** What went wrong with a machine, in words an agent can pass on. */
  #failure(machineId: string, error: unknown): ControlFailure {
    if (error instanceof ControlFailure) return error
    const view = this.#view(machineId)
    const name = plain(view?.name ?? 'That machine')
    // The client gives up what was on its way when its connection ends.
    const cut = error instanceof DOMException && error.name === 'AbortError'
    if (!(error instanceof RemoteError) && !cut) {
      log.warn('unexpected answer of a machine', { machineId, error: String(error) })
      return new ControlFailure(
        'machine_unreachable',
        `${name} gave an answer this Ari does not understand.`,
      )
    }
    const message = cut ? 'The connection was lost.' : plain(error.message)
    // Also said of a paired machine that there is no connection to.
    const away =
      cut ||
      (error.code === 'unauthenticated' &&
        view !== undefined &&
        view.status !== 'unpaired' &&
        view.status !== 'revoked')
    switch (away ? 'unreachable' : error.code) {
      case 'unsupported_version':
        return new ControlFailure(
          'machine_outdated',
          `Ari on ${name} needs an update before agents can work there.`,
        )
      case 'access_revoked':
      case 'invalid_signature':
      case 'unauthenticated':
        return new ControlFailure(
          'machine_unavailable',
          `${name} is not paired with this PC any more. The user can pair it again in Settings, Machines.`,
        )
      case 'not_found':
      case 'conflict':
      case 'unsupported_capability':
        return new ControlFailure('machine_refused', `${name} refused: ${message}`)
      default:
        return new ControlFailure(
          'machine_unreachable',
          [
            `${name} cannot be reached.`,
            message,
            this.#deps.machines.mayAnswerLater(machineId)
              ? 'It may be asleep or still starting, so the same command can work later.'
              : 'Trying again does not fix this. Tell the user what is needed.',
          ]
            .filter(Boolean)
            .join(' '),
        )
    }
  }

  async #ask<T>(
    machineId: string,
    query: RemoteQuery,
    schema: z.ZodType<T>,
    again = query.op !== 'agent.events',
  ): Promise<T> {
    try {
      return schema.parse(await this.#deps.machines.query(machineId, query))
    } catch (error) {
      const failure = this.#failure(machineId, error)
      // One that just woke may need longer than a request has to look at its agents.
      if (again && failure.code === 'machine_unreachable' && this.connected(machineId))
        return this.#ask(machineId, query, schema, false)
      throw failure
    }
  }

  #query<Op extends RemoteAgentQuery['op']>(
    machineId: string,
    query: Extract<RemoteAgentQuery, { op: Op }>,
  ): Promise<RemoteAgentQueryResult<Op>> {
    const schema = remoteAgentQueryResultSchemas[query.op] as unknown as z.ZodType<
      RemoteAgentQueryResult<Op>
    >
    return this.#ask(machineId, query, schema)
  }

  /** Everything sent here may be repeated, so each try has a receipt of its own. */
  async #order(machineId: string, order: Order): Promise<unknown> {
    const receipt = randomUUID()
    try {
      return await this.#deps.machines.command(machineId, {
        ...order,
        clientCommandId: receipt,
        idempotencyKey: receipt,
      })
    } catch (error) {
      throw this.#failure(machineId, error)
    }
  }

  // --- what is there -------------------------------------------------------

  async providers(machineId: string): Promise<MachineProvider[]> {
    const { providers } = await this.#ask(
      machineId,
      { op: 'models.list' },
      remoteModelCatalogSchema,
    )
    const name = plain(this.#view(machineId)?.name ?? 'that machine')
    return providers.map((provider) => {
      const unavailable =
        provider.installed === false
          ? `${provider.driverKind} is not installed on ${name}.`
          : provider.authStatus === 'unauthenticated'
            ? `${provider.driverKind} is signed out on ${name}. The user has to sign in there.`
            : provider.available === false
              ? `${provider.driverKind} cannot be used on ${name}.${provider.reason ? ` ${plain(provider.reason)}` : ''}`
              : undefined
      return {
        driverKind: provider.driverKind,
        available: unavailable === undefined,
        ...(unavailable === undefined ? {} : { unavailable }),
        models: provider.models.map(({ id, label, aliases }) => ({
          id,
          label,
          ...(aliases === undefined ? {} : { aliases }),
        })),
        defaultModelId: provider.defaultModelId ?? null,
      }
    })
  }

  async efforts(
    machineId: string,
    kind: Session['driverKind'],
    modelId: string | null,
  ): Promise<readonly LaunchEffortOption[]> {
    const { efforts } = await this.#ask(
      machineId,
      { op: 'models.efforts', driverKind: kind, ...(modelId === null ? {} : { modelId }) },
      z.object({ efforts: z.array(remoteEffortOptionSchema) }),
    )
    return efforts.map(({ id, label }) => ({ id, label }))
  }

  /** The same repository there, by its Git remote; null when it has none or is not there. */
  async #findProject(machineId: string, projectId: string): Promise<string | null> {
    const project = await this.#deps.project(projectId)
    const key = project ? await this.#deps.repositoryKey(project.path) : null
    if (key === null) return null
    const { projects } = await this.#ask(
      machineId,
      { op: 'project.catalog' },
      remoteProjectCatalogSchema,
    )
    const there = projects.find(
      ({ status, repositoryIdentity: identity }) =>
        status === 'ok' && (identity?.origin ?? identity)?.canonicalKey === key,
    )
    return there?.id ?? null
  }

  /** The project there, cloned first when the machine does not have it. */
  async #setUpProject(
    machineId: string,
    projectId: string,
    signal?: AbortSignal,
  ): Promise<string> {
    const there = await this.#findProject(machineId, projectId)
    if (there !== null) return there
    const view = this.#view(machineId)
    const name = plain(view?.name ?? 'that machine')
    const project = await this.#deps.project(projectId)
    if (!project)
      throw new ControlFailure('project_unavailable', 'That project folder is unavailable.')
    const { url } = await this.#deps.cloneSource(project.path)
    if (url === null)
      throw new ControlFailure(
        'project_not_on_machine',
        `${project.name} has no Git remote that ${name} could clone it from, so an agent cannot work on it there.`,
      )
    if (view?.allProjects !== true)
      throw new ControlFailure(
        'project_not_on_machine',
        `${project.name} is not among the projects this PC may use on ${name}. The user can add it there.`,
      )
    // One that is running for this repository already is joined, whoever started it.
    const cloneId = randomUUID()
    await this.#order(machineId, { op: 'project.clone', cloneId, url, name: project.name })
    for (;;) {
      const clone = await this.#ask(
        machineId,
        { op: 'project.clone.get', cloneId },
        projectCloneSchema.nullable(),
      )
      if (clone?.status === 'done' && clone.projectId !== null) return clone.projectId
      if (clone?.status !== 'running')
        throw new ControlFailure(
          'project_not_on_machine',
          `${project.name} could not be cloned on ${name}.${clone?.error ? ` ${plain(clone.error.message)}` : ''}`,
        )
      checkWaiting(signal)
      await pause(1000)
    }
  }

  // --- starting one ----------------------------------------------------------

  async launch<T>(
    input: { session: MachineSession; cwd: string; base?: string; signal?: AbortSignal },
    create: (workspace: SessionWorkspace) => Promise<T>,
  ): Promise<T> {
    const { session, signal } = input
    const machineId = session.machine.id
    await this.#ready
    this.#launching.add(session.id)
    try {
      const projectId = await this.#setUpProject(machineId, session.projectId, signal)
      // Written down first: whatever happens next, what is left there gets deleted.
      this.#deps.saved.addRemoval({ machineId, sessionId: session.id })
      let workspace: SessionWorkspace | undefined
      for (let attempt = 1; workspace === undefined; attempt++) {
        checkWaiting(signal)
        try {
          workspace = await this.#setUp(input, projectId)
        } catch (error) {
          const again =
            error instanceof ControlFailure &&
            ['machine_unreachable', 'code_transfer_failed'].includes(error.code)
          if (!again || attempt === LAUNCH_ATTEMPTS) throw error
          log.info('agent is set up again after an interruption', { sessionId: session.id })
          await pause(attempt * 1000)
          await this.reach(machineId)
        }
      }
      checkWaiting(signal)
      const created = await create(workspace)
      this.#deps.saved.dropRemoval(session.id)
      this.#follower.follow(session.id)
      return created
    } finally {
      this.#launching.delete(session.id)
      void this.#clean(session.id)
    }
  }

  async #setUp(
    input: { session: MachineSession; cwd: string; base?: string; signal?: AbortSignal },
    projectId: string,
  ): Promise<SessionWorkspace> {
    const { session, cwd, signal } = input
    const machineId = session.machine.id
    const { workspaces } = this.#deps
    let there = await this.#query(machineId, { op: 'agent.get', sessionId: session.id })
    let baseCommit = await workspaces.kept(cwd, session.id, 'base')
    if (there === null || there.state === 'failed' || baseCommit === null) {
      baseCommit = (await workspaces.freezeBase(cwd, session.id, input.base)).baseCommit
      const codeBytes = await this.#sendCode(session, cwd, projectId, baseCommit, signal)
      checkWaiting(signal)
      await this.#order(machineId, {
        op: 'agent.start',
        sessionId: session.id,
        projectId,
        title: session.title.slice(0, 120),
        driverKind: session.driverKind,
        modelId: session.modelId,
        effort: session.effort ?? null,
        permissionMode: session.permissionMode,
        baseCommit,
        ...(codeBytes === null ? {} : { codeBytes }),
      })
      there = { state: 'working' }
    }
    for (const begun = Date.now(); there?.state === 'working';) {
      checkWaiting(signal)
      if (Date.now() - begun > STUCK_MS)
        throw new ControlFailure(
          'machine_refused',
          `${session.machine.name} did not finish setting the agent up.`,
        )
      await pause(500)
      there = await this.#query(machineId, { op: 'agent.get', sessionId: session.id })
    }
    if (there?.state === 'failed')
      throw new ControlFailure(
        there.code === 'code_transfer_failed' ? 'code_transfer_failed' : 'machine_refused',
        `${session.machine.name}: ${plain(there.message)}`,
      )
    if (!there)
      throw new ControlFailure(
        'code_transfer_failed',
        `Ari on ${session.machine.name} ended while it set the agent up.`,
      )
    if (there.baseCommit !== baseCommit)
      throw new ControlFailure(
        'machine_refused',
        `The agent on ${session.machine.name} did not start from the files of this project.`,
      )
    return {
      kind: 'managed-worktree',
      // Never made here. It only says which folder would be this session's.
      path: join(workspaces.rootDir, session.projectId, session.id),
      branch: there.branch,
      baseRef: `refs/ari/orchestration/${session.id}/base`,
      baseCommit,
    }
  }

  /** Sends what the machine lacks of a commit, and says how much that was; null for nothing. */
  async #sendCode(
    session: MachineSession,
    cwd: string,
    projectId: string,
    baseCommit: string,
    signal?: AbortSignal,
  ): Promise<number | null> {
    const machineId = session.machine.id
    const offered = new Set([baseCommit, ...(await offeredCommits(cwd, baseCommit))])
    const answer = await this.#query(machineId, {
      op: 'agent.commits',
      projectId,
      commits: [...offered].slice(0, 1000),
    })
    if (!answer)
      throw new ControlFailure(
        'machine_refused',
        `The project on ${session.machine.name} cannot be used.`,
      )
    const known = answer.known.filter((commit) => offered.has(commit))
    if (known.includes(baseCommit)) return null
    const file = join(this.#deps.dir, `${session.id}.out`)
    await rm(file, { force: true })
    try {
      const bytes = await writeCodeBundle(cwd, {
        file,
        ref: `refs/ari/orchestration/${session.id}/base`,
        known,
        limit: MAX_AGENT_CODE_BYTES,
        ...(signal === undefined ? {} : { signal }),
      })
      const handle = await open(file, 'r')
      try {
        const piece = Buffer.alloc(AGENT_CODE_CHUNK_BYTES)
        for (let offset = 0; offset < bytes;) {
          checkWaiting(signal)
          const { bytesRead } = await handle.read(piece, 0, piece.length, offset)
          if (bytesRead === 0) break
          await this.#order(machineId, {
            op: 'agent.code',
            sessionId: session.id,
            projectId,
            offset,
            dataBase64: piece.subarray(0, bytesRead).toString('base64'),
          })
          offset += bytesRead
        }
      } finally {
        await handle.close()
      }
      return bytes
    } finally {
      await rm(file, { force: true })
    }
  }

  // --- talking to one --------------------------------------------------------

  async send(session: MachineSession, message: MachineMessage): Promise<boolean> {
    this.#follower.listen(session.id)
    if (!this.connected(session.machine.id)) {
      // Nothing to copy, but somebody waits: this looks for the machine, and says so if it stays away.
      this.#follower.follow(session.id)
      return false
    }
    // A task may have waited here since before the user turned the switch off. Or it
    // did go out, and the line was lost before this PC saw it in the chat there.
    if (
      message.kind === 'prompt' &&
      message.from === 'parent' &&
      !this.#deps.saved.allows(session.machine.id)
    ) {
      if (!(await this.#follower.catchUp(session.id, CATCH_UP_MS))) this.#sendLater(session)
      else if (await this.#waitsHere(session.id, message.id))
        await this.#deps.ended(
          session.id,
          `The task was not started: the user no longer lets agents work on ${session.machine.name}.`,
        )
      return false
    }
    try {
      await this.#order(session.machine.id, {
        op: 'agent.send',
        sessionId: session.id,
        messageId: message.id,
        kind: message.kind,
        from: message.from,
        text: message.text,
      })
    } catch (error) {
      const failure = this.#failure(session.machine.id, error)
      log.info('message did not reach its machine', { sessionId: session.id, code: failure.code })
      if (failure.code === 'machine_refused') await this.#deps.ended(session.id, failure.message)
      else this.#sendLater(session)
      return false
    } finally {
      // Also after a failure: the message may have arrived, and its answer got lost.
      this.#follower.follow(session.id)
    }
    return true
  }

  /** Connecting again sends it again. One that failed without losing the connection is tried here. */
  #sendLater(session: MachineSession): void {
    setTimeout(() => {
      if (this.connected(session.machine.id) && !this.#closed) this.#deps.connected(session.id)
    }, RESEND_MS).unref?.()
  }

  async #waitsHere(sessionId: string, messageId: string): Promise<boolean> {
    const model = await this.#deps.store.loadOutline(sessionId)
    return model?.queuedMessages.some(({ id }) => id === messageId) ?? false
  }

  async forward(session: MachineSession, command: Command): Promise<void> {
    await this.reach(session.machine.id)
    const sessionId = session.id
    const order = ((): Order | null => {
      switch (command.type) {
        case 'turn.interrupt':
          return { op: 'session.interrupt', sessionId }
        case 'approval.respond':
          return command.optionId === undefined
            ? null
            : {
                op: 'approval.respond',
                sessionId,
                approvalId: command.approvalId,
                optionId: command.optionId,
              }
        case 'input.respond':
          return {
            op: 'input.respond',
            sessionId,
            inputId: command.inputId,
            value: command.value,
          }
        case 'session.update': {
          const { modelId, permissionMode, effort, speed } = command
          return {
            op: 'session.update',
            sessionId,
            ...(modelId === undefined ? {} : { modelId }),
            ...(permissionMode === undefined ? {} : { permissionMode }),
            ...(effort === undefined ? {} : { effort }),
            ...(speed === undefined ? {} : { speed }),
          }
        }
        default:
          return null
      }
    })()
    this.#follower.listen(sessionId)
    if (order === null)
      throw new ControlFailure(
        'unsupported',
        `That is not possible for an agent on ${session.machine.name}.`,
      )
    if (command.type === 'turn.interrupt') this.#stopping.add(sessionId)
    const answer = (await this.#order(session.machine.id, order)) as { accepted?: unknown } | null
    if (answer?.accepted === false) {
      this.#stopping.delete(sessionId)
      throw new ControlFailure('machine_refused', `Nothing runs on ${session.machine.name} now.`)
    }
    this.#follower.follow(sessionId)
  }

  async refresh(session: MachineSession): Promise<void> {
    await this.reach(session.machine.id)
    this.#follower.listen(session.id)
    await this.#follower.catchUp(session.id, CATCH_UP_MS)
  }

  // --- its code ----------------------------------------------------------------

  async sync(session: MachineSession, reach: boolean): Promise<void> {
    const { workspaces, store } = this.#deps
    const { activeTurnId, lastTurn } = await store.load(session.id)
    const connected = this.connected(session.machine.id)
    if (!reach || (!connected && activeTurnId === null)) {
      const repo = await workspaces.repository(session)
      if (lastTurn && (await workspaces.kept(repo, session.id, `turns/${lastTurn.turnId}`))) return
    }
    if (reach) return this.#syncNow(session)
    const late = (why: string) =>
      new ControlFailure(
        'snapshot_unavailable',
        `The result is still on ${session.machine.name}, which ${why}.`,
      )
    if (!connected) throw late('is not connected')
    const fetched = this.#fetchTurn(session, lastTurn?.turnId)
    const limit = AbortSignal.timeout(HELD_MS)
    await abortable(fetched, limit).catch((error: unknown) => {
      if (!limit.aborted) throw error
      // It goes on, and whoever needs it looks again when it is here.
      fetched.then(
        () => this.#deps.connected(session.id),
        () => undefined,
      )
      throw late('is still sending it')
    })
  }

  /** For somebody who asked: connects, and never waits for a turn to end. */
  async #syncNow(session: MachineSession): Promise<void> {
    const { store } = this.#deps
    if (!this.connected(session.machine.id)) await this.reach(session.machine.id)
    this.#follower.listen(session.id)
    // The agent may have ended its turn, or done another one, without this PC knowing.
    // That look is short, unless a turn did end and only its code is still on the way.
    const limitMs = this.#deps.timing?.catchUpMs ?? CATCH_UP_MS
    const collecting = () => this.#collecting.has(session.id)
    let ended: boolean
    do ended = collecting()
    while (!(await this.#follower.catchUp(session.id, limitMs, true)) && (ended || collecting()))
    const begun = new AbortController()
    const unsubscribe = store.subscribe((event) => {
      if (event.sessionId === session.id && event.type === 'turn.started') begun.abort()
    })
    try {
      const { activeTurnId, lastTurn } = await store.load(session.id)
      if (activeTurnId !== null) throw childAtWork()
      await abortable(this.#fetchTurn(session, lastTurn?.turnId, begun.signal), begun.signal)
    } catch (error) {
      throw begun.signal.aborted ? childAtWork() : error
    } finally {
      unsubscribe()
    }
  }

  /** Fetches the code, and files it as the result of a turn that is over. */
  #fetchTurn(
    session: MachineSession,
    turnId: string | undefined,
    begun?: AbortSignal,
  ): Promise<void> {
    return this.#fetch(session, begun)
      .catch((error: unknown) => {
        // It may have begun on a connection that ended, while there is a new one by now.
        const again = error instanceof ControlFailure && error.code === 'machine_unreachable'
        if (!again || !this.connected(session.machine.id)) throw error
        return this.#fetch(session, begun)
      })
      .then(() => this.#keepTurn(session, turnId))
  }

  /** Files the code here as the result of a turn, which then needs no machine. */
  async #keepTurn(session: MachineSession, turnId: string | undefined): Promise<void> {
    const { workspaces } = this.#deps
    const repo = await workspaces.repository(session)
    const current = await workspaces.kept(repo, session.id, 'current')
    if (current && turnId !== undefined)
      await workspaces.keep(repo, session.id, `turns/${turnId}`, current)
  }

  /** The report of a turn never waits longer than this for its code, and goes out without it. */
  async #collect(session: MachineSession, turnId: string, signal: AbortSignal): Promise<void> {
    this.#collecting.add(session.id)
    try {
      const limited = AbortSignal.any([signal, AbortSignal.timeout(COLLECT_MS)])
      // One that somebody asked for before may take longer, and goes on.
      await abortable(this.#fetch(session, limited), limited)
      await this.#keepTurn(session, turnId)
    } catch (error) {
      log.info('code of a finished turn stays on its machine for now', {
        sessionId: session.id,
        error: String(error),
      })
    } finally {
      this.#collecting.delete(session.id)
    }
  }

  #fetch(session: MachineSession, signal?: AbortSignal): Promise<void> {
    const running = this.#fetches.get(session.id)
    if (running) return running
    const stuck = AbortSignal.timeout(STUCK_MS)
    const fetch = this.#fetchCode(
      session,
      signal ? AbortSignal.any([signal, stuck]) : stuck,
    ).finally(() => this.#fetches.delete(session.id))
    this.#fetches.set(session.id, fetch)
    return fetch
  }

  async #fetchCode(session: MachineSession, signal: AbortSignal): Promise<void> {
    await this.#ready
    const { workspaces } = this.#deps
    const { id: machineId, name } = session.machine
    if (session.workspace?.kind !== 'managed-worktree')
      throw new ControlFailure('managed_worktree_missing', 'The session has no worktree.')
    const repo = await workspaces.repository(session)
    let result = await this.#query(machineId, { op: 'agent.result', sessionId: session.id })
    while (result?.state === 'working') {
      signal.throwIfAborted()
      // It packs the code. Or somebody there gave it more work, which this PC then hears.
      this.#follower.follow(session.id)
      await pause(500)
      result = await this.#query(machineId, { op: 'agent.result', sessionId: session.id })
    }
    if (!result)
      throw new ControlFailure('machine_refused', `The agent is not on ${name} any more.`)
    if (result.state === 'failed')
      throw new ControlFailure('code_transfer_failed', `${name}: ${plain(result.message)}`)
    const { snapshotCommit, bytes } = result
    if ((await workspaces.kept(repo, session.id, 'current')) === snapshotCommit) return
    const file = join(this.#deps.dir, `${session.id}.in`)
    const handle = await open(file, 'w', 0o600)
    try {
      for (let offset = 0; offset < bytes;) {
        signal.throwIfAborted()
        const piece = await this.#query(machineId, {
          op: 'agent.result.read',
          sessionId: session.id,
          snapshotCommit,
          offset,
        })
        const data = Buffer.from(piece?.dataBase64 ?? '', 'base64')
        if (data.length === 0 || offset + data.length > bytes)
          throw new ControlFailure(
            'code_transfer_failed',
            `The code did not arrive completely from ${name}.`,
          )
        await handle.write(data, 0, data.length, offset)
        offset += data.length
      }
      await handle.close()
      await readCodeBundle(repo, {
        file,
        commit: snapshotCommit,
        ref: `refs/ari/orchestration/${session.id}/current`,
        limit: MAX_AGENT_CODE_BYTES,
        parent: session.workspace.baseCommit,
      })
    } finally {
      await handle.close().catch(() => undefined)
      await rm(file, { force: true })
    }
  }

  // --- deleting one ------------------------------------------------------------

  /** Before the session is deleted here, so that a crash in between forgets nothing. */
  async forget(session: MachineSession): Promise<void> {
    const { workspaces } = this.#deps
    const repo = await this.#deps.project(session.projectId)
    const integrated = repo ? await workspaces.kept(repo.path, session.id, 'integrated') : null
    this.#deps.saved.addRemoval({
      machineId: session.machine.id,
      sessionId: session.id,
      ...(integrated === null ? {} : { integrated }),
    })
    this.#quiet(session.id)
    this.#stopping.delete(session.id)
    await this.#follower.stop(session.id)
    await workspaces.queueRelease(session.id, repo ? [repo.path] : [])
  }

  /** After it is deleted here: now there too, or when the machine is connected again. */
  async forgotten(sessionId: string): Promise<void> {
    if (this.removing(sessionId)) await this.#clean(sessionId)
  }

  removing(sessionId: string): boolean {
    return this.#deps.saved.removals().some((entry) => entry.sessionId === sessionId)
  }

  async #clean(sessionId: string): Promise<void> {
    const removal = this.#deps.saved.removals().find((entry) => entry.sessionId === sessionId)
    if (!removal || this.#launching.has(sessionId)) return
    const running = this.#removals.get(sessionId)
    if (running) return running
    const clean = (async () => {
      // One whose deletion never finished here is still in use.
      if (await this.#deps.store.exists(sessionId)) return
      if (this.#view(removal.machineId) !== undefined) {
        if (!this.connected(removal.machineId)) return
        try {
          await this.#order(removal.machineId, {
            op: 'agent.remove',
            sessionId,
            ...(removal.integrated === undefined ? {} : { integrated: removal.integrated }),
          })
        } catch (error) {
          // Refused means that it is not there, or not ours: nothing is left to delete.
          if (this.#failure(removal.machineId, error).code !== 'machine_refused') throw error
        }
      }
      this.#deps.saved.dropRemoval(sessionId)
    })()
      .catch((error: unknown) => {
        log.info('agent stays on its machine for now', { sessionId, error: String(error) })
        setTimeout(() => {
          if (!this.#closed) void this.#clean(sessionId)
        }, CLEAN_AGAIN_MS).unref?.()
      })
      .finally(() => this.#removals.delete(sessionId))
    this.#removals.set(sessionId, clean)
    return clean
  }

  // --- following -----------------------------------------------------------------

  /** Once sessions can be written to. Picks up every agent that Ari left working. */
  async start(): Promise<void> {
    this.#started = true
    for (const { sessionId } of this.#deps.saved.removals())
      if (!this.#launching.has(sessionId) && (await this.#deps.store.exists(sessionId)))
        this.#deps.saved.dropRemoval(sessionId)
    for (const session of await this.#sessions()) await this.#check(session)
    if (!this.#closed) this.changed(this.#deps.machines.list())
  }

  async #sessions(machineId?: string): Promise<MachineSession[]> {
    const sessions: MachineSession[] = []
    for (const row of await this.#deps.store.listSessions()) {
      if (!row.machine || row.archived || (machineId && row.machine.id !== machineId)) continue
      const session = (await this.#deps.store.loadOutline(row.id))?.session
      if (onMachine(session)) sessions.push(session)
    }
    return sessions
  }

  /** A session whose machine is not connected: gone for good, or worth a word after a while. */
  async #check(session: MachineSession): Promise<void> {
    const outline = await this.#deps.store.loadOutline(session.id)
    if (!outline || !hasOpenWork(outline) || this.connected(session.machine.id)) return
    if (this.#view(session.machine.id) === undefined) return this.#unpaired(session)
    this.#warnLater(session.id)
    this.#reconnect(session.machine.id)
  }

  /** The list of machines changed: one may be connected now, or not be there any more. */
  changed(views: readonly MachineView[]): void {
    if (!this.#started || this.#closed) return
    const known = new Set(views.map((view) => view.id))
    for (const id of this.#known)
      if (!known.has(id))
        void this.#removed(id).catch((error: unknown) =>
          log.warn('agents of a removed machine were not ended', { error: String(error) }),
        )
    this.#known = known
    for (const view of views) {
      if (view.status !== 'connected') this.#online.delete(view.id)
      else if (!this.#online.has(view.id)) {
        this.#online.add(view.id)
        void this.#resume(view.id).catch((error: unknown) =>
          log.warn('agents of a machine were not picked up', { error: String(error) }),
        )
      }
    }
  }

  async #resume(machineId: string): Promise<void> {
    for (const session of await this.#sessions(machineId)) {
      this.#follower.follow(session.id)
      this.#deps.connected(session.id)
    }
    for (const removal of this.#deps.saved.removals())
      if (removal.machineId === machineId) await this.#clean(removal.sessionId)
  }

  /** The user took the machine off this PC. Its agents cannot be heard from again. */
  async #removed(machineId: string): Promise<void> {
    this.#online.delete(machineId)
    // Pairing it again starts with the switch off, like any machine.
    this.#deps.saved.setAllowed(machineId, false)
    for (const session of await this.#sessions(machineId)) await this.#unpaired(session)
  }

  #unpaired(session: MachineSession): Promise<void> {
    this.#quiet(session.id)
    return this.#deps.ended(
      session.id,
      `${session.machine.name} was removed from this PC, so its agent cannot be reached any more.`,
    )
  }

  #gone(session: MachineSession): Promise<void> {
    this.#quiet(session.id)
    return this.#deps.ended(
      session.id,
      `The agent is not on ${session.machine.name} any more. Its chat was deleted there, or this PC may no longer use the project.`,
    )
  }

  /** Somebody looks at the chat: reach the machine if they wait for something from it. */
  async opened(sessionId: string): Promise<void> {
    const model = await this.#deps.store.loadExisting(sessionId)
    if (!model || !onMachine(model.session) || !hasOpenWork(model)) return
    if (isAwaited(model)) await this.reach(model.session.machine.id).catch(() => undefined)
    this.#follower.listen(sessionId)
    this.#follower.follow(sessionId)
  }

  #answered(session: MachineSession): void {
    this.#quiet(session.id)
    const reconnect = this.#reconnects.get(session.machine.id)
    if (reconnect?.timer) clearTimeout(reconnect.timer)
    this.#reconnects.delete(session.machine.id)
  }

  #quiet(sessionId: string): void {
    clearTimeout(this.#notices.get(sessionId))
    this.#notices.delete(sessionId)
  }

  /** Gets the connection back for an agent at work, whose report or question somebody waits for. */
  #reconnect(machineId: string): void {
    const state = this.#reconnects.get(machineId) ?? { attempt: 0, timer: null }
    if (this.#closed || state.timer !== null) return
    const delays = this.#deps.timing?.reconnectMs ?? RECONNECT_MS
    const delay = delays[state.attempt] ?? delays.at(-1)
    if (delay === undefined) return
    state.timer = setTimeout(() => {
      state.timer = null
      state.attempt++
      void (async () => {
        // The user's switch also says whether Ari may wake that machine by itself.
        const allowed = this.#deps.saved.allows(machineId)
        if (allowed && !this.connected(machineId) && (await this.#atWork(machineId)))
          await this.#deps.machines.reach(machineId)
        if (this.connected(machineId)) await this.#resume(machineId)
        // Not for one that only a person can bring back, nor when nobody waits any more.
        else if (this.#deps.machines.mayAnswerLater(machineId) && (await this.#atWork(machineId)))
          this.#reconnect(machineId)
      })().catch((error: unknown) => {
        log.info('machine of an agent stays away', { machineId, error: String(error) })
        this.#reconnect(machineId)
      })
    }, delay)
    state.timer.unref?.()
    this.#reconnects.set(machineId, state)
  }

  /** Whether an agent there goes on by itself. One that waits for an answer wakes no machine. */
  async #atWork(machineId: string): Promise<boolean> {
    for (const { id } of await this.#sessions(machineId)) {
      const outline = await this.#deps.store.loadOutline(id)
      if (outline && isAtWork(outline)) return true
    }
    return false
  }

  /** Nobody should wait forever for an agent whose machine is silent. */
  #warnLater(sessionId: string): void {
    if (this.#closed || this.#notices.has(sessionId)) return
    const timer = setTimeout(
      () =>
        void this.#warn(sessionId).catch((error: unknown) =>
          log.warn('notice of a silent machine failed', { sessionId, error: String(error) }),
        ),
      this.#deps.timing?.noticeMs ?? UNREACHABLE_NOTICE_MS,
    )
    timer.unref?.()
    this.#notices.set(sessionId, timer)
  }

  async #warn(sessionId: string): Promise<void> {
    const model = await this.#deps.store.loadExisting(sessionId)
    if (this.#closed || !model || !onMachine(model.session)) return
    if (!isAtWork(model)) {
      this.#notices.delete(sessionId)
      return
    }
    const { id, name } = model.session.machine
    const next = !this.#deps.saved.allows(id)
      ? 'Ari does not connect by itself, because the user no longer lets agents work there'
      : this.#deps.machines.mayAnswerLater(id)
        ? 'Ari keeps trying to connect'
        : `It does not come back by itself: ${plain(this.#view(id)?.error ?? '')} Tell the user what is needed`
    await this.#deps.tell(
      sessionId,
      `[Added by Ari: ${name}, where this agent runs, has not answered for a while. The agent may still be working there, and its report comes when ${name} is connected again. ${next}; \`ari session destroy ${sessionId}\` gives it up.]`,
      `offline-${sessionId}-${await this.#follower.cursor(sessionId)}`,
    )
  }

  async close(): Promise<void> {
    this.#closed = true
    for (const timer of this.#notices.values()) clearTimeout(timer)
    for (const { timer } of this.#reconnects.values()) if (timer) clearTimeout(timer)
    await this.#follower.close()
  }
}

/** Whether somebody waits for the agent. Nobody does for a shell it left running. */
function isAwaited(
  model: Pick<SessionReadModel, 'activeTurnId' | 'queuedMessages' | 'backgroundTasks'>,
): boolean {
  return (
    model.activeTurnId !== null ||
    model.queuedMessages.length > 0 ||
    runningBackgroundTasks(model.backgroundTasks ?? []).some(({ kind }) => kind === 'subagent')
  )
}

/** Whether it goes on by itself: a question has to be answered from here first. */
function isAtWork(
  model: Parameters<typeof isAwaited>[0] &
    Pick<SessionReadModel, 'pendingInputs' | 'pendingApprovals'>,
): boolean {
  return isAwaited(model) && model.pendingInputs.length + model.pendingApprovals.length === 0
}

function checkWaiting(signal?: AbortSignal): void {
  if (signal?.aborted)
    throw new ControlFailure(
      'request_cancelled',
      'Nobody waits for this launch any more. Run the same command with the same --key to go on with it.',
    )
}
