import { readFileSync } from 'node:fs'
import { mkdtemp, writeFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import type {
  SDKMessage,
  SDKUserMessage,
  Options,
  SDKControlInterruptResponse,
} from '@anthropic-ai/claude-agent-sdk'
import type { AdapterSession, ProviderAdapter } from '../driver'
import { AsyncQueue } from './async-queue'
import { ClaudeDriver, buildClaudeOptions, type ClaudeQuery } from './claude-driver'
import { ClaudeSessionPool } from './session-pool'

const SESSION: AdapterSession = {
  sessionId: 'ari',
  workspacePath: '/repo',
  prompt: 'Research',
  modelId: 'haiku',
  permissionMode: 'ask',
  resumeOf: null,
}
class FakeQuery implements ClaudeQuery {
  readonly stream = new AsyncQueue<SDKMessage>()
  readonly sent: SDKUserMessage[] = []
  readonly interrupt = vi.fn<() => Promise<SDKControlInterruptResponse | undefined>>(
    async () => undefined,
  )
  readonly stopTask = vi.fn(async (_taskId: string) => undefined)
  readonly cancelAsyncMessage = vi.fn(async (_uuid: string) => true)
  readonly close = vi.fn(() => this.stream.end())
  constructor(
    readonly options: Options,
    input: AsyncIterable<SDKUserMessage>,
  ) {
    void (async () => {
      for await (const message of input) this.sent.push(message)
    })()
  }
  [Symbol.asyncIterator]() {
    return this.stream[Symbol.asyncIterator]()
  }
  emit(message: unknown): void {
    this.stream.push(message as SDKMessage)
  }
  finish(extra: Record<string, unknown> = {}): void {
    this.emit({
      type: 'result',
      subtype: 'success',
      usage: { input_tokens: 1, output_tokens: 1 },
      ...extra,
    })
  }
}
const pools: ClaudeSessionPool[] = []
afterEach(async () => {
  vi.useRealTimers()
  for (const pool of pools.splice(0)) await pool.shutdownAll()
})
function harness() {
  const pool = new ClaudeSessionPool(100, 1)
  pools.push(pool)
  const queries: FakeQuery[] = []
  const createQuery = vi.fn(
    ({ prompt, options }: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => {
      const runtime = new FakeQuery(options, prompt)
      queries.push(runtime)
      return runtime
    },
  )
  const driver = new ClaudeDriver('claude', { pool, query: createQuery })
  return { pool, driver, queries, createQuery }
}
async function collect(adapter: ProviderAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of adapter.start()) events.push(event)
  return events
}
function background(query: FakeQuery): void {
  query.emit({ type: 'system', subtype: 'init', session_id: 'native' })
  query.emit({
    type: 'system',
    subtype: 'task_started',
    task_id: 'agent',
    tool_use_id: 'call',
    task_type: 'local_agent',
    is_backgrounded: true,
    description: 'Research',
  })
}

describe('Claude SDK driver', () => {
  it('cancels accepted steering when the SDK interrupt reports that its input remains queued', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    expect(await adapter.steer!('Do a follow-up')).toBe(true)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
    queries[0]!.interrupt.mockResolvedValue({ still_queued: [queries[0]!.sent[1]!.uuid!] })
    const reading = collect(adapter)
    adapter.interrupt()
    expect((await reading).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    expect(queries[0]!.close).toHaveBeenCalledOnce()
    await adapter.dispose()
  })
  describe('a message sent while Claude works', () => {
    const steered = async (resumeOf: string | null = null) => {
      const { driver, queries } = harness()
      const adapter = await driver.create({ ...SESSION, resumeOf })
      const query = queries[0]!
      const events: AgentEvent[] = []
      const reading = (async () => {
        for await (const event of adapter.start()) events.push(event)
      })()
      expect(await adapter.steer!('Also this', [], 'msg_1')).toBe('pending')
      await vi.waitFor(() => expect(query.sent).toHaveLength(2))
      const uuid = query.sent[1]!.uuid!
      const prompt = query.sent[0]!.uuid
      return { adapter, query, events, reading, uuid, prompt }
    }
    const of = (events: AgentEvent[], type: AgentEvent['type']) =>
      events.filter((event) => event.type === type)

    it('is given back when the conversation to resume is gone', async () => {
      const { adapter, query, events, reading } = await steered('lost')
      query.emit({
        type: 'result',
        subtype: 'error_during_execution',
        is_error: true,
        errors: ['No conversation found with session ID: lost'],
      })
      await reading
      expect(events.map((event) => event.type)).toEqual(
        expect.arrayContaining(['message-dropped', 'error', 'done']),
      )
      expect(of(events, 'message-dropped')).toEqual([
        { type: 'message-dropped', messageId: 'msg_1', outcome: 'unsent' },
      ])
      expect(of(events, 'error')).toMatchObject([{ reason: 'conversation-missing' }])
      expect(of(events, 'message-read')).toEqual([])
      await adapter.dispose()
    })

    it('counts as read only when Claude repeats it', async () => {
      const { adapter, query, events, reading, uuid } = await steered()
      expect(query.options.extraArgs).toMatchObject({ 'replay-user-messages': null })
      query.emit({ type: 'user', uuid, isReplay: true, message: { content: 'Also this' } })
      query.finish({ user_message_uuids: [uuid] })
      await reading
      expect(of(events, 'message-read')).toEqual([{ type: 'message-read', messageId: 'msg_1' }])
      await adapter.dispose()
    })

    it('that missed the reply keeps the turn open for the reply Claude starts on it', async () => {
      const { adapter, query, events, reading, uuid, prompt } = await steered()
      query.finish({ user_message_uuids: [prompt] })
      await new Promise((resolve) => setTimeout(resolve, 20))
      expect(of(events, 'done')).toEqual([])
      query.emit({ type: 'user', uuid, isReplay: true, message: { content: 'Also this' } })
      query.emit({ type: 'assistant', message: { content: [{ type: 'text', text: 'On it.' }] } })
      query.finish({ user_message_uuids: [uuid] })
      await reading
      expect(events.map(({ type }) => type).filter((type) => type !== 'usage')).toEqual([
        'message-read',
        'text-delta',
        'done',
      ])
      expect(query.close).not.toHaveBeenCalled()
      await adapter.dispose()
    })

    it('does not cut off a long reply to it because another one is still unread', async () => {
      const { adapter, query, events, reading, uuid, prompt } = await steered()
      expect(await adapter.steer!('And this', [], 'msg_2')).toBe('pending')
      await vi.waitFor(() => expect(query.sent).toHaveLength(3))
      const second = query.sent[2]!.uuid!
      vi.useFakeTimers()
      query.finish({ user_message_uuids: [prompt] })
      await vi.advanceTimersByTimeAsync(1_000)
      query.emit({ type: 'user', uuid, isReplay: true, message: { content: 'Also this' } })
      await vi.advanceTimersByTimeAsync(60_000)
      expect(of(events, 'done')).toEqual([])
      expect(query.cancelAsyncMessage).not.toHaveBeenCalled()
      query.emit({ type: 'user', uuid: second, isReplay: true, message: { content: 'And this' } })
      query.finish({ user_message_uuids: [uuid, second] })
      await vi.advanceTimersByTimeAsync(0)
      await reading
      expect(of(events, 'message-read')).toHaveLength(2)
      expect(of(events, 'done')).toHaveLength(1)
      await adapter.dispose()
    })

    it('is handed back when Claude never starts on it', async () => {
      const { adapter, query, events, reading, uuid, prompt } = await steered()
      vi.useFakeTimers()
      query.finish({ user_message_uuids: [prompt] })
      await vi.advanceTimersByTimeAsync(10_000)
      await reading
      expect(query.cancelAsyncMessage).toHaveBeenCalledExactlyOnceWith(uuid)
      expect(of(events, 'message-dropped')).toEqual([
        { type: 'message-dropped', messageId: 'msg_1', outcome: 'unsent' },
      ])
      expect(events.at(-1)).toEqual({ type: 'done' })
      await adapter.dispose()
    })

    it('is handed back by Stop, and cannot start a reply afterwards', async () => {
      const { adapter, query, events, reading, uuid } = await steered()
      query.interrupt.mockResolvedValue({ still_queued: [uuid] })
      adapter.interrupt({ keepWorkers: true })
      await reading
      expect(query.cancelAsyncMessage).toHaveBeenCalledWith(uuid)
      expect(of(events, 'message-dropped')).toEqual([
        { type: 'message-dropped', messageId: 'msg_1', outcome: 'unsent' },
      ])
      expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
      await adapter.dispose()
    })

    it.each([true, false])(
      'sent as Stop goes out is taken back too, though the receipt misses it (still cancellable: %s)',
      async (cancellable) => {
        const { adapter, query, events, reading, uuid, prompt } = await steered()
        query.interrupt.mockResolvedValue({ still_queued: [] })
        query.cancelAsyncMessage.mockResolvedValue(cancellable)
        adapter.interrupt({ keepWorkers: true })
        query.finish({ user_message_uuids: [prompt] })
        await reading
        expect(query.cancelAsyncMessage).toHaveBeenCalledWith(uuid)
        expect(of(events, 'message-dropped')).toHaveLength(cancellable ? 1 : 0)
        expect(events.at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
        // Out of reach, it could still start a reply: only closing Claude rules that out.
        expect(query.close).toHaveBeenCalledTimes(cancellable ? 0 : 1)
        await adapter.dispose()
      },
    )

    it('can be taken back until Claude reads it', async () => {
      const { adapter, query, events, reading, uuid, prompt } = await steered()
      query.cancelAsyncMessage.mockResolvedValueOnce(false)
      expect(await adapter.withdraw!('msg_1')).toBe(false)
      expect(await adapter.withdraw!('msg_1')).toBe(true)
      expect(query.cancelAsyncMessage).toHaveBeenLastCalledWith(uuid)
      query.finish({ user_message_uuids: [prompt] })
      await reading
      expect(of(events, 'message-read')).toEqual([])
      await adapter.dispose()
    })
  })
  it('surfaces a permission replayed during SDK initialization before the prompt is submitted', async () => {
    const pool = new ClaudeSessionPool()
    pools.push(pool)
    let runtime!: FakeQuery
    let permission!: ReturnType<NonNullable<Options['canUseTool']>>
    const driver = new ClaudeDriver('claude', {
      pool,
      query: (input) => {
        runtime = new FakeQuery(input.options, input.prompt)
        permission = input.options.canUseTool!(
          'Bash',
          { command: 'echo ready' },
          { requestId: 'replay', toolUseID: 'replay', signal: new AbortController().signal },
        )
        return runtime
      },
    })
    const adapter = await driver.create(SESSION)
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'approval-requested')).toBe(true),
    )
    const approval = events.find((event) => event.type === 'approval-requested')!
    if (approval.type !== 'approval-requested') throw new Error('missing replayed approval')
    adapter.respondApproval!(approval.approvalId, 'allow')
    expect(await permission).toMatchObject({
      behavior: 'allow',
      updatedInput: { command: 'echo ready' },
    })
    runtime.finish()
    await reading
    await adapter.dispose()
  })
  it('sends staged image bytes on both the initial prompt and a live steer', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'ari-sdk-image-'))
    const path = join(dir, 'image.png')
    const bytes = Buffer.from('89504e470d0a1a0a', 'hex')
    await writeFile(path, bytes)
    const attachments = [{ id: 'image', name: 'image.png', mimeType: 'image/png', path }]
    try {
      const { driver, queries } = harness()
      const adapter = await driver.create({ ...SESSION, attachments })
      expect(await adapter.steer!('Compare this image', attachments)).toBe(true)
      await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
      for (const message of queries[0]!.sent) {
        expect(JSON.stringify(message.message.content)).toContain(
          JSON.stringify({
            type: 'image',
            source: { type: 'base64', media_type: 'image/png', data: bytes.toString('base64') },
          }),
        )
      }
      const events = collect(adapter)
      queries[0]!.finish()
      await events
      await adapter.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
    }
  })
  it('keeps the existing model fallback notice when the installed harness no longer offers a saved pick', async () => {
    const pool = new ClaudeSessionPool()
    pools.push(pool)
    let runtime!: FakeQuery
    const setModel = vi.fn(async () => undefined)
    const driver = new ClaudeDriver('claude', {
      pool,
      query: (input) => {
        runtime = new FakeQuery(input.options, input.prompt)
        return Object.assign(runtime, {
          initializationResult: async () =>
            ({
              models: [
                {
                  value: 'default',
                  resolvedModel: 'opus',
                  displayName: 'Default',
                  description: 'Default',
                },
              ],
            }) as Awaited<ReturnType<NonNullable<ClaudeQuery['initializationResult']>>>,
          setModel,
        })
      },
    })
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    runtime.finish()
    expect(await reading).toContainEqual({
      type: 'notice',
      message: '"haiku" is not offered by this agent, so this turn ran on opus.',
    })
    expect(setModel).toHaveBeenCalledOnce()
    await adapter.dispose()
  })
  it('uses the compatibility transport for pre-prompt startup failure, then stays on its live session', async () => {
    const adapter: ProviderAdapter = {
      start: () => new AsyncQueue<AgentEvent>(),
      interrupt: () => undefined,
      dispose: async () => undefined,
    }
    const fallback = {
      kind: 'claude' as const,
      create: vi.fn(async () => adapter),
      hasLiveSession: vi.fn(() => false),
    }
    const query = vi.fn(() => {
      throw new Error('unsupported installed CLI')
    })
    const driver = new ClaudeDriver('installed.exe', { query, fallback })
    expect(await driver.create(SESSION)).toBe(adapter)
    expect(fallback.create).toHaveBeenCalledOnce()
    fallback.hasLiveSession.mockReturnValue(true)
    expect(await driver.create({ ...SESSION, resumeOf: 'native' })).toBe(adapter)
    expect(query).toHaveBeenCalledTimes(1)
  })
  it('routes MCP elicitation through the existing pending-input flow', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    const request: Parameters<NonNullable<Options['onElicitation']>>[0] = {
      mode: 'form',
      serverName: 'test',
      message: 'Choose a target',
      requestedSchema: {
        type: 'object',
        properties: { target: { type: 'string', enum: ['Desktop', 'Phone'] } },
      },
    }
    const response = queries[0]!.options.onElicitation!(request, {
      requestId: 'elicitation',
      signal: new AbortController().signal,
    })
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'input-requested')).toBe(true),
    )
    const input = events.find((event) => event.type === 'input-requested')!
    if (input.type !== 'input-requested') throw new Error('missing input')
    adapter.respondInput!(input.inputId, JSON.stringify({ target: 'Desktop' }))
    expect(await response).toEqual({ action: 'accept', content: { target: 'Desktop' } })
    queries[0]!.finish()
    await reading
    await adapter.dispose()
  })
  it('asks for fast mode only when the session chose it, for that session alone', () => {
    expect(buildClaudeOptions({ ...SESSION, speed: 'fast' }, 'claude').settings).toEqual({
      fastMode: true,
    })
    expect(buildClaudeOptions(SESSION, 'claude')).not.toHaveProperty('settings')
    expect(buildClaudeOptions({ ...SESSION, speed: null }, 'claude')).not.toHaveProperty('settings')
  })
  it('says once that fast mode was not used, and never fails the turn for it', async () => {
    const { driver, queries } = harness()
    const session = { ...SESSION, speed: 'fast' }
    const off = { fast_mode_state: 'off', fast_mode_disabled_reason: 'extra_usage_disabled' }
    const notices: string[][] = []
    for (const state of [off, off, { fast_mode_state: 'on' }, { fast_mode_state: 'cooldown' }]) {
      const adapter = await driver.create({ ...session, resumeOf: queries[0] ? 'native' : null })
      const reading = collect(adapter)
      if (notices.length === 0) background(queries[0]!)
      queries[0]!.finish(state)
      const events = await reading
      expect(events.at(-1)?.type).toBe('done')
      expect(events.some((event) => event.type === 'error')).toBe(false)
      notices.push(events.flatMap((event) => (event.type === 'notice' ? [event.message] : [])))
      await adapter.dispose()
    }
    expect(queries).toHaveLength(1)
    expect(notices.map((said) => said.length)).toEqual([1, 0, 0, 1])
    expect(notices[0]![0]).toMatch(/standard speed.*usage credits/)
    expect(notices[3]![0]).toMatch(/rate limit/)
  })
  it('keeps the CLI default model and provider-default effort unset', () => {
    const options = buildClaudeOptions(
      { ...SESSION, modelId: 'default', effort: 'provider-default' },
      'claude',
    )
    expect(options.model).toBeUndefined()
    expect(options.effort).toBeUndefined()
  })
  it.each([
    { resumeOf: null },
    { modelId: 'opus' },
    { effort: 'max' },
    { speed: 'fast' },
    { permissionMode: 'full' as const },
    { runtimeEnv: { CLAUDE_CONFIG_DIR: '/another-account' } },
  ])(
    'restarts with the changed launch options without reusing the old thread: %j',
    async (change) => {
      const { driver, queries } = harness()
      const first = await driver.create(SESSION)
      const reading = collect(first)
      background(queries[0]!)
      queries[0]!.finish()
      await reading
      await first.dispose()
      const next = await driver.create({ ...SESSION, resumeOf: 'native', ...change })
      expect(next.continuesBackgroundWork?.()).toBe(false)
      expect(queries).toHaveLength(2)
      expect(queries[0]!.close).toHaveBeenCalled()
      const nextEvents = collect(next)
      queries[1]!.finish()
      await nextEvents
      await next.dispose()
    },
  )
  it('passes slash commands unchanged through streaming input', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create({
      ...SESSION,
      prompt: '/compact Keep the implementation decisions.',
    })
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(1))
    expect(JSON.stringify(queries[0]!.sent[0])).toContain(
      '/compact Keep the implementation decisions.',
    )
    const events = collect(adapter)
    queries[0]!.finish()
    await events
    await adapter.dispose()
  })
  it('preserves multi-select answers and plan change feedback through the existing question UI', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    const ask = queries[0]!.options.canUseTool!(
      'AskUserQuestion',
      {
        questions: [
          {
            question: 'Targets?',
            multiSelect: true,
            options: [{ label: 'Desktop' }, { label: 'Phone' }],
          },
        ],
      },
      { requestId: 'ask', signal: new AbortController().signal, toolUseID: 'ask' },
    )
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'input-requested')).toBe(true),
    )
    const request = events.find((event) => event.type === 'input-requested')!
    if (request.type !== 'input-requested') throw new Error('missing question')
    adapter.respondInput!(request.inputId, JSON.stringify({ '0': ['Desktop', 'Phone'] }))
    expect(await ask).toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Targets?': 'Desktop, Phone' } },
    })
    const plan = queries[0]!.options.canUseTool!(
      'ExitPlanMode',
      { plan: 'Do the work' },
      { requestId: 'plan', signal: new AbortController().signal, toolUseID: 'plan' },
    )
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === 'input-requested')).toHaveLength(2),
    )
    const planRequest = events.filter((event) => event.type === 'input-requested').at(-1)!
    if (planRequest.type !== 'input-requested') throw new Error('missing plan')
    adapter.respondInput!(
      planRequest.inputId,
      JSON.stringify({ outcome: 'cancelled', feedback: 'Include tests' }),
    )
    expect(await plan).toEqual({ behavior: 'deny', message: 'Include tests' })
    queries[0]!.finish()
    await reading
    await adapter.dispose()
  })
  it('settles an interrupt even when the SDK never delivers result, then closes the query', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    vi.useFakeTimers()
    adapter.interrupt()
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await reading).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    expect(queries[0]!.close).toHaveBeenCalledTimes(1)
    await adapter.dispose()
  })
  it('keeps background agents when a stopped reply is slow to end, and drops its late output', async () => {
    const { driver, queries, pool } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    await vi.waitFor(() => expect(pool.hasBackgroundWork('ari')).toBe(false))
    vi.useFakeTimers()
    adapter.interrupt({ keepWorkers: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await reading).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    vi.useRealTimers()
    expect(adapter.keptWorkersOnStop?.()).toBe(true)
    await adapter.dispose()
    expect(adapter.keepsBackgroundWork?.()).toBe(true)
    expect(queries[0]!.stopTask).not.toHaveBeenCalled()
    expect(queries[0]!.close).not.toHaveBeenCalled()

    const between: AgentEvent[] = []
    pool.onBackground = (_id, events) => between.push(...events)
    queries[0]!.emit({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'late words' }] },
    })
    queries[0]!.finish({ is_error: true })
    queries[0]!.emit({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent',
      status: 'completed',
      summary: 'Found it',
    })
    await vi.waitFor(() =>
      expect(between).toEqual([
        expect.objectContaining({ type: 'background-task', status: 'completed' }),
      ]),
    )
  })
  it('gives the next message its own answer while a stopped reply is still ending', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(1))
    vi.useFakeTimers()
    adapter.interrupt({ keepWorkers: true })
    await vi.advanceTimersByTimeAsync(2_000)
    await reading
    vi.useRealTimers()
    await adapter.dispose()
    const next = await driver.create({ ...SESSION, resumeOf: 'native', prompt: 'eta?' })
    const answer = collect(next)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
    queries[0]!.finish({ is_error: true })
    queries[0]!.finish({ user_message_uuids: [queries[0]!.sent[1]!.uuid] })
    const events = await answer
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(events.some((event) => event.type === 'error')).toBe(false)
    expect(queries).toHaveLength(1)
    await next.dispose()
  })
  it('withdraws a message that never started instead of closing the query on its workers', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(1))
    const uuid = queries[0]!.sent[0]!.uuid!
    queries[0]!.interrupt.mockResolvedValue({ still_queued: [uuid] })
    adapter.interrupt({ keepWorkers: true })
    expect((await reading).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    expect(queries[0]!.cancelAsyncMessage).toHaveBeenCalledWith(uuid)
    await adapter.dispose()
    expect(queries[0]!.close).not.toHaveBeenCalled()
  })
  it('closes a query that ignores a second Stop', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(1))
    vi.useFakeTimers()
    adapter.interrupt({ keepWorkers: true })
    await vi.advanceTimersByTimeAsync(2_000)
    await reading
    await adapter.dispose()
    const next = await driver.create({ ...SESSION, resumeOf: 'native' })
    const second = collect(next)
    next.interrupt({ keepWorkers: true })
    await vi.advanceTimersByTimeAsync(2_000)
    expect((await second).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    expect(queries[0]!.close).toHaveBeenCalledOnce()
    await next.dispose()
  })
  it('says so when a message waits behind work Claude started on its own', async () => {
    const { driver, queries, pool } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    queries[0]!.finish()
    await reading
    await adapter.dispose()
    const between: AgentEvent[] = []
    pool.onBackground = (_id, events) => between.push(...events)
    queries[0]!.emit({
      type: 'assistant',
      message: { content: [{ type: 'text', text: 'Checking.' }] },
    })
    await vi.waitFor(() => expect(between.length).toBeGreaterThan(0))
    vi.useFakeTimers()
    const next = await driver.create({ ...SESSION, resumeOf: 'native', prompt: 'eta?' })
    const answer = collect(next)
    await vi.advanceTimersByTimeAsync(8_000)
    queries[0]!.finish({ user_message_uuids: [queries[0]!.sent[1]!.uuid] })
    expect((await answer).filter((event) => event.type === 'notice')).toHaveLength(1)
    await next.dispose()
  })
  it('shows what Claude is already doing while a new message waits behind it', async () => {
    const { driver, queries, pool } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    queries[0]!.finish()
    await reading
    await adapter.dispose()
    const between: AgentEvent[] = []
    pool.onBackground = (_id, events) => between.push(...events)
    // As recorded from the CLI: a finished agent wakes it with a fresh `init`.
    queries[0]!.emit({ type: 'system', subtype: 'init', session_id: 'native' })
    await vi.waitFor(() => expect(between).toContainEqual({ type: 'between-turns', working: true }))

    const next = await driver.create({ ...SESSION, resumeOf: 'native', prompt: 'eta?' })
    const answer = collect(next)
    queries[0]!.emit({
      type: 'assistant',
      message: { id: 'own', content: [{ type: 'text', text: 'Checking.' }] },
    })
    await vi.waitFor(() =>
      expect(between).toContainEqual({ type: 'text-delta', text: 'Checking.' }),
    )

    // Claude reads the message inside its own run, so one result ends both.
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
    queries[0]!.finish({ user_message_uuids: [queries[0]!.sent[1]!.uuid] })
    expect((await answer).some((event) => event.type === 'text-delta')).toBe(false)
    await next.dispose()
    expect(between.filter((event) => event.type === 'between-turns')).toEqual([
      { type: 'between-turns', working: true },
      { type: 'between-turns', working: false },
    ])
  })

  it('does not take the start of a cold session for work of its own', async () => {
    const { driver, queries, pool } = harness()
    const between: AgentEvent[] = []
    pool.onBackground = (_id, events) => between.push(...events)
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    queries[0]!.emit({ type: 'system', subtype: 'init', session_id: 'native' })
    queries[0]!.finish()
    await reading
    await adapter.dispose()
    expect(between.filter((event) => event.type === 'between-turns')).toEqual([])
  })

  it('maps recorded SDK-compatible messages and settles at result while the query stays open', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const received = collect(adapter)
    const lines = readFileSync(
      new URL('__fixtures__/success-session.jsonl', import.meta.url),
      'utf8',
    )
      .trim()
      .split('\n')
    for (const line of lines) queries[0]!.emit(JSON.parse(line))
    const events = await received
    expect(
      events
        .filter((event) => event.type === 'text-delta')
        .map((event) => event.text)
        .join(''),
    ).toBe('helloDone — the command printed hello.')
    expect(events.some((event) => event.type === 'tool-started')).toBe(true)
    expect(events.at(-1)).toEqual({ type: 'done' })
    expect(queries[0]!.close).not.toHaveBeenCalled()
    await adapter.dispose()
    expect(adapter.keepsBackgroundWork?.()).toBe(true)
  })

  it('sends two turns through one query, retains background tasks, and reaps only after completion', async () => {
    const { driver, queries, pool, createQuery } = harness()
    const first = await driver.create(SESSION)
    const firstEvents = collect(first)
    background(queries[0]!)
    queries[0]!.finish()
    await firstEvents
    await first.dispose()
    pool.reap(Date.now() + 60_000)
    expect(pool.has('ari')).toBe(true)
    const next = await driver.create({ ...SESSION, prompt: 'Continue', resumeOf: 'native' })
    expect(next.continuesBackgroundWork?.()).toBe(true)
    const nextEvents = collect(next)
    queries[0]!.emit({
      type: 'system',
      subtype: 'task_notification',
      task_id: 'agent',
      status: 'completed',
      summary: 'Done',
    })
    queries[0]!.finish()
    expect((await nextEvents).filter((event) => event.type === 'background-task')).toMatchObject([
      { status: 'running' },
      { status: 'completed' },
    ])
    await next.dispose()
    expect(createQuery).toHaveBeenCalledTimes(1)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
    pool.reap(Date.now() + 60_000)
    expect(pool.has('ari')).toBe(false)
    expect(queries[0]!.close).toHaveBeenCalled()
  })

  it('routes autonomous results away from a newly submitted human turn', async () => {
    const { driver, queries } = harness()
    const first = await driver.create(SESSION)
    const firstEvents = collect(first)
    background(queries[0]!)
    queries[0]!.finish()
    await firstEvents
    await first.dispose()
    const next = await driver.create({ ...SESSION, resumeOf: 'native' })
    let settled = false
    const nextEvents = collect(next).then((events) => {
      settled = true
      return events
    })
    queries[0]!.finish({ origin: { kind: 'task_notification' } })
    await new Promise<void>((resolve) => setImmediate(resolve))
    expect(settled).toBe(false)
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(2))
    queries[0]!.finish({ user_message_uuids: [queries[0]!.sent[1]!.uuid] })
    await nextEvents
    await next.dispose()
  })

  it.each(['ask', 'allow-edits', 'full'] as const)(
    'preserves %s permission mode, model, effort, login environment and resume',
    (permissionMode) => {
      const options = buildClaudeOptions(
        {
          ...SESSION,
          permissionMode,
          effort: 'high',
          resumeOf: 'native',
          instructions: 'Ari instructions',
          runtimeEnv: { CLAUDE_CONFIG_DIR: '/profile', PATH: '/bin' },
        },
        'installed.exe',
      )
      expect(options).toMatchObject({
        pathToClaudeCodeExecutable: 'installed.exe',
        model: 'haiku',
        effort: 'high',
        resume: 'native',
        permissionMode:
          permissionMode === 'ask'
            ? 'default'
            : permissionMode === 'allow-edits'
              ? 'acceptEdits'
              : 'bypassPermissions',
        env: { CLAUDE_CONFIG_DIR: '/profile', PATH: '/bin' },
        systemPrompt: { append: 'Ari instructions' },
        settingSources: ['user', 'project', 'local'],
        includePartialMessages: true,
      })
      expect(options.allowDangerouslySkipPermissions).toBe(
        permissionMode === 'full' ? true : undefined,
      )
    },
  )

  it('answers permission requests with the original input and session-scoped suggested rules', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    const answer = queries[0]!.options.canUseTool!(
      'Bash',
      { command: 'echo ok' },
      {
        requestId: 'request',
        signal: new AbortController().signal,
        toolUseID: 'tool',
        suggestions: [
          {
            type: 'addRules',
            rules: [{ toolName: 'Bash', ruleContent: 'echo:*' }],
            behavior: 'allow',
            destination: 'userSettings',
          },
        ],
      },
    )
    await vi.waitFor(() =>
      expect(events.find((event) => event.type === 'approval-requested')).toBeDefined(),
    )
    const approval = events.find((event) => event.type === 'approval-requested')!
    if (approval.type !== 'approval-requested') throw new Error('missing approval')
    adapter.respondApproval!(approval.approvalId, { optionId: 'always-allow' })
    expect(await answer).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'echo ok' },
      updatedPermissions: [
        {
          type: 'addRules',
          rules: [{ toolName: 'Bash', ruleContent: 'echo:*' }],
          behavior: 'allow',
          destination: 'session',
        },
      ],
    })
    queries[0]!.finish()
    await reading
    await adapter.dispose()
  })

  // The shapes `bypassPermissions` really sends, recorded from Claude Code 2.1.354.
  const SAFETY_CHECK = {
    decisionReasonType: 'safetyCheck',
    decisionReason: "Dangerous rm operation on '.tmp/peek/*'",
    suppressAlwaysAllowRule: true,
    suggestions: [],
  }
  function ask(query: FakeQuery, extra: object, tool = 'Bash') {
    const options = {
      requestId: 'request',
      signal: new AbortController().signal,
      toolUseID: 'tool',
      ...extra,
    }
    return query.options.canUseTool!(tool, { command: 'cd a; rm -f .tmp/peek/*' }, options)
  }

  it('answers Claude’s own safety check itself under full access', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create({ ...SESSION, permissionMode: 'full' })
    const reading = collect(adapter)
    expect(await ask(queries[0]!, SAFETY_CHECK)).toEqual({
      behavior: 'allow',
      updatedInput: { command: 'cd a; rm -f .tmp/peek/*' },
    })
    queries[0]!.finish()
    expect((await reading).some((event) => event.type === 'approval-requested')).toBe(false)
    await adapter.dispose()
  })

  it.each([
    ['an ask rule', { decisionReasonType: 'rule' }],
    ['an ask rule behind a safety check', { ...SAFETY_CHECK, matchedAskRule: { source: 'user' } }],
    ['a hook', { decisionReasonType: 'hook' }],
    ['a tool that needs the user', { requiresUserInteraction: true }],
  ])('still asks for %s under full access', async (_name, extra) => {
    const { driver, queries } = harness()
    const adapter = await driver.create({ ...SESSION, permissionMode: 'full' })
    const reading = collect(adapter)
    void ask(queries[0]!, extra)
    queries[0]!.finish()
    expect((await reading).some((event) => event.type === 'approval-requested')).toBe(true)
    await adapter.dispose()
  })

  it('still asks while Claude is only planning', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create({ ...SESSION, permissionMode: 'full' })
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    queries[0]!.emit({ type: 'system', subtype: 'status', permissionMode: 'plan' })
    await vi.waitFor(() => expect(events.some((event) => event.type === 'notice')).toBe(true))
    void ask(queries[0]!, SAFETY_CHECK)
    queries[0]!.finish()
    await reading
    expect(events.some((event) => event.type === 'approval-requested')).toBe(true)
    await adapter.dispose()
  })

  it('offers no lasting grant where Claude would not keep one', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    void ask(queries[0]!, SAFETY_CHECK)
    queries[0]!.finish()
    const approval = (await reading).find((event) => event.type === 'approval-requested')
    expect(
      approval?.type === 'approval-requested' && approval.options.map((option) => option.kind),
    ).toEqual(['allow_once', 'reject_once'])
    await adapter.dispose()
  })

  it('supports plan exit approval and AskUserQuestion through the existing UI events', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const events: AgentEvent[] = []
    const reading = (async () => {
      for await (const event of adapter.start()) events.push(event)
    })()
    const answer = queries[0]!.options.canUseTool!(
      'AskUserQuestion',
      {
        questions: [
          { question: 'Which target?', options: [{ label: 'Desktop' }, { label: 'Phone' }] },
        ],
      },
      { requestId: 'request', signal: new AbortController().signal, toolUseID: 'question' },
    )
    await vi.waitFor(() =>
      expect(events.some((event) => event.type === 'input-requested')).toBe(true),
    )
    const question = events.find((event) => event.type === 'input-requested')!
    if (question.type !== 'input-requested') throw new Error('missing question')
    adapter.respondInput!(question.inputId, 'Desktop')
    expect(await answer).toMatchObject({
      behavior: 'allow',
      updatedInput: { answers: { 'Which target?': 'Desktop' } },
    })
    const plan = queries[0]!.options.canUseTool!(
      'ExitPlanMode',
      { plan: 'Implement the fix' },
      { requestId: 'request', signal: new AbortController().signal, toolUseID: 'plan' },
    )
    await vi.waitFor(() =>
      expect(events.filter((event) => event.type === 'input-requested')).toHaveLength(2),
    )
    const planRequest = events.filter((event) => event.type === 'input-requested').at(-1)!
    if (planRequest.type !== 'input-requested') throw new Error('missing plan')
    expect(JSON.parse(planRequest.choicesJson!)).toMatchObject({
      kind: 'plan-approval',
      planContent: 'Implement the fix',
    })
    adapter.respondInput!(planRequest.inputId, 'approved')
    expect(await plan).toMatchObject({
      behavior: 'allow',
      updatedPermissions: [{ type: 'setMode', mode: 'default', destination: 'session' }],
    })
    queries[0]!.finish()
    await reading
    await adapter.dispose()
  })

  it('delivers and answers background approvals after result; abort releases the callback', async () => {
    const { driver, queries, pool } = harness()
    const events: AgentEvent[] = []
    pool.onBackground = (_id, received) => events.push(...received)
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    queries[0]!.finish()
    await reading
    await adapter.dispose()
    const controller = new AbortController()
    const permission = queries[0]!.options.canUseTool!(
      'Write',
      { file_path: '/file' },
      { requestId: 'request', signal: controller.signal, toolUseID: 'tool' },
    )
    expect(events.some((event) => event.type === 'approval-requested')).toBe(true)
    controller.abort()
    expect(await permission).toMatchObject({ behavior: 'deny' })
    expect(pool.controls('ari')).toBeNull()
  })

  it('interrupts with SDK interrupt, settles, and reuses the query on the next turn', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    background(queries[0]!)
    adapter.interrupt()
    expect(queries[0]!.interrupt).toHaveBeenCalledTimes(1)
    queries[0]!.finish({ is_error: false })
    expect((await reading).at(-1)).toEqual({ type: 'done', stopReason: 'interrupted' })
    expect(queries[0]!.stopTask).toHaveBeenCalledWith('agent')
    await adapter.dispose()
    const next = await driver.create({ ...SESSION, resumeOf: 'native' })
    expect(next.continuesBackgroundWork?.()).toBe(true)
    const nextEvents = collect(next)
    queries[0]!.finish()
    await nextEvents
    await next.dispose()
  })

  it('turns a stream crash into an error and closes the query', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create(SESSION)
    const reading = collect(adapter)
    queries[0]!.stream.end()
    expect(await reading).toMatchObject([{ type: 'error' }, { type: 'done', stopReason: 'error' }])
    expect(queries[0]!.close).toHaveBeenCalled()
    await adapter.dispose()
  })

  it('includes missing attachments on the streaming input and refuses steering after result', async () => {
    const { driver, queries } = harness()
    const adapter = await driver.create({
      ...SESSION,
      attachments: [{ id: 'img', name: 'missing.png', mimeType: 'image/png', path: null }],
    })
    await vi.waitFor(() => expect(queries[0]!.sent).toHaveLength(1))
    expect(JSON.stringify(queries[0]!.sent[0])).toContain('staged file missing')
    expect(await adapter.steer!('Check the other target')).toBe(true)
    const reading = collect(adapter)
    queries[0]!.finish()
    await reading
    expect(await adapter.steer!('too late')).toBe(false)
    await adapter.dispose()
  })
})

describe('a guarded session', () => {
  const guarded: AdapterSession = {
    ...SESSION,
    permissionMode: 'full',
    toolGuard: ({ tool }) => (tool === 'Read' ? null : 'Chiefs do not write.'),
  }

  it('denies through a hook that also blocks when it breaks', async () => {
    expect(buildClaudeOptions(SESSION, 'claude').hooks).toBeUndefined()
    const [matcher] = buildClaudeOptions(guarded, 'claude').hooks!.PreToolUse!
    expect(matcher).toMatchObject({ onFailure: 'block' })
    // Without a `matcher` every tool is asked about, whatever its name.
    expect(matcher).not.toHaveProperty('matcher')
    const ask = (tool_name: string) =>
      matcher!.hooks[0]!(
        { hook_event_name: 'PreToolUse', tool_name, tool_input: {} } as never,
        undefined,
        { signal: new AbortController().signal },
      )
    expect(await ask('Read')).toEqual({})
    expect(await ask('Write')).toEqual({
      hookSpecificOutput: {
        hookEventName: 'PreToolUse',
        permissionDecision: 'deny',
        permissionDecisionReason: 'Chiefs do not write.',
      },
    })
  })

  it('never moves to a transport that cannot ask', async () => {
    const pool = new ClaudeSessionPool(100, 1)
    pools.push(pool)
    const create = vi.fn()
    const driver = new ClaudeDriver('claude', {
      pool,
      query: () => {
        throw new Error('this Claude Code is too old')
      },
      fallback: { kind: 'claude', create, hasLiveSession: () => true },
    })
    const outcome = await driver.create(guarded).then(collect, (error: unknown) => String(error))
    expect(JSON.stringify(outcome)).toContain('too old')
    expect(create).not.toHaveBeenCalled()
  })
})
