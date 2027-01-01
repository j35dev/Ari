// @vitest-environment node
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { delegationSettingsSchema } from '@ari/contracts/agent-control'
import type { ChiefsChangedFrame } from '@ari/contracts/chiefs'
import { HELM_PROJECT_ID } from '@ari/contracts/helm'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from '@ari/engine/session-store'
import type { AdapterSession } from '@ari/providers/driver'
import { DriverRegistry } from '@ari/providers/registry'
import { startAgentRuntime } from '../agent-runtime'
import { Engine } from '../engine'
import { createSession } from '../session-create'
import { ChiefService } from './service'

/** The real engine, control service and task layer over a scripted provider. */
async function boot(dir: string, recover = false) {
  const store = new SessionStore({ storage: 'jsonl', rootDir: join(dir, 'sessions') })
  const seen: AdapterSession[] = []
  const running = new Map<string, () => void>()
  const registry = new DriverRegistry()
  for (const kind of ['claude', 'grok'] as const)
    registry.register({
      kind,
      ...(kind === 'claude' ? { toolGuard: 'enforced' as const, systemInstructions: true } : {}),
      create: async (session) => {
        seen.push(session)
        let stop = (): void => undefined
        const stopped = new Promise<void>((done) => (stop = done))
        running.set(session.sessionId, stop)
        return {
          start: () => ({
            async *[Symbol.asyncIterator]() {
              yield { type: 'session-ref' as const, ref: `thread-${session.sessionId}` }
              yield { type: 'text-delta' as const, text: `Did it: ${session.prompt.slice(-40)}` }
              if (session.prompt.includes('HOLD')) await stopped
              yield { type: 'done' as const }
            },
          }),
          interrupt: stop,
          dispose: async () => undefined,
        }
      },
    })
  // Filled in below: the engine is built first and asks for both on every turn.
  const late: {
    runtime?: Awaited<ReturnType<typeof startAgentRuntime>>
    chiefs?: ChiefService
  } = {}
  const frames: ChiefsChangedFrame[] = []
  const engine = new Engine({
    store,
    registry,
    publish: () => undefined,
    resolveWorkspace: async () => dir,
    runtimeEnvironment: async (session) => late.runtime?.environment(session) ?? {},
    authorizeTurn: async (session) => (await late.runtime?.authorizeTurn(session)) ?? null,
    chief: async (session) => (await late.chiefs?.persona(session.id)) ?? null,
    chiefsEnabled: () => chiefsOn,
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
  })
  const projects = [
    { projectId: 'shop', name: 'Shop', path: dir, available: true },
    { projectId: 'blog', name: 'Blog', path: dir, available: true },
  ]
  const chiefs = new ChiefService({
    path: join(dir, 'chiefs.json'),
    store,
    enabled: () => chiefsOn,
    project: async (id) => projects.find((project) => project.projectId === id) ?? null,
    createSession: (input) =>
      createSession(
        { loadProject: async () => undefined, createSession: (s) => engine.createSession(s) },
        { ...input, lead: true },
      ),
    // Not the usual default, so a Chief that ignores the setting shows.
    defaultPermissionMode: () => defaultPermission,
    dispatch: (command) => engine.dispatch(command),
    rule: (kind) => registry.get(kind)?.toolGuard ?? 'instructions',
    tasks: async (sessionId) =>
      (
        await late.runtime!.orchestration.invoke(
          sessionId,
          'orchestration.view',
          { sessionId },
          true,
        )
      ).tasks,
    publish: (frame) => frames.push(frame),
    onRoom: () => engine.retryQueued(),
  })
  late.chiefs = chiefs
  const runtime = await startAgentRuntime({
    engine,
    store,
    userData: dir,
    cliPath: resolve('resources/cli/ari.cjs'),
    executable: process.execPath,
    version: 'test',
    recover,
    policy: () =>
      delegationSettingsSchema.parse({
        enabled: true,
        allowSharedWorkspace: true,
        defaultWorkspaceMode: 'shared',
        maxConcurrentChildren: 2,
        maxChildrenPerSession: 2,
      }),
    providers: async () =>
      (['claude', 'grok'] as const).map((driverKind) => ({
        driverKind,
        available: true,
        models: [
          { id: 'big', label: 'Big' },
          { id: 'small', label: 'Small' },
        ],
      })),
    projects: async () => projects,
    chiefs: chiefs.control(),
    chiefMaxAgents: (sessionId) => chiefs.maxAgents(sessionId),
  })
  late.runtime = runtime
  const unsubscribe = runtime.orchestration.subscribeChanged(
    (frame) => void chiefs.activity(frame.sessionId),
    5,
  )
  return {
    store,
    engine,
    chiefs,
    runtime,
    seen,
    frames,
    running,
    /** The control call an agent's `ari` makes, unwrapped. */
    async ari(
      caller: string,
      method: Parameters<typeof runtime.service.invoke>[1],
      params: object,
    ) {
      const answer = await runtime.service.invoke(caller, method, params)
      if (!answer.ok) throw new Error(`${answer.error.code}: ${answer.error.message}`)
      return answer.result as Record<string, unknown>
    },
    async close() {
      unsubscribe()
      for (const stop of running.values()) stop()
      await engine.shutdown()
      await runtime.close()
      await store.close()
    },
  }
}

let dir: string
let app: Awaited<ReturnType<typeof boot>>
let defaultPermission: Session['permissionMode']
let chiefsOn = true
beforeEach(async () => {
  chiefsOn = true
  defaultPermission = 'allow-edits'
  dir = await mkdtemp(join(tmpdir(), 'ari-chiefs-'))
  app = await boot(dir)
})
afterEach(async () => {
  await app.close()
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

const brain = { driverKind: 'claude' as const, modelId: 'big' }
const session = (id: string, extra: Partial<Session> = {}): Session => ({
  id,
  projectId: 'shop',
  title: id,
  ...brain,
  permissionMode: 'full',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
  ...extra,
})
const aria = () => app.engine.createSession(session('aria', { projectId: HELM_PROJECT_ID }))
const say = async (sessionId: string, text: string) => {
  const result = await app.engine.dispatch({
    type: 'turn.start',
    sessionId,
    text,
    attachments: [],
  })
  expect(result).toMatchObject({ accepted: true })
  await settled(sessionId)
}
const settled = (id: string) =>
  vi.waitFor(async () => {
    const model = await app.store.load(id)
    expect(model.lastTurn).toBeDefined()
    expect(model.activeTurnId).toBeNull()
    expect(app.engine.hasLiveTurn(id)).toBe(false)
  })
const active = async (ids: string[]) => {
  const out: string[] = []
  for (const id of ids) if ((await app.store.load(id)).activeTurnId) out.push(id)
  return out
}

it('makes one Chief per project, in a guarded lead chat of that project', async () => {
  const view = await app.chiefs.create({
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    instructions: 'Keep the changelog current.',
  })
  expect(view).toMatchObject({
    projectName: 'Shop',
    projectAvailable: true,
    rule: 'enforced',
    status: 'idle',
    line: null,
    chief: {
      maxAgents: 3,
      agents: null,
      permissionMode: 'allow-edits',
    },
  })
  const id = view.chief.sessionId!
  expect((await app.store.load(id)).session).toMatchObject({
    projectId: 'shop',
    permissionMode: 'allow-edits',
    title: 'Marlow',
    lead: true,
  })
  await expect(app.chiefs.create({ projectId: 'shop', name: 'Second', ...brain })).rejects.toThrow(
    'already has a Chief',
  )
  await expect(app.chiefs.create({ projectId: 'gone', name: 'Lost', ...brain })).rejects.toThrow(
    'not in Ari',
  )

  await say(id, 'Hello')
  const turn = app.seen.at(-1)!
  expect(turn.instructions).toContain('You are Marlow, the Chief of this project')
  expect(turn.instructions).toContain('Keep the changelog current.')
  expect(turn.toolGuard?.({ tool: 'Write', input: {} })).toContain('Blocked by Ari')
  expect(turn.toolGuard?.({ tool: 'Read', input: {} })).toBeNull()
  // An ordinary session of the same project keeps its tools.
  await app.engine.createSession(session('plain', { lead: true }))
  await say('plain', 'Hello')
  expect(app.seen.at(-1)?.toolGuard).toBeUndefined()
  expect((await app.chiefs.get(view.chief.id)).line).toContain('Did it')
})

it('survives a restart, and keeps the model chosen in its chat', async () => {
  const { chief } = await app.chiefs.create({ projectId: 'shop', name: 'Marlow', ...brain })
  await say(chief.sessionId!, 'Hello')
  // As the model menu of the chat does it, on a chat the user started.
  expect(
    await app.engine.dispatch({
      type: 'session.provider.switch',
      sessionId: chief.sessionId!,
      driverKind: 'grok',
      modelId: 'small',
      effort: null,
    }),
  ).toMatchObject({ accepted: true })
  expect(await app.chiefs.get(chief.id)).toMatchObject({
    rule: 'instructions',
    chief: { driverKind: 'grok', modelId: 'small' },
  })
  await say(chief.sessionId!, 'Again')
  // No instruction channel there, so a turn on it says who the Chief is.
  expect(app.seen.at(-1)?.prompt).toContain('You are Marlow, the Chief of this project')
  await vi.waitFor(async () =>
    expect(JSON.parse(await readFile(join(dir, 'chiefs.json'), 'utf8'))).toMatchObject([
      { driverKind: 'grok', modelId: 'small' },
    ]),
  )
  await app.close()
  app = await boot(dir, true)
  const [again] = await app.chiefs.list()
  expect(again?.chief).toMatchObject({
    id: chief.id,
    name: 'Marlow',
    driverKind: 'grok',
    sessionId: chief.sessionId,
  })
  await say(chief.sessionId!, 'Still you?')
  expect(app.seen.at(-1)?.toolGuard).toBeDefined()
  expect(app.seen.at(-1)?.prompt).toContain('You are Marlow, the Chief of this project')
})

it('starts a Chief with the permissions the user gives new sessions', async () => {
  defaultPermission = 'ask'
  const { chief } = await app.chiefs.create({ projectId: 'shop', name: 'Marlow', ...brain })
  expect(chief.permissionMode).toBe('ask')
  expect((await app.store.load(chief.sessionId!)).session?.permissionMode).toBe('ask')
  const own = await app.chiefs.create({
    projectId: 'blog',
    name: 'Otto',
    ...brain,
    permissionMode: 'allow-edits',
  })
  expect(own.chief.permissionMode).toBe('allow-edits')
})

it('runs its agents on their default, holds them to its cap and queues the rest', async () => {
  const { chief } = await app.chiefs.create({
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    agents: { driverKind: 'grok', modelId: 'small', effort: null },
    maxAgents: 1,
  })
  const lead = chief.sessionId!
  const ids: string[] = []
  // More than the shared limits of two running and two in total.
  for (let i = 0; i < 4; i++) {
    const { child } = (await app.ari(lead, 'session.spawn', {
      title: `Task ${String(i)}`,
      prompt: 'HOLD',
      idempotencyKey: `k${String(i)}`,
    })) as { child: Session }
    ids.push(child.id)
  }
  expect((await app.store.load(ids[0]!)).session).toMatchObject({
    driverKind: 'grok',
    modelId: 'small',
    parentSessionId: lead,
  })
  await vi.waitFor(async () => expect(await active(ids)).toEqual([ids[0]]))
  const info = await app.ari(lead, 'runtime.info', {})
  expect(info['limits']).toMatchObject({ maxConcurrentChildren: 1, remainingConcurrentSlots: 0 })

  const board = await app.chiefs.board(chief.id)
  expect(board.working).toMatchObject([
    { title: 'Task 0', sessionId: ids[0], agent: { driverKind: 'grok', modelId: 'small' } },
  ])
  expect(board.planned.map((card) => card.title).sort()).toEqual(['Task 1', 'Task 2', 'Task 3'])
  expect(await app.chiefs.get(chief.id)).toMatchObject({
    status: 'working',
    counts: { planned: 3, working: 1, 'needs-you': 0, done: 0 },
  })

  // One finishes and the next starts; raising the cap lets the others in at once.
  await vi.waitFor(() => expect(app.running.has(ids[0]!)).toBe(true))
  app.running.get(ids[0]!)!()
  await vi.waitFor(async () => expect(await active(ids)).toHaveLength(1))
  await settled(ids[0]!)
  await vi.waitFor(async () => expect(await active(ids)).toHaveLength(1))
  await app.chiefs.update(chief.id, { maxAgents: 3 })
  await vi.waitFor(async () => expect(await active(ids)).toEqual(ids.slice(1)))
  expect((await app.chiefs.board(chief.id)).done.map((card) => card.title)).toEqual(['Task 0'])
  expect(app.frames.some((frame) => frame.reason === 'activity')).toBe(true)
}, 30_000)

it('gives a planned task the default agent too', async () => {
  const { chief } = await app.chiefs.create({
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    effort: null,
  })
  const task = await app.ari(chief.sessionId!, 'orchestration.launch', {
    sessionId: 'self',
    title: 'Plan it',
    assignment: { goal: 'Plan it' },
    workspaceMode: 'shared',
    idempotencyKey: 'plan',
  })
  expect(task).toMatchObject({ driverKind: 'claude', modelId: 'big' })
  await app.engine.createSession(session('plain'))
  await expect(
    app.ari('plain', 'orchestration.launch', {
      sessionId: 'self',
      title: 'Plan it',
      assignment: { goal: 'Plan it' },
      idempotencyKey: 'plan',
    }),
  ).rejects.toThrow('Tasks require --agent')
})

it('lets Aria create, change, ask and remove a Chief, and routes project asks to it', async () => {
  await aria()
  const made = (await app.ari('aria', 'chief.create', {
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    look: { shape: 'gem' },
    idempotencyKey: 'make',
  })) as unknown as { chiefId: string; sessionId: string }
  expect(made).toMatchObject({ look: { shape: 'gem', colour: expect.any(Number) } })
  await expect(
    app.ari('aria', 'chief.create', {
      projectId: 'blog',
      name: 'Nope',
      driverKind: 'claude',
      modelId: 'unknown',
      idempotencyKey: 'bad',
    }),
  ).rejects.toThrow('model_unavailable')
  // The Chief itself, and any other session, manages no Chiefs.
  await expect(app.ari(made.sessionId, 'chief.list', {})).rejects.toThrow('scope_denied')

  const asked = await app.ari('aria', 'chief.ask', {
    chiefId: made.chiefId,
    text: 'Ship the cart.',
    idempotencyKey: 'ask',
  })
  expect(asked).toMatchObject({ sessionId: made.sessionId, queued: true })
  await settled(made.sessionId)
  expect(app.seen.find((turn) => turn.sessionId === made.sessionId)?.prompt).toContain(
    'Ship the cart.',
  )
  // Its reply comes back to Aria, who did not start this chat.
  await vi.waitFor(async () =>
    expect((await app.store.load('aria')).childCompletions?.[made.sessionId]).toBeDefined(),
  )

  const viaProject = await app.ari('aria', 'projects.ask', {
    projectId: 'shop',
    text: 'And the footer.',
    idempotencyKey: 'ask-2',
  })
  expect(viaProject).toMatchObject({ sessionId: made.sessionId, reused: true })
  await settled(made.sessionId)
  await app.ari('aria', 'projects.lead', {
    projectId: 'shop',
    driverKind: 'grok',
    modelId: 'small',
    idempotencyKey: 'switch',
  })
  expect((await app.chiefs.get(made.chiefId)).chief).toMatchObject({ driverKind: 'grok' })
  await expect(
    app.ari('aria', 'projects.lead', { projectId: 'shop', reset: true, idempotencyKey: 'reset' }),
  ).rejects.toThrow('its history is not reset')

  await app.ari('aria', 'chief.update', {
    chiefId: made.chiefId,
    name: 'Ellis',
    maxAgents: 5,
    look: { colour: 7 },
    idempotencyKey: 'change',
  })
  expect((await app.chiefs.get(made.chiefId)).chief).toMatchObject({
    name: 'Ellis',
    maxAgents: 5,
    look: { shape: 'gem', colour: 7 },
  })
  expect((await app.store.load(made.sessionId)).session?.title).toBe('Ellis')
  expect(await app.ari('aria', 'chief.list', {})).toMatchObject({
    chiefs: [{ chiefId: made.chiefId, projectName: 'Shop', neverCodes: 'instructions' }],
  })
  expect(
    await app.ari('aria', 'chief.remove', { chiefId: made.chiefId, idempotencyKey: 'gone' }),
  ).toMatchObject({ removed: true, sessionId: made.sessionId })
  expect(await app.chiefs.list()).toEqual([])
}, 30_000)

it('keeps Aria from raising a Chief above itself', async () => {
  await app.engine.createSession(
    session('aria', { projectId: HELM_PROJECT_ID, permissionMode: 'ask' }),
  )
  await expect(
    app.ari('aria', 'chief.create', {
      projectId: 'shop',
      name: 'Marlow',
      ...brain,
      permissionMode: 'full',
      idempotencyKey: 'make',
    }),
  ).rejects.toThrow('cannot exceed Aria permissions')
  const { chief } = await app.chiefs.create({ projectId: 'shop', name: 'Marlow', ...brain })
  for (const [method, extra] of [
    ['chief.update', { maxAgents: 9 }],
    ['chief.ask', { text: 'Go' }],
    ['chief.remove', {}],
  ] as const)
    await expect(
      app.ari('aria', method, { chiefId: chief.id, ...extra, idempotencyKey: method }),
    ).rejects.toThrow('scope_denied')
})

it('takes over an existing lead with its history, and removing it leaves everything', async () => {
  await aria()
  await app.engine.createSession(
    session('lead', { lead: true, createdBy: { kind: 'session', sessionId: 'aria' } }),
  )
  await say('lead', 'Remember the plan')
  const { child } = (await app.ari('lead', 'session.spawn', {
    title: 'Worker',
    driverKind: 'claude',
    modelId: 'small',
    prompt: 'Work',
    idempotencyKey: 'w',
  })) as unknown as { child: Session }
  await settled(child.id)
  await app.engine.createSession(session('plain'))
  await expect(
    app.chiefs.create({ projectId: 'shop', name: 'M', ...brain, adoptSessionId: 'plain' }),
  ).rejects.toThrow('Only a lead session')

  const { chief } = await app.chiefs.create({
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    adoptSessionId: 'lead',
  })
  expect(chief.sessionId).toBe('lead')
  expect((await app.chiefs.board(chief.id)).done.map((card) => card.title)).toEqual(['Worker'])
  await writeFile(join(dir, 'work.txt'), 'kept')
  await expect(
    app.ari('aria', 'session.destroy', { targetSessionId: 'lead', idempotencyKey: 'destroy' }),
  ).rejects.toThrow('ari chief remove')

  expect(await app.chiefs.remove(chief.id)).toEqual({ removed: true, sessionId: 'lead' })
  const kept = await app.store.load('lead')
  expect(kept.messages.some((message) => JSON.stringify(message).includes('the plan'))).toBe(true)
  expect(await app.store.exists(child.id)).toBe(true)
  expect(await readFile(join(dir, 'work.txt'), 'utf8')).toBe('kept')
  expect(app.frames.map((frame) => frame.reason)).toContain('removed')
  // Without the Chief it is an ordinary lead again, for Aria as well.
  await say('lead', 'Carry on')
  expect(app.seen.at(-1)?.toolGuard).toBeUndefined()
  expect(
    await app.ari('aria', 'projects.ask', {
      projectId: 'shop',
      text: 'Next.',
      idempotencyKey: 'n',
    }),
  ).toMatchObject({ sessionId: 'lead', reused: true })
}, 30_000)

it('opens a new chat for a Chief whose chat was deleted, and restores an archived one', async () => {
  const { chief } = await app.chiefs.create({ projectId: 'shop', name: 'Marlow', ...brain })
  await app.engine.dispatch({
    type: 'session.update',
    sessionId: chief.sessionId!,
    archived: true,
  })
  expect((await app.chiefs.get(chief.id)).chief.sessionId).toBe(chief.sessionId)
  expect((await app.store.load(chief.sessionId!)).session?.archived).toBeFalsy()
  await app.store.destroy(chief.sessionId!)
  const again = await app.chiefs.get(chief.id)
  expect(again.chief.sessionId).not.toBe(chief.sessionId)
  expect((await app.store.load(again.chief.sessionId!)).session).toMatchObject({ lead: true })
})

it('is refused to Aria while Chiefs are off, yet holds a Chief’s own chat to its rules', async () => {
  await aria()
  const { chief } = await app.chiefs.create({
    projectId: 'shop',
    name: 'Marlow',
    ...brain,
    maxAgents: 1,
  })
  const lead = chief.sessionId!
  const before = await app.chiefs.list()
  chiefsOn = false

  const off = 'Chiefs are turned off in Settings'
  const key = { idempotencyKey: 'off' }
  for (const [method, params] of [
    ['chief.list', {}],
    ['chief.create', { projectId: 'blog', name: 'Ellis', ...brain, ...key }],
    ['chief.update', { chiefId: chief.id, maxAgents: 9, ...key }],
    ['chief.ask', { chiefId: chief.id, text: 'Go', ...key }],
    ['chief.remove', { chiefId: chief.id, ...key }],
    ['projects.ask', { projectId: 'shop', text: 'Go', ...key }],
    ['projects.lead', { projectId: 'shop', reset: true, ...key }],
  ] as const)
    await expect(app.ari('aria', method, params), method).rejects.toThrow(off)
  expect(JSON.stringify(await app.ari('aria', 'sessions.find', {}))).not.toContain(lead)
  await say('aria', 'Hello')
  expect(app.seen.at(-1)?.instructions).toContain('You are Aria')
  expect(app.seen.at(-1)?.instructions).not.toMatch(/chief/i)

  // Hidden, its chat is still a Chief's: the same instructions, tool guard and limit.
  await say(lead, 'Hello')
  expect(app.seen.at(-1)).toMatchObject({ sessionId: lead, toolGuard: expect.any(Function) })
  expect(app.seen.at(-1)?.instructions).toContain('You are Marlow, the Chief of this project')
  const ids: string[] = []
  for (const title of ['One', 'Two']) {
    const { child } = (await app.ari(lead, 'session.spawn', {
      title,
      prompt: 'HOLD',
      ...brain,
      idempotencyKey: title,
    })) as { child: Session }
    ids.push(child.id)
  }
  await vi.waitFor(async () => expect(await active(ids)).toEqual([ids[0]]))
  expect((await app.ari(lead, 'runtime.info', {}))['limits']).toMatchObject({
    maxConcurrentChildren: 1,
  })

  // Only the list can say that a hidden chat waits for the user.
  const mark = async () =>
    (await app.chiefs.mark(await app.store.listSessions())).find(({ id }) => id === lead)?.chief
  expect(await mark()).not.toHaveProperty('waiting')
  await app.store.append(lead, {
    type: 'approval.requested',
    approvalId: 'ask',
    toolName: 'Bash',
    summaryJson: '{}',
    options: [],
  })
  expect(await mark()).toMatchObject({ name: 'Marlow', waiting: true })

  chiefsOn = true
  expect(await mark()).not.toHaveProperty('waiting')
  expect((await app.chiefs.list()).map((view) => view.chief)).toEqual(
    before.map((view) => view.chief),
  )
  expect(await app.ari('aria', 'chief.list', {})).toMatchObject({
    chiefs: [{ chiefId: chief.id, sessionId: lead }],
  })
}, 30_000)

it('marks a Chief’s chat in the session list without reading a single chat', async () => {
  const look = { shape: 'gem', colour: 2 } as const
  const record = {
    id: 'chief_atlas1',
    projectId: 'shop',
    name: 'Atlas',
    look,
    driverKind: 'claude',
    modelId: null,
    effort: null,
    agents: null,
    permissionMode: 'full',
    instructions: '',
    maxAgents: 3,
    sessionId: 'sess_chief',
    createdAt: 1,
    updatedAt: 1,
  }
  const path = join(dir, 'marked.json')
  await writeFile(path, JSON.stringify([record]))
  const refuse = (): never => {
    throw new Error('the list must not wait for this')
  }
  const chiefs = (file: string) =>
    new ChiefService({
      path: file,
      store: { loadExisting: refuse, loadOutline: refuse },
      enabled: () => true,
      project: refuse,
      createSession: refuse,
      defaultPermissionMode: refuse,
      dispatch: refuse,
      rule: refuse,
      tasks: refuse,
      publish: refuse,
    })
  const row = (id: string, fields: object = {}) => ({
    id,
    projectId: 'shop',
    title: id,
    updatedAt: 1,
    messageCount: 1,
    lead: true,
    ...fields,
  })
  const rows = [
    row('sess_chief'),
    row('sess_lead'),
    row('sess_agent', { parentSessionId: 'sess_chief' }),
    row('sess_plain', { lead: false }),
  ]
  expect(await chiefs(path).mark(rows)).toEqual([
    { ...rows[0], chief: { id: 'chief_atlas1', name: 'Atlas', look, createdAt: 1 } },
    rows[1],
    rows[2],
    rows[3],
  ])
  // A folder cannot be read as a file: nobody knows who is a Chief, so no lead is shown as plain.
  expect((await chiefs(dir).mark(rows)).map(({ id }) => id)).toEqual(['sess_agent', 'sess_plain'])
})
