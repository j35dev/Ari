// @vitest-environment node
import { mkdtemp, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { BOT_ROUTINE_MAX_FAILURES } from '@ari/contracts/bots'
import type { Command } from '@ari/contracts/commands'
import type { JournalEvent } from '@ari/contracts/events'
import type { Message, MessageOrigin } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import type { SessionReadModel } from '@ari/engine/projection'
import type { SessionStore } from '@ari/engine/session-store'
import { BotService } from './service'

type Model = Pick<
  SessionReadModel,
  | 'session'
  | 'messages'
  | 'activeTurnId'
  | 'pendingApprovals'
  | 'pendingInputs'
  | 'queuedMessages'
  | 'lastTurn'
>

/** Just enough of the engine: sessions that queue, run and settle turns on demand. */
class FakeEngine {
  readonly models = new Map<string, Model>()
  readonly commands: Command[] = []
  refuse: string | null = null
  now = 1_000_000
  #turn = 0
  service!: BotService

  store = {
    load: async (id: string) => this.models.get(id) as SessionReadModel,
    loadExisting: async (id: string) =>
      (this.models.get(id) as SessionReadModel | undefined) ?? null,
    listSessions: async () =>
      [...this.models.values()].flatMap((model) =>
        model.session
          ? [
              {
                ...model.session,
                messageCount: model.messages.length,
                lastMessagePreview: null,
                status: model.activeTurnId ? ('running' as const) : ('idle' as const),
              },
            ]
          : [],
      ),
  } as unknown as Pick<SessionStore, 'load' | 'loadExisting' | 'listSessions'>

  createSession = async (session: Session): Promise<void> => {
    this.models.set(session.id, {
      session,
      messages: [],
      activeTurnId: null,
      pendingApprovals: [],
      pendingInputs: [],
      queuedMessages: [],
    })
  }

  dispatch = async (command: Command, origin?: MessageOrigin) => {
    this.commands.push(command)
    if (this.refuse) return { accepted: false, reason: this.refuse }
    if (!('sessionId' in command)) return { accepted: false }
    const model = this.models.get(command.sessionId)
    if (!model?.session) return { accepted: false, reason: 'missing' }
    if (command.type === 'message.enqueue') {
      if (model.activeTurnId)
        model.queuedMessages.push({
          text: command.text,
          attachments: [],
          ...(origin ? { origin } : {}),
        } as never)
      else this.#begin(model, command.text, origin)
    } else if (command.type === 'turn.interrupt')
      await this.settle(command.sessionId, '', 'interrupted')
    else if (command.type === 'session.update' || command.type === 'session.provider.switch') {
      const { type: _type, sessionId: _id, ...patch } = command
      model.session = { ...model.session, ...patch } as Session
    }
    return { accepted: true }
  }

  #begin(model: Model, text: string, origin?: MessageOrigin): void {
    const turnId = `turn_${String(++this.#turn)}`
    model.activeTurnId = turnId
    model.messages.push({
      id: `u_${turnId}`,
      sessionId: model.session!.id,
      turnId,
      role: 'user',
      ...(origin ? { origin } : {}),
      parts: [{ type: 'text', text }],
      createdAt: this.now,
    } satisfies Message)
  }

  async settle(
    sessionId: string,
    reply: string,
    stopReason: 'completed' | 'interrupted' | 'error' = 'completed',
    errorMessage: string | null = null,
  ): Promise<boolean> {
    const model = this.models.get(sessionId)!
    const turnId = model.activeTurnId!
    if (reply)
      model.messages.push({
        id: `a_${turnId}`,
        sessionId,
        turnId,
        role: 'assistant',
        parts: [{ type: 'text', text: reply }],
        createdAt: this.now,
      })
    model.activeTurnId = null
    model.lastTurn = { turnId, stopReason, settledAt: this.now, errorMessage }
    const skip = await this.service.observe(sessionId, {
      type: 'turn.settled',
      turnId,
      stopReason,
      errorMessage,
    } as unknown as JournalEvent)
    const next = model.queuedMessages.shift()
    if (next) this.#begin(model, next.text, next.origin)
    return skip
  }

  destroySession = async (id: string): Promise<void> => {
    this.models.delete(id)
  }
}

let dir: string
let engine: FakeEngine
let bots: BotService
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-bot-service-'))
  engine = new FakeEngine()
  bots = new BotService({
    dir,
    store: engine.store,
    createSession: engine.createSession,
    dispatch: engine.dispatch,
    destroySession: engine.destroySession,
    now: () => engine.now,
  })
  engine.service = bots
})
afterEach(async () => {
  bots.dispose()
  await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const input = {
  name: 'Scout',
  role: 'Watches releases',
  instructions: 'Check CI first.',
  driverKind: 'claude' as const,
  modelId: 'opus',
}

it('creates a bot with a permanent chat in its own hidden project', async () => {
  const view = await bots.create(input)
  const { bot } = view
  expect(view).toMatchObject({
    status: 'idle',
    line: null,
    unread: false,
    routineCount: 0,
    working: [],
  })
  const session = engine.models.get(bot.sessionId!)!.session!
  expect(session).toMatchObject({
    projectId: bot.id,
    title: 'Scout',
    driverKind: 'claude',
    modelId: 'opus',
    permissionMode: 'full',
    createdBy: { kind: 'human' },
  })
  expect(session).not.toHaveProperty('botId')
  expect((await stat(join(dir, bot.id, 'home'))).isDirectory()).toBe(true)
  expect((await bots.findBotByName('@scout'))?.id).toBe(bot.id)
  expect((await bots.getBot(bot.id))?.name).toBe('Scout')
})

it('gives a chat an earlier version retitled its bot’s name back when it starts', async () => {
  const { bot } = await bots.create(input)
  const other = await bots.create({ ...input, name: 'Quill' })
  const chat = engine.models.get(bot.sessionId!)!
  chat.session = { ...chat.session!, title: 'Check the build' }
  engine.commands.length = 0
  await bots.start()
  expect(chat.session.title).toBe('Scout')
  expect(engine.commands).toEqual([
    { type: 'session.update', sessionId: bot.sessionId, title: 'Scout' },
  ])
  expect(engine.models.get(other.bot.sessionId!)!.session!.title).toBe('Quill')
})

it('removes the record when the chat cannot be created', async () => {
  engine.createSession = async () => {
    throw new Error('no provider')
  }
  const broken = new BotService({
    ...{
      dir,
      store: engine.store,
      dispatch: engine.dispatch,
      destroySession: engine.destroySession,
    },
    createSession: engine.createSession,
  })
  await expect(broken.create(input)).rejects.toThrow('no provider')
  expect(await broken.listBots()).toEqual([])
})

it('applies brain, permission and name changes to the chat from its next turn', async () => {
  const { bot } = await bots.create(input)
  const thread = await bots.createThreadSession(bot.id, 'Team: launch')
  engine.commands.length = 0
  await bots.update(bot.id, {
    driverKind: 'codex',
    modelId: 'gpt',
    effort: 'high',
    name: 'Scout 2',
    permissionMode: 'ask',
  })
  expect(
    engine.commands.filter((command) => command.type === 'session.provider.switch'),
  ).toHaveLength(2)
  expect(engine.models.get(bot.sessionId!)!.session).toMatchObject({
    driverKind: 'codex',
    modelId: 'gpt',
    effort: 'high',
    permissionMode: 'ask',
    title: 'Scout 2',
  })
  // A thread takes the brain but keeps its own title.
  expect(engine.models.get(thread)!.session).toMatchObject({
    driverKind: 'codex',
    title: 'Team: launch',
    permissionMode: 'ask',
  })
  engine.commands.length = 0
  await bots.update(bot.id, { modelId: 'gpt-mini' })
  expect(engine.commands.map((command) => command.type)).toEqual([
    'session.update',
    'session.update',
  ])
  engine.commands.length = 0
  await bots.update(bot.id, { role: 'Other', look: { shape: 'hex', style: 'flat', colour: 1 } })
  expect(engine.commands).toEqual([])
})

it('derives status, line and unread from the chat and from the sessions the bot started', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  await engine.dispatch({ type: 'message.enqueue', sessionId: chat, text: 'hi', attachments: [] })
  expect(await bots.get(bot.id)).toMatchObject({ status: 'working', line: 'Working…' })
  engine.models
    .get(chat)!
    .pendingApprovals.push({ approvalId: 'a', toolName: 'Bash', summaryJson: '{}', options: [] })
  await bots.observe(chat, { type: 'approval.requested' } as unknown as JournalEvent)
  expect(await bots.get(bot.id)).toMatchObject({
    status: 'needs-you',
    line: 'Wants to run a command',
    unread: true,
  })
  engine.models.get(chat)!.pendingApprovals.length = 0
  await bots.seen(bot.id)
  expect((await bots.get(bot.id)).unread).toBe(false)

  engine.now += 10
  await engine.settle(chat, 'Hello!\nAll   good.')
  expect(await bots.get(bot.id)).toMatchObject({
    status: 'idle',
    line: 'Hello! All good.',
    unread: true,
    lineAt: engine.now,
  })
  engine.now += 10
  await bots.seen(bot.id)

  // Work the bot started in a real project shows as its work; other sessions do not.
  await engine.createSession({
    ...engine.models.get(chat)!.session!,
    id: 'work',
    projectId: 'proj_1',
    title: 'Fix login',
    createdBy: { kind: 'session', sessionId: chat },
  })
  await engine.createSession({
    ...engine.models.get(chat)!.session!,
    id: 'other',
    projectId: 'proj_1',
    title: 'Unrelated',
  })
  await engine.dispatch({ type: 'message.enqueue', sessionId: 'work', text: 'go', attachments: [] })
  await engine.dispatch({
    type: 'message.enqueue',
    sessionId: 'other',
    text: 'go',
    attachments: [],
  })
  expect(await bots.get(bot.id)).toMatchObject({
    status: 'working',
    line: 'Working on "Fix login"',
    working: [{ sessionId: 'work', projectId: 'proj_1', title: 'Fix login' }],
  })
  engine.models
    .get('work')!
    .pendingApprovals.push({ approvalId: 'b', toolName: 'Edit', summaryJson: '{}', options: [] })
  expect((await bots.get(bot.id)).status).toBe('needs-you')
  engine.models.get('work')!.pendingApprovals.length = 0
  await engine.settle('work', 'done')
  expect(await bots.get(bot.id)).toMatchObject({ status: 'idle', working: [], unread: false })

  engine.now += 10
  await engine.dispatch({
    type: 'message.enqueue',
    sessionId: chat,
    text: 'again',
    attachments: [],
  })
  await engine.settle(chat, '', 'error', 'rate limited')
  expect(await bots.get(bot.id)).toMatchObject({
    status: 'error',
    line: 'rate limited',
    unread: true,
  })
})

it('edits memory for the user and the bot, and tells a running chat once', async () => {
  const { bot } = await bots.create(input)
  const session = engine.models.get(bot.sessionId!)!.session!
  const persona = await bots.persona(session)
  expect(persona).toMatchObject({
    name: 'Scout',
    role: 'Watches releases',
    instructions: 'Check CI first.',
    facts: [],
  })
  expect(await bots.turnContext(session)).toBeNull()

  expect(await bots.memoryAdd(bot.id, 'Ships on Fridays', 'user')).toHaveLength(1)
  const remembered = (await bots.agentControl(session.id, 'bot.memory.add', {
    text: 'Uses pnpm',
  })) as { added: boolean; count: number }
  expect(remembered).toMatchObject({ added: true, count: 2 })
  const note = await bots.turnContext(session)
  expect(note).toContain('Your memory changed.')
  expect(note).toContain('Ships on Fridays')
  expect(note).toContain('Uses pnpm')
  expect(note).not.toContain('Your instructions changed')
  expect(await bots.turnContext(session)).toBeNull()

  await bots.update(bot.id, { instructions: 'Check CI twice.' })
  expect(await bots.turnContext(session)).toContain(
    'Your instructions changed. They now read:\nCheck CI twice.',
  )
  expect(await bots.turnContext(session)).toBeNull()

  const facts = (await bots.agentControl(session.id, 'bot.memory.list', {})) as {
    facts: { id: string; by: string }[]
  }
  expect(facts.facts.map((fact) => fact.by)).toEqual(['user', 'bot'])
  await bots.agentControl(session.id, 'bot.memory.remove', { factId: facts.facts[0]!.id })
  await expect(
    bots.agentControl(session.id, 'bot.memory.remove', { factId: 'nope' }),
  ).rejects.toThrow(/No fact has that id/)
  expect(await bots.memoryList(bot.id)).toHaveLength(1)

  // Only a bot's own session may use the bot commands, and only on its own bot.
  await engine.createSession({ ...session, id: 'plain', projectId: 'proj_1' })
  await expect(bots.agentControl('plain', 'bot.memory.list', {})).rejects.toThrow(
    /only inside a bot/,
  )
  expect(await bots.persona(engine.models.get('plain')!.session!)).toBeNull()
  engine.now += 10
  const second = await bots.create({ ...input, name: 'Other' })
  const listed = (await bots.agentControl(session.id, 'bot.list', {})) as {
    bots: { name: string; you: boolean; status: string }[]
  }
  expect(listed.bots).toEqual([
    expect.objectContaining({ name: 'Scout', you: true, status: 'idle' }),
    expect.objectContaining({ name: 'Other', you: false }),
  ])
  expect(await bots.memoryList(second.bot.id)).toEqual([])
})

it('lets Aria create, list, change, ask and delete bots, within its permissions', async () => {
  await engine.createSession({
    id: 'aria',
    projectId: 'helm',
    title: 'Aria',
    driverKind: 'claude',
    modelId: 'opus',
    permissionMode: 'allow-edits',
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
  })
  const made = (await bots.agentControl('aria', 'bot.create', {
    name: 'Quill',
    role: 'Writes posts',
    driverKind: 'claude',
    modelId: 'opus',
    effort: null,
    permissionMode: 'allow-edits',
    idempotencyKey: 'quill-1',
  })) as { botId: string; sessionId: string; agent: { permissionMode: string } }
  expect(made).toMatchObject({
    name: 'Quill',
    role: 'Writes posts',
    agent: { permissionMode: 'allow-edits' },
  })
  expect(engine.models.get(made.sessionId)?.session?.projectId).toBe(made.botId)
  const full = (await bots.create(input)).bot

  const listed = (await bots.agentControl('aria', 'bot.list', {})) as {
    bots: Record<string, unknown>[]
  }
  expect(listed.bots).toContainEqual({
    botId: made.botId,
    name: 'Quill',
    role: 'Writes posts',
    status: 'idle',
    sessionId: made.sessionId,
    driverKind: 'claude',
    modelId: 'opus',
    effort: null,
    permissionMode: 'allow-edits',
  })
  expect(listed.bots.every((row) => !('you' in row))).toBe(true)

  // Aria names the bot; what it saves is the user's word.
  await bots.agentControl('aria', 'bot.memory.add', { botId: made.botId, text: 'Posts on Mondays' })
  expect((await bots.memoryList(made.botId)).map((fact) => fact.by)).toEqual(['user'])
  // A bot that may do more than Aria is read, not steered.
  expect(await bots.agentControl('aria', 'bot.memory.list', { botId: full.id })).toEqual({
    facts: [],
  })
  for (const [method, params] of [
    ['bot.memory.add', { botId: full.id, text: 'x' }],
    ['bot.update', { botId: full.id, role: 'x', idempotencyKey: 'u0' }],
  ] as const)
    await expect(bots.agentControl('aria', method, params)).rejects.toThrow(/higher permissions/)

  const updated = await bots.agentControl('aria', 'bot.update', {
    botId: made.botId,
    name: 'Quill Two',
    driverKind: 'claude',
    modelId: 'opus',
    effort: 'high',
    idempotencyKey: 'u1',
  })
  expect(updated).toMatchObject({ name: 'Quill Two', agent: { effort: 'high' } })
  expect(engine.models.get(made.sessionId)?.session?.title).toBe('Quill Two')

  // An ask resolves the bot's chat, opening a new one if it is gone.
  expect(
    await bots.agentControl('aria', 'bot.ask', {
      botId: made.botId,
      text: 'Hi',
      idempotencyKey: 'a1',
    }),
  ).toEqual({ botId: made.botId, name: 'Quill Two', sessionId: made.sessionId })
  engine.models.delete(made.sessionId)
  const reopened = (await bots.agentControl('aria', 'bot.ask', {
    botId: made.botId,
    text: 'Hi',
    idempotencyKey: 'a2',
  })) as { sessionId: string }
  expect(reopened.sessionId).not.toBe(made.sessionId)
  expect((await bots.getBot(made.botId))?.sessionId).toBe(reopened.sessionId)

  // A bot never manages bots or touches another bot.
  await expect(
    bots.agentControl(full.sessionId!, 'bot.memory.list', { botId: made.botId }),
  ).rejects.toThrow(/only its own/)
  await expect(
    bots.agentControl(full.sessionId!, 'bot.delete', { botId: full.id, idempotencyKey: 'd0' }),
  ).rejects.toThrow(/Only Aria/)

  expect(
    await bots.agentControl('aria', 'bot.delete', { botId: made.botId, idempotencyKey: 'd1' }),
  ).toEqual({ botId: made.botId, name: 'Quill Two', deleted: true })
  expect(await bots.getBot(made.botId)).toBeNull()
  await expect(bots.agentControl('aria', 'bot.memory.list', { botId: made.botId })).rejects.toThrow(
    /no longer exists/,
  )
})

it('lets a bot manage its own routines through the CLI methods', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const added = (await bots.agentControl(chat, 'bot.routine.add', {
    routine: {
      name: 'Hourly',
      prompt: 'Check CI',
      schedule: { kind: 'every', everyMs: 3_600_000 },
    },
  })) as { routine: { id: string; nextAt: number } }
  expect(added.routine.nextAt).toBe(engine.now + 3_600_000)
  expect(await bots.get(bot.id)).toMatchObject({
    routineCount: 1,
    nextRunAt: engine.now + 3_600_000,
  })
  await bots.agentControl(chat, 'bot.routine.setEnabled', {
    routineId: added.routine.id,
    enabled: false,
  })
  expect((await bots.get(bot.id)).nextRunAt).toBeNull()
  await bots.agentControl(chat, 'bot.routine.remove', { routineId: added.routine.id })
  await expect(
    bots.agentControl(chat, 'bot.routine.remove', { routineId: added.routine.id }),
  ).rejects.toThrow(/No routine/)
  await expect(
    bots.agentControl(chat, 'bot.routine.add', { routine: { name: 'x' } }),
  ).rejects.toThrow()
})

it('fires a due routine once after downtime, guards overlap, and records the outcome', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const routine = await bots.routineAdd(bot.id, {
    name: 'Hourly',
    prompt: 'Check CI',
    schedule: { kind: 'every', everyMs: 3_600_000 },
  })
  await bots.sweep()
  expect(await bots.runList(bot.id)).toEqual([])

  // Ari was closed for a day: one fire, then armed for the next slot.
  engine.now += 24 * 3_600_000 + 5
  await bots.sweep()
  await bots.sweep()
  const sent = engine.models.get(chat)!.messages
  expect(sent).toHaveLength(1)
  expect(sent[0]).toMatchObject({ origin: { kind: 'routine', routineId: routine.id } })
  expect(sent[0]!.parts[0]).toMatchObject({
    text: expect.stringContaining('[Routine "Hourly": Ari sent this on its schedule'),
  })
  expect((await bots.routineList(bot.id))[0]!.nextAt).toBe(routine.nextAt! + 24 * 3_600_000)
  expect(await bots.runList(bot.id)).toMatchObject([{ outcome: 'running', routineId: routine.id }])

  // Still going: running it again is skipped rather than stacked.
  expect(await bots.runNow(bot.id, routine.id)).toMatchObject({
    outcome: 'skipped',
    detail: expect.stringContaining('still going'),
  })
  expect(engine.models.get(chat)!.messages).toHaveLength(1)

  engine.now += 42_000
  expect(await engine.settle(chat, 'CI is green.')).toBe(false)
  const runs = await bots.runList(bot.id)
  expect(runs.find((run) => run.outcome === 'completed')).toMatchObject({
    detail: 'CI is green.',
    turnId: 'turn_1',
    endedAt: engine.now,
  })
  expect((await bots.get(bot.id)).unread).toBe(true)
  expect(await bots.runList()).toHaveLength(2)
  expect(await bots.runList(bot.id, 1)).toHaveLength(1)
})

it('keeps a quiet run quiet: no unread mark and no notification', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const routine = await bots.routineAdd(bot.id, {
    name: 'Watch',
    prompt: 'Anything new?',
    quiet: true,
    schedule: { kind: 'once', at: engine.now + 10 },
  })
  engine.now += 20
  await bots.sweep()
  expect(engine.models.get(chat)!.messages[0]!.parts[0]).toMatchObject({
    text: expect.stringContaining('reply with exactly [quiet]'),
  })
  expect((await bots.routineList(bot.id))[0]).toMatchObject({ enabled: false, nextAt: null })
  expect(await engine.settle(chat, '[quiet]')).toBe(true)
  expect(await bots.get(bot.id)).toMatchObject({ unread: false, line: null, status: 'idle' })
  expect((await bots.runList(bot.id))[0]).toMatchObject({
    outcome: 'completed',
    detail: expect.stringContaining('Nothing new'),
  })

  // The same routine with something to say is heard.
  await bots.runNow(bot.id, routine.id)
  expect(await engine.settle(chat, 'Two new issues.')).toBe(false)
  expect(await bots.get(bot.id)).toMatchObject({ unread: true, line: 'Two new issues.' })
})

it('switches a routine off after repeated failures', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const routine = await bots.routineAdd(bot.id, {
    name: 'Flaky',
    prompt: 'Go',
    schedule: { kind: 'every', everyMs: 3_600_000 },
  })
  for (let i = 0; i < BOT_ROUTINE_MAX_FAILURES; i++) {
    await bots.runNow(bot.id, routine.id)
    await engine.settle(chat, '', 'error', 'rate limited')
  }
  expect((await bots.routineList(bot.id))[0]).toMatchObject({
    enabled: false,
    nextAt: null,
    consecutiveFailures: BOT_ROUTINE_MAX_FAILURES,
    disabledReason: expect.stringContaining('rate limited'),
  })
  // A refused send is a failed run too; a stopped one does not count.
  const other = await bots.routineAdd(bot.id, {
    name: 'Other',
    prompt: 'Go',
    schedule: { kind: 'every', everyMs: 3_600_000 },
  })
  engine.refuse = 'Aria is busy'
  expect(await bots.runNow(bot.id, other.id)).toMatchObject({
    outcome: 'failed',
    detail: 'Aria is busy',
  })
  engine.refuse = null
  await bots.runNow(bot.id, other.id)
  await engine.settle(chat, '', 'interrupted')
  expect((await bots.routineList(bot.id)).find((entry) => entry.id === other.id)).toMatchObject({
    consecutiveFailures: 1,
    enabled: true,
  })
})

it('runs one turn in a thread and returns the final text; stop interrupts it', async () => {
  const { bot } = await bots.create(input)
  const thread = await bots.createThreadSession(bot.id, 'Team thread')
  expect(engine.models.get(thread)!.session).toMatchObject({
    projectId: bot.id,
    driverKind: 'claude',
    modelId: 'opus',
  })
  const pending = bots.runThreadTurn(thread, 'What changed today?')
  await new Promise((resolve) => setTimeout(resolve, 20))
  // A thread's finished turn raises no session notification: the team speaks for it.
  expect(await engine.settle(thread, 'Three PRs merged.')).toBe(true)
  expect(await pending).toMatchObject({
    sessionId: thread,
    stopReason: 'completed',
    text: 'Three PRs merged.',
    turnId: 'turn_1',
  })
  expect((await bots.get(bot.id)).unread).toBe(false)

  const stopped = bots.runThreadTurn(thread, 'Long job')
  await new Promise((resolve) => setTimeout(resolve, 20))
  await bots.stopTurn(thread)
  expect(await stopped).toMatchObject({ stopReason: 'interrupted', text: '' })
  await expect(bots.runThreadTurn('work-missing', 'x')).rejects.toThrow(/not a bot session/)
  await expect(bots.destroyThreadSession(bot.sessionId!)).rejects.toThrow(/not a bot thread/)
  await bots.destroyThreadSession(thread)
  expect(engine.models.has(thread)).toBe(false)
})

it('resets the chat to a new session and archives the old one', async () => {
  const { bot } = await bots.create(input)
  const old = bot.sessionId!
  await bots.memoryAdd(bot.id, 'Keeps this', 'user')
  await engine.dispatch({ type: 'message.enqueue', sessionId: old, text: 'hi', attachments: [] })
  const view = await bots.resetChat(bot.id)
  expect(view.bot.sessionId).not.toBe(old)
  expect(engine.models.get(old)!.session).toMatchObject({ archived: true })
  expect(engine.models.get(old)!.activeTurnId).toBeNull()
  expect(engine.models.get(view.bot.sessionId!)!.session).toMatchObject({
    title: 'Scout',
    projectId: bot.id,
  })
  expect(await bots.memoryList(bot.id)).toHaveLength(1)
  expect(view).toMatchObject({ unread: false, status: 'idle' })
})

it('deletes a bot: stops its work, removes its sessions and its home', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const thread = await bots.createThreadSession(bot.id, 'Thread')
  await engine.createSession({
    ...engine.models.get(chat)!.session!,
    id: 'work',
    projectId: 'proj_1',
    title: 'Fix',
    createdBy: { kind: 'session', sessionId: chat },
  })
  await engine.dispatch({ type: 'message.enqueue', sessionId: 'work', text: 'go', attachments: [] })
  await engine.dispatch({ type: 'message.enqueue', sessionId: chat, text: 'go', attachments: [] })
  await bots.routineAdd(bot.id, {
    name: 'R',
    prompt: 'Go',
    schedule: { kind: 'every', everyMs: 3_600_000 },
  })
  expect(await bots.delete(bot.id)).toEqual({ deleted: true })
  expect(engine.models.has(chat)).toBe(false)
  expect(engine.models.has(thread)).toBe(false)
  // The user's project keeps the session, stopped.
  expect(engine.models.get('work')!.activeTurnId).toBeNull()
  await expect(stat(join(dir, bot.id))).rejects.toThrow()
  expect(await bots.list()).toEqual([])
  await expect(bots.get(bot.id)).rejects.toThrow(/no longer exists/)
  engine.now += 48 * 3_600_000
  await bots.sweep()
  expect(await bots.routineList()).toEqual([])
})

it('closes a deleted bot’s own browser, and deletes it even when that fails', async () => {
  const closeBrowser = vi.fn(async () => {
    throw new Error('partition busy')
  })
  const withBrowser = new BotService({
    dir,
    store: engine.store,
    createSession: engine.createSession,
    dispatch: engine.dispatch,
    destroySession: engine.destroySession,
    closeBrowser,
    now: () => engine.now,
  })
  engine.service = withBrowser
  const { bot } = await withBrowser.create(input)
  expect(await withBrowser.delete(bot.id)).toEqual({ deleted: true })
  expect(closeBrowser).toHaveBeenCalledWith(bot.id)
  expect(await withBrowser.list()).toEqual([])
})

it('remembers a deleted bot’s sessions, so a late report for its work is dropped', async () => {
  const { bot } = await bots.create(input)
  const chat = bot.sessionId!
  const thread = await bots.createThreadSession(bot.id, 'Thread')
  const kept = await bots.create({ ...input, name: 'Forge' })
  expect(await bots.isRetiredSession(chat)).toBe(false)
  await bots.delete(bot.id)
  expect(await bots.isRetiredSession(chat)).toBe(true)
  expect(await bots.isRetiredSession(thread)).toBe(true)
  expect(await bots.isRetiredSession(kept.bot.sessionId!)).toBe(false)
  // The record outlives a restart, and is not mistaken for a bot's folder.
  const again = new BotService({
    dir,
    store: engine.store,
    createSession: engine.createSession,
    dispatch: engine.dispatch,
    destroySession: engine.destroySession,
  })
  expect(await again.isRetiredSession(chat)).toBe(true)
  expect((await again.list()).map((view) => view.bot.name)).toEqual(['Forge'])
})

it('names the bot behind a chat or thread, for a notification’s click', async () => {
  const { bot } = await bots.create(input)
  const thread = await bots.createThreadSession(bot.id, 'Thread')
  await engine.createSession({
    ...engine.models.get(bot.sessionId!)!.session!,
    id: 'work',
    projectId: 'proj_1',
  })
  expect(await bots.botIdForSession(bot.sessionId!)).toBe(bot.id)
  expect(await bots.botIdForSession(thread)).toBe(bot.id)
  expect(await bots.botIdForSession('work')).toBeNull()
  expect(await bots.botIdForSession('missing')).toBeNull()
})
