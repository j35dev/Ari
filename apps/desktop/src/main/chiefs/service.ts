import type { ChildTask } from '@ari/contracts/agent-control'
import {
  chiefBoard,
  chiefCounts,
  type Chief,
  type ChiefBoard,
  type ChiefCreate,
  type ChiefMark,
  type ChiefPatch,
  type ChiefRule,
  type ChiefsChangedFrame,
  type ChiefStatus,
  type ChiefView,
} from '@ari/contracts/chiefs'
import type { Command } from '@ari/contracts/commands'
import type { OrchestrationTask } from '@ari/contracts/orchestration'
import type { Session, SessionSummary } from '@ari/contracts/session'
import type { ControlHost } from '@ari/engine/agent-control'
import { ChiefStore } from '@ari/engine/chiefs'
import type { ChiefPersona } from '@ari/engine/control-preamble'
import type { SessionStore } from '@ari/engine/session-store'
import { createLogger } from '@ari/shared/logger'
import { chatSnapshot } from '../bots/view'

const log = createLogger('desktop:chiefs')

export interface ChiefServiceDeps {
  /** `<userData>/chiefs.json`. */
  path: string
  store: Pick<SessionStore, 'loadExisting' | 'loadOutline'>
  /** Whether the user has Chiefs turned on. Off hides them; the running ones keep their rules. */
  enabled(): boolean
  /** The user's project, or null once it was removed from Ari. */
  project(projectId: string): Promise<{ name: string; available: boolean } | null>
  /** Starts a top-level lead session that works in the project folder itself. */
  createSession(input: {
    projectId: string
    title: string
    driverKind: Chief['driverKind']
    modelId: Chief['modelId']
    effort: Chief['effort']
    permissionMode: Chief['permissionMode']
  }): Promise<{ sessionId: string }>
  /** What a new chat may do without asking, as the user set it. */
  defaultPermissionMode(): Chief['permissionMode']
  dispatch(command: Command): Promise<{ accepted: boolean; reason?: string }>
  /** How far Ari can hold a provider to "never codes"; null while it has not been found. */
  rule(driverKind: Chief['driverKind']): ChiefRule | null
  /** Everything a session handed out, as its board shows it. */
  tasks(sessionId: string): Promise<readonly (ChildTask | OrchestrationTask)[]>
  publish(frame: ChiefsChangedFrame): void
  /** More of this Chief's agents may run now, so waiting ones should try again. */
  onRoom?(sessionId: string): void
  now?: () => number
}

/** The parts of a Chief its chat holds the current value of. */
type Brain = Pick<Chief, 'driverKind' | 'modelId' | 'effort' | 'permissionMode'>

/**
 * Chiefs in the main process: the records, each one's chat, and what the shell
 * draws of them. A Chief's chat is an ordinary lead session in its project, so
 * the user can change its model there like any other. That makes the session
 * the current truth for what the Chief runs on; the record is what a new chat
 * would start with.
 */
export class ChiefService {
  readonly chiefs: ChiefStore
  readonly #deps: ChiefServiceDeps
  /** One change at a time, so two callers cannot open two chats for a Chief. */
  #tail: Promise<unknown> = Promise.resolve()

  constructor(deps: ChiefServiceDeps) {
    this.#deps = deps
    this.chiefs = new ChiefStore({ path: deps.path, ...(deps.now ? { now: deps.now } : {}) })
  }

  get enabled(): boolean {
    return this.#deps.enabled()
  }

  #serial<R>(work: () => Promise<R>): Promise<R> {
    const run = this.#tail.catch(() => undefined).then(work)
    this.#tail = run
    return run
  }

  async #session(chief: Chief): Promise<Session | null> {
    if (!chief.sessionId) return null
    return (await this.#deps.store.loadExisting(chief.sessionId))?.session ?? null
  }

  /** The record with what its chat runs on now. */
  async #current(chief: Chief): Promise<Chief> {
    const session = await this.#session(chief)
    if (!session) return chief
    return {
      ...chief,
      driverKind: session.driverKind,
      modelId: session.modelId,
      effort: session.effort ?? null,
      permissionMode: session.permissionMode,
    }
  }

  async #require(chiefId: string): Promise<Chief> {
    const chief = await this.chiefs.get(chiefId)
    if (!chief) throw new Error('That Chief no longer exists.')
    return this.#current(chief)
  }

  #changed(chief: Chief, reason: ChiefsChangedFrame['reason']): void {
    this.#deps.publish({ chiefId: chief.id, projectId: chief.projectId, reason })
  }

  // ───────── reading ─────────

  async list(): Promise<ChiefView[]> {
    return Promise.all((await this.chiefs.list()).map((chief) => this.#view(chief)))
  }

  /**
   * A session list with the Chiefs' chats marked. The records alone say whose
   * chat is whose, so this never waits for a status or a board. With Chiefs
   * turned off the marks are how the chats stay hidden, so they also say which
   * one waits for the user: nothing else would.
   */
  async mark<T extends SessionSummary>(rows: T[]): Promise<(T & { chief?: ChiefMark })[]> {
    let chiefs: Chief[]
    try {
      chiefs = await this.chiefs.list()
    } catch (error) {
      log.warn('chief records could not be read', { error: String(error) })
      // Any project lead could be a Chief then. They wait for the next list
      // rather than show a Chief as an ordinary chat; no lead can run a turn
      // until the records are back either.
      return rows.filter((row) => row.lead !== true || Boolean(row.parentSessionId))
    }
    const marks = new Map<string, ChiefMark>()
    for (const { id, name, look, createdAt, sessionId } of chiefs)
      if (sessionId)
        marks.set(sessionId, {
          id,
          name,
          look,
          createdAt,
          ...(!this.enabled && (await this.#waiting(sessionId)) ? { waiting: true } : {}),
        })
    return rows.map((row) => {
      const chief = marks.get(row.id)
      return chief ? { ...row, chief } : row
    })
  }

  async #waiting(sessionId: string): Promise<boolean> {
    const chat = await this.#deps.store.loadOutline(sessionId).catch(() => null)
    return chat !== null && chat.pendingApprovals.length + chat.pendingInputs.length > 0
  }

  /** One Chief, with its chat opened again if it was deleted. */
  async get(chiefId: string): Promise<ChiefView> {
    const chief = await this.#require(chiefId)
    // A Chief whose project folder is gone still shows; it only has no chat to open.
    const opened = await this.open(chiefId).catch((error: unknown) => {
      log.warn('chief chat could not be opened', { chiefId, error: String(error) })
      return chief
    })
    return this.#view(opened)
  }

  async board(chiefId: string): Promise<ChiefBoard> {
    return this.#board(await this.#require(chiefId))
  }

  async #board(chief: Chief): Promise<ChiefBoard> {
    if (!(await this.#session(chief))) return chiefBoard([])
    return chiefBoard(await this.#deps.tasks(chief.sessionId as string))
  }

  async #view(record: Chief): Promise<ChiefView> {
    const [chief, project, board, model] = await Promise.all([
      this.#current(record),
      this.#deps.project(record.projectId),
      this.#board(record).catch((error: unknown) => {
        // The rest of a sidebar row does not depend on the work under it.
        log.warn('chief work could not be read', { chiefId: record.id, error: String(error) })
        return chiefBoard([])
      }),
      record.sessionId ? this.#deps.store.loadExisting(record.sessionId) : null,
    ])
    const chat = model?.session ? chatSnapshot(model) : null
    const asks = board['needs-you'].some((card) => card.state === 'needs-you')
    const status: ChiefStatus =
      chat?.waiting || asks
        ? 'needs-you'
        : chat?.active || board.working.length > 0
          ? 'working'
          : chat?.last?.stopReason === 'error'
            ? 'error'
            : 'idle'
    const saying = chat?.waiting ?? chat?.activity ?? null
    return {
      chief,
      projectName: project?.name ?? null,
      projectAvailable: project?.available ?? false,
      rule: this.#deps.rule(chief.driverKind),
      status,
      line: saying ?? chat?.last?.errorMessage ?? chat?.last?.text ?? null,
      lineAt: saying !== null ? (model?.session?.updatedAt ?? null) : (chat?.last?.at ?? null),
      counts: chiefCounts(board),
    }
  }

  // ───────── changing ─────────

  create(input: ChiefCreate): Promise<ChiefView> {
    return this.#serial(async () => {
      const project = await this.#deps.project(input.projectId)
      if (!project) throw new Error('That project is not in Ari.')
      if (!project.available) throw new Error('That project folder is missing.')
      const adopted = input.adoptSessionId ? await this.#adoptable(input) : null
      // A chat that is carried on keeps its own permissions unless told otherwise.
      const permissionMode =
        input.permissionMode ?? adopted?.permissionMode ?? this.#deps.defaultPermissionMode()
      const created = await this.chiefs.create({ ...input, permissionMode }, adopted?.id ?? null)
      try {
        if (adopted) await this.#apply(adopted, created, created.name)
        else await this.#openChat(created)
      } catch (error) {
        // A Chief without its chat is nothing the user can talk to.
        await this.chiefs.remove(created.id).catch(() => undefined)
        throw error
      }
      this.#changed(created, 'created')
      return this.#view((await this.chiefs.get(created.id)) ?? created)
    })
  }

  async #adoptable(input: ChiefCreate): Promise<Session> {
    const session = (await this.#deps.store.loadExisting(input.adoptSessionId as string))?.session
    if (!session || session.archived) throw new Error('That session is not available.')
    if (session.projectId !== input.projectId || session.parentSessionId || session.lead !== true)
      throw new Error('Only a lead session of this project can become its Chief.')
    return session
  }

  async #openChat(chief: Chief): Promise<Chief & { sessionId: string }> {
    const { sessionId } = await this.#deps.createSession({
      projectId: chief.projectId,
      title: chief.name,
      driverKind: chief.driverKind,
      modelId: chief.modelId,
      effort: chief.effort,
      permissionMode: chief.permissionMode,
    })
    return { ...(await this.chiefs.update(chief.id, { sessionId })), sessionId }
  }

  /** The Chief with a chat that can take a message: made again if deleted, restored if archived. */
  open(chiefId: string): Promise<Chief & { sessionId: string }> {
    return this.#serial(async () => {
      const chief = await this.#require(chiefId)
      const session = await this.#session(chief)
      if (!session) {
        const opened = await this.#openChat(chief)
        this.#changed(opened, 'updated')
        return opened
      }
      if (session.archived)
        await this.#send({ type: 'session.update', sessionId: session.id, archived: false })
      return { ...chief, sessionId: session.id }
    })
  }

  update(chiefId: string, patch: ChiefPatch): Promise<ChiefView> {
    return this.#serial(async () => {
      const before = await this.#require(chiefId)
      const session = await this.#session(before)
      const wanted = { ...before, ...patch }
      // The chat first: if it refuses the change, the record still matches it.
      if (session)
        await this.#apply(session, wanted, wanted.name === before.name ? null : wanted.name)
      const { driverKind, modelId, effort, permissionMode } = wanted
      const chief = await this.chiefs.update(chiefId, {
        ...patch,
        driverKind,
        modelId,
        effort,
        permissionMode,
      })
      if (chief.maxAgents > before.maxAgents && session) this.#deps.onRoom?.(session.id)
      this.#changed(chief, 'updated')
      return this.#view(chief)
    })
  }

  async #send(command: Command): Promise<void> {
    const result = await this.#deps.dispatch(command)
    if (!result.accepted) throw new Error(result.reason ?? 'The Chief’s chat refused the change.')
  }

  /** Brings a chat in line; a running turn finishes on the old provider first. */
  async #apply(session: Session, wanted: Brain, title: string | null): Promise<void> {
    const sessionId = session.id
    const brain = { modelId: wanted.modelId, effort: wanted.effort }
    if (wanted.driverKind !== session.driverKind)
      await this.#send({
        type: 'session.provider.switch',
        sessionId,
        driverKind: wanted.driverKind,
        ...brain,
      })
    else if (wanted.modelId !== session.modelId || wanted.effort !== (session.effort ?? null))
      await this.#send({ type: 'session.update', sessionId, ...brain })
    if (wanted.permissionMode !== session.permissionMode || title !== null)
      await this.#send({
        type: 'session.update',
        sessionId,
        permissionMode: wanted.permissionMode,
        ...(title === null ? {} : { title }),
      })
  }

  /**
   * Forgets the Chief and nothing else. Its chat stays as the project's
   * ordinary lead session, with its agents, their worktrees and every file.
   */
  remove(chiefId: string): Promise<{ removed: true; sessionId: string | null }> {
    return this.#serial(async () => {
      const chief = await this.chiefs.remove(chiefId)
      const session = await this.#session(chief)
      // Its agents fall back to the shared limit, which may be higher.
      if (session) this.#deps.onRoom?.(session.id)
      this.#changed(chief, 'removed')
      return { removed: true as const, sessionId: session?.id ?? null }
    })
  }

  // ───────── seams for the engine and the CLI ─────────

  /** The limit on agents working at once under this chat, or null when it is no Chief's. */
  async maxAgents(sessionId: string): Promise<number | null> {
    return (await this.chiefs.forSession(sessionId))?.maxAgents ?? null
  }

  /** Who a session is, when it is a Chief's chat. */
  async persona(sessionId: string): Promise<ChiefPersona | null> {
    const chief = await this.chiefs.forSession(sessionId)
    if (!chief) return null
    const current = await this.#current(chief)
    return { ...current, rule: this.#deps.rule(current.driverKind) ?? 'instructions' }
  }

  /** Something happened in this session or below it. */
  async activity(sessionId: string): Promise<void> {
    if (!(await this.chiefs.forSession(sessionId))) return
    await this.#serial(async () => {
      const chief = await this.chiefs.forSession(sessionId)
      if (!chief) return
      // A model chosen in the chat outlives the chat: a new one starts with it.
      const { driverKind, modelId, effort, permissionMode } = await this.#current(chief)
      if (
        driverKind !== chief.driverKind ||
        modelId !== chief.modelId ||
        effort !== chief.effort ||
        permissionMode !== chief.permissionMode
      )
        await this.chiefs.update(chief.id, { driverKind, modelId, effort, permissionMode })
      this.#changed(chief, 'activity')
    })
  }

  /** Work can be read, or providers were found, so what was drawn before is out of date. */
  async announce(): Promise<void> {
    for (const chief of await this.chiefs.list()) this.#changed(chief, 'activity')
  }

  /** What `ari chief …`, `ari project ask` and a Chief's own launches use. */
  control(): NonNullable<ControlHost['chiefs']> {
    const deps = this.#deps
    return {
      get enabled() {
        return deps.enabled()
      },
      find: async (where) => {
        const chief =
          'sessionId' in where
            ? await this.chiefs.forSession(where.sessionId)
            : await this.chiefs.forProject(where.projectId)
        return chief && this.#current(chief)
      },
      list: () => this.list(),
      get: (chiefId) => this.#require(chiefId),
      open: (chiefId) => this.open(chiefId),
      create: async (input) => (await this.create(input)).chief,
      update: async (chiefId, patch) => (await this.update(chiefId, patch)).chief,
      remove: (chiefId) => this.remove(chiefId),
    }
  }
}
