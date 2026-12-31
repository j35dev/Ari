import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type { SlashCommand } from '@ari/contracts/slash-commands'
import type { JournalEvent } from '@ari/contracts/events'
import type { Message } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import { UNKNOWN_PROVIDER_CAPABILITIES } from '@ari/providers/driver'
import type { AdapterSession, Driver, ProviderAdapter } from '@ari/providers/driver'
import { ConversationMissingError } from '@ari/providers/missing-conversation'
import { DriverRegistry } from '@ari/providers/registry'
import { SessionStore } from '@ari/engine/session-store'
import { Engine, type EngineDeps } from './engine'

let dir: string
let store: SessionStore
let published: JournalEvent[]

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-missing-conversation-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: dir })
  published = []
})
afterEach(() => rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))

const MISSING: AgentEvent = {
  type: 'error',
  message: 'No conversation found with session ID: 11111111-2222-4333-8444-555555555555',
  rawJson: null,
  reason: 'conversation-missing',
}
const REPLY: AgentEvent[] = [
  { type: 'session-ref', ref: 'fresh-thread' },
  { type: 'text-delta', text: 'Here is the answer.' },
  { type: 'done' },
]

type Attempt = AgentEvent[] | Error | ((session: AdapterSession) => ProviderAdapter)

/** Answers each launch with the next scripted attempt, and records what it was given. */
function scripted(attempts: Attempt[], launches: AdapterSession[]): Driver {
  return {
    kind: 'claude',
    systemInstructions: true,
    create: (session) => {
      const attempt = attempts[Math.min(launches.length, attempts.length - 1)]!
      launches.push(session)
      if (attempt instanceof Error) return Promise.reject(attempt)
      if (typeof attempt === 'function') return Promise.resolve(attempt(session))
      return Promise.resolve({
        start: () =>
          (async function* () {
            yield* attempt
          })(),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
      })
    },
  }
}

function engineFor(attempts: Attempt[], deps: Partial<EngineDeps> = {}) {
  const launches: AdapterSession[] = []
  const registry = new DriverRegistry()
  registry.register(scripted(attempts, launches))
  const engine = new Engine({
    store,
    registry,
    publish: (_id, event) => published.push(event),
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
    ...deps,
  })
  return { engine, launches }
}

/** A chat with one answered turn whose provider conversation is `old-thread`. */
async function seed(fields: Partial<Session> = {}): Promise<void> {
  const at = Date.now()
  const message = (id: string, role: 'user' | 'assistant', text: string): Message => ({
    id,
    sessionId: 'chat',
    turnId: 'turn_old',
    role,
    parts: [{ type: 'text', text }],
    createdAt: at,
  })
  await store.append('chat', {
    type: 'session.created',
    session: {
      id: 'chat',
      projectId: 'proj_1',
      title: 'Chat',
      driverKind: 'claude',
      modelId: 'chosen-model',
      permissionMode: 'allow-edits',
      effort: 'high',
      speed: 'fast',
      status: 'idle',
      createdAt: at,
      updatedAt: at,
      ...fields,
    },
  })
  await store.append('chat', { type: 'turn.started', turnId: 'turn_old' })
  await store.append('chat', {
    type: 'user.message.added',
    message: message('msg_old_user', 'user', 'Remember the blue folder.'),
  })
  await store.append('chat', { type: 'session.ref.observed', ref: 'old-thread', contextSeq: 0 })
  await store.append('chat', {
    type: 'assistant.parts.appended',
    messageId: 'msg_old_reply',
    parts: [{ type: 'text', text: 'The blue folder it is.' }],
  })
  await store.append('chat', {
    type: 'turn.settled',
    turnId: 'turn_old',
    stopReason: 'completed',
    errorMessage: null,
  })
}

async function send(engine: Engine, text: string): Promise<void> {
  const result = await engine.dispatch({
    type: 'message.enqueue',
    sessionId: 'chat',
    text,
    attachments: [],
  })
  expect(result.accepted).toBe(true)
  await engine.quiesce('chat')
}

const texts = async (): Promise<string[]> =>
  (await store.load('chat')).messages
    .filter((message) => message.turnId !== 'turn_old')
    .map((message) => message.parts.map((part) => (part.type === 'text' ? part.text : '')).join(''))

describe('a saved provider conversation that no longer exists', () => {
  it.each([
    ['the stream reports it', [MISSING, { type: 'done', stopReason: 'error' }] as AgentEvent[]],
    ['the launch refuses it', new ConversationMissingError('old-thread')],
  ])('continues the same turn from Ari’s history when %s', async (_name, failure) => {
    await seed()
    const { engine, launches } = engineFor([failure, REPLY])
    await send(engine, 'What colour was it?')

    expect(launches.map((launch) => launch.resumeOf)).toEqual(['old-thread', null])
    const [first, retry] = launches as [AdapterSession, AdapterSession]
    expect(retry.prompt).toContain('User: Remember the blue folder.')
    expect(retry.prompt).toContain('Agent: The blue folder it is.')
    // The message itself goes out once, not also as part of the history.
    expect(retry.prompt.split('What colour was it?')).toHaveLength(2)
    for (const kept of ['modelId', 'effort', 'speed', 'permissionMode', 'workspacePath'] as const)
      expect(retry[kept]).toEqual(first[kept])

    const model = await store.load('chat')
    expect(model.lastTurn).toMatchObject({ stopReason: 'completed', errorMessage: null })
    expect(model.session).toMatchObject({ modelId: 'chosen-model', effort: 'high', speed: 'fast' })
    expect(model.providerSessionId).toBe('fresh-thread')
    expect(model.providerHandoffPending).toBe(false)
    expect(await texts()).toEqual([
      'What colour was it?',
      '\n\nℹ The provider’s saved conversation was missing, so Ari continued from its own history.',
      'Here is the answer.',
    ])
    expect(published.filter((event) => event.type === 'turn.started')).toHaveLength(1)
    expect(published.filter((event) => event.type === 'turn.settled')).toHaveLength(1)
  })

  it('resumes the new conversation on the next message', async () => {
    await seed()
    const { engine, launches } = engineFor([[MISSING], REPLY])
    await send(engine, 'First')
    await send(engine, 'Second')
    expect(launches.map((launch) => launch.resumeOf)).toEqual(['old-thread', null, 'fresh-thread'])
    expect(launches[2]!.prompt).toBe('Second')
  })

  it('runs commands sent one after another in one conversation, and the history after them', async () => {
    await seed()
    const tidy: SlashCommand = {
      name: 'tidy',
      description: '',
      argumentHint: null,
      source: 'project',
      run: 'prompt-text',
    }
    const { engine, launches } = engineFor([
      [{ type: 'commands', commands: [tidy] }, { type: 'done' }],
      [MISSING],
      REPLY,
    ])
    await send(engine, 'Hi')
    await send(engine, '/tidy one')
    await send(engine, '/tidy two')
    await send(engine, 'And now?')
    expect(launches.map(({ resumeOf, prompt }) => [resumeOf, prompt]).slice(1, 4)).toEqual([
      ['old-thread', '/tidy one'],
      [null, '/tidy one'],
      ['fresh-thread', '/tidy two'],
    ])
    expect(launches[4]).toMatchObject({ resumeOf: null })
    expect(launches[4]!.prompt).toContain('Remember the blue folder.')
  })

  it('keeps a model picked while it starts over', async () => {
    await seed()
    const picked: { engine?: Engine } = {}
    const { engine, launches } = engineFor([
      () => ({
        start: () =>
          (async function* () {
            await picked.engine?.dispatch({
              type: 'session.update',
              sessionId: 'chat',
              modelId: 'other-model',
              effort: 'low',
            })
            yield MISSING
          })(),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
      }),
      REPLY,
    ])
    picked.engine = engine
    await send(engine, 'Hello')
    expect(launches).toHaveLength(2)
    expect((await store.load('chat')).session).toMatchObject({
      modelId: 'other-model',
      effort: 'low',
    })
  })

  it('hands the images of the message over again', async () => {
    await seed()
    const image = { id: 'att_1', name: 'shot.png', mimeType: 'image/png', size: 4 }
    const { engine, launches } = engineFor([[MISSING], REPLY], {
      resolveAttachmentPath: async (id) => join(dir, id),
    })
    await engine.dispatch({
      type: 'turn.start',
      sessionId: 'chat',
      text: 'Look',
      attachments: [image],
    })
    await engine.quiesce('chat')
    expect(launches[0]!.attachments).toHaveLength(1)
    expect(launches[1]!.attachments).toEqual(launches[0]!.attachments)
  })

  it('tries once, and says so in plain words when starting over fails too', async () => {
    await seed()
    const { engine, launches } = engineFor([[MISSING], new ConversationMissingError('x')])
    await send(engine, 'Hello')
    expect(launches).toHaveLength(2)
    const model = await store.load('chat')
    expect(model.lastTurn?.stopReason).toBe('error')
    expect(model.lastTurn?.errorMessage).toContain('saved conversation')
    expect(model.lastTurn?.errorMessage).not.toMatch(/11111111|session ID/)
    // Not stuck: the next message starts over as well, with the history.
    await send(engine, 'Again')
    expect(launches[2]).toMatchObject({ resumeOf: null })
    expect(launches[2]!.prompt).toContain('The blue folder it is.')
  })

  it('keeps the real reason when the fresh conversation fails for another one', async () => {
    await seed()
    const { engine, launches } = engineFor([
      [MISSING],
      [{ type: 'error', message: 'Not logged in', rawJson: null }],
    ])
    await send(engine, 'Hello')
    expect(launches).toHaveLength(2)
    expect((await store.load('chat')).lastTurn?.errorMessage).toContain('Not logged in')
  })

  it.each([
    'Not logged in · Please run /login',
    'fetch failed: ECONNRESET',
    'You have hit your usage limit',
    'Model not found: chosen-model',
  ])('leaves an unrelated failure alone: %s', async (message) => {
    await seed()
    const { engine, launches } = engineFor([[{ type: 'error', message, rawJson: null }]])
    await send(engine, 'Hello')
    expect(launches).toHaveLength(1)
    const model = await store.load('chat')
    expect(model.lastTurn).toMatchObject({ stopReason: 'error', errorMessage: message })
    expect(model.providerSessionId).toBe('old-thread')
  })

  it.each<[string, AgentEvent]>([
    ['said something', { type: 'text-delta', text: 'Working' }],
    ['used a tool', { type: 'tool-started', callId: 'c', name: 'Bash', argsJson: '{}' }],
    ['spent tokens', { type: 'usage', inputTokens: 9, outputTokens: 1, costUsd: null }],
  ])('never runs the message again once the provider %s', async (_name, work) => {
    await seed()
    const { engine, launches } = engineFor([[work, MISSING], REPLY])
    await send(engine, 'Hello')
    expect(launches).toHaveLength(1)
    expect((await store.load('chat')).lastTurn?.stopReason).toBe('error')
  })

  it('does not start again after Stop', async () => {
    await seed()
    let end!: () => void
    const gate = new Promise<void>((resolve) => (end = resolve))
    const { engine, launches } = engineFor([
      () => ({
        start: () =>
          (async function* () {
            await gate
            yield MISSING
          })(),
        interrupt: end,
        dispose: () => Promise.resolve(),
      }),
      REPLY,
    ])
    await engine.dispatch({ type: 'turn.start', sessionId: 'chat', text: 'Hi', attachments: [] })
    await expect.poll(() => launches.length).toBe(1)
    await engine.dispatch({ type: 'turn.interrupt', sessionId: 'chat' })
    await engine.quiesce('chat')
    expect(launches).toHaveLength(1)
    expect((await store.load('chat')).lastTurn?.stopReason).toBe('interrupted')
  })

  it('runs a routine once and reports it as completed', async () => {
    await seed()
    const { engine, launches } = engineFor([[MISSING], REPLY])
    await engine.dispatch(
      { type: 'message.enqueue', sessionId: 'chat', text: 'Daily check', attachments: [] },
      { kind: 'routine', routineId: 'rt_1' },
    )
    await engine.quiesce('chat')
    expect(launches).toHaveLength(2)
    const model = await store.load('chat')
    const runs = model.messages.filter((message) => message.origin?.kind === 'routine')
    expect(runs).toHaveLength(1)
    expect(model.lastTurn).toMatchObject({ turnId: runs[0]!.turnId, stopReason: 'completed' })
  })

  it('runs a message queued behind the recovering turn once, after it', async () => {
    await seed()
    let fail!: () => void
    const gate = new Promise<void>((resolve) => (fail = resolve))
    const { engine, launches } = engineFor([
      () => ({
        start: () =>
          (async function* () {
            await gate
            yield MISSING
          })(),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
      }),
      REPLY,
    ])
    await engine.dispatch({ type: 'turn.start', sessionId: 'chat', text: 'One', attachments: [] })
    await expect.poll(() => launches.length).toBe(1)
    await engine.dispatch({
      type: 'message.enqueue',
      sessionId: 'chat',
      text: 'Two',
      attachments: [],
    })
    fail()
    await expect.poll(async () => (await store.load('chat')).queuedMessages.length).toBe(0)
    await engine.quiesce('chat')
    expect(launches.map((launch) => launch.resumeOf)).toEqual(['old-thread', null, 'fresh-thread'])
    expect(launches[2]!.prompt).toBe('Two')
  })

  it('carries a message steered into the lost attempt into the new one', async () => {
    await seed()
    let fail!: () => void
    const gate = new Promise<void>((resolve) => (fail = resolve))
    const steer = vi.fn(async () => true)
    const { engine, launches } = engineFor([
      () => ({
        start: () =>
          (async function* () {
            await gate
            yield MISSING
          })(),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
        capabilities: () => ({ ...UNKNOWN_PROVIDER_CAPABILITIES, steering: 'live' }),
        steer,
      }),
      REPLY,
    ])
    await engine.dispatch({ type: 'turn.start', sessionId: 'chat', text: 'One', attachments: [] })
    await expect.poll(() => launches.length).toBe(1)
    await engine.dispatch({
      type: 'message.enqueue',
      live: true,
      sessionId: 'chat',
      text: 'And this',
      attachments: [],
    })
    await expect.poll(texts).toEqual(['One', 'And this'])
    fail()
    await engine.quiesce('chat')
    expect(launches).toHaveLength(2)
    expect(launches[1]!.prompt).toMatch(/One\n\nAnd this$/)
    expect(steer).toHaveBeenCalledTimes(1)
  })

  /** A lost attempt that takes a message without ever saying it read it, and a fresh one that reads it. */
  function unreadInLostAttempt(recovering?: () => Promise<void>) {
    let fail!: () => void
    const gate = new Promise<void>((resolve) => (fail = resolve))
    let read!: (id: string) => void
    const taken = new Promise<string>((resolve) => (read = resolve))
    const live = { ...UNKNOWN_PROVIDER_CAPABILITIES, steering: 'live' as const }
    const lost = vi.fn(async () => 'pending' as const)
    const fresh = vi.fn(async (_text: string, _images?: unknown, id = '') => {
      read(id)
      return 'pending' as const
    })
    const { engine, launches } = engineFor([
      () => ({
        start: () =>
          (async function* () {
            await gate
            yield MISSING
          })(),
        interrupt: () => undefined,
        dispose: async () => recovering?.(),
        capabilities: () => live,
        steer: lost,
      }),
      () => ({
        start: () =>
          (async function* (): AsyncGenerator<AgentEvent> {
            yield { type: 'text-delta', text: 'Starting over.' }
            yield { type: 'message-read', messageId: await taken }
            yield { type: 'done' }
          })(),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
        capabilities: () => live,
        steer: fresh,
      }),
    ])
    const start = async (): Promise<void> => {
      const message = { sessionId: 'chat', attachments: [] }
      await engine.dispatch({ type: 'turn.start', ...message, text: 'One' })
      await expect.poll(() => launches.length).toBe(1)
      await engine.dispatch({ type: 'message.enqueue', live: true, ...message, text: 'And this' })
      await expect.poll(() => lost.mock.calls.length).toBe(1)
    }
    return { engine, launches, lost, fresh, start, fail: () => fail() }
  }

  it('hands a message the lost attempt never read to the new one, once', async () => {
    await seed()
    const { engine, launches, lost, fresh, start, fail } = unreadInLostAttempt()
    await start()
    fail()
    await engine.quiesce('chat')
    const model = await store.load('chat')
    expect(launches).toHaveLength(2)
    expect(launches[1]!.prompt).not.toContain('And this')
    expect([lost.mock.calls.length, fresh.mock.calls.length]).toEqual([1, 1])
    expect(model.messages.filter((message) => message.role === 'user').length).toBe(3)
    expect([model.queuedMessages, model.unsentMessages ?? []]).toEqual([[], []])
    expect(
      published.some(
        (event) => event.type === 'message.dequeued' && event.delivery === 'uncertain',
      ),
    ).toBe(false)
  })

  it('keeps such a message as not sent when Stop comes while it starts over', async () => {
    await seed()
    const started: { engine?: Engine } = {}
    const setup = unreadInLostAttempt(async () => {
      await started.engine?.dispatch({ type: 'turn.interrupt', sessionId: 'chat' })
    })
    started.engine = setup.engine
    await setup.start()
    setup.fail()
    await setup.engine.quiesce('chat')
    const model = await store.load('chat')
    expect(setup.launches).toHaveLength(1)
    expect(model.queuedMessages).toEqual([])
    expect(model.unsentMessages).toMatchObject([{ text: 'And this', delivery: 'stopped' }])
  })

  it('starts over on request, keeping the messages', async () => {
    await seed()
    const { engine, launches } = engineFor([REPLY])
    const before = (await store.load('chat')).messages
    expect(
      await engine.dispatch({ type: 'session.provider.restart', sessionId: 'chat' }),
    ).toMatchObject({ accepted: true })
    const model = await store.load('chat')
    expect(model.messages).toEqual(before)
    expect(model.session).toMatchObject({ driverKind: 'claude', effort: 'high', speed: 'fast' })
    expect(launches).toHaveLength(0)
    await send(engine, 'Go on')
    expect(launches[0]).toMatchObject({ resumeOf: null })
    expect(launches[0]!.prompt).toContain('The blue folder it is.')
  })
})
