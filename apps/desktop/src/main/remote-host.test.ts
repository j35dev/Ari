import { generateKeyPairSync, sign } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdir } from 'node:fs/promises'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { GitService } from '@ari/engine/git'
import { SessionStore } from '@ari/engine/session-store'
import { ok, err } from '@ari/shared/result'
import { driverKindSchema, type DriverKind } from '@ari/contracts/common'
import type { Command } from '@ari/contracts/commands'
import {
  remoteChangesSchema,
  remoteAttentionSchema,
  remoteAccountsSchema,
  remoteAllowanceSchema,
  remoteRedeemSchema,
  remoteQuerySchema,
  remoteModelCatalogSchema,
  type RemoteCommand,
} from '@ari/contracts/remote'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import type { Session } from '@ari/contracts/session'
import type { UnstampedEvent } from '@ari/engine/projection'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import { PairingService } from '@ari/remote-gateway/pairing'
import { createRemoteHost, type RemoteHostDeps } from './remote-host'
import { RepositoryIdentities } from './remote-host-metadata'
import { AttachmentStore } from './attachments'

const roots: string[] = []

afterEach(async () => {
  vi.restoreAllMocks()
  for (const root of roots.splice(0))
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

async function tempStore(): Promise<SessionStore> {
  const root = await mkdtemp(join(tmpdir(), 'ari-remote-host-'))
  roots.push(root)
  return new SessionStore({ storage: 'jsonl', rootDir: root })
}

/** A device the user paired and granted two projects. */
const CALLER: RemoteCaller = { deviceId: 'dev_phone', projectIds: ['proj_1', 'proj_2'] }
const STRANGER: RemoteCaller = { deviceId: 'dev_other', projectIds: [] }

function sessionFixture(id: string, projectId = 'proj_1'): Session {
  return {
    id,
    projectId,
    title: `Session ${id}`,
    driverKind: 'claude',
    modelId: null,
    permissionMode: 'ask',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
  }
}

function sessionCreated(id: string, projectId = 'proj_1'): UnstampedEvent {
  return { type: 'session.created', session: sessionFixture(id, projectId) }
}

/** A real P-256 keypair, signing as the phone's Web Crypto does: DER, SHA-256. */
function deviceKey(): {
  jwk: { kty: 'EC'; crv: 'P-256'; x: string; y: string }
  sign: (nonce: string) => string
} {
  const { privateKey, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' })
  const jwk = publicKey.export({ format: 'jwk' }) as {
    kty: 'EC'
    crv: 'P-256'
    x: string
    y: string
  }
  return {
    jwk,
    sign: (nonce) =>
      sign('sha256', Buffer.from(nonce), { key: privateKey, dsaEncoding: 'der' }).toString(
        'base64',
      ),
  }
}

/** The slice of `Engine` the host uses, recording what it was asked to do. */
interface FakeEngine {
  dispatched: Command[]
  created: Session[]
  dispatch: RemoteHostDeps['engine']['dispatch']
  createSession: RemoteHostDeps['engine']['createSession']
  replaySessionFrom: RemoteHostDeps['engine']['replaySessionFrom']
  workspace: RemoteHostDeps['engine']['workspace']
}

function fakeEngine(overrides: Partial<FakeEngine> = {}): FakeEngine {
  const dispatched: Command[] = []
  const created: Session[] = []
  return {
    dispatched,
    created,
    dispatch: async (command) => {
      dispatched.push(command)
      return { accepted: true }
    },
    createSession: async (session) => {
      created.push(session)
    },
    replaySessionFrom: async () => [],
    workspace: async () => null,
    ...overrides,
  }
}

function hostFor(
  store: SessionStore,
  engine: FakeEngine,
  overrides: Partial<RemoteHostDeps> = {},
): ReturnType<typeof createRemoteHost> {
  return createRemoteHost({
    engine: engine as unknown as RemoteHostDeps['engine'],
    store,
    driverKinds: ['claude', 'codex'] as DriverKind[],
    defaultPermissionMode: () => 'ask',
    defaultDriverKind: () => 'claude',
    hasProject: async () => true,
    listProjects: async () => [{ id: 'proj_1', name: 'Ari' }],
    listModels: async () => [
      { driverKind: 'claude', models: [{ id: 'model-a', label: 'Model A' }] },
      { driverKind: 'codex', models: [] },
    ],
    pairing: new PairingService(),
    mintSessionId: () => 'sess_remote_1',
    ...overrides,
  })
}

/** A catalog whose default provider reports effort levels, as a live desktop's does. */
const EFFORT_MODELS: Awaited<ReturnType<RemoteHostDeps['listModels']>> = [
  {
    driverKind: 'claude',
    models: [{ id: 'model-a', label: 'Model A' }],
    efforts: [
      { id: 'low', label: 'Low' },
      { id: 'high', label: 'High', current: true },
    ],
  },
  { driverKind: 'codex', models: [] },
]

function command(op: RemoteCommand['op'], fields: Record<string, unknown>): RemoteCommand {
  return { op, clientCommandId: 'cmd-1', idempotencyKey: 'idem-0001', ...fields } as RemoteCommand
}

it('keeps Aria out of mobile lists, deep links and attention even with a legacy explicit grant', async () => {
  const store = await tempStore()
  await store.append('coordinator', sessionCreated('coordinator', 'helm'))
  await store.append('ordinary', sessionCreated('ordinary'))
  const caller: RemoteCaller = { ...CALLER, projectIds: [...CALLER.projectIds, 'helm'] }
  const host = hostFor(store, fakeEngine(), {
    listProjects: async () => [
      { id: 'helm', name: 'Aria' },
      { id: 'proj_1', name: 'Project' },
    ],
  })
  expect((await host.listSessions(caller)).map((session) => session.id)).toEqual(['ordinary'])
  expect((await host.listProjects(caller)).map((project) => project.id)).toEqual(['proj_1'])
  expect(await host.getSession(caller, 'coordinator')).toBeUndefined()
  expect(await host.query(caller, 'session.get', { sessionId: 'coordinator' })).toBeNull()
  expect(await host.query(caller, 'attention.list', { limit: 20 })).toMatchObject({ items: [] })
})

describe('Aria from a paired device', () => {
  const everything: RemoteCaller = { deviceId: 'dev_all', allProjects: true, projectIds: [] }
  const some: RemoteCaller = { deviceId: 'dev_some', allProjects: false, projectIds: ['helm'] }
  function ariaHost(store: SessionStore, engine: FakeEngine, on: () => boolean) {
    const calls: string[] = []
    const host = hostFor(store, engine, {
      listProjects: async () => [
        { id: 'helm', name: 'Aria' },
        { id: 'proj_1', name: 'Project' },
      ],
      aria: {
        enabled: on,
        open: async () => {
          calls.push('open')
          return { sessionId: 'coordinator' }
        },
        newChat: async () => {
          calls.push('newChat')
          return { sessionId: 'coordinator_2' }
        },
      },
    })
    return { host, calls }
  }

  it('opens her chat for a device approved for every project, and never lists her home', async () => {
    const store = await tempStore()
    await store.append('coordinator', sessionCreated('coordinator', 'helm'))
    await store.append('ordinary', sessionCreated('ordinary'))
    const engine = fakeEngine()
    const { host, calls } = ariaHost(store, engine, () => true)
    expect(host.capabilities()).toEqual(expect.arrayContaining(['aria.open', 'aria.newChat']))
    expect(await host.execute(everything, command('aria.open', {}))).toEqual({
      ok: true,
      result: { sessionId: 'coordinator' },
    })
    expect(await host.execute(everything, command('aria.newChat', {}))).toEqual({
      ok: true,
      result: { sessionId: 'coordinator_2' },
    })
    expect(calls).toEqual(['open', 'newChat'])
    // Her chat is a session the device can read and prompt...
    expect(await host.getSession(everything, 'coordinator')).toBeDefined()
    expect((await host.listSessions(everything)).map((session) => session.id).sort()).toEqual([
      'coordinator',
      'ordinary',
    ])
    expect(
      await host.execute(
        everything,
        command('session.prompt', { sessionId: 'coordinator', text: 'What is running?' }),
      ),
    ).toMatchObject({ ok: true })
    // ...but her home is not a project to pick or start a session in.
    expect((await host.listProjects(everything)).map((project) => project.id)).toEqual(['proj_1'])
    expect(
      await host.execute(everything, command('session.create', { projectId: 'helm' })),
    ).toMatchObject({ ok: false, code: 'not_found' })
    expect(engine.created).toHaveLength(0)
  })

  it('refuses a device limited to some projects, even one granted her home by id', async () => {
    const store = await tempStore()
    await store.append('coordinator', sessionCreated('coordinator', 'helm'))
    const { host, calls } = ariaHost(store, fakeEngine(), () => true)
    expect(await host.execute(some, command('aria.open', {}))).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    expect(calls).toEqual([])
    expect(await host.getSession(some, 'coordinator')).toBeUndefined()
    expect(await host.listSessions(some)).toEqual([])
  })

  it('closes with the desktop setting, without a restart', async () => {
    const store = await tempStore()
    await store.append('coordinator', sessionCreated('coordinator', 'helm'))
    let on = true
    const { host, calls } = ariaHost(store, fakeEngine(), () => on)
    expect(await host.getSession(everything, 'coordinator')).toBeDefined()
    on = false
    expect(host.capabilities()).not.toContain('aria.open')
    expect(await host.execute(everything, command('aria.open', {}))).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    expect(calls).toEqual([])
    expect(await host.getSession(everything, 'coordinator')).toBeUndefined()
    expect(await host.listSessions(everything)).toEqual([])
  })
})

describe('bots from a paired device', () => {
  const everything: RemoteCaller = { deviceId: 'dev_all', allProjects: true, projectIds: [] }
  const some: RemoteCaller = { deviceId: 'dev_some', allProjects: false, projectIds: ['proj_1'] }
  const BOT = 'bot_abcdef123456'
  const botRecord = {
    id: BOT,
    name: 'Scout',
    role: 'Finds things',
    look: { shape: 'pebble', style: 'dither', colour: 0 },
    instructions: 'Be brief.',
    driverKind: 'claude',
    modelId: 'model-a',
    effort: null,
    permissionMode: 'full',
    accountId: null,
    sessionId: 'botchat',
    createdAt: 1,
    updatedAt: 1,
  } as const
  const view = {
    bot: botRecord,
    status: 'idle',
    line: 'Done',
    lineAt: 2,
    unread: true,
    nextRunAt: null,
    routineCount: 0,
    working: [],
  } as const
  function botsHost() {
    const calls: unknown[][] = []
    const record =
      (name: string, result: unknown) =>
      async (...args: unknown[]) => {
        calls.push([name, ...args])
        return result
      }
    const bots = {
      list: record('list', [view]),
      get: record('get', view),
      create: record('create', view),
      update: record('update', view),
      delete: record('delete', { deleted: true }),
      seen: record('seen', { seen: true }),
      resetChat: record('resetChat', view),
      routineList: record('routineList', []),
      routineAdd: record('routineAdd', {}),
      routineUpdate: record('routineUpdate', {}),
      routineRemove: record('routineRemove', { removed: true }),
      runNow: record('runNow', {}),
      runList: record('runList', []),
      memoryList: record('memoryList', []),
      memoryAdd: record('memoryAdd', []),
      memoryRemove: record('memoryRemove', []),
      cardList: record('cardList', []),
      cardSet: record('cardSet', []),
    }
    return {
      bots: bots as unknown as NonNullable<ReturnType<NonNullable<RemoteHostDeps['bots']>>>,
      calls,
    }
  }

  it('lists bots and opens their chats only for a device approved for every project', async () => {
    const store = await tempStore()
    await store.append('botchat', sessionCreated('botchat', BOT))
    await store.append('ordinary', sessionCreated('ordinary'))
    const { bots, calls } = botsHost()
    const host = hostFor(store, fakeEngine(), { bots: () => bots })
    expect(host.capabilities()).toEqual(expect.arrayContaining(['bots.list', 'bots.cards.set']))
    expect(await host.query(everything, 'bots.list', {})).toEqual([
      expect.objectContaining({ id: BOT, name: 'Scout', sessionId: 'botchat', unread: true }),
    ])
    expect(await host.query(everything, 'bots.get', { botId: BOT })).toMatchObject({
      bot: { id: BOT },
      instructions: 'Be brief.',
    })
    // The chat is read and prompted like any session, but never browsed as one.
    expect(await host.getSession(everything, 'botchat')).toBeDefined()
    expect((await host.query(everything, 'session.list', {})) as { id: string }[]).toEqual([
      expect.objectContaining({ id: 'ordinary' }),
    ])
    expect(
      await host.execute(
        everything,
        command('session.prompt', { sessionId: 'botchat', text: 'Hi' }),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await host.execute(
        everything,
        command('bots.cards.set', { botId: BOT, id: 'dabc123', status: 'done' }),
      ),
    ).toEqual({ ok: true, result: { cards: [] } })
    expect(calls.at(-1)).toEqual(['cardSet', BOT, { id: 'dabc123', status: 'done' }])
    expect(
      await host.execute(
        everything,
        command('bots.create', { bot: { name: 'Planner', driverKind: 'claude', modelId: null } }),
      ),
    ).toMatchObject({ ok: true, result: { bot: { id: BOT } } })
    expect(calls.at(-1)).toEqual([
      'create',
      { name: 'Planner', role: '', instructions: '', driverKind: 'claude', modelId: null },
    ])
    // A device limited to some projects sees no bots and cannot reach their chats.
    calls.length = 0
    expect(await host.query(some, 'bots.list', {})).toEqual([])
    expect(await host.getSession(some, 'botchat')).toBeUndefined()
    expect(await host.execute(some, command('bots.seen', { botId: BOT }))).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    expect(calls).toEqual([])
  })

  it('does not reach bot chats on a desktop without bots', async () => {
    const store = await tempStore()
    await store.append('botchat', sessionCreated('botchat', BOT))
    const host = hostFor(store, fakeEngine())
    expect(host.capabilities()).not.toContain('bots.list')
    expect(await host.getSession(everything, 'botchat')).toBeUndefined()
  })
})

describe('Chiefs for a paired phone', () => {
  const chief = {
    id: 'chief_atlas1',
    projectId: 'proj_1',
    name: 'Atlas',
    look: { shape: 'gem', colour: 2 },
    driverKind: 'claude',
    modelId: 'model-a',
    effort: null,
    permissionMode: 'ask',
    instructions: '',
    maxAgents: 3,
    sessionId: 'chiefchat',
    createdAt: 1,
    updatedAt: 1,
  } as const
  const view = {
    chief,
    projectName: 'Harbor',
    projectAvailable: true,
    rule: 'enforced',
    status: 'idle',
    line: null,
    lineAt: null,
    counts: { planned: 0, working: 0, 'needs-you': 0, done: 0 },
  } as const
  const mark = { id: chief.id, name: chief.name, look: chief.look }
  const remove = vi.fn(async () => ({ removed: true as const, sessionId: 'chiefchat' }))
  const chiefs = {
    enabled: true,
    list: async () => [view],
    mark: async (rows: { id: string }[]) =>
      rows.map((row) => (row.id === 'chiefchat' ? { ...row, chief: mark } : row)),
    board: async () => ({ planned: [], working: [], 'needs-you': [], done: [] }),
    remove,
  } as unknown as NonNullable<ReturnType<NonNullable<RemoteHostDeps['chiefs']>>>

  it('follows the projects a device was granted, as its other sessions do', async () => {
    const store = await tempStore()
    await store.append('chiefchat', sessionCreated('chiefchat'))
    const host = hostFor(store, fakeEngine(), { chiefs: () => chiefs })
    expect(host.capabilities()).toEqual(expect.arrayContaining(['chiefs.list', 'chiefs.create']))
    expect(await host.query(CALLER, 'chiefs.list', {})).toMatchObject([
      { id: 'chief_atlas1', sessionId: 'chiefchat' },
    ])
    expect(await host.query(STRANGER, 'chiefs.list', {})).toEqual([])
    expect(await host.query(STRANGER, 'chiefs.get', { chiefId: chief.id })).toBeNull()
    const removal = command('chiefs.remove', { chiefId: chief.id })
    expect(await host.execute(STRANGER, removal)).toMatchObject({ ok: false, code: 'not_found' })
    expect(remove).not.toHaveBeenCalled()
    expect(await host.execute(CALLER, removal)).toMatchObject({ ok: true })
    // The list says whose chat it is; an older phone ignores that and still finds it.
    expect(await host.query(CALLER, 'session.list', {})).toMatchObject([
      { id: 'chiefchat', chief: mark },
    ])
  })

  it('hides them all while Chiefs are turned off, but for a chat that waits for an answer', async () => {
    const store = await tempStore()
    await store.append('chiefchat', sessionCreated('chiefchat'))
    await store.append('agent', sessionCreated('agent'))
    let waiting = false
    const off = {
      ...chiefs,
      enabled: false,
      mark: async (rows: { id: string }[]) =>
        rows.map((row) => (row.id === 'chiefchat' ? { ...row, chief: { ...mark, waiting } } : row)),
    } as unknown as typeof chiefs
    let current = off
    const host = hostFor(store, fakeEngine(), { chiefs: () => current })
    const listed = async (): Promise<string[]> =>
      ((await host.query(CALLER, 'session.list', {})) as { id: string }[])
        .map(({ id }) => id)
        .sort()
    remove.mockClear()
    expect(await host.query(CALLER, 'chiefs.list', {})).toBeNull()
    expect(await host.query(CALLER, 'chiefs.get', { chiefId: chief.id })).toBeNull()
    expect(
      await host.execute(CALLER, command('chiefs.remove', { chiefId: chief.id })),
    ).toMatchObject({ ok: false, message: 'Chiefs are turned off in Settings on your computer.' })
    expect(remove).not.toHaveBeenCalled()
    expect(await listed()).toEqual(['agent'])
    waiting = true
    expect(await listed()).toEqual(['agent', 'chiefchat'])
    current = chiefs
    expect(await host.query(CALLER, 'chiefs.list', {})).toMatchObject([{ id: 'chief_atlas1' }])
    expect(await listed()).toEqual(['agent', 'chiefchat'])
  })

  it('refuses a model the computer does not offer before anything is made', async () => {
    const create = vi.fn()
    const host = hostFor(await tempStore(), fakeEngine(), {
      chiefs: () => ({ ...chiefs, create }) as unknown as typeof chiefs,
    })
    expect(
      await host.execute(
        CALLER,
        command('chiefs.create', {
          projectId: 'proj_1',
          chief: { name: 'Atlas', driverKind: 'claude', modelId: 'made-up' },
        }),
      ),
    ).toMatchObject({ ok: false, message: 'Selected model is unavailable.' })
    expect(create).not.toHaveBeenCalled()
  })

  it('offers nothing about Chiefs on a desktop without them', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    expect(host.capabilities().filter((op) => op.startsWith('chiefs.'))).toEqual([])
  })
})

describe('remote host capabilities', () => {
  it('exposes future projects locally while a managed caller stays within signed IDs', async () => {
    const store = await tempStore()
    const projects = [{ id: 'proj_1', name: 'Ari' }]
    const engine = fakeEngine()
    const host = hostFor(store, engine, { listProjects: async () => projects })
    const local: RemoteCaller = { deviceId: 'dev_local', allProjects: true, projectIds: [] }
    const managed: RemoteCaller = {
      deviceId: 'dev_managed',
      allProjects: false,
      projectIds: ['proj_1'],
    }
    projects.push({ id: 'future', name: 'New project' })
    await store.append('sess_future', sessionCreated('sess_future', 'future'))
    expect((await host.listProjects(local)).map((project) => project.id)).toEqual([
      'proj_1',
      'future',
    ])
    expect((await host.listProjects(managed)).map((project) => project.id)).toEqual(['proj_1'])
    expect(await host.getSession(local, 'sess_future')).toBeDefined()
    expect(await host.getSession(managed, 'sess_future')).toBeUndefined()
    const prompt = command('session.prompt', { sessionId: 'sess_future', text: 'hello' })
    expect(await host.execute(managed, prompt)).toMatchObject({ ok: false, code: 'not_found' })
    expect(engine.dispatched).toHaveLength(0)
    expect(await host.execute(local, prompt)).toMatchObject({ ok: true })
    expect(engine.dispatched).toHaveLength(1)
    const create = command('session.create', {
      projectId: 'future',
      title: 'A new project session',
    })
    expect(await host.execute(managed, create)).toMatchObject({ ok: false, code: 'not_found' })
    expect(engine.created).toHaveLength(0)
    expect(await host.execute(local, create)).toMatchObject({ ok: true })
    expect(engine.created[0]).toMatchObject({ projectId: 'future' })
  })

  it('looks up the repositories of all projects at once, and only of granted ones', async () => {
    let answer: (identity: null) => void = () => {}
    const read = vi.spyOn(RepositoryIdentities.prototype, 'read').mockReturnValue(
      new Promise((resolve) => {
        answer = resolve
      }),
    )
    const asked = () => new Set(read.mock.calls.flat())
    const projects = ['proj_1', 'proj_2', 'proj_3', 'gone'].map((id) => ({
      id,
      name: id,
      path: join('/projects', id),
      status: id === 'gone' ? 'missing' : 'ok',
    }))
    const host = hostFor(await tempStore(), fakeEngine(), {
      desktop: { projects: async () => projects } as unknown as RemoteHostDeps['desktop'],
    })
    const catalog = (caller: Partial<RemoteCaller>) =>
      host.query({ ...STRANGER, ...caller }, 'project.catalog', {}) as Promise<{
        projects: { id: string }[]
      }>
    const everything = catalog({ allProjects: true })
    // None has answered yet, and every folder that exists has been asked for.
    await vi.waitFor(() =>
      expect(asked()).toEqual(new Set(projects.slice(0, 3).map(({ path }) => path))),
    )
    answer(null)
    expect((await everything).projects.map(({ id }) => id)).toEqual(projects.map(({ id }) => id))
    read.mockClear()
    const one = await catalog({ projectIds: ['proj_2'] })
    expect(one.projects.map(({ id }) => id)).toEqual(['proj_2'])
    expect(asked()).toEqual(new Set([projects[1]!.path]))
  })

  it('reports only what it can actually serve', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    const caps = host.capabilities()

    expect(caps).toContain('session.list')
    expect(caps).toContain('session.prompt')
    expect(caps).toContain('approval.respond')
    expect(caps).toContain('events.subscribe')
    expect(caps).toContain('changes.files')
    expect(caps).toContain('changes.diff')
    expect(caps).not.toContain('changes.integrate')
  })
})

describe('reading sessions', () => {
  it('sends the messages still waiting in the queue', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_a', { type: 'message.enqueued', text: 'first', attachments: [] })
    await store.append('sess_a', { type: 'message.enqueued', text: 'second', attachments: [] })
    await store.append('sess_a', { type: 'message.dequeued', text: 'first', attachments: [] })
    const host = hostFor(store, fakeEngine())
    expect(await host.query(CALLER, 'session.get', { sessionId: 'sess_a' })).toMatchObject({
      queuedMessages: [{ text: 'second', attachments: [] }],
    })
  })

  it('names the sub-agents still running, and no other background work', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const report = (taskId: string, more: Record<string, unknown>) =>
      store.append('sess_a', {
        type: 'background.task.updated',
        taskId,
        kind: 'subagent',
        label: taskId,
        status: 'running',
        prompt: 'Private words',
        ...more,
      } as never)
    await report('Check links', {})
    await report('Read docs', {})
    await report('Read docs', { status: 'completed' })
    await report('dev server', { kind: 'shell' })
    const host = hostFor(store, fakeEngine())
    const read = (await host.query(CALLER, 'session.get', { sessionId: 'sess_a' })) as {
      workers: unknown
    }
    expect(read.workers).toEqual([{ id: 'Check links', label: 'Check links' }])
  })

  it('forks only visible parents and selects providers without carrying another provider model', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const fork = vi.fn(async () => ({ ok: true as const, result: { sessionId: 'child' } }))
    const host = hostFor(store, fakeEngine(), { fork })
    expect(host.capabilities()).toContain('session.fork')
    const request = command('session.fork', {
      sessionId: 'sess_a',
      title: 'Task',
      driverKind: 'codex',
    })
    expect(await host.execute(STRANGER, request)).toMatchObject({ ok: false, code: 'not_found' })
    expect(fork).not.toHaveBeenCalled()
    expect(await host.execute(CALLER, request)).toMatchObject({
      ok: true,
      result: { sessionId: 'child' },
    })
    expect(fork).toHaveBeenCalledWith(CALLER.deviceId, { ...request, driverKind: 'codex' })
    expect(
      await host.execute(
        CALLER,
        command('session.fork', { sessionId: 'sess_a', title: 'Task', driverKind: 'gemini' }),
      ),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })
  })
  it('lists only the sessions in projects this device was granted', async () => {
    const store = await tempStore()
    await store.append('sess_mine', sessionCreated('sess_mine', 'proj_1'))
    await store.append('sess_theirs', sessionCreated('sess_theirs', 'proj_ungranted'))
    const host = hostFor(store, fakeEngine())

    const summaries = await host.listSessions(CALLER)

    expect(summaries.map((s) => s.id)).toEqual(['sess_mine'])
  })

  it('returns a session with the journal high-water mark it was taken at', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const host = hostFor(store, fakeEngine())

    const snapshot = await host.getSession(CALLER, 'sess_a')

    expect(snapshot?.session.id).toBe('sess_a')
    expect(snapshot?.summary.id).toBe('sess_a')
    // The mark and the state travel together, or a subscriber resuming from it
    // would see a gap or a duplicate. Journals are 0-based, matching
    // `initialReadModel().lastSeq === -1`.
    expect(snapshot?.seq).toBe(0)
  })

  it('hands the client what is waiting on a human, with the exact choices', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_a', {
      type: 'approval.requested',
      approvalId: 'appr_1',
      toolName: 'Bash',
      summaryJson: '{"command":"rm -rf build"}',
      options: [
        { optionId: 'opt_session', name: 'Allow for this session', kind: 'allow_always' },
        { optionId: 'opt_prefix', name: 'Always allow rm -rf', kind: 'allow_always' },
      ],
    })
    const host = hostFor(store, fakeEngine())

    const snapshot = await host.getSession(CALLER, 'sess_a')

    // A phone opening this session never saw the event that announced the
    // approval. Without this it would render an idle session while the agent
    // sits blocked on an answer.
    expect(snapshot?.pendingApprovals).toHaveLength(1)
    expect(snapshot?.pendingApprovals[0]?.approvalId).toBe('appr_1')
    // Two choices share a kind, so both must survive to the client intact.
    expect(snapshot?.pendingApprovals[0]?.options.map((option) => option.optionId)).toEqual([
      'opt_session',
      'opt_prefix',
    ])
  })

  it('sends the work a session delegated, and the session that delegated to it', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_child', {
      type: 'session.created',
      session: { ...sessionFixture('sess_child'), title: 'Parser', parentSessionId: 'sess_a' },
    })
    const asked: string[] = []
    const task = { sessionId: 'sess_child', title: 'Parser', workState: 'working' }
    const host = hostFor(store, fakeEngine(), {
      tasks: async (sessionId) => {
        asked.push(sessionId)
        return sessionId === 'sess_a' ? ([task] as never) : []
      },
    })

    const parent = await host.getSession(CALLER, 'sess_a')
    expect(parent?.tasks).toEqual([task])
    expect(parent?.parent).toBeNull()
    const child = await host.getSession(CALLER, 'sess_child')
    expect(child?.tasks).toEqual([])
    expect(child?.parent).toEqual({ id: 'sess_a', title: parent?.summary.title })
    expect(asked).toEqual(['sess_a', 'sess_child'])

    // A desktop without the control runtime, or one that fails, still answers.
    const bare = await hostFor(store, fakeEngine()).getSession(CALLER, 'sess_a')
    expect(bare?.tasks).toEqual([])
    const failing = hostFor(store, fakeEngine(), {
      tasks: async () => {
        throw new Error('control runtime is down')
      },
    })
    expect((await failing.getSession(CALLER, 'sess_a'))?.tasks).toEqual([])
  })

  it('answers undefined for a session in a project the device was not granted', async () => {
    const store = await tempStore()
    await store.append('sess_theirs', sessionCreated('sess_theirs', 'proj_ungranted'))
    const host = hostFor(store, fakeEngine())

    // Indistinguishable from "no such session" on purpose: telling a device
    // that a session exists but is someone else's is itself a disclosure.
    expect(await host.getSession(CALLER, 'sess_theirs')).toBeUndefined()
    expect(await host.getSession(STRANGER, 'sess_theirs')).toBeUndefined()
  })

  it('replays only the events after the given sequence', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine({
      replaySessionFrom: async (_id, seq) => [
        { ...sessionCreated('sess_a'), seq, at: 1, sessionId: 'sess_a' },
      ],
    })
    const host = hostFor(store, engine)

    const replayed = await host.replay(CALLER, 'sess_a', 0)

    expect(replayed?.map((e) => e.seq)).toEqual([1])
  })

  it('refuses to replay a session the device was not granted', async () => {
    const store = await tempStore()
    await store.append('sess_theirs', sessionCreated('sess_theirs', 'proj_ungranted'))
    const host = hostFor(store, fakeEngine())

    expect(await host.replay(CALLER, 'sess_theirs', 0)).toBeUndefined()
  })
})

describe('creating a session', () => {
  it('uses live registration after background hydration and refuses it again if removed', async () => {
    const driverKind = 'codex'
    const engine = fakeEngine()
    let registered: DriverKind[] = []
    const host = hostFor(await tempStore(), engine, {
      driverKinds: () => registered,
      listModels: async () =>
        driverKindSchema.options.map((kind) => ({
          driverKind: kind,
          models: [],
          available: true,
        })),
    })
    const create = command('session.create', { projectId: 'proj_1', driverKind })
    expect(await host.execute(CALLER, create)).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    registered = [driverKind]
    expect(await host.execute(CALLER, create)).toMatchObject({ ok: true })
    expect(engine.created[0]).toMatchObject({ driverKind, modelId: null, permissionMode: 'ask' })
    registered = []
    expect(await host.execute(CALLER, create)).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    expect(engine.created).toHaveLength(1)
  })

  it('uses effective desktop defaults and rechecks availability while preserving arbitrary native IDs', async () => {
    const engine = fakeEngine()
    const providers = [
      {
        driverKind: 'opencode' as const,
        available: true,
        defaultModelId: null,
        models: [{ id: 'default', label: 'CLI default' }],
      },
      {
        driverKind: 'ari-core' as const,
        available: true,
        defaultModelId: 'ep:local:model:latest',
        models: [{ id: 'ep:local:model:latest', label: 'Local' }],
      },
    ]
    const host = hostFor(await tempStore(), engine, {
      driverKinds: () => ['opencode', 'ari-core'],
      defaultDriverKind: () => null,
      listModels: async () => providers,
    })
    expect(await host.query(CALLER, 'models.list', {})).toMatchObject({
      defaults: { driverKind: 'opencode', modelId: null, permissionMode: 'ask' },
    })
    await host.execute(CALLER, command('session.create', { projectId: 'proj_1' }))
    await host.execute(
      CALLER,
      command('session.create', {
        projectId: 'proj_1',
        driverKind: 'opencode',
        modelId: 'default',
      }),
    )
    await host.execute(
      CALLER,
      command('session.create', {
        projectId: 'proj_1',
        driverKind: 'opencode',
        modelId: 'native/custom:model',
      }),
    )
    expect(engine.created.map((row) => row.modelId)).toEqual([null, null, 'native/custom:model'])
    providers[0]!.available = false
    expect(
      await host.execute(
        CALLER,
        command('session.create', { projectId: 'proj_1', driverKind: 'opencode' }),
      ),
    ).toMatchObject({ ok: false })
    await host.execute(CALLER, command('session.create', { projectId: 'proj_1' }))
    expect(engine.created.at(-1)).toMatchObject({
      driverKind: 'ari-core',
      modelId: 'ep:local:model:latest',
    })
  })
  it('uses the desktop default permission mode when the phone does not choose one', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { defaultPermissionMode: () => 'allow-edits' })

    const result = await host.execute(
      CALLER,
      command('session.create', { projectId: 'proj_1', title: 'From the phone' }),
    )

    expect(result).toEqual({ ok: true, result: { sessionId: 'sess_remote_1' } })
    expect(engine.created[0]).toMatchObject({
      id: 'sess_remote_1',
      projectId: 'proj_1',
      title: 'From the phone',
      permissionMode: 'allow-edits',
      driverKind: 'claude',
      status: 'idle',
    })
    expect(engine.created[0]).not.toHaveProperty('effort')
  })

  it('creates a session with the effort and permission mode the phone chose', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { listModels: async () => EFFORT_MODELS })

    const result = await host.execute(
      CALLER,
      command('session.create', { projectId: 'proj_1', permissionMode: 'full', effort: 'high' }),
    )

    expect(result).toMatchObject({ ok: true })
    expect(engine.created[0]).toMatchObject({ permissionMode: 'full', effort: 'high' })
  })

  it('refuses to create a session with an effort the provider does not offer', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { listModels: async () => EFFORT_MODELS })

    expect(
      await host.execute(
        CALLER,
        command('session.create', { projectId: 'proj_1', effort: 'ludicrous' }),
      ),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(engine.created).toEqual([])
  })

  it('refuses a project the device was not granted', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine)

    const result = await host.execute(
      CALLER,
      command('session.create', { projectId: 'proj_ungranted' }),
    )

    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    // A project id is caller-supplied, so it is checked against the grant
    // before it is checked against the disk.
    expect(engine.created).toEqual([])
  })

  it('refuses a project that does not exist', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { hasProject: async () => false })

    const result = await host.execute(CALLER, command('session.create', { projectId: 'proj_1' }))

    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    // No half-made session in a workspace that is not there.
    expect(engine.created).toEqual([])
  })

  it('refuses a driver the desktop cannot run', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { driverKinds: ['claude'] as DriverKind[] })

    const result = await host.execute(
      CALLER,
      command('session.create', { projectId: 'proj_1', driverKind: 'codex' }),
    )

    expect(result).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(engine.created).toEqual([])
  })
})

describe('agent actions', () => {
  async function grantedHost(
    overrides: Partial<RemoteHostDeps> = {},
  ): Promise<{ host: ReturnType<typeof createRemoteHost>; engine: FakeEngine }> {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    return { host: hostFor(store, engine, overrides), engine }
  }

  it('hurries a message that is already waiting instead of sending it twice', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_a', {
      type: 'message.enqueued',
      id: 'msg_1',
      text: 'waiting here',
      attachments: [],
      delivery: 'waiting',
    })
    const engine = fakeEngine()
    const host = hostFor(store, engine)
    await host.execute(
      CALLER,
      command('session.steer', { sessionId: 'sess_a', text: 'waiting here' }),
    )
    expect(engine.dispatched).toEqual([
      { type: 'message.steer', sessionId: 'sess_a', text: 'waiting here', attachments: [] },
    ])
  })

  it('refuses to send a pending message that is already gone, but still sends what was typed', async () => {
    const { host, engine } = await grantedHost()
    // A second tap on "Send again": the engine finds nothing pending and says so.
    await host.execute(
      CALLER,
      command('session.steer.attachments', { sessionId: 'sess_a', text: 'gone' }),
    )
    await host.execute(CALLER, command('session.steer', { sessionId: 'sess_a', text: 'typed' }))
    expect(engine.dispatched).toEqual([
      { type: 'message.steer', sessionId: 'sess_a', text: 'gone', attachments: [] },
      { type: 'message.enqueue', live: true, sessionId: 'sess_a', text: 'typed', attachments: [] },
    ])
  })

  it('says plainly that a Stop came too late, and does not leave it open', async () => {
    const reason = 'no active turn to interrupt'
    const { host, engine } = await grantedHost()
    engine.dispatch = async () => ({ accepted: false, reason })
    expect(
      await host.execute(CALLER, command('session.interrupt', { sessionId: 'sess_a' })),
    ).toEqual({ ok: true, result: { accepted: false, reason } })
  })

  it('maps each remote command onto the engine command it names', async () => {
    const { host, engine } = await grantedHost()

    await host.execute(CALLER, command('session.prompt', { sessionId: 'sess_a', text: 'hello' }))
    await host.execute(CALLER, command('session.queue', { sessionId: 'sess_a', text: 'later' }))
    await host.execute(CALLER, command('session.steer', { sessionId: 'sess_a', text: 'stop' }))
    await host.execute(CALLER, command('session.interrupt', { sessionId: 'sess_a' }))
    await host.execute(CALLER, command('session.archive', { sessionId: 'sess_a' }))
    await host.execute(
      CALLER,
      command('approval.respond', {
        sessionId: 'sess_a',
        approvalId: 'ap_1',
        optionId: 'opt_allow',
      }),
    )
    await host.execute(
      CALLER,
      command('input.respond', { sessionId: 'sess_a', inputId: 'in_1', value: 'yes' }),
    )

    expect(engine.dispatched).toEqual([
      // One meaning for all three: the engine decides whether it joins the
      // running turn, follows it, or starts one.
      { type: 'message.enqueue', live: true, sessionId: 'sess_a', text: 'hello', attachments: [] },
      { type: 'message.enqueue', live: true, sessionId: 'sess_a', text: 'later', attachments: [] },
      { type: 'message.enqueue', live: true, sessionId: 'sess_a', text: 'stop', attachments: [] },
      { type: 'turn.interrupt', sessionId: 'sess_a', keepWorkers: true },
      { type: 'session.update', sessionId: 'sess_a', archived: true },
      // The exact option the provider offered, never re-expanded from a kind.
      { type: 'approval.respond', sessionId: 'sess_a', approvalId: 'ap_1', optionId: 'opt_allow' },
      { type: 'input.respond', sessionId: 'sess_a', inputId: 'in_1', value: 'yes' },
    ])
  })

  describe('managing the archive', () => {
    async function archiveHost() {
      const store = await tempStore()
      const put = async (id: string, projectId: string, archived: boolean, parent?: string) => {
        await store.append(id, {
          type: 'session.created',
          session: {
            ...sessionFixture(id, projectId),
            ...(parent === undefined ? {} : { parentSessionId: parent }),
          },
        })
        if (archived) await store.append(id, { type: 'session.updated', archived: true })
      }
      await put('old', 'proj_1', true)
      await put('old_agent', 'proj_1', false, 'old')
      await put('live', 'proj_1', false)
      await put('theirs', 'proj_ungranted', true)
      await put('mixed', 'proj_1', true)
      await put('mixed_agent', 'proj_ungranted', true, 'mixed')
      await put('old_aria', 'helm', true)
      const destroy = vi.fn(async () => {})
      const empty = vi.fn(async (ids: string[]) => ({ deletedIds: ids }))
      const engine = fakeEngine()
      const host = hostFor(store, engine, {
        aria: {
          enabled: () => true,
          open: async () => ({ sessionId: 'x' }),
          newChat: async () => ({ sessionId: 'x' }),
        },
        desktop: { archive: { destroy, empty } } as unknown as NonNullable<
          RemoteHostDeps['desktop']
        >,
      })
      return { host, engine, destroy, empty }
    }

    it('restores and deletes an archived session', async () => {
      const { host, engine, destroy } = await archiveHost()
      expect(
        await host.execute(CALLER, command('session.restore', { sessionId: 'old' })),
      ).toMatchObject({ ok: true })
      expect(engine.dispatched).toEqual([
        { type: 'session.update', sessionId: 'old', archived: false },
      ])
      expect(
        await host.execute(CALLER, command('session.destroy', { sessionId: 'old' })),
      ).toMatchObject({ ok: true })
      expect(destroy).toHaveBeenCalledExactlyOnceWith('old')
    })

    it('never deletes what is not archived, not granted, or holds something not granted', async () => {
      const { host, destroy } = await archiveHost()
      const outcome = async (caller: RemoteCaller, sessionId: string) => {
        const result = await host.execute(caller, command('session.destroy', { sessionId }))
        return result.ok ? 'deleted' : result.code
      }
      expect(await outcome(CALLER, 'live')).toBe('conflict')
      expect(await outcome(CALLER, 'theirs')).toBe('not_found')
      expect(await outcome(CALLER, 'mixed')).toBe('not_found')
      expect(await outcome({ ...CALLER, allProjects: true }, 'old_aria')).toBe('not_found')
      expect(destroy).not.toHaveBeenCalled()
    })

    it('empties only the archived sessions the device was granted', async () => {
      const { host, empty } = await archiveHost()
      const all = ['old', 'live', 'theirs', 'old_aria', 'gone']
      const result = await host.execute(
        CALLER,
        command('session.emptyArchive', { sessionIds: all }),
      )
      expect(result).toEqual({ ok: true, result: { deletedIds: ['old'] } })
      expect(empty).toHaveBeenCalledExactlyOnceWith(['old'])
    })
  })

  it('refuses a command naming a session that does not exist', async () => {
    const { host, engine } = await grantedHost()

    const result = await host.execute(
      CALLER,
      command('session.prompt', { sessionId: 'sess_nope', text: 'hi' }),
    )

    expect(result).toMatchObject({ ok: false, code: 'not_found' })
    expect(engine.dispatched).toEqual([])
  })

  it('refuses every action on a session in a project the device was not granted', async () => {
    const store = await tempStore()
    await store.append('sess_theirs', sessionCreated('sess_theirs', 'proj_ungranted'))
    const engine = fakeEngine()
    const host = hostFor(store, engine)

    for (const op of [
      'session.prompt',
      'session.queue',
      'session.steer',
      'session.interrupt',
      'session.archive',
    ] as const) {
      const result = await host.execute(
        CALLER,
        command(op, { sessionId: 'sess_theirs', text: 'x', approvalId: 'a', optionId: 'o' }),
      )
      expect(result).toMatchObject({ ok: false, code: 'not_found' })
    }

    expect(engine.dispatched).toEqual([])
  })

  it('reports an engine refusal rather than claiming success', async () => {
    const { host } = await grantedHost({
      engine: fakeEngine({
        dispatch: async () => ({ accepted: false, reason: 'a turn is already running' }),
      }) as unknown as RemoteHostDeps['engine'],
    })

    const result = await host.execute(
      CALLER,
      command('session.prompt', { sessionId: 'sess_a', text: 'hi' }),
    )

    expect(result).toMatchObject({ ok: false, message: 'a turn is already running' })
  })

  it('refuses an integration this desktop cannot perform', async () => {
    const { host, engine } = await grantedHost()

    const result = await host.execute(
      CALLER,
      command('changes.integrate', {
        sessionId: 'sess_a',
        snapshotCommit: 'a'.repeat(40),
        expectedParentSnapshot: 'b'.repeat(40),
      }),
    )

    // The contract declares the operation; this host does not serve it. The
    // refusal has to be explicit — a `never` arm would only prove it at
    // compile time, and `changes.integrate` reaching a host that cannot
    // integrate must not look like success.
    expect(result).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(engine.dispatched).toEqual([])
  })
})

describe('devices', () => {
  async function withDevice(): Promise<{
    host: ReturnType<typeof createRemoteHost>
    pairing: PairingService
    deviceId: string
  }> {
    const pairing = new PairingService()
    const key = deviceKey()
    const invitation = pairing.begin('http://127.0.0.1:1')
    const registered = pairing.request(invitation.invitationId, {
      displayName: 'Phone',
      publicKey: key.jwk,
    })
    if (!registered.ok) throw new Error(`registration refused: ${registered.code}`)
    pairing.approve(
      invitation.invitationId,
      pairing.pending(invitation.invitationId)?.confirmationCode ?? '',
      ['proj_1'],
    )
    // A device record exists only once the key has proved possession of itself,
    // so the invite has to be redeemed before there is anything to list — by
    // signing the nonce the server issued, not one the phone chose.
    const redeemed = pairing.redeem(invitation.invitationId, {
      nonce: registered.nonce,
      signature: key.sign(registered.nonce),
    })
    if (!redeemed.ok) throw new Error(`redemption refused: ${redeemed.code}`)
    return {
      host: hostFor(await tempStore(), fakeEngine(), { pairing }),
      pairing,
      deviceId: redeemed.device.deviceId,
    }
  }

  it('lists paired devices with what they were granted', async () => {
    const { host } = await withDevice()

    const devices = (await host.query(CALLER, 'device.list', {})) as {
      deviceId: string
      displayName: string
      projectIds: string[]
    }[]

    expect(devices).toHaveLength(1)
    expect(devices[0]?.displayName).toBe('Phone')
    expect(devices[0]?.projectIds).toEqual(['proj_1'])
  })

  it('revokes a device by id', async () => {
    const { host, deviceId } = await withDevice()
    expect(host.capabilities()).toContain('device.revoke')

    const result = (await host.query(CALLER, 'device.revoke', { deviceId })) as {
      revoked: boolean
    }

    expect(result.revoked).toBe(true)
    expect(await host.query(CALLER, 'device.list', {})).toEqual([])
  })

  it('reports a revoke that named no device as a non-event', async () => {
    const { host } = await withDevice()
    const result = (await host.query(CALLER, 'device.revoke', { deviceId: 'dev_none' })) as {
      revoked: boolean
    }
    expect(result.revoked).toBe(false)
  })
})

describe('session changes', () => {
  const DIFF = [
    'diff --git a/a.txt b/a.txt',
    '--- a/a.txt',
    '+++ b/a.txt',
    '@@ -1 +1 @@',
    '-old',
    '+new',
    'diff --git a/b.txt b/b.txt',
    '--- a/b.txt',
    '+++ b/b.txt',
    '@@ -1 +1 @@',
    '-gone',
    '+here',
  ].join('\n')

  interface GitStubs {
    /** Repo top the stub reports; 'auto' answers the workspace itself. */
    toplevel: string
    diff?: string
    untracked?: string[]
  }

  /** A workspace that is a real directory, with git hidden behind stubs. */
  async function changedHost(
    stubs: GitStubs,
    sessionId = 'sess_a',
    workspaceOverride?: string,
  ): Promise<{ host: ReturnType<typeof createRemoteHost>; workspace: string }> {
    const store = await tempStore()
    await store.append(sessionId, sessionCreated(sessionId))
    const workspace = workspaceOverride ?? (await mkdtemp(join(tmpdir(), 'ari-remote-changes-')))
    roots.push(workspace)
    const engine = fakeEngine({ workspace: async () => workspace })
    vi.spyOn(GitService.prototype, 'runPlumbing').mockImplementation(async (cwd, args) => {
      if (args.includes('rev-parse')) {
        const top = stubs.toplevel === 'auto' ? String(cwd) : stubs.toplevel
        return ok({ stdout: `${top}\n` })
      }
      if (stubs.diff === undefined) return err({ code: 'output_overflow', message: 'too big' })
      return ok({ stdout: stubs.diff })
    })
    vi.spyOn(GitService.prototype, 'status').mockImplementation(async () => {
      await Promise.resolve()
      return ok({
        branch: 'main',
        files: (stubs.untracked ?? []).map((path) => ({
          path,
          staged: false,
          kind: 'untracked' as const,
        })),
      })
    })
    return { host: hostFor(store, engine), workspace }
  }

  it('answers null for a session the device was not granted', async () => {
    const store = await tempStore()
    await store.append('sess_theirs', sessionCreated('sess_theirs', 'proj_ungranted'))
    const host = hostFor(store, fakeEngine())

    expect(await host.query(CALLER, 'changes.files', { sessionId: 'sess_theirs' })).toBeNull()
    expect(
      await host.query(CALLER, 'changes.diff', { sessionId: 'sess_theirs', path: 'a.txt' }),
    ).toBeNull()
  })

  it('reports unavailable when the session has no workspace', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const host = hostFor(store, fakeEngine())

    const files = (await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })) as {
      error: string | null
    }

    expect(files.error).toMatch(/unavailable/)
  })

  it('reports unavailable when the workspace left its repo', async () => {
    const outside = await mkdtemp(join(tmpdir(), 'ari-remote-elsewhere-'))
    roots.push(outside)
    const { host, workspace } = await changedHost({ toplevel: outside, diff: DIFF })

    const files = (await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })) as {
      error: string | null
    }

    expect(workspace).not.toBe(outside)
    expect(files.error).toMatch(/unavailable/)
  })

  it('lists files without hunks and serves one file with them', async () => {
    const { host } = await changedHost({ toplevel: 'auto', diff: DIFF })

    const files = await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })
    expect(remoteChangesSchema.safeParse(files).success).toBe(true)
    expect(files).toMatchObject({
      base: 'workspace-head',
      error: null,
      files: [{ path: 'a.txt' }, { path: 'b.txt' }],
    })
    // Hunks travel only with the single-file read, not the list.
    for (const file of (files as { files: Record<string, unknown>[] }).files) {
      expect(file).not.toHaveProperty('hunks')
    }

    const one = (await host.query(CALLER, 'changes.diff', {
      sessionId: 'sess_a',
      path: 'a.txt',
    })) as { file: { path: string; hunks: { header: string }[] } | null; error: string | null }
    expect(one.error).toBeNull()
    expect(one.file?.path).toBe('a.txt')
    expect(one.file?.hunks[0]?.header).toContain('@@ -1 +1 @@')

    const missing = (await host.query(CALLER, 'changes.diff', {
      sessionId: 'sess_a',
      path: 'nope.txt',
    })) as { file: null; error: string | null }
    expect(missing.file).toBeNull()
    expect(missing.error).toBeNull()
  })

  it('names an untracked file with no hunks to preview', async () => {
    const { host } = await changedHost({ toplevel: 'auto', diff: DIFF, untracked: ['new.txt'] })

    const files = (await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })) as {
      files: { path: string; isNew?: boolean }[]
    }

    expect(files.files.map((file) => file.path)).toEqual(['a.txt', 'b.txt', 'new.txt'])
    const one = (await host.query(CALLER, 'changes.diff', {
      sessionId: 'sess_a',
      path: 'new.txt',
    })) as { file: { hunks: unknown[] } | null }
    expect(one.file?.hunks).toEqual([])
  })

  it('says the diff was too large instead of failing the query', async () => {
    const { host } = await changedHost({ toplevel: 'auto' })

    const files = (await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })) as {
      error: string | null
    }

    expect(files.error).toMatch(/size limit/)
  })

  it('reads a subdirectory of the repo, not only its top', async () => {
    const top = await mkdtemp(join(tmpdir(), 'ari-remote-repo-'))
    roots.push(top)
    const sub = join(top, 'packages', 'app')
    await mkdir(sub, { recursive: true })
    const { host } = await changedHost({ toplevel: top, diff: DIFF }, 'sess_a', sub)

    const files = (await host.query(CALLER, 'changes.files', { sessionId: 'sess_a' })) as {
      files: unknown[]
      error: string | null
    }

    expect(files.error).toBeNull()
    expect(files.files).toHaveLength(2)
  })
})

describe('model catalog', () => {
  it('keeps native aliases and defaults usable for model updates and isolated forks', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_core', {
      type: 'session.created',
      session: { ...sessionFixture('sess_core'), driverKind: 'ari-core', modelId: 'ep:local' },
    })
    const engine = fakeEngine()
    const fork = vi.fn(async () => ({ ok: true as const, result: { sessionId: 'child' } }))
    const host = hostFor(store, engine, {
      driverKinds: () => ['claude', 'ari-core'],
      fork,
      listModels: async () => [
        {
          driverKind: 'claude',
          available: true,
          models: [{ id: 'claude-opus-current', label: 'Opus', aliases: ['opus'] }],
        },
        {
          driverKind: 'ari-core',
          available: true,
          defaultModelId: 'ep:local:model',
          models: [{ id: 'ep:local:model', label: 'Local', aliases: ['ep:local', 'local'] }],
        },
      ],
    })
    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_a', modelId: 'opus' }),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_a', modelId: 'default' }),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_core', modelId: null }),
      ),
    ).toMatchObject({ ok: true })
    expect(engine.dispatched).toEqual([
      { type: 'session.update', sessionId: 'sess_a', modelId: 'opus' },
      { type: 'session.update', sessionId: 'sess_a', modelId: null },
      { type: 'session.update', sessionId: 'sess_core', modelId: 'ep:local:model' },
    ])
    await host.execute(
      CALLER,
      command('session.fork', { sessionId: 'sess_a', title: 'Alias', modelId: 'opus' }),
    )
    expect(fork).toHaveBeenLastCalledWith(
      CALLER.deviceId,
      expect.objectContaining({ modelId: 'claude-opus-current' }),
    )
    await host.execute(
      CALLER,
      command('session.fork', { sessionId: 'sess_a', title: 'Default', modelId: 'default' }),
    )
    expect(
      (fork.mock.calls.at(-1) as unknown as [string, Record<string, unknown>])[1]['modelId'],
    ).toBeUndefined()
    await host.execute(
      CALLER,
      command('session.fork', { sessionId: 'sess_core', title: 'Endpoint default' }),
    )
    expect(fork).toHaveBeenLastCalledWith(
      CALLER.deviceId,
      expect.objectContaining({ modelId: 'ep:local:model' }),
    )
  })
  it('serves the providers with their catalog models', async () => {
    const host = hostFor(await tempStore(), fakeEngine())

    expect(host.capabilities()).toContain('models.list')
    const catalog = await host.query(CALLER, 'models.list', {})

    expect(remoteModelCatalogSchema.safeParse(catalog).success).toBe(true)
    expect(catalog).toEqual({
      defaults: {
        driverKind: 'claude',
        modelId: null,
        permissionMode: 'ask',
        configuredDriverKind: 'claude',
      },
      providers: [
        { driverKind: 'claude', available: true, models: [{ id: 'model-a', label: 'Model A' }] },
        { driverKind: 'codex', available: true, models: [] },
      ],
    })
  })
})

describe('provider allowance', () => {
  it('is offered only by a desktop that can read it', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    expect(host.capabilities()).not.toContain('usage.allowance')
  })

  it('serves the windows and the reset count, never the ids that redeem one', async () => {
    const allowance = vi.fn(async () => ({
      kind: 'claude',
      status: 'available' as const,
      windows: [
        { label: '5h', usedPercent: 41.5, resetsAt: 9_000 },
        { label: 'Weekly', usedPercent: 140, resetsAt: null, resetText: 'Friday' },
      ],
      resetCredits: {
        availableCount: 2,
        nextExpiresAt: 50_000,
        nextCreditId: 'grant_secret',
        credits: [
          {
            expiresAt: 50_000,
            kind: 'weekly' as const,
            next: true as const,
            creditId: 'grant_secret',
          },
          { expiresAt: null },
        ],
      },
      updatedAt: 1_000,
      checkedAt: 1_000,
      detail: '',
    }))
    const host = hostFor(await tempStore(), fakeEngine(), { allowance })
    expect(host.capabilities()).toContain('usage.allowance')

    // Not project-scoped: a device with no grants still reads its owner's account.
    const result = await host.query(STRANGER, 'usage.allowance', { driverKind: 'claude' })

    expect(allowance).toHaveBeenCalledWith('claude')
    expect(remoteAllowanceSchema.safeParse(result).success).toBe(true)
    expect(result).toEqual({
      driverKind: 'claude',
      status: 'available',
      windows: [
        { label: '5h', usedPercent: 41.5, resetsAt: 9_000 },
        { label: 'Weekly', usedPercent: 100, resetsAt: null, resetText: 'Friday' },
      ],
      bankedResets: 2,
      resets: [{ expiresAt: 50_000, kind: 'weekly', next: true, pick: true }, { expiresAt: null }],
      updatedAt: 1_000,
    })
    expect(JSON.stringify(result)).not.toContain('grant_secret')
  })

  it('refuses a provider the contract does not name', async () => {
    const allowance = vi.fn()
    const host = hostFor(await tempStore(), fakeEngine(), { allowance })
    await expect(host.query(CALLER, 'usage.allowance', { driverKind: 'nope' })).rejects.toThrow()
    expect(allowance).not.toHaveBeenCalled()
  })
})

describe('spending a banked reset from a phone', () => {
  const after = {
    kind: 'claude',
    status: 'available' as const,
    windows: [{ label: '5h', usedPercent: 0, resetsAt: 9_000 }],
    resetCredits: { availableCount: 1, nextExpiresAt: null, nextCreditId: 'grant_next' },
    updatedAt: 2_000,
    checkedAt: 2_000,
    detail: '',
  }

  it('is offered only by a desktop that can do it', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    expect(host.capabilities()).not.toContain('usage.redeem')
    expect(await host.execute(CALLER, command('usage.redeem', { driverKind: 'claude' }))).toEqual({
      ok: false,
      code: 'unsupported_capability',
      message: 'Using a reset is not available on this desktop.',
    })
  })

  it('answers with what the provider said and the allowance it leaves, without a grant id', async () => {
    const redeemReset = vi.fn(async () => ({
      ok: true as const,
      outcome: 'reset' as const,
      allowance: after,
    }))
    const host = hostFor(await tempStore(), fakeEngine(), { redeemReset })
    expect(host.capabilities()).toContain('usage.redeem')

    // The account's, like the allowance itself: no project grant is needed.
    const reply = await host.execute(STRANGER, command('usage.redeem', { driverKind: 'claude' }))

    expect(redeemReset).toHaveBeenCalledWith('claude', undefined)
    expect(reply.ok && remoteRedeemSchema.safeParse(reply.result).success).toBe(true)
    expect(reply).toEqual({
      ok: true,
      result: {
        outcome: 'reset',
        allowance: {
          driverKind: 'claude',
          status: 'available',
          windows: [{ label: '5h', usedPercent: 0, resetsAt: 9_000 }],
          bankedResets: 1,
          updatedAt: 2_000,
        },
      },
    })
    expect(JSON.stringify(reply)).not.toContain('grant_next')
  })

  it('passes on which reset the phone chose', async () => {
    const redeemReset = vi.fn(async () => ({
      ok: true as const,
      outcome: 'reset' as const,
      allowance: after,
    }))
    const host = hostFor(await tempStore(), fakeEngine(), { redeemReset })
    const reset = { kind: 'fable', expiresAt: 50_000 }
    await host.execute(CALLER, command('usage.redeem', { driverKind: 'claude', reset }))
    expect(redeemReset).toHaveBeenCalledWith('claude', reset)
  })

  it('passes on the reason a reset could not be used', async () => {
    const redeemReset = vi.fn(async () => ({
      ok: false as const,
      error: 'Claude is turned off. Turn it on in Settings > Providers to use this session.',
    }))
    const host = hostFor(await tempStore(), fakeEngine(), { redeemReset })
    expect(await host.execute(CALLER, command('usage.redeem', { driverKind: 'claude' }))).toEqual({
      ok: false,
      code: 'conflict',
      message: 'Claude is turned off. Turn it on in Settings > Providers to use this session.',
    })
  })
})

describe('a provider’s accounts from a phone', () => {
  const listed = (active: string) => ({
    supported: true,
    accounts: [
      {
        id: 'default',
        label: 'Default',
        isDefault: true,
        active: active === 'default',
        identity: { signedIn: true, email: 'owner@home.example', plan: 'max' },
      },
      {
        id: 'work',
        label: 'Work',
        isDefault: false,
        active: active === 'work',
        identity: null,
      },
    ],
  })
  const accounts = () => ({
    list: vi.fn(async () => listed('default')),
    activate: vi.fn(async (_kind: DriverKind, id: string) => listed(id)),
  })

  it('is offered only by a desktop that has the feature', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    expect(host.capabilities()).not.toContain('accounts.list')
    expect(host.capabilities()).not.toContain('accounts.activate')
  })

  it('lists label, state and plan, and keeps the address the account is signed in with', async () => {
    const deps = accounts()
    const host = hostFor(await tempStore(), fakeEngine(), { accounts: deps })
    expect(host.capabilities()).toEqual(
      expect.arrayContaining(['accounts.list', 'accounts.activate']),
    )

    const result = await host.query(STRANGER, 'accounts.list', { driverKind: 'claude' })

    expect(deps.list).toHaveBeenCalledWith('claude')
    expect(remoteAccountsSchema.safeParse(result).success).toBe(true)
    expect(result).toEqual({
      driverKind: 'claude',
      accounts: [
        { id: 'default', label: 'Default', active: true, signedIn: true, plan: 'max' },
        { id: 'work', label: 'Work', active: false, signedIn: null, plan: null },
      ],
    })
    expect(JSON.stringify(result)).not.toContain('owner@home.example')
  })

  it('answers with no accounts for a provider that has none to offer', async () => {
    const deps = { ...accounts(), list: vi.fn(async () => ({ supported: false, accounts: [] })) }
    const host = hostFor(await tempStore(), fakeEngine(), { accounts: deps })
    expect(await host.query(CALLER, 'accounts.list', { driverKind: 'grok' })).toEqual({
      driverKind: 'grok',
      accounts: [],
    })
  })

  it('switches the account the provider runs as and answers with the new list', async () => {
    const deps = accounts()
    const host = hostFor(await tempStore(), fakeEngine(), { accounts: deps })

    const reply = await host.execute(
      CALLER,
      command('accounts.activate', { driverKind: 'claude', accountId: 'work' }),
    )

    expect(deps.activate).toHaveBeenCalledWith('claude', 'work')
    expect(reply).toMatchObject({
      ok: true,
      result: {
        accounts: [
          { id: 'default', active: false },
          { id: 'work', active: true },
        ],
      },
    })
  })

  it('refuses with the desktop’s reason when the switch did not happen', async () => {
    const deps = {
      ...accounts(),
      activate: vi.fn(async () => ({
        ...listed('default'),
        error: 'That account no longer exists.',
      })),
    }
    const host = hostFor(await tempStore(), fakeEngine(), { accounts: deps })
    expect(
      await host.execute(
        CALLER,
        command('accounts.activate', { driverKind: 'claude', accountId: 'gone' }),
      ),
    ).toEqual({ ok: false, code: 'conflict', message: 'That account no longer exists.' })
  })
})

describe('event subscription', () => {
  it('forwards only the subscribed session and stops after unsubscribe', async () => {
    const store = await tempStore()
    const host = hostFor(store, fakeEngine())
    const seen: string[] = []
    const unsubscribe = host.subscribe(CALLER, 'sess_a', (event) => seen.push(event.sessionId))

    await store.append('sess_a', { type: 'session.updated', title: 'mine' })
    await store.append('sess_b', { type: 'session.updated', title: 'not mine' })
    unsubscribe()
    await store.append('sess_a', { type: 'session.updated', title: 'after' })

    expect(seen).toEqual(['sess_a'])
  })
})

describe('mobile workspace capabilities', () => {
  it('finds attention across every granted session and paginates without including other projects', async () => {
    const store = await tempStore()
    for (let i = 0; i < 16; i++)
      await store.append(
        `sess_${String(i).padStart(2, '0')}`,
        sessionCreated(`sess_${String(i).padStart(2, '0')}`),
      )
    await store.append('sess_14', {
      type: 'approval.requested',
      approvalId: 'a',
      toolName: 'Bash',
      summaryJson: '{}',
      options: [{ optionId: 'exact', name: 'Allow once', kind: 'allow_once' }],
    })
    await store.append('sess_15', {
      type: 'input.requested',
      inputId: 'q',
      prompt: 'Which branch?',
      choicesJson: '["main"]',
    })
    await store.append('sess_secret', sessionCreated('sess_secret', 'proj_ungranted'))
    await store.append('sess_secret', {
      type: 'approval.requested',
      approvalId: 'secret',
      toolName: 'Bash',
      summaryJson: '{}',
      options: [],
    })
    const host = hostFor(store, fakeEngine())
    const first = await host.query(CALLER, 'attention.list', { limit: 1 })
    expect(remoteAttentionSchema.safeParse(first).success).toBe(true)
    expect(first).toMatchObject({
      items: [{ sessionId: 'sess_14', pendingApprovals: [{ options: [{ optionId: 'exact' }] }] }],
      nextCursor: 'sess_14',
    })
    expect(
      await host.query(CALLER, 'attention.list', { cursor: 'sess_14', limit: 1 }),
    ).toMatchObject({
      items: [{ sessionId: 'sess_15', pendingInputs: [{ inputId: 'q' }] }],
      nextCursor: null,
    })
    expect(await host.query(STRANGER, 'attention.list', {})).toEqual({
      items: [],
      nextCursor: null,
    })
  })

  it('reads files only from the authorized session workspace', async () => {
    const store = await tempStore()
    const root = await mkdtemp(join(tmpdir(), 'ari-remote-scope-'))
    roots.push(root)
    await writeFile(join(root, 'code.ts'), 'const scoped = true')
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine({ workspace: async () => root })
    const host = hostFor(store, engine)
    expect(
      await host.query(CALLER, 'files.read', { sessionId: 'sess_a', path: 'code.ts' }),
    ).toMatchObject({ content: 'const scoped = true' })
    expect(
      await host.query(STRANGER, 'files.read', { sessionId: 'sess_a', path: 'code.ts' }),
    ).toBeNull()
    expect(await host.query(STRANGER, 'files.list', { sessionId: 'sess_a' })).toBeNull()
  })

  it('changes effort and permission mode on a session', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    const host = hostFor(store, engine, { listModels: async () => EFFORT_MODELS })

    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_a', permissionMode: 'full', effort: 'low' }),
      ),
    ).toMatchObject({ ok: true })
    expect(
      await host.execute(CALLER, command('session.update', { sessionId: 'sess_a', effort: null })),
    ).toMatchObject({ ok: true })
    expect(engine.dispatched).toEqual([
      { type: 'session.update', sessionId: 'sess_a', permissionMode: 'full', effort: 'low' },
      { type: 'session.update', sessionId: 'sess_a', effort: null },
    ])
  })

  it('takes a speed only where the session model offers it', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    const speeds = [{ id: 'fast', label: 'Fast' }]
    const host = hostFor(store, engine, {
      listModels: async () => [
        {
          driverKind: 'claude',
          models: [
            { id: 'model-a', label: 'Model A', speeds },
            { id: 'model-b', label: 'Model B' },
          ],
        },
      ],
    })
    const update = (fields: Record<string, unknown>) =>
      host.execute(CALLER, command('session.update', { sessionId: 'sess_a', ...fields }))
    expect(await update({ modelId: 'model-a', speed: 'fast' })).toMatchObject({ ok: true })
    expect(await update({ speed: null })).toMatchObject({ ok: true })
    expect(await update({ modelId: 'model-b', speed: 'fast' })).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
    expect(engine.dispatched).toMatchObject([{ speed: 'fast' }, { speed: null }])
  })

  it('refuses an effort the session provider does not offer', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    const host = hostFor(store, engine, { listModels: async () => EFFORT_MODELS })

    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_a', effort: 'ludicrous' }),
      ),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(engine.dispatched).toEqual([])
  })

  it('accepts an effort only the selected model offers', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    const asked: unknown[] = []
    const host = hostFor(store, engine, {
      effortsForModel: async (kind, modelId) => {
        asked.push([kind, modelId])
        return [{ id: 'max', label: 'Max' }]
      },
    })

    expect(host.capabilities()).toContain('models.efforts')
    expect(
      await host.query(CALLER, 'models.efforts', { driverKind: 'claude', modelId: 'model-a' }),
    ).toEqual({ efforts: [{ id: 'max', label: 'Max' }] })
    expect(
      await host.execute(CALLER, command('session.update', { sessionId: 'sess_a', effort: 'max' })),
    ).toMatchObject({ ok: true })
    expect(asked).toEqual([
      ['claude', 'model-a'],
      ['claude', null],
    ])
  })

  it('does not offer the per-model lookup when the desktop cannot perform it', async () => {
    expect(hostFor(await tempStore(), fakeEngine()).capabilities()).not.toContain('models.efforts')
  })

  it('validates model changes and maps only allowed session updates', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    const engine = fakeEngine()
    const host = hostFor(store, engine)
    expect(
      await host.execute(
        CALLER,
        command('session.update', {
          sessionId: 'sess_a',
          title: 'New title',
          pinned: true,
          modelId: 'model-a',
        }),
      ),
    ).toMatchObject({ ok: true })
    expect(engine.dispatched).toEqual([
      {
        type: 'session.update',
        sessionId: 'sess_a',
        title: 'New title',
        pinned: true,
        modelId: 'model-a',
      },
    ])
    expect(
      await host.execute(
        CALLER,
        command('session.update', { sessionId: 'sess_a', modelId: 'invented-model' }),
      ),
    ).toMatchObject({ ok: false, code: 'unsupported_capability' })
    expect(
      await host.execute(
        STRANGER,
        command('session.update', { sessionId: 'sess_a', pinned: true }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' })
    for (const path of ['../secret', '/etc/passwd', 'C:\\Windows', 'x:stream']) {
      expect(
        remoteQuerySchema.safeParse({ op: 'files.read', sessionId: 'sess_a', path }).success,
      ).toBe(false)
    }
  })

  it('stages verified raster images for one device/session and resolves authorized prompt references', async () => {
    const store = await tempStore()
    await store.append('sess_a', sessionCreated('sess_a'))
    await store.append('sess_b', sessionCreated('sess_b'))
    const root = await mkdtemp(join(tmpdir(), 'ari-remote-images-'))
    roots.push(root)
    const attachments = new AttachmentStore(root)
    const engine = fakeEngine()
    const host = hostFor(store, engine, { attachments })
    const image = {
      name: 'screen.png',
      mimeType: 'image/png',
      dataBase64:
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVQIHWP4z8DwHwAFgAI/ScLbtAAAAABJRU5ErkJggg==',
    }
    const staged = await host.execute(
      CALLER,
      command('attachments.stage', { sessionId: 'sess_a', files: [image] }),
    )
    expect(staged.ok).toBe(true)
    const refs = (staged as { result: { attachments: { id: string; name: string }[] } }).result
      .attachments
    const id = refs[0]?.id
    expect(
      await host.query(CALLER, 'attachments.read', { sessionId: 'sess_a', attachmentId: id }),
    ).toMatchObject({ attachment: { dataBase64: image.dataBase64 }, error: null })
    const peer = { ...CALLER, deviceId: 'another_phone' }
    expect(
      await host.query(peer, 'attachments.read', { sessionId: 'sess_a', attachmentId: id }),
    ).toMatchObject({ attachment: null })
    expect(
      await host.query(CALLER, 'attachments.read', { sessionId: 'sess_b', attachmentId: id }),
    ).toMatchObject({ attachment: null })
    expect(
      await host.execute(
        CALLER,
        command('session.prompt', { sessionId: 'sess_b', text: 'look', attachmentIds: [id] }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' })
    expect(
      await host.execute(
        CALLER,
        command('session.prompt', { sessionId: 'sess_a', text: '', attachmentIds: [id] }),
      ),
    ).toMatchObject({ ok: true })
    expect(engine.dispatched[0]).toMatchObject({
      type: 'message.enqueue',
      live: true,
      text: '',
      attachments: refs,
    })
    expect(
      await host.execute(
        CALLER,
        command('attachments.stage', {
          sessionId: 'sess_a',
          files: [{ ...image, dataBase64: 'aGVsbG8=' }],
        }),
      ),
    ).toMatchObject({ ok: false })
    expect(
      await host.execute(
        STRANGER,
        command('attachments.stage', { sessionId: 'sess_a', files: [image] }),
      ),
    ).toMatchObject({ ok: false, code: 'not_found' })
    expect(
      await host.execute(CALLER, command('session.prompt', { sessionId: 'sess_a', text: ' ' })),
    ).toMatchObject({ ok: false })
    await store.append('sess_a', {
      type: 'user.message.added',
      message: {
        id: 'm',
        sessionId: 'sess_a',
        turnId: null,
        role: 'user',
        parts: [
          {
            type: 'image',
            attachmentId: String(id),
            name: image.name,
            mimeType: image.mimeType,
            size: Buffer.from(image.dataBase64, 'base64').length,
          },
        ],
        createdAt: 1,
      },
    })
    const afterRestart = hostFor(store, engine, { attachments })
    expect(
      await afterRestart.query(peer, 'attachments.read', { sessionId: 'sess_a', attachmentId: id }),
    ).toMatchObject({ attachment: { name: image.name } })
  })
})

describe('a phone reading over a slow link', () => {
  function said(id: string, text: string, role: 'user' | 'assistant' = 'user'): UnstampedEvent {
    return role === 'user'
      ? {
          type: 'user.message.added',
          message: {
            id,
            sessionId: 'sess_long',
            turnId: null,
            role,
            parts: [{ type: 'text', text }],
            createdAt: 1,
          },
        }
      : { type: 'assistant.parts.appended', messageId: id, parts: [{ type: 'text', text }] }
  }

  it('sends the newest page of a long transcript, and older pages on request', async () => {
    const store = await tempStore()
    await store.append('sess_long', sessionCreated('sess_long'))
    for (let index = 0; index < 7; index++)
      await store.append('sess_long', said(`m${index}`, `message ${index}`))
    const host = hostFor(store, fakeEngine())
    const everything = (await host.query(CALLER, 'session.get', { sessionId: 'sess_long' })) as {
      messages: { id: string }[]
      earlier?: number
    }
    // A client from before paging still receives everything.
    expect(everything.messages).toHaveLength(7)
    expect(everything.earlier).toBeUndefined()
    const newest = (await host.query(CALLER, 'session.get', {
      sessionId: 'sess_long',
      limit: 3,
    })) as {
      messages: { id: string }[]
      earlier: number
    }
    expect(newest.messages.map((message) => message.id)).toEqual(['m4', 'm5', 'm6'])
    expect(newest.earlier).toBe(4)
    const older = (await host.query(CALLER, 'session.get', {
      sessionId: 'sess_long',
      limit: 3,
      before: 'm4',
    })) as { messages: { id: string }[]; earlier: number }
    expect(older.messages.map((message) => message.id)).toEqual(['m1', 'm2', 'm3'])
    expect(older.earlier).toBe(1)
  })

  it('reports a running session whose turn is not executing as not live', async () => {
    const store = await tempStore()
    await store.append('sess_orphan', sessionCreated('sess_orphan'))
    await store.append('sess_orphan', {
      type: 'session.status.changed',
      from: 'idle',
      to: 'running',
      reason: null,
    })
    await store.append('sess_busy', sessionCreated('sess_busy'))
    await store.append('sess_busy', {
      type: 'session.status.changed',
      from: 'idle',
      to: 'running',
      reason: null,
    })
    await store.append('sess_idle', sessionCreated('sess_idle'))
    const engine = { ...fakeEngine(), hasLiveTurn: (id: string) => id === 'sess_busy' }
    const host = hostFor(store, engine as FakeEngine)
    await host.query(CALLER, 'session.list', {})
    // Past the grace a new turn gets before its task is registered.
    vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 60_000)
    const rows = (await host.query(CALLER, 'session.list', {})) as { id: string; live?: boolean }[]
    const live = Object.fromEntries(rows.map((row) => [row.id, row.live]))
    expect(live).toEqual({ sess_orphan: false, sess_busy: true, sess_idle: undefined })
    const read = (await host.query(CALLER, 'session.get', {
      sessionId: 'sess_orphan',
      limit: 10,
    })) as {
      summary: { live?: boolean }
    }
    expect(read.summary.live).toBe(false)
  })

  it('marks a session that carries on without a turn', async () => {
    const store = await tempStore()
    await store.append('sess_tasks', sessionCreated('sess_tasks'))
    await store.append('sess_idle', sessionCreated('sess_idle'))
    const host = hostFor(store, fakeEngine(), {
      backgroundWork: (id: string) => id === 'sess_tasks',
    })
    const rows = (await host.query(CALLER, 'session.list', {})) as {
      id: string
      background?: true
    }[]
    expect(Object.fromEntries(rows.map((row) => [row.id, row.background]))).toEqual({
      sess_tasks: true,
      sess_idle: undefined,
    })
  })

  it('gives a turn that has just started the benefit of the doubt', async () => {
    const store = await tempStore()
    await store.append('sess_new', sessionCreated('sess_new'))
    await store.append('sess_new', {
      type: 'session.status.changed',
      from: 'idle',
      to: 'running',
      reason: null,
    })
    const host = hostFor(store, { ...fakeEngine(), hasLiveTurn: () => false } as FakeEngine)
    const rows = (await host.query(CALLER, 'session.list', {})) as { live?: boolean }[]
    expect(rows[0]?.live).toBe(true)
  })
})

describe('push notifications from a phone', () => {
  const subscription = {
    endpoint: 'https://push.example.net/send/abc',
    keys: { p256dh: 'B'.repeat(87), auth: 'A'.repeat(22) },
  }
  function pushDeps(accepts = true) {
    return {
      publicKey: vi.fn(() => 'K'.repeat(87)),
      subscribe: vi.fn(() => accepts),
      unsubscribe: vi.fn(),
    }
  }

  it('is not offered by a desktop that cannot send them', async () => {
    const host = hostFor(await tempStore(), fakeEngine())
    for (const op of ['push.key', 'push.subscribe', 'push.unsubscribe'])
      expect(host.capabilities()).not.toContain(op)
    expect(await host.query(CALLER, 'push.key', {})).toBeNull()
    expect(await host.execute(CALLER, command('push.subscribe', subscription))).toMatchObject({
      ok: false,
      code: 'unsupported_capability',
    })
  })

  it('hands out the key and files the subscription under the caller, with its reach', async () => {
    const push = pushDeps()
    const host = hostFor(await tempStore(), fakeEngine(), { push })
    expect(host.capabilities()).toEqual(
      expect.arrayContaining(['push.key', 'push.subscribe', 'push.unsubscribe']),
    )
    expect(await host.query(CALLER, 'push.key', {})).toEqual({ publicKey: 'K'.repeat(87) })
    expect(await host.execute(CALLER, command('push.subscribe', subscription))).toEqual({
      ok: true,
      result: { accepted: true },
    })
    expect(push.subscribe).toHaveBeenCalledWith('dev_phone', subscription, {
      allProjects: false,
      projectIds: ['proj_1', 'proj_2'],
    })
    expect(await host.execute(CALLER, command('push.unsubscribe', {}))).toEqual({
      ok: true,
      result: { accepted: true },
    })
    expect(push.unsubscribe).toHaveBeenCalledWith('dev_phone')
  })

  it('uses the device the gateway still admits, and refuses one it no longer does', async () => {
    const push = pushDeps()
    const host = hostFor(await tempStore(), fakeEngine(), { push })
    const renewed: RemoteCaller = {
      ...CALLER,
      revalidate: () => ({ deviceId: 'dev_phone', allProjects: true, projectIds: [] }),
    }
    await host.execute(renewed, command('push.subscribe', subscription))
    expect(push.subscribe).toHaveBeenCalledWith('dev_phone', subscription, {
      allProjects: true,
      projectIds: [],
    })
    const gone: RemoteCaller = { ...CALLER, revalidate: () => undefined }
    expect(await host.execute(gone, command('push.subscribe', subscription))).toMatchObject({
      ok: false,
    })
    expect(push.subscribe).toHaveBeenCalledTimes(1)
  })

  it('says so when the address is not a push service it will post to', async () => {
    const host = hostFor(await tempStore(), fakeEngine(), { push: pushDeps(false) })
    expect(await host.execute(CALLER, command('push.subscribe', subscription))).toMatchObject({
      ok: false,
      code: 'conflict',
    })
  })
})

describe('chats without a project', () => {
  const everything: RemoteCaller = { deviceId: 'phone', projectIds: [], allProjects: true }
  const some: RemoteCaller = {
    deviceId: 'tablet',
    projectIds: ['proj_1', LOOSE_PROJECT_ID, 'chat_2026-12-23-aaaa'],
  }
  const chats = () => {
    const discard = vi.fn(async () => undefined)
    const create = vi.fn(async () => ({
      projectId: 'chat_2026-12-23-aaaa',
      path: '/chats/2026-12-23-aaaa',
      discard,
    }))
    return { create, discard }
  }
  const start = command('session.create', { projectId: LOOSE_PROJECT_ID })

  it('starts one in a folder made for it, and lists it like any session', async () => {
    const store = await tempStore()
    const engine = fakeEngine()
    const folders = chats()
    const host = hostFor(store, engine, { chats: folders, hasProject: async () => false })
    expect(host.looseChats).toBe(true)
    expect(await host.execute(everything, start)).toMatchObject({ ok: true })
    expect(engine.created).toMatchObject([{ projectId: 'chat_2026-12-23-aaaa' }])

    await store.append('chat', sessionCreated('chat', 'chat_2026-12-23-aaaa'))
    expect((await host.listSessions(everything)).map((row) => row.id)).toEqual(['chat'])
    expect(await host.getSession(everything, 'chat')).toBeDefined()
  })

  it('stays closed to a device limited to certain projects, whatever ids it holds', async () => {
    const store = await tempStore()
    await store.append('chat', sessionCreated('chat', 'chat_2026-12-23-aaaa'))
    const engine = fakeEngine()
    const folders = chats()
    const host = hostFor(store, engine, { chats: folders })
    expect(await host.execute(some, start)).toMatchObject({ ok: false, code: 'not_found' })
    expect(folders.create).not.toHaveBeenCalled()
    expect(await host.listSessions(some)).toEqual([])
    expect(await host.getSession(some, 'chat')).toBeUndefined()
  })

  it('never starts a session in the folder of an existing chat by naming it', async () => {
    const engine = fakeEngine()
    const host = hostFor(await tempStore(), engine, { chats: chats() })
    const create = command('session.create', { projectId: 'chat_2026-12-23-aaaa' })
    expect(await host.execute(everything, create)).toMatchObject({ ok: false, code: 'not_found' })
    expect(engine.created).toHaveLength(0)
  })

  it('is not offered by a desktop that cannot make the folder', async () => {
    const host = hostFor(await tempStore(), fakeEngine(), { hasProject: async () => false })
    expect(host.looseChats).toBe(false)
    expect(await host.execute(everything, start)).toMatchObject({ ok: false, code: 'not_found' })
  })
})
