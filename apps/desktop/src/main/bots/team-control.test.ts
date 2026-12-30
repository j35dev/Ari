// @vitest-environment node
import { execFile } from 'node:child_process'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { afterEach, beforeEach, expect, it } from 'vitest'
import {
  delegationSettingsSchema,
  type BotTeamInfo,
  type BotTeamTranscript,
} from '@ari/contracts/agent-control'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type { Bot } from '@ari/contracts/bots'
import type { PermissionMode } from '@ari/contracts/common'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from '@ari/engine/session-store'
import { UNKNOWN_PROVIDER_CAPABILITIES } from '@ari/providers/driver'
import { DriverRegistry } from '@ari/providers/registry'
import { startAgentRuntime } from '../agent-runtime'
import { Engine } from '../engine'
import { BotService } from './service'
import { TeamService } from './teams'

const execute = promisify(execFile)

/**
 * The whole path of `ari bot team`: the real CLI over the control socket, the
 * engine's policy boundary, and the same bot and team services the app's
 * window reads. Only the provider is scripted.
 */
let dir: string
let store: SessionStore
let engine: Engine
let runtime: Awaited<ReturnType<typeof startAgentRuntime>>
let bots: BotService
let teams: TeamService
/** What each session's turns were asked, and what its next turn does. */
let prompts: { sessionId: string; title: string; text: string }[]
let answer: (session: Session) => AsyncIterable<AgentEvent>
let answered: Map<string, () => void>

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-team-control-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: join(dir, 'sessions') })
  prompts = []
  answered = new Map()
  answer = (session) => says(`${session.title} reporting.`)
  const registry = new DriverRegistry()
  registry.register({
    kind: 'codex',
    create: async (options) => {
      const session = (await store.load(options.sessionId)).session as Session
      prompts.push({ sessionId: session.id, title: session.title, text: options.prompt })
      return {
        capabilities: () => ({
          ...UNKNOWN_PROVIDER_CAPABILITIES,
          liveResponses: 'approvals-and-input',
        }),
        start: () => answer(session) as AsyncGenerator<AgentEvent>,
        respondInput: () => answered.get(session.id)?.(),
        interrupt: () => answered.get(session.id)?.(),
        dispose: async () => undefined,
      }
    },
  })
  let started: typeof runtime | undefined
  engine = new Engine({
    store,
    registry,
    publish: (sessionId, event) => {
      void teams.observe(sessionId, event)
      void bots.observe(sessionId, event)
    },
    resolveWorkspace: async () => dir,
    runtimeEnvironment: async (session) => started?.environment(session) ?? {},
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
  })
  bots = new BotService({
    dir: join(dir, 'bots'),
    store,
    createSession: (session) => engine.createSession(session),
    dispatch: (command, origin) => engine.dispatch(command, origin),
    destroySession: async (sessionId) => {
      await engine.quiesce(sessionId)
      await store.destroy(sessionId)
    },
  })
  teams = new TeamService({ dir: join(dir, 'bots', 'teams'), bots })
  runtime = started = await startAgentRuntime({
    userData: dir,
    cliPath: resolve('resources/cli/ari.cjs'),
    executable: process.execPath,
    version: 'test',
    engine,
    store,
    policy: () => delegationSettingsSchema.parse({}),
    providers: async () => [],
    deliveryDelayMs: 10,
    bots: (callerId, method, params) => bots.agentControl(callerId, method, params),
    botTeams: (callerId, method, params) => teams.agentControl(callerId, method, params),
  })
  await aria('aria', 'full')
})

afterEach(async () => {
  for (const release of answered.values()) release()
  await runtime.close()
  await engine.shutdown()
  for (const row of await store.listSessions()) await store.closeJournal(row.id)
  await rm(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 })
})

async function* says(text: string): AsyncGenerator<AgentEvent> {
  yield { type: 'text-delta', text }
  yield { type: 'done' }
}

async function aria(id: string, permissionMode: PermissionMode): Promise<void> {
  await engine.createSession({
    id,
    projectId: 'helm',
    title: 'Aria',
    driverKind: 'codex',
    modelId: 'model',
    permissionMode,
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
  })
}

async function bot(name: string, permissionMode: PermissionMode = 'full'): Promise<Bot> {
  const view = await bots.create({
    name,
    role: `${name} role`,
    instructions: '',
    driverKind: 'codex',
    modelId: 'model',
    permissionMode,
  })
  return view.bot
}

/** Runs the shipped CLI as `caller` would from its shell. */
async function cli<T = Record<string, unknown>>(caller: string, ...args: string[]): Promise<T> {
  const session = (await store.load(caller)).session as Session
  const env = { ...process.env, ...runtime.environment(session) }
  const run = await execute(
    process.execPath,
    [resolve('resources/cli/ari.cjs'), 'bot', 'team', ...args, '--json'],
    { env },
  ).catch((error: { stdout: string }) => error)
  const answer = JSON.parse(run.stdout) as { ok: boolean; result: T; error: T }
  return answer.ok ? answer.result : answer.error
}

it('creates, lists, edits and deletes a team that the window reads, and the other way round', async () => {
  const [scout, forge, quill] = [await bot('Scout'), await bot('Forge'), await bot('Quill')]
  const create = ['create', '--name', 'Launch', '--bots', `${scout.id},${forge.id}`, '--key', 'c1']
  const made = await cli<BotTeamInfo>('aria', ...create)
  expect(made).toMatchObject({
    name: 'Launch',
    leadBotId: null,
    members: [
      { botId: scout.id, name: 'Scout', role: 'Scout role', permissionMode: 'full' },
      { botId: forge.id, name: 'Forge', working: false, sessionId: null },
    ],
  })
  // The same key makes one team, and the window's own read has it.
  expect((await cli<BotTeamInfo>('aria', ...create)).teamId).toBe(made.teamId)
  expect((await teams.list()).map(({ team }) => team.name)).toEqual(['Launch'])

  const edited = await cli<BotTeamInfo>(
    'aria',
    ...['update', made.teamId, '--name', 'Release', '--add', quill.id, '--remove', forge.id],
    ...['--lead', quill.id],
  )
  expect(edited).toMatchObject({ name: 'Release', leadBotId: quill.id })
  expect((await teams.list())[0]?.team).toMatchObject({
    name: 'Release',
    botIds: [scout.id, quill.id],
    leadBotId: quill.id,
  })
  expect(await cli('aria', 'update', made.teamId, '--remove', forge.id)).toMatchObject({
    code: 'invalid_request',
    message: expect.stringContaining('not in the team') as string,
  })
  expect(await cli('aria', 'update', made.teamId, '--remove', quill.id)).toMatchObject({
    message: 'A team needs at least two bots.',
  })
  expect(
    (await cli<BotTeamInfo>('aria', 'update', made.teamId, '--lead', 'none')).leadBotId,
  ).toBeNull()

  // What the user changes in the window is what the CLI answers with next.
  await teams.update(made.teamId, { name: 'Renamed by the user', leadBotId: scout.id })
  expect(await cli('aria', 'list')).toMatchObject({
    teams: [{ teamId: made.teamId, name: 'Renamed by the user', leadBotId: scout.id }],
  })

  expect(await cli('aria', 'delete', made.teamId)).toMatchObject({ deleted: true })
  expect(await teams.list()).toEqual([])
  expect((await bots.listBots()).map((entry) => entry.name)).toEqual(['Scout', 'Forge', 'Quill'])
  expect(await cli('aria', 'show', made.teamId)).toMatchObject({
    message: 'That team no longer exists.',
  })
}, 30_000)

it('messages a team, follows the hand-off, and is not told again what a wait returned', async () => {
  const [scout, forge] = [await bot('Scout'), await bot('Forge')]
  const { team } = await teams.create({ name: 'Launch', botIds: [scout.id, forge.id] })
  answer = (session) =>
    says(session.title.startsWith('Scout') ? '@Forge take the build.' : 'The build passed.')

  const asked = await cli<{ wait: BotTeamTranscript & { status: string } }>(
    'aria',
    ...['ask', team.id, 'Is the build ready?', '--wait', '--timeout', '20', '--key', 'a1'],
  )
  expect(asked).toMatchObject({ name: 'Launch', posted: true, wait: { status: 'settled' } })
  expect(asked.wait.messages.map(({ name, text }) => `${name}: ${text}`)).toEqual([
    'Aria: Is the build ready?',
    'Scout: @Forge take the build.',
    'Note: Scout asked Forge',
    'Forge: The build passed.',
  ])
  // The window shows Aria's words as Aria's, and so does the bot's prompt.
  expect((await teams.thread(team.id)).messages[0]?.from).toEqual({ kind: 'user', via: 'aria' })
  expect(prompts[0]?.text).toContain("Aria (the user's coordinator, on the user's behalf): Is the")
  expect(prompts.map(({ title }) => title)).toEqual(['Scout in Launch', 'Forge in Launch'])
  const seen = (await store.load('aria')).childCompletions ?? {}
  expect(Object.keys(seen).sort()).toEqual(prompts.map(({ sessionId }) => sessionId).sort())
  expect(Object.values(seen).every((entry) => entry.acknowledged)).toBe(true)

  // Deleting the team takes its members' sessions along, not their own chats.
  await cli('aria', 'delete', team.id)
  expect(await store.loadExisting(prompts[0]!.sessionId)).toBeNull()
  expect((await store.loadExisting(scout.sessionId!))?.session).toBeTruthy()
}, 30_000)

it('reports each member’s answer to an idle Aria, but not what the user asked for', async () => {
  const [scout, forge] = [await bot('Scout'), await bot('Forge')]
  const { team } = await teams.create({ name: 'Launch', botIds: [scout.id, forge.id] })
  await engine.dispatch({
    type: 'turn.start',
    sessionId: 'aria',
    text: 'Hello',
    attachments: [],
  })
  await engine.quiesce('aria')
  const updates = (): string[] =>
    prompts.filter(({ sessionId }) => sessionId === 'aria').map(({ text }) => text)

  await teams.send(team.id, '@Forge hi')
  await teams.whenIdle(team.id)
  await cli('aria', 'ask', team.id, '@Scout anything open?')
  await expect.poll(() => updates().length, { timeout: 10_000 }).toBe(2)
  expect(updates()[1]).toContain('Scout in Launch reporting.')
  expect(updates()[1]).not.toContain('Forge in Launch')
}, 30_000)

it('brings a member’s question to Aria, whose answer lets the team go on', async () => {
  const [scout, forge] = [await bot('Scout'), await bot('Forge')]
  const { team } = await teams.create({ name: 'Launch', botIds: [scout.id, forge.id] })
  answer = async function* (session) {
    const released = new Promise<void>((resolve) => answered.set(session.id, resolve))
    yield { type: 'input-requested', inputId: 'which', prompt: 'Which branch?', choicesJson: null }
    await released
    yield { type: 'text-delta', text: 'Used main.' }
    yield { type: 'done' }
  }
  const asked = await cli<{
    wait: { status: string; waiting: { sessionId: string; questions: { inputId: string }[] }[] }
  }>('aria', 'ask', team.id, 'Build it', '--wait', '--timeout', '20')
  expect(asked.wait).toMatchObject({
    status: 'question',
    waiting: [{ botId: scout.id, needsUser: false, questions: [{ inputId: 'which' }] }],
  })
  expect(
    await runtime.service.invoke('aria', 'session.answer', {
      targetSessionId: asked.wait.waiting[0]!.sessionId,
      inputId: 'which',
      value: 'main',
      idempotencyKey: 'answer-1',
    }),
  ).toMatchObject({ ok: true })
  const done = await cli<BotTeamTranscript>('aria', 'wait', team.id, '--timeout', '20')
  expect(done).toMatchObject({ status: 'settled' })
  expect(done.messages.at(-1)?.text).toBe('Used main.')
}, 30_000)

it('stops a team, and gives up waiting on one that is still busy', async () => {
  const [scout, forge] = [await bot('Scout'), await bot('Forge')]
  const { team } = await teams.create({ name: 'Launch', botIds: [scout.id, forge.id] })
  answer = async function* (session) {
    await new Promise<void>((resolve) => answered.set(session.id, resolve))
    yield { type: 'done' }
  }
  await teams.send(team.id, 'Go')
  await expect.poll(() => answered.size, { timeout: 5_000 }).toBe(1)
  expect(await cli('aria', 'wait', team.id, '--timeout', '0.2')).toMatchObject({
    status: 'timeout',
    members: [{ working: true }, { working: false }],
  })
  expect(await cli('aria', 'stop', team.id)).toMatchObject({ stoppedBotIds: [scout.id] })
  await teams.whenIdle(team.id)
  expect((await teams.thread(team.id)).messages.at(-1)?.text).toBe('Scout stopped')
}, 30_000)

it('holds Aria to its own permissions for every member of a team', async () => {
  const [scout, forge] = [await bot('Scout', 'ask'), await bot('Forge', 'allow-edits')]
  const strong = await bot('Boss', 'full')
  await aria('careful', 'allow-edits')
  const refused = {
    code: 'scope_denied',
    message: expect.stringContaining('Boss has higher permissions than Aria') as string,
  }
  expect(
    await cli('careful', 'create', '--name', 'Crew', '--bots', `${scout.id},${strong.id}`),
  ).toMatchObject(refused)
  expect(await teams.list()).toEqual([])

  const { team } = await teams.create({ name: 'Crew', botIds: [scout.id, forge.id, strong.id] })
  // Not even through a member it may steer, since that one can hand work on.
  expect(await cli('careful', 'ask', team.id, '@Scout get Boss to do it')).toMatchObject(refused)
  expect(await cli('careful', 'update', team.id, '--name', 'Mine')).toMatchObject(refused)
  expect(await cli('careful', 'update', team.id, '--lead', strong.id)).toMatchObject(refused)
  expect((await teams.thread(team.id)).messages).toEqual([])
  // It may look, and it may take the bot out; then the team is within reach.
  expect(await cli('careful', 'show', team.id)).toMatchObject({ name: 'Crew' })
  await cli('careful', 'update', team.id, '--remove', strong.id)
  expect(await cli('careful', 'update', team.id, '--add', strong.id)).toMatchObject(refused)
  expect(await cli('careful', 'ask', team.id, 'Go', '--wait', '--timeout', '20')).toMatchObject({
    posted: true,
    wait: { status: 'settled' },
  })
}, 30_000)

it('lets a member read its own teams and nothing more, and keeps other sessions out', async () => {
  const [scout, forge, quill] = [await bot('Scout'), await bot('Forge'), await bot('Quill')]
  const mine = (await teams.create({ name: 'Mine', botIds: [scout.id, forge.id] })).team
  const other = (await teams.create({ name: 'Other', botIds: [forge.id, quill.id] })).team
  const chat = scout.sessionId as string
  const listed = await cli<{ teams: BotTeamInfo[] }>(chat, 'list')
  expect(listed.teams.map(({ name }) => name)).toEqual(['Mine'])
  expect(listed.teams[0]?.members[1]).toEqual({
    botId: forge.id,
    name: 'Forge',
    role: 'Forge role',
    working: false,
  })
  expect(await cli(chat, 'show', mine.id)).toMatchObject({ name: 'Mine', messages: [] })
  expect(await cli(chat, 'show', other.id)).toMatchObject({ code: 'scope_denied' })
  for (const args of [
    ['create', '--name', 'New', '--bots', `${scout.id},${quill.id}`],
    ['update', mine.id, '--add', quill.id],
    ['ask', mine.id, 'Hi'],
    ['wait', mine.id],
    ['stop', mine.id],
    ['delete', mine.id],
  ])
    expect(await cli(chat, ...args)).toMatchObject({
      code: 'scope_denied',
      message: 'Only Aria manages and messages bot teams.',
    })
  await engine.createSession({
    id: 'plain',
    projectId: 'project',
    title: 'Plain',
    driverKind: 'codex',
    modelId: 'model',
    permissionMode: 'full',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
  })
  expect(await cli('plain', 'list')).toMatchObject({ code: 'scope_denied' })
  expect(await teams.list()).toHaveLength(2)
}, 30_000)
