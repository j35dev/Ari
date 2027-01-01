/* eslint-disable @typescript-eslint/require-await, require-yield -- Stand-ins for interfaces that are asynchronous, as in the test files. */
import { execFileSync } from 'node:child_process'
import { generateKeyPairSync, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { expect, vi } from 'vitest'
import {
  delegationSettingsSchema,
  type ControlMethod,
  type DelegationSettings,
} from '@ari/contracts/agent-control'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type { MachineRoute } from '@ari/contracts/machines'
import type { Project } from '@ari/contracts/project'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import { onMachine, type ControlMachines } from '@ari/engine/control-machines'
import { ManagedWorkspaces } from '@ari/engine/git'
import { SessionStore } from '@ari/engine/session-store'
import {
  UNKNOWN_PROVIDER_CAPABILITIES,
  type AdapterSession,
  type ProviderAdapter,
} from '@ari/providers/driver'
import { DriverRegistry } from '@ari/providers/registry'
import type { GatewayClientOptions } from '@ari/remote-client'
import { createRemoteGateway, type RemoteGateway } from '@ari/remote-gateway/gateway'
import { PairingService } from '@ari/remote-gateway/pairing'
import { createHostRouteSigner } from '@ari/remote-gateway/route-auth'
import { startAgentRuntime } from '../agent-runtime'
import { Engine } from '../engine'
import { MachineAgents, type MachineAgentsDeps } from '../machine-agents'
import { MachineAgentsStore } from '../machine-agents-store'
import { MachinesService } from '../machines'
import { MachineNetwork } from '../machines-network'
import { RemoteAgents } from '../remote-agents'
import { createRemoteHost, type RemoteHostDeps } from '../remote-host'
import { repositoryIdentities } from '../remote-host-metadata'
import { aesGcmSecretBox } from '../secret-box'

export const PROJECT = 'project'
const REMOTE = 'https://github.com/Acme/Shared.git'
type Runtime = Awaited<ReturnType<typeof startAgentRuntime>>

export function git(cwd: string, ...args: string[]): string {
  return execFileSync('git', args, {
    cwd,
    windowsHide: true,
    encoding: 'utf8',
    env: {
      ...process.env,
      GIT_CONFIG_NOSYSTEM: '1',
      GIT_TERMINAL_PROMPT: '0',
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.test',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.test',
    },
  }).trim()
}

/** One turn of a fake agent: what it was told, and ways to act like one. */
export interface FakeTurn {
  session: AdapterSession
  /** What was asked, without what Ari puts around it. */
  prompt: string
  cwd: string
  ask(question: string): AsyncGenerator<AgentEvent, string>
  /** Resolves when somebody stops the turn. */
  stopped: Promise<void>
  /** What joined the turn while it ran. */
  notes: string[]
}
export type FakeAgent = (turn: FakeTurn) => AsyncGenerator<AgentEvent, string | void>

function driver(agent: () => FakeAgent) {
  return {
    kind: 'codex' as const,
    create: async (session: AdapterSession): Promise<ProviderAdapter> => {
      const answers = new Map<string, (value: string) => void>()
      let stop!: () => void
      const stopped = new Promise<void>((done) => {
        stop = done
      })
      let questions = 0
      const turn: FakeTurn = {
        session,
        prompt: session.prompt,
        cwd: session.workspacePath,
        stopped,
        notes: [],
        async *ask(question) {
          const inputId = `question-${++questions}-${session.sessionId}`
          const answer = new Promise<string>((done) => answers.set(inputId, done))
          yield { type: 'input-requested', inputId, prompt: question, choicesJson: null }
          return Promise.race([answer, stopped.then(() => 'stopped')])
        },
      }
      async function* run(): AsyncGenerator<AgentEvent> {
        const report = yield* agent()(turn)
        if (report) yield { type: 'text-delta', text: report }
        yield { type: 'done' }
      }
      return {
        capabilities: () => ({
          ...UNKNOWN_PROVIDER_CAPABILITIES,
          liveResponses: 'approvals-and-input',
          steering: 'live',
        }),
        start: run,
        steer: async (text) => {
          turn.notes.push(text)
          return true
        },
        respondInput: (id, value) => answers.get(id)?.(value),
        interrupt: stop,
        dispose: async () => stop(),
      }
    },
  }
}

async function repository(path: string, files: Record<string, string>): Promise<void> {
  await mkdir(path, { recursive: true })
  git(path, 'init', '-q', '-b', 'main')
  git(path, 'config', 'core.autocrlf', 'false')
  git(path, 'remote', 'add', 'origin', REMOTE)
  for (const [name, text] of Object.entries(files)) writeFileSync(join(path, name), text)
  git(path, 'add', '-A')
  git(path, 'commit', '-q', '-m', 'first', '--date', '2026-01-01T00:00:00Z')
}

/** What Ari runs on either side, without its window. */
class Side {
  store: SessionStore
  engine: Engine
  workspaces: ManagedWorkspaces
  runtime!: Runtime
  project: () => Promise<string | null>
  machines?: MachineAgents
  policy: DelegationSettings = delegationSettingsSchema.parse({ approvalMode: 'never' })

  constructor(
    readonly dir: string,
    readonly repo: string,
    agent: () => FakeAgent,
    machines?: (side: Side) => MachineAgents,
    /** What a machine has that is paired with others itself. */
    readonly further?: ControlMachines,
  ) {
    this.project = async () => this.repo
    this.store = new SessionStore({ storage: 'jsonl', rootDir: join(dir, 'sessions') })
    this.workspaces = new ManagedWorkspaces(join(dir, 'worktrees'), undefined, () => this.project())
    const registry = new DriverRegistry()
    registry.register(driver(agent))
    this.machines = machines?.(this)
    this.engine = new Engine({
      store: this.store,
      registry,
      publish: () => undefined,
      resolveWorkspace: async (id) => (id === PROJECT ? this.project() : dir),
      runtimeEnvironment: async (session) => this.runtime.environment(session),
      authorizeTurn: async (session) => this.runtime.authorizeTurn(session),
      git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
      ...(this.machines === undefined ? {} : { machines: this.machines }),
    })
  }

  async start(providers: RemoteModelCatalog['providers'] = []): Promise<void> {
    await this.engine.restoreMachineTurns()
    this.runtime = await startAgentRuntime({
      userData: this.dir,
      cliPath: resolve('resources/cli/ari.cjs'),
      executable: process.execPath,
      version: 'test',
      engine: this.engine,
      store: this.store,
      workspaces: this.workspaces,
      policy: () => this.policy,
      providers: async () =>
        providers.map(({ driverKind, models }) => ({
          driverKind,
          available: true,
          defaultModelId: null,
          models: models.map(({ id, label }) => ({ id, label })),
        })),
      projects: async () => [
        { projectId: PROJECT, name: 'Shared', path: this.repo, available: true },
      ],
      deliveryDelayMs: 10,
      ...(this.machines ?? this.further ? { machines: this.machines ?? this.further! } : {}),
      onDrop: async (id, reason) => {
        if (reason === 'release') await this.machines?.forgotten(id)
        const session = (await this.store.loadExisting(id))?.session
        if (reason === 'destroy' && onMachine(session)) await this.machines?.forget(session)
      },
    })
    await this.engine.recoverInterruptedTurns()
    await this.machines?.start()
    await this.engine.drainHeld()
  }

  async add(id: string, more: Partial<Session> = {}): Promise<Session> {
    const session: Session = {
      id,
      projectId: PROJECT,
      title: id,
      driverKind: 'codex',
      modelId: 'small',
      permissionMode: 'full',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      ...more,
    }
    await this.engine.createSession(session)
    return session
  }

  async call<T = Record<string, unknown>>(
    caller: string,
    method: ControlMethod,
    params: unknown,
    signal?: AbortSignal,
  ): Promise<T> {
    const answer = await this.runtime.service.invoke(caller, method, params, signal)
    if (!answer.ok) throw Object.assign(new Error(answer.error.message), answer.error)
    return answer.result as T
  }

  async close(): Promise<void> {
    await this.machines?.close()
    await this.runtime.close()
    await this.engine.shutdown()
    for (const row of await this.store.listSessions()) await this.store.closeJournal(row.id)
  }
}

/** Real HTTP to the gateway, which a test can cut. */
class CutNetwork extends MachineNetwork {
  cut = false
  /** Holds the answer to what was on its way when the line was cut, which is lost at once otherwise. */
  late: ((body: string) => Promise<void>) | undefined
  /** Called for each request, before it goes out; it may cut the line. */
  onRequest: (path: string, body: string) => void = () => undefined
  /** Loses the answer of a request that the host did carry out. */
  loseAnswer: (path: string, body: string) => boolean = () => false
  /** What a hostile machine makes of its answers. */
  rewrite: ((answer: string) => string) | undefined
  constructor() {
    super({ allowLoopback: true })
  }
  override async clientOptions(route: MachineRoute): Promise<GatewayClientOptions> {
    const options = await super.clientOptions(route)
    return {
      ...options,
      fetch: async (input, init) => {
        const url = new URL(
          typeof input === 'string' ? input : input instanceof URL ? input.href : input.url,
        )
        const body = typeof init?.body === 'string' ? init.body : ''
        this.onRequest(url.pathname, body)
        if (this.cut) throw new Error('The line is cut.')
        const lost = this.loseAnswer(url.pathname, body)
        const answer = await options.fetch!(input, init)
        if (this.cut && this.late) await this.late(body)
        else if (lost || this.cut) throw new Error('The line was cut.')
        if (!this.rewrite) return answer
        return new Response(this.rewrite(await answer.text()), {
          status: answer.status,
          headers: { 'content-type': answer.headers.get('content-type') ?? '' },
        })
      },
    }
  }
}

export interface FixtureOptions {
  /** What a fake agent does, by side; a PC one only takes note of what it is told. */
  there?: FakeAgent
  here?: FakeAgent
  files?: Record<string, string>
  /** Leaves the project off the host. */
  withoutProject?: boolean
  projects?: RemoteHostDeps['projects']
  /** A host from before agents could run for another computer. */
  old?: boolean
  models?: RemoteModelCatalog['providers']
  /** What the host could start agents on, if it let an agent of another computer. */
  further?: ControlMachines
  allow?: boolean
  timing?: MachineAgentsDeps['timing']
}

export const MODELS: RemoteModelCatalog['providers'] = [
  {
    driverKind: 'codex',
    available: true,
    installed: true,
    authStatus: 'authenticated',
    defaultModelId: 'small',
    models: [
      { id: 'small', label: 'Small' },
      { id: 'large', label: 'Large' },
    ],
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High' },
    ],
  },
]

/** A PC and a paired machine, each with a clone of one project. */
export async function pcAndMachine(root: string, options: FixtureOptions = {}) {
  const files = options.files ?? { 'readme.txt': 'hello\n', '.gitignore': '.env\n' }
  const pcRepo = join(root, 'pc', 'repo')
  const hostRepo = join(root, 'host', 'repo')
  await repository(pcRepo, files)
  await mkdir(join(root, 'host'), { recursive: true })
  git(root, 'clone', '-q', pcRepo, hostRepo)
  git(hostRepo, 'remote', 'set-url', 'origin', REMOTE)
  git(hostRepo, 'config', 'core.autocrlf', 'false')

  const told: { sessionId: string; text: string }[] = []
  let here: FakeAgent =
    options.here ??
    async function* () {
      // Takes note only.
    }
  let there: FakeAgent = options.there ?? (async function* () {
      return 'Done.'
    })

  // --- the machine -----------------------------------------------------------
  const project: Project = {
    id: 'their-project',
    name: 'Shared',
    path: hostRepo,
    status: 'ok',
    colorIndex: 0,
    createdAt: 1,
    lastOpenedAt: 0,
    open: true,
  }
  const projects = options.withoutProject ? [] : [project]
  let models = options.models ?? MODELS
  const pairing = new PairingService({ projectIds: () => projects.map(({ id }) => id) })
  const signer = createHostRouteSigner(
    'host-sandbox',
    generateKeyPairSync('ec', { namedCurve: 'prime256v1' }).privateKey,
  )
  const startHost = async (port = 0) => {
    const side = new Side(
      join(root, 'host', 'ari'),
      hostRepo,
      () => there,
      undefined,
      options.further,
    )
    side.project = async () => (projects.length > 0 ? hostRepo : null)
    await side.start(models)
    const agents = new RemoteAgents({
      dir: join(root, 'host', 'ari', 'agent-code'),
      store: side.store,
      engine: side.engine,
      workspaces: side.workspaces,
      projectPath: async (id) => projects.find((entry) => entry.id === id)?.path ?? null,
      destroy: async (id) => {
        if (side.engine.hasLiveTurn(id)) {
          await side.engine.dispatch({ type: 'turn.interrupt', sessionId: id })
          await side.engine.quiesce(id)
        }
        await side.runtime.revoke(id, 'destroy')
        await side.store.destroy(id)
        await side.runtime.release(id)
      },
      note: (id, messageId, text) => side.runtime.service.noteFromRemoteParent(id, messageId, text),
    })
    const host = createRemoteHost({
      engine: side.engine,
      store: side.store,
      pairing,
      driverKinds: ['codex'],
      defaultDriverKind: () => 'codex',
      defaultPermissionMode: () => 'full',
      mintSessionId: () => 'unused',
      hasProject: async (id) => projects.some((entry) => entry.id === id),
      listProjects: async () => projects.map(({ id, name }) => ({ id, name })),
      listModels: async () => models,
      effortsForModel: async (kind) =>
        models.find(({ driverKind }) => driverKind === kind)?.efforts ?? [],
      desktop: {
        projects: async () => projects,
        resources: async () => ({}),
        version: () => ({
          ariVersion: 'test',
          protocolVersion: 1,
          hostingMode: 'desktop',
          update: {
            supported: false,
            reason: null,
            availableVersion: null,
            stagedVersion: null,
            guidance: '',
          },
        }),
      } as never,
      ...(options.projects === undefined ? {} : { projects: options.projects }),
      ...(options.old ? {} : { agents }),
    })
    const origins: string[] = []
    let audience: string | null = null
    const gateway: RemoteGateway = await createRemoteGateway({
      host,
      pairing,
      port,
      allowedOrigins: () => origins,
      identity: { machineId: signer.hostId, name: 'sandbox', ariVersion: 'test' },
      routeAuthority: { signer, audience: () => audience, servedOrigins: () => origins },
    })
    audience = gateway.origin
    origins.push(gateway.origin)
    return { side, gateway }
  }
  let host = await startHost()
  const { origin } = host.gateway

  // --- the PC ----------------------------------------------------------------
  const network = new CutNetwork()
  const box = aesGcmSecretBox(randomBytes(32))
  const saved = new MachineAgentsStore(join(root, 'pc', 'ari', 'machines', 'agents.json'))
  const reached: string[] = []
  let cloneUrl: string | null = REMOTE
  const startPc = () => {
    let agents: MachineAgents | undefined
    const service = new MachinesService({
      dir: join(root, 'pc', 'ari', 'machines'),
      secretBox: () => box,
      network,
      allowLoopback: true,
      decisionPollMs: 2,
      reachLimitMs: 1000,
      allowsAgents: (id) => saved.allows(id),
      isLeaving: (id, sessionId) => saved.isLeaving(id, sessionId),
      onChange: (views) => agents?.changed(views),
    })
    const side: Side = new Side(
      join(root, 'pc', 'ari'),
      pcRepo,
      () =>
        async function* (turn) {
          told.push({ sessionId: turn.session.sessionId, text: turn.prompt })
          return yield* here(turn)
        },
      (self) =>
        (agents = new MachineAgents({
          dir: join(root, 'pc', 'ari', 'machines', 'agent-code'),
          saved,
          machines: {
            list: () => service.list(),
            query: (id, query) => service.query(id, query),
            command: (id, command) => service.command(id, command),
            mayAnswerLater: (id) => service.mayAnswerLater(id),
            reach: (id) => {
              reached.push(id)
              return service.reach(id)
            },
          },
          store: self.store,
          workspaces: self.workspaces,
          project: async (id) => (id === PROJECT ? { name: 'Shared', path: pcRepo } : null),
          repositoryKey: async (path) => {
            const identity = await repositoryIdentities.read(path)
            return (identity?.origin ?? identity)?.canonicalKey ?? null
          },
          cloneSource: async () => ({ url: cloneUrl, unpushed: false }),
          record: (id, event) => self.engine.record(id, event),
          tell: async (id, text, key) => {
            await self.runtime.service.invoke(id, 'session.message', {
              targetSessionId: 'parent',
              text,
              idempotencyKey: key,
            })
          },
          ended: (id, reason) => self.engine.endMachineWork(id, reason),
          connected: (id) => {
            self.engine.drainMachine(id)
            void self.runtime.service.deliverPendingCoordination(id)
            void self.store.loadOutline(id).then((outline) => {
              const parentId = outline?.session?.parentSessionId
              if (parentId) void self.runtime.orchestration.schedule(parentId)
            })
          },
          timing: { noticeMs: 60_000, reconnectMs: [50, 100], ...options.timing },
        })),
    )
    return { side, service }
  }
  let pc = startPc()
  await pc.side.start(MODELS)
  const invite = pairing.begin(origin)
  const added = await pc.service.add(`${origin}/#pair=${invite.invitationId}`)
  await pc.service.pair({ machineId: added.id, displayName: 'PC' })
  for (;;) {
    const pending = pairing.pending(invite.invitationId)
    if (pending) {
      pairing.approve(
        invite.invitationId,
        pending.confirmationCode,
        projects.map(({ id }) => id),
      )
      break
    }
    await new Promise((done) => setTimeout(done, 5))
  }
  const until = Date.now() + 10_000
  while (pc.service.pairStatus(added.id).status !== 'connected') {
    if (Date.now() > until) throw new Error('The fixture was not paired.')
    await new Promise((done) => setTimeout(done, 5))
  }
  pc.service.rename(added.id, 'sandbox')
  if (options.allow !== false) saved.setAllowed(added.id, true)

  const reports = (sessionId = 'parent'): string[] =>
    told.filter((entry) => entry.sessionId === sessionId).map((entry) => entry.text)
  return {
    machineId: added.id,
    root,
    pcRepo,
    hostRepo,
    network,
    saved,
    pairing,
    projects,
    project,
    /** Everything agents on the PC were asked, in order. */
    told,
    /** Each time the machine was asked for in a way that may wake it. */
    reached,
    set cloneUrl(url: string | null) {
      cloneUrl = url
    },
    get pc() {
      return pc.side
    },
    get service() {
      return pc.service
    },
    get host() {
      return host.side
    },
    setThere(next: FakeAgent) {
      there = next
    },
    setHere(next: FakeAgent) {
      here = next
    },
    setModels(next: RemoteModelCatalog['providers']) {
      models = next
    },
    /** Starts the child every test talks to, and answers what the CLI would print. */
    spawn(params: Record<string, unknown> = {}, signal?: AbortSignal) {
      return pc.side.call<{ child: Session; initialTurn: unknown; agent: Record<string, unknown> }>(
        'parent',
        'session.spawn',
        {
          title: 'Build there',
          driverKind: 'codex',
          modelId: 'small',
          machine: 'sandbox',
          prompt: 'Do it',
          idempotencyKey: 'one',
          ...params,
        },
        signal,
      )
    },
    reports,
    /** The one time a session was told something that holds these words. */
    report(containing: string, sessionId?: string): Promise<string> {
      return vi.waitFor(
        () => {
          const found = reports(sessionId).filter((entry) => entry.includes(containing))
          expect(found).toHaveLength(1)
          return found[0]!
        },
        // Long enough for a PC that is busy with other work; a report that came was not lost.
        { timeout: 60_000, interval: 25 },
      )
    },
    /** A turn of the user's own, after which a session may be woken by its agents. */
    async ask(sessionId = 'parent') {
      await pc.side.engine.dispatch({
        type: 'turn.start',
        sessionId,
        text: 'Plan the work',
        attachments: [],
      })
      await pc.side.engine.quiesce(sessionId)
    },
    async cut() {
      network.cut = true
      await pc.service.query(added.id, { op: 'session.list' }).catch(() => undefined)
    },
    async reconnect() {
      network.cut = false
      return pc.service.connect(added.id)
    },
    /** Ari on the PC ends and starts again on the same data. After a crash nothing tells its end. */
    async restartPc(between?: () => Promise<void>, crash = false) {
      if (crash) pc.side.store.append = async () => Promise.reject(new Error('Ari is gone.'))
      await pc.side.close()
      pc.service.dispose()
      await between?.()
      pc = startPc()
      await pc.side.start(MODELS)
      if (!network.cut) await pc.service.connect(added.id)
    },
    async restartHost() {
      const port = Number(new URL(origin).port)
      await host.gateway.close()
      await host.side.close()
      host = await startHost(port)
    },
    async close() {
      network.cut = false
      await pc.side.close()
      pc.service.dispose()
      await host.gateway.close()
      await host.side.close()
    },
  }
}

export type PcAndMachine = Awaited<ReturnType<typeof pcAndMachine>>
export const fileAt = (cwd: string, commit: string, path: string): string =>
  git(cwd, 'show', `${commit}:${path}`)
export const text = (path: string): string => readFileSync(path, 'utf8')
