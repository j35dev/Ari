import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { isHiddenProjectId } from '@ari/contracts/helm'
import { attachmentRefSchema } from '@ari/contracts/attachments'
import type { Command, CommandReceipt } from '@ari/contracts/commands'
import type { JournalEvent } from '@ari/contracts/events'
import type { Project } from '@ari/contracts/project'
import type { SessionCreateParams } from '@ari/contracts/rpc'
import type { Session } from '@ari/contracts/session'
import {
  COWORK_TEXT_MAX,
  COWORK_RECAP_MAX,
  coworkAgentSetupSchema,
  coworkRunFinished,
  coworkTaskLabel,
  type CoworkAgentOptions,
  type CoworkAgentSetup,
  type CoworkFile,
  type CoworkMessage,
  type CoworkOp,
  type CoworkOpResults,
  type CoworkRecap,
  type CoworkRun,
  type CoworkSessionLink,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { finalAssistantText, pendingCompletions } from '@ari/engine/delegation-state'
import type { SessionReadModel } from '@ari/engine/projection'
import { createLogger } from '@ari/shared/logger'
import type { CoworkFiles } from './cowork-files'
import {
  CONTEXT_MESSAGES,
  activityOf,
  agentPrompt,
  forTeammates,
  leadPrompt,
  readPlan,
  receiptOf,
  recapPrompt,
} from './cowork-prompts'

const log = createLogger('desktop:cowork-agents')

/** Teammates see what an agent is doing at most this often. */
const ACTIVITY_MS = 4_000
/** Journal events arrive in bursts; one look at the session covers a burst. */
const SETTLE_MS = 250
const RECAP_THREADS = 8
/** Files from earlier in the thread an agent is given, newest first. */
const CONTEXT_FILES = 10
const CONTEXT_FILE_BYTES = 40 * 1024 * 1024

const runKind = z.enum(['agent', 'lead'])
const recordSchema = z.object({
  teamId: z.string(),
  runId: z.string(),
  threadId: z.string(),
  kind: runKind,
  sessionId: z.string(),
  /** The turn that was last in the session when this was sent; the answer comes after it. */
  afterTurnId: z.string().nullable(),
  startedAt: z.number(),
  /** What was sent to the session, to take it back while it still waits in the queue. */
  text: z.string(),
  attachments: z.array(attachmentRefSchema).default([]),
  /** The worktree's content before the run, to count what it changed. */
  tree: z.string().nullable(),
})
type RunRecord = z.infer<typeof recordSchema>

const stateSchema = z.object({
  version: z.literal(1),
  setups: z.record(z.string(), coworkAgentSetupSchema),
  sessions: z.array(
    z.object({
      teamId: z.string(),
      threadId: z.string(),
      kind: runKind,
      sessionId: z.string(),
    }),
  ),
  runs: z.array(recordSchema),
})
type State = z.infer<typeof stateSchema>

export interface CoworkAgentsDeps {
  path: string
  machine: string
  snapshot(teamId: string): CoworkSnapshot | null
  op<O extends CoworkOp>(teamId: string, body: O): Promise<CoworkOpResults[O['op']]>
  store: {
    loadExisting(sessionId: string): Promise<SessionReadModel | null>
    subscribe(listener: (event: JournalEvent) => void): () => void
  }
  dispatch(command: Command): Promise<CommandReceipt>
  createSession(
    params: SessionCreateParams,
    selection: { sessionId: string },
  ): Promise<{ sessionId: string }>
  /** Delegated children the session is still waiting for. */
  workingChildren(sessionId: string): Promise<number>
  workspace(session: Session): Promise<string | null>
  projects(): Promise<readonly Project[]>
  /** The folder's `origin` remote, if it has one. */
  remote(path: string): Promise<string | null>
  /** Names for the agent and model as people know them. */
  describe(setup: CoworkAgentSetup): { name: string; model: string | null }
  defaults(): Promise<Omit<CoworkAgentSetup, 'localProjectId'>>
  /** The folder's content as a git tree, or null outside a repository. */
  tree(path: string): Promise<string | null>
  changed(path: string, from: string, to: string): Promise<{ additions: number; deletions: number }>
  onLinks(links: CoworkSessionLink[]): void
  files: Pick<CoworkFiles, 'mine' | 'hand' | 'attachments'>
}

/** Allowed here: exactly what was typed or read on this machine, and nothing the server adds. */
interface Request {
  prompt: string
  files: readonly CoworkFile[]
}

/**
 * Azure DevOps spells one repository three ways: `dev.azure.com/org/proj/_git/repo`,
 * `org.visualstudio.com/proj/_git/repo` and, over SSH, `ssh.dev.azure.com:v3/org/proj/repo`.
 * All become `dev.azure.com/org/proj/repo`; anything else is left alone.
 */
function azureKey(host: string, path: string): string | null {
  let parts = path.split('/').map((part) => {
    try {
      return decodeURIComponent(part)
    } catch {
      return part
    }
  })
  let org: string | undefined
  if (host === 'ssh.dev.azure.com' || host === 'vs-ssh.visualstudio.com') {
    if (parts[0] !== 'v3' || parts.length !== 4) return null
    return ['dev.azure.com', ...parts.slice(1)].join('/')
  }
  if (host === 'dev.azure.com') {
    org = parts[0]
    parts = parts.slice(1)
  } else if (host.endsWith('.visualstudio.com')) {
    org = host.slice(0, -'.visualstudio.com'.length)
    if (parts[0] === 'defaultcollection') parts = parts.slice(1)
  } else return null
  // `_git/_optimized/repo` and `_git/_full/repo` are the same repository.
  parts = parts.filter((part) => part !== '_optimized' && part !== '_full')
  const git = parts.indexOf('_git')
  if (!org || git < 0 || git > 1 || parts.length !== git + 2) return null
  const repo = parts[git + 1] ?? ''
  // `org/_git/repo` is the repository named after its project.
  const project = git === 1 ? (parts[0] ?? '') : repo
  return ['dev.azure.com', org, project, repo].join('/')
}

/** `git@github.com:acme/web.git`, `https://github.com/acme/web` → `github.com/acme/web`. */
export function repoKey(remote: string | null | undefined): string | null {
  if (!remote) return null
  const match = /^(?:[a-z+]+:\/\/)?(?:[^@/]+@)?([^/:]+)(?::\d+)?[/:](.+)$/i.exec(remote.trim())
  if (!match) return null
  const host = (match[1] ?? '').toLowerCase()
  const path = (match[2] ?? '')
    .replace(/\/+$/, '')
    .replace(/\.git$/i, '')
    .toLowerCase()
  const azure = azureKey(host, path)
  if (azure) return azure
  return path.includes('/') ? `${host}/${path}` : null
}

function setupKey(teamId: string, projectId: string): string {
  return `${teamId}:${projectId}`
}

/**
 * Whether a thread's session can carry on under this setup. A session keeps the
 * provider it started with, so another provider means another session.
 */
function fits(session: Session, setup: CoworkAgentSetup): boolean {
  return (
    !session.archived &&
    session.projectId === setup.localProjectId &&
    session.driverKind === setup.driverKind
  )
}

/**
 * Runs this person's agents for their teams, as ordinary Ari sessions.
 *
 * The rule that matters: nothing a server sends can start an agent. A run
 * starts only when this Ari's own user typed the request here, or read a
 * teammate's request and allowed it, and then it is given the text and files
 * they sent or saw rather than what the server says they were.
 */
export class CoworkAgents {
  readonly #deps: CoworkAgentsDeps
  #state: State = { version: 1, setups: {}, sessions: [], runs: [] }
  #loaded: Promise<void> | null = null
  #saving: Promise<void> = Promise.resolve()
  #off: (() => void) | null = null
  /** Runs allowed here and waiting for the session's current work to end. */
  readonly #queue = new Map<string, { teamId: string; run: CoworkRun; request: Request }[]>()
  /** Threads whose next run is being set up, before it has a record. */
  readonly #beginning = new Set<string>()
  readonly #looking = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #checks = new Map<string, Promise<void>>()
  readonly #activity = new Map<string, { text: string; at: number }>()
  readonly #reported = new Map<string, 'running' | 'waiting'>()
  readonly #recovered = new Set<string>()
  #recap: Promise<CoworkRecap> | null = null

  constructor(deps: CoworkAgentsDeps) {
    this.#deps = deps
  }

  start(): Promise<void> {
    this.#loaded ??= (async () => {
      try {
        const parsed = stateSchema.safeParse(JSON.parse(await readFile(this.#deps.path, 'utf8')))
        if (parsed.success) this.#state = parsed.data
      } catch {
        // Nothing has run for a team yet.
      }
      this.#off = this.#deps.store.subscribe((event) => this.#observe(event))
      this.#deps.onLinks(this.links())
    })()
    return this.#loaded
  }

  dispose(): void {
    this.#off?.()
    for (const timer of this.#looking.values()) clearTimeout(timer)
    this.#looking.clear()
  }

  #save(): Promise<void> {
    this.#saving = this.#saving
      .catch(() => undefined)
      .then(async () => {
        await mkdir(dirname(this.#deps.path), { recursive: true })
        const tmp = `${this.#deps.path}.${randomUUID()}.tmp`
        await writeFile(tmp, JSON.stringify(this.#state, null, 2), { mode: 0o600 })
        await rename(tmp, this.#deps.path)
      })
    return this.#saving
  }

  links(): CoworkSessionLink[] {
    return this.#state.sessions.map(({ teamId, threadId, kind, sessionId }) => ({
      teamId,
      threadId,
      kind,
      sessionId,
    }))
  }

  // ── where this machine's agent works ──

  async options(teamId: string, projectId: string): Promise<CoworkAgentOptions> {
    await this.start()
    const project = this.#deps.snapshot(teamId)?.projects.find((entry) => entry.id === projectId)
    const [projects, defaults] = await Promise.all([this.#localProjects(), this.#deps.defaults()])
    const wanted = repoKey(project?.repo)
    let local: Project | undefined
    if (wanted) {
      const remotes = await Promise.all(
        projects.map(async (entry) => repoKey(await this.#deps.remote(entry.path))),
      )
      local = projects[remotes.indexOf(wanted)]
    }
    local ??= projects.find((entry) => entry.name.toLowerCase() === project?.name.toLowerCase())
    const saved = this.#state.setups[setupKey(teamId, projectId)]
    return {
      setup: saved && projects.some((entry) => entry.id === saved.localProjectId) ? saved : null,
      suggested: local
        ? {
            localProjectId: local.id,
            driverKind: local.defaultAgent?.driverKind ?? defaults.driverKind,
            modelId: local.defaultAgent ? local.defaultAgent.modelId : defaults.modelId,
            effort: local.defaultAgent ? (local.defaultAgent.effort ?? null) : defaults.effort,
            // Teammates can ask for this work, so full access is a choice, never the default.
            permissionMode:
              defaults.permissionMode === 'full' ? 'allow-edits' : defaults.permissionMode,
          }
        : null,
      projects: projects.map(({ id, name, path }) => ({ id, name, path })),
    }
  }

  async saveSetup(
    teamId: string,
    projectId: string,
    setup: CoworkAgentSetup,
  ): Promise<CoworkAgentSetup> {
    await this.start()
    if (!(await this.#localProjects()).some((project) => project.id === setup.localProjectId))
      throw new Error('That folder is no longer a project in Ari.')
    this.#state.setups[setupKey(teamId, projectId)] = setup
    await this.#save()
    await this.#retune(teamId, projectId, setup)
    return setup
  }

  /** Threads already under way take the new model, effort and permission too. */
  async #retune(teamId: string, projectId: string, setup: CoworkAgentSetup): Promise<void> {
    const threads = new Set(
      this.#deps
        .snapshot(teamId)
        ?.threads.filter((thread) => thread.projectId === projectId)
        .map((thread) => thread.id),
    )
    for (const entry of this.#state.sessions) {
      if (entry.teamId !== teamId || !threads.has(entry.threadId)) continue
      const session = (await this.#deps.store.loadExisting(entry.sessionId))?.session
      if (!session || !fits(session, setup)) continue
      await this.#deps.dispatch({
        type: 'session.update',
        sessionId: session.id,
        modelId: setup.modelId,
        effort: setup.effort,
        ...(entry.kind === 'lead' ? {} : { permissionMode: setup.permissionMode }),
      })
    }
  }

  async #localProjects(): Promise<Project[]> {
    return (await this.#deps.projects()).filter(
      (project) => project.status === 'ok' && !isHiddenProjectId(project.id),
    )
  }

  #setup(teamId: string, threadId: string): CoworkAgentSetup {
    const snapshot = this.#deps.snapshot(teamId)
    const thread = snapshot?.threads.find((entry) => entry.id === threadId)
    const project = snapshot?.projects.find((entry) => entry.id === thread?.projectId)
    const setup = project ? this.#state.setups[setupKey(teamId, project.id)] : undefined
    if (!setup) {
      throw new Error(
        `Choose the folder your agent uses for ${project?.name ?? 'this project'} first.`,
      )
    }
    return setup
  }

  // ── starting work ──

  /**
   * An operation the user just did here. Any of their own agents it called on
   * start straight away, with the text they typed.
   */
  async asked(
    teamId: string,
    body: CoworkOp,
    result: unknown,
    before: CoworkSnapshot | null,
  ): Promise<void> {
    const me = before?.me
    if (!me || (body.op !== 'message.send' && body.op !== 'task.start')) return
    const runs = (result as { runs?: CoworkRun[] }).runs ?? []
    const asks =
      body.op === 'task.start'
        ? [{ ownerId: body.ownerId, kind: 'agent' as const }]
        : body.agent
          ? []
          : (body.ask ?? [])
    const prompt = body.op === 'task.start' ? this.#taskPrompt(before, body.taskId) : body.text
    if (!prompt) return
    const files = body.op === 'message.send' ? this.#deps.files.mine(teamId, body.files ?? []) : []
    for (const kind of runKind.options) {
      // At most what was asked for here, whatever the server answered with.
      if (!asks.some((ask) => ask.ownerId === me && ask.kind === kind)) continue
      const run = runs.find(
        (entry) =>
          entry.ownerId === me &&
          entry.askedBy === me &&
          entry.kind === kind &&
          entry.status === 'asked',
      )
      if (!run) continue
      await this.#allow(teamId, run, { prompt, files }).catch((error: unknown) => {
        // It stays asked, and the thread offers to set the agent up and run it.
        log.info('team run not started', { reason: String(error) })
      })
    }
  }

  #taskPrompt(snapshot: CoworkSnapshot, taskId: string): string | null {
    const task = snapshot.tasks.find((entry) => entry.id === taskId)
    const project = snapshot.projects.find((entry) => entry.id === task?.projectId)
    if (!task || !project) return null
    return [`Please take ${coworkTaskLabel(project, task)}: ${task.title}`, task.notes]
      .filter(Boolean)
      .join('\n\n')
  }

  /** The owner answered a request that was waiting for them. */
  async answer(
    teamId: string,
    runId: string,
    allow: boolean,
    prompt: string,
    files: readonly CoworkFile[] = [],
  ): Promise<void> {
    await this.start()
    const snapshot = this.#deps.snapshot(teamId)
    const run = snapshot?.runs.find((entry) => entry.id === runId)
    if (!run || run.ownerId !== snapshot?.me) throw new Error('That request is gone.')
    if (run.status !== 'asked') throw new Error('That request was already answered.')
    if (!allow) {
      await this.#deps.op(teamId, { op: 'run.update', runId, status: 'declined' })
      return
    }
    await this.#allow(teamId, run, { prompt, files })
  }

  async #allow(teamId: string, run: CoworkRun, request: Request): Promise<void> {
    await this.start()
    const setup = this.#setup(teamId, run.threadId)
    const { name, model } = this.#deps.describe(setup)
    await this.#deps.op(teamId, {
      op: 'run.claim',
      runId: run.id,
      agent: {
        name: run.kind === 'lead' ? 'Aria' : name.slice(0, 60),
        ...(model ? { model: model.slice(0, 80) } : {}),
        machine: this.#deps.machine.slice(0, 80),
      },
    })
    const key = `${teamId}:${run.threadId}:${run.kind}`
    const waiting = this.#queue.get(key) ?? []
    waiting.push({ teamId, run, request })
    this.#queue.set(key, waiting)
    await this.#pump(key)
  }

  /** Starts the next allowed run of a thread once its session is free; one at a time, in order. */
  async #pump(key: string): Promise<void> {
    const next = this.#queue.get(key)?.[0]
    if (!next) return
    const { teamId, run } = next
    const busy =
      this.#beginning.has(key) ||
      this.#state.runs.some(
        (entry) =>
          entry.teamId === teamId && entry.threadId === run.threadId && entry.kind === run.kind,
      )
    if (busy) {
      this.#tell(teamId, run.id, 'Waiting for its current work')
      return
    }
    this.#queue.get(key)?.shift()
    const latest = this.#deps.snapshot(teamId)?.runs.find((entry) => entry.id === run.id)
    if (latest && coworkRunFinished(latest)) return this.#pump(key)
    this.#beginning.add(key)
    let failed = false
    try {
      await this.#begin(teamId, run, next.request)
    } catch (error) {
      failed = true
      log.warn('team run failed to start', { error: String(error) })
      this.#state.runs = this.#state.runs.filter((entry) => entry.runId !== run.id)
      await this.#save()
      await this.#finish(teamId, run.id, 'failed', 'The agent could not start').catch(
        () => undefined,
      )
    } finally {
      this.#beginning.delete(key)
    }
    if (failed) await this.#pump(key)
    // Someone may have called it off while it was being set up.
    const now = this.#deps.snapshot(teamId)?.runs.find((entry) => entry.id === run.id)
    if (now) await this.runChanged(teamId, now)
  }

  async #begin(teamId: string, run: CoworkRun, { prompt, files }: Request): Promise<void> {
    const snapshot = this.#deps.snapshot(teamId)
    if (!snapshot) throw new Error('The team is not loaded.')
    const setup = this.#setup(teamId, run.threadId)
    const { messages } = await this.#deps.op(teamId, {
      op: 'messages.page',
      threadId: run.threadId,
      limit: CONTEXT_MESSAGES,
    })
    const session = await this.#session(teamId, run, setup, snapshot)
    const model = await this.#deps.store.loadExisting(session.id)
    const path = await this.#deps.workspace(session)
    const earlier = messages.filter((message) => message.id !== run.messageId)
    const handed = await this.#deps.files.hand(teamId, files, path)
    const attachments = await this.#deps.files.attachments(teamId, files)
    const paths = await this.#handEarlier(teamId, earlier, path)
    const input = {
      snapshot,
      threadId: run.threadId,
      askedBy: run.askedBy,
      prompt,
      messages: earlier,
      files: handed,
      paths,
      taskId: run.taskId,
    }
    const text = run.kind === 'lead' ? leadPrompt(input) : agentPrompt(input)
    const record: RunRecord = {
      teamId,
      runId: run.id,
      threadId: run.threadId,
      kind: run.kind,
      sessionId: session.id,
      afterTurnId: model?.activeTurnId ?? model?.lastTurn?.turnId ?? null,
      startedAt: Date.now(),
      text,
      attachments,
      tree: path && run.kind === 'agent' ? await this.#deps.tree(path).catch(() => null) : null,
    }
    this.#state.runs.push(record)
    await this.#save()
    const receipt = await this.#deps.dispatch({
      type: 'message.enqueue',
      sessionId: session.id,
      text,
      attachments,
    })
    if (!receipt.accepted) throw new Error(receipt.reason ?? 'The session refused the request.')
    this.#look(session.id)
  }

  /**
   * Files from earlier in the thread, so "the mockup above" means something.
   * They are background: one that cannot be fetched does not hold the work up.
   */
  async #handEarlier(
    teamId: string,
    messages: readonly CoworkMessage[],
    folder: string | null,
  ): Promise<Map<string, string>> {
    const paths = new Map<string, string>()
    let bytes = 0
    for (const file of messages.toReversed().flatMap((message) => message.files ?? [])) {
      if (paths.size >= CONTEXT_FILES) break
      if (bytes + file.size > CONTEXT_FILE_BYTES) continue
      bytes += file.size
      try {
        const [handed] = await this.#deps.files.hand(teamId, [file], folder)
        if (handed) paths.set(file.id, handed.path)
      } catch (error) {
        log.info('team file not fetched for an agent', { error: String(error) })
      }
    }
    return paths
  }

  /** The session that answers in this thread: the one already there, or a new one. */
  async #session(
    teamId: string,
    run: CoworkRun,
    setup: CoworkAgentSetup,
    snapshot: CoworkSnapshot,
  ): Promise<Session> {
    const title =
      snapshot.threads.find((entry) => entry.id === run.threadId)?.title ?? 'Team thread'
    const known = this.#state.sessions.find(
      (entry) =>
        entry.teamId === teamId && entry.threadId === run.threadId && entry.kind === run.kind,
    )
    if (known) {
      const session = (await this.#deps.store.loadExisting(known.sessionId))?.session
      if (session && fits(session, setup)) return session
      this.#state.sessions = this.#state.sessions.filter((entry) => entry !== known)
    }
    const session = await this.#create(
      setup,
      run.kind === 'lead' ? `Aria · ${title}` : title,
      run.kind,
    )
    this.#state.sessions.push({
      teamId,
      threadId: run.threadId,
      kind: run.kind,
      sessionId: session.id,
    })
    await this.#save()
    this.#deps.onLinks(this.links())
    return session
  }

  async #create(setup: CoworkAgentSetup, title: string, kind: 'agent' | 'lead'): Promise<Session> {
    const create = (workspaceMode: 'isolated' | 'shared') =>
      this.#deps.createSession(
        {
          projectId: setup.localProjectId,
          title,
          driverKind: setup.driverKind,
          modelId: setup.modelId,
          ...(setup.effort ? { effort: setup.effort } : {}),
          // Aria only reads, so she never gets more than "ask first".
          permissionMode: kind === 'lead' ? 'ask' : setup.permissionMode,
          workspaceMode,
        },
        { sessionId: `sess_${Date.now().toString(36)}_${randomUUID().slice(0, 6)}` },
      )
    // An agent gets its own worktree, so team work never touches what is open
    // in the folder. A folder without Git has no worktrees to give.
    const { sessionId } =
      kind === 'lead'
        ? await create('shared')
        : await create('isolated').catch((error: unknown) => {
            if ((error as { code?: unknown }).code !== 'workspace_not_git') throw error
            return create('shared')
          })
    const session = (await this.#deps.store.loadExisting(sessionId))?.session
    if (!session) throw new Error('The session was not created.')
    return session
  }

  // ── following it ──

  #observe(event: JournalEvent): void {
    const records = this.#state.runs.filter((entry) => entry.sessionId === event.sessionId)
    if (records.length === 0) return
    if (event.type === 'assistant.parts.appended') {
      const text = activityOf(event.parts)
      const record = records[0]
      if (text && record) this.#tell(record.teamId, record.runId, text)
      return
    }
    this.#look(event.sessionId)
  }

  #tell(teamId: string, runId: string, text: string): void {
    const last = this.#activity.get(runId)
    if (last && (last.text === text || Date.now() - last.at < ACTIVITY_MS)) return
    this.#activity.set(runId, { text, at: Date.now() })
    void this.#deps.op(teamId, { op: 'run.update', runId, activity: text }).catch(() => undefined)
  }

  #look(sessionId: string): void {
    if (this.#looking.has(sessionId)) return
    this.#looking.set(
      sessionId,
      setTimeout(() => {
        this.#looking.delete(sessionId)
        for (const record of this.#state.runs.filter((entry) => entry.sessionId === sessionId))
          void this.#check(record)
      }, SETTLE_MS),
    )
  }

  /** One check per run at a time, so an answer is never posted twice. */
  #check(record: RunRecord, recovering = false): Promise<void> {
    const next = (this.#checks.get(record.runId) ?? Promise.resolve())
      .then(() => this.#settle(record, recovering))
      .catch((error: unknown) => {
        // Offline, most likely: `online` looks again when the team is back.
        log.warn('team run could not be reported', { error: String(error) })
      })
    this.#checks.set(record.runId, next)
    return next
  }

  async #settle(record: RunRecord, recovering: boolean): Promise<void> {
    if (!this.#state.runs.includes(record)) return
    const { teamId, runId } = record
    const model = await this.#deps.store.loadExisting(record.sessionId)
    if (!model?.session) return this.#end(record, 'failed', 'The session was deleted')
    if (model.activeTurnId !== null) {
      const status =
        model.pendingApprovals.length + model.pendingInputs.length > 0 ? 'waiting' : 'running'
      if ((this.#reported.get(runId) ?? 'running') !== status) {
        await this.#deps.op(teamId, { op: 'run.update', runId, status })
        this.#reported.set(runId, status)
      }
      return
    }
    const turn = model.lastTurn
    if (!turn || turn.turnId === record.afterTurnId) {
      // Sent but never begun. Normal for a moment; after a restart it is the end.
      if (recovering && model.queuedMessages.length === 0)
        await this.#end(record, 'failed', 'Ari closed before this started')
      return
    }
    if (turn.stopReason === 'interrupted') return this.#end(record, 'stopped', 'Stopped in Ari')
    if (model.queuedMessages.length > 0) return
    if (
      pendingCompletions(model).length > 0 ||
      (await this.#deps.workingChildren(record.sessionId)) > 0
    )
      return
    // The provider's own words can hold paths or account details; those stay here.
    if (turn.stopReason === 'error') return this.#end(record, 'failed', 'The agent hit an error')
    await this.#post(record, model, turn.settledAt)
    await this.#drop(runId)
  }

  async #post(record: RunRecord, model: SessionReadModel, settledAt: number): Promise<void> {
    const { teamId, runId, threadId } = record
    const snapshot = this.#deps.snapshot(teamId)
    const run = snapshot?.runs.find((entry) => entry.id === runId)
    if (!snapshot || !run) throw new Error('The team is not loaded.')
    if (coworkRunFinished(run)) return
    const said = forTeammates(
      finalAssistantText(model, model.lastTurn?.turnId, COWORK_TEXT_MAX - 10).text,
    )
    const { text, plan } =
      record.kind === 'lead' ? readPlan(said, snapshot) : { text: said, plan: null }
    const receipt =
      record.kind === 'agent' && model.session
        ? receiptOf(
            model.messages.slice(
              record.afterTurnId === null
                ? 0
                : model.messages.findLastIndex((entry) => entry.turnId === record.afterTurnId) + 1,
            ),
            {
              durationMs: settledAt - record.startedAt,
              diff: await this.#diff(record, model.session),
            },
            model.session.workspace?.kind === 'managed-worktree'
              ? model.session.workspace.branch
              : null,
          )
        : null
    await this.#deps.op(teamId, {
      op: 'message.send',
      threadId,
      runId,
      text: text || 'Done.',
      agent: run.agent ?? { name: 'Agent' },
      ...(receipt ? { receipt } : {}),
      ...(plan ? { plan } : {}),
    })
  }

  async #diff(
    record: RunRecord,
    session: Session,
  ): Promise<{ additions: number; deletions: number } | null> {
    if (!record.tree) return null
    try {
      const path = await this.#deps.workspace(session)
      const now = path ? await this.#deps.tree(path) : null
      return path && now ? await this.#deps.changed(path, record.tree, now) : null
    } catch {
      return null
    }
  }

  async #end(record: RunRecord, status: 'failed' | 'stopped', note: string): Promise<void> {
    await this.#finish(record.teamId, record.runId, status, note)
    await this.#drop(record.runId)
  }

  async #finish(
    teamId: string,
    runId: string,
    status: 'failed' | 'stopped',
    note: string,
  ): Promise<void> {
    const run = this.#deps.snapshot(teamId)?.runs.find((entry) => entry.id === runId)
    if (run && coworkRunFinished(run)) return
    await this.#deps.op(teamId, { op: 'run.update', runId, status, note })
  }

  async #drop(runId: string): Promise<void> {
    const record = this.#state.runs.find((entry) => entry.runId === runId)
    this.#activity.delete(runId)
    this.#reported.delete(runId)
    this.#checks.delete(runId)
    if (!record) return
    this.#state.runs = this.#state.runs.filter((entry) => entry !== record)
    await this.#save()
    await this.#pump(`${record.teamId}:${record.threadId}:${record.kind}`)
  }

  // ── what the team tells us ──

  /** A run changed on the server: someone may have called ours off. */
  async runChanged(teamId: string, run: CoworkRun): Promise<void> {
    // A finished run we still hold was ended by someone else, or ended while we
    // were away. Our own endings are dropped as they are sent.
    if (run.status !== 'stopped' && run.status !== 'failed') return
    const record = this.#state.runs.find(
      (entry) => entry.teamId === teamId && entry.runId === run.id,
    )
    if (!record) return
    await this.#halt(record)
    await this.#drop(run.id)
  }

  /** Takes a run's request back out of the queue, or interrupts the turn working on it. */
  async #halt(record: RunRecord): Promise<void> {
    const model = await this.#deps.store.loadExisting(record.sessionId)
    const { sessionId, text, attachments } = record
    if (model?.queuedMessages.some((message) => message.text === text))
      await this.#deps.dispatch({ type: 'message.dequeue', sessionId, text, attachments })
    else if (model?.activeTurnId) await this.#deps.dispatch({ type: 'turn.interrupt', sessionId })
  }

  /** The team is connected again: report what finished meanwhile, and what never will. */
  async online(teamId: string): Promise<void> {
    await this.start()
    const snapshot = this.#deps.snapshot(teamId)
    if (!snapshot) return
    const recovering = !this.#recovered.has(teamId)
    this.#recovered.add(teamId)
    for (const record of this.#state.runs.filter((entry) => entry.teamId === teamId)) {
      const run = snapshot.runs.find((entry) => entry.id === record.runId)
      if (run && coworkRunFinished(run)) await this.runChanged(teamId, run)
      else await this.#check(record, recovering)
    }
    if (!recovering) return
    // Allowed here before Ari closed, but still waiting its turn: the wait was
    // only in memory, so it will never begin.
    const held = new Set(
      [...this.#queue.values(), this.#state.runs.map((run) => ({ run: { id: run.runId } }))]
        .flat()
        .map((entry) => entry.run.id),
    )
    for (const run of snapshot.runs) {
      if (run.ownerId !== snapshot.me || (run.status !== 'running' && run.status !== 'waiting'))
        continue
      if (run.agent?.machine !== this.#deps.machine.slice(0, 80) || held.has(run.id)) continue
      const threadKey = `${teamId}:${run.threadId}:${run.kind}`
      if (this.#beginning.has(threadKey)) continue
      await this.#finish(teamId, run.id, 'failed', 'Ari closed before this started')
    }
  }

  /** Forgets a team's runs; its sessions stay, as ordinary sessions. */
  async left(teamId: string): Promise<void> {
    await this.start()
    for (const record of this.#state.runs.filter((entry) => entry.teamId === teamId))
      await this.#halt(record)
    this.#state.runs = this.#state.runs.filter((entry) => entry.teamId !== teamId)
    this.#state.sessions = this.#state.sessions.filter((entry) => entry.teamId !== teamId)
    for (const key of Object.keys(this.#state.setups))
      if (key.startsWith(`${teamId}:`)) delete this.#state.setups[key]
    await this.#save()
    this.#deps.onLinks(this.links())
  }

  // ── recap ──

  /** Has this person's agent write up where the team stands, and shares it. */
  recap(teamId: string): Promise<CoworkRecap> {
    this.#recap ??= this.#writeRecap(teamId).finally(() => {
      this.#recap = null
    })
    return this.#recap
  }

  async #writeRecap(teamId: string): Promise<CoworkRecap> {
    await this.start()
    const snapshot = this.#deps.snapshot(teamId)
    if (!snapshot) throw new Error('The team is not connected yet.')
    const projectId = snapshot.projects.find(
      (project) => this.#state.setups[setupKey(teamId, project.id)],
    )?.id
    const setup = projectId ? this.#state.setups[setupKey(teamId, projectId)] : undefined
    if (!setup) throw new Error('Set up your agent for one of the team’s projects first.')
    const recent = snapshot.threads
      .filter((thread) => !thread.archived)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .slice(0, RECAP_THREADS)
    const threads = await Promise.all(
      recent.map(async (thread) => ({
        title: thread.title,
        messages: (
          await this.#deps.op(teamId, { op: 'messages.page', threadId: thread.id, limit: 10 })
        ).messages,
      })),
    )
    const session = await this.#create(setup, `Aria · ${snapshot.team.name} recap`, 'lead')
    const done = this.#turnEnd(session.id)
    const receipt = await this.#deps.dispatch({
      type: 'message.enqueue',
      sessionId: session.id,
      text: recapPrompt(snapshot, threads),
      attachments: [],
    })
    if (!receipt.accepted) throw new Error('Aria could not start the recap.')
    const text = forTeammates(await done)
    // It has served its purpose; it stays readable under archived sessions.
    void this.#deps.dispatch({ type: 'session.update', sessionId: session.id, archived: true })
    if (!text) throw new Error('Aria had nothing to say. Try again in a moment.')
    return this.#deps.op(teamId, { op: 'recap.set', text: text.slice(0, COWORK_RECAP_MAX) })
  }

  #turnEnd(sessionId: string): Promise<string> {
    return new Promise((resolve, reject) => {
      const off = this.#deps.store.subscribe((event) => {
        if (event.sessionId !== sessionId || event.type !== 'turn.settled') return
        off()
        if (event.stopReason !== 'completed') {
          reject(new Error('Aria stopped before the recap was finished.'))
          return
        }
        this.#deps.store
          .loadExisting(sessionId)
          .then((model) =>
            resolve(model ? finalAssistantText(model, event.turnId, COWORK_RECAP_MAX).text : ''),
          )
          .catch(reject)
      })
    })
  }
}
