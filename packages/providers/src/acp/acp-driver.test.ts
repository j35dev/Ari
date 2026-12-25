import { PassThrough } from 'node:stream'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { defaultSettings } from '@ari/contracts/settings'
import { catalogSource, clearDynamicModels, modelsFor, setDynamicModels } from '../catalogs'
import type { CatalogModel } from '../catalogs'
import {
  attachModelEfforts,
  createAcpAdapter,
  describeAdvertisedModel,
  AcpDriver,
  launchWithEffort,
  launchForSession,
  modelsFromConfigOptions,
  pickAgentMode,
  publishAdvertisedModels,
  sessionResumeSupported,
  shouldFallBack,
  systemInstructionsMeta,
  __resetLearnedAcpSelectors,
} from './acp-driver'
import { AcpAuthRequiredError, AcpConnectionError } from './connection'
import type { AcpConnection, AcpLaunch } from './connection'
import type { AdapterSession, ProviderAdapter } from '../driver'
import { getProviderCapabilities } from '../driver'
import { AcpSessionPool } from './session-pool'

const LAUNCH: AcpLaunch = { label: 'test-agent', command: 'fake', args: [] }

const SESSION: AdapterSession = {
  sessionId: 'ari_1',
  workspacePath: '/w',
  prompt: 'say hi',
  modelId: null,
  permissionMode: 'ask',
  resumeOf: null,
}

describe('ACP turn retirement', () => {
  it.each(['interrupt', 'dispose'] as const)(
    'retires a stale prompt on %s instead of parking it',
    async (action) => {
      const pool = new AcpSessionPool()
      const child = fakeChild()
      script(child, (method, params, id) =>
        method === 'session/prompt' ? undefined : standardAgent()(method, params, id),
      )
      const adapter = await createAcpAdapter(
        LAUNCH,
        SESSION,
        () => child,
        undefined,
        [],
        null,
        pool,
      )
      const events: AgentEvent[] = []
      const stream = (async () => {
        for await (const event of adapter.start()) events.push(event)
      })()
      await vi.waitFor(() =>
        expect(child.sent.some((m) => m['method'] === 'session/prompt')).toBe(true),
      )
      if (action === 'interrupt') adapter.interrupt()
      await adapter.dispose()
      await stream
      expect(events.some((event) => event.type === 'error')).toBe(false)
      expect(pool.size).toBe(0)
      expect(adapter.keepsBackgroundWork?.()).toBe(false)
      expect(child.killed).toBe(true)
    },
  )

  it('ends a fatal error update without waiting for an unclosed prompt RPC', async () => {
    const pool = new AcpSessionPool()
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 'sess_acp_1', update: { sessionUpdate: 'error', content: { type: 'text', text: 'Provider failed' } } } })}\n`,
        )
        return undefined
      }
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child, undefined, [], null, pool)
    const events: AgentEvent[] = []
    for await (const event of adapter.start()) events.push(event)
    expect(events.filter((event) => event.type === 'error')).toEqual([
      expect.objectContaining({ message: 'Provider failed' }),
    ])
    await adapter.dispose()
    expect(pool.size).toBe(0)
    expect(child.killed).toBe(true)
  })
})

type FakeChild = {
  stdin: PassThrough
  stdout: PassThrough
  stderr: PassThrough
  killed: boolean
  sent: Record<string, unknown>[]
  kill(): boolean
  on(event: 'error', listener: (error: Error) => void): unknown
}

function fakeChild(): FakeChild {
  const stdin = new PassThrough()
  const stdout = new PassThrough()
  const stderr = new PassThrough()
  const child: FakeChild = {
    stdin,
    stdout,
    stderr,
    killed: false,
    sent: [],
    kill() {
      if (child.killed) return true
      child.killed = true
      stdin.end()
      stdout.end()
      stderr.end()
      return true
    },
    on() {
      return child
    },
  }
  let buffer = ''
  stdin.setEncoding('utf8')
  stdin.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.trim().length > 0) child.sent.push(JSON.parse(line) as Record<string, unknown>)
      index = buffer.indexOf('\n')
    }
  })
  // A stdio agent exits when its input closes, so dispose settles on the
  // transport's own EOF instead of waiting out the teardown ladder.
  stdin.on('end', () => {
    if (!child.killed) child.kill()
  })
  return child
}

type AgentHandler = (method?: string, params?: unknown, id?: number) => unknown

/** Answers every client request through `handler`; no answer = silence. */
function script(child: FakeChild, handler: AgentHandler): void {
  let buffer = ''
  child.stdin.setEncoding('utf8')
  child.stdin.on('data', (chunk: string) => {
    buffer += chunk
    let index = buffer.indexOf('\n')
    while (index !== -1) {
      const line = buffer.slice(0, index)
      buffer = buffer.slice(index + 1)
      if (line.trim().length > 0) {
        const message = JSON.parse(line) as { id?: number; method?: string; params?: unknown }
        if (message.method !== undefined && message.id !== undefined) {
          const result = handler(message.method, message.params, message.id)
          if (result !== undefined) {
            child.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', id: message.id, result })}\n`)
          }
        }
      }
      index = buffer.indexOf('\n')
    }
  })
}

function standardAgent(extra: AgentHandler = () => undefined): AgentHandler {
  return (method, params, id) => {
    if (method === 'initialize') return { protocolVersion: 1 }
    if (method === 'session/new') return { sessionId: 'sess_acp_1' }
    if (method === 'session/prompt') return { stopReason: 'end_turn' }
    return extra(method, params, id)
  }
}

const CONFIG_OPTIONS_AGENT: AgentHandler = (method, params, id) => {
  if (method === 'session/new') {
    return {
      sessionId: 'sess_acp_1',
      configOptions: [
        {
          id: 'model',
          name: 'Model',
          category: 'model',
          type: 'select',
          currentValue: 'm1',
          options: [
            { value: 'm1', name: 'Model One' },
            { value: 'm2', name: 'Model Two' },
          ],
        },
        {
          id: 'mode',
          name: 'Mode',
          category: 'mode',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'bypassPermissions', name: 'Full access' },
          ],
        },
      ],
    }
  }
  if (method === 'session/set_config_option') return { configOptions: [] as unknown[] }
  return standardAgent()(method, params, id)
}

const THOUGHT_LEVEL_AGENT: AgentHandler = (method, params, id) => {
  if (method === 'session/new') {
    return {
      sessionId: 'sess_acp_1',
      configOptions: [
        {
          id: 'effort',
          name: 'Effort',
          category: 'thought_level',
          type: 'select',
          currentValue: 'medium',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
      ],
    }
  }
  if (method === 'session/set_config_option') return { configOptions: [] as unknown[] }
  return standardAgent()(method, params, id)
}

const PI_THINKING_AGENT: AgentHandler = (method, params, id) => {
  if (method === 'session/new') {
    return {
      sessionId: 'sess_acp_1',
      modes: {
        currentModeId: 'low',
        availableModes: [
          { id: 'off', name: 'Off' },
          { id: 'low', name: 'Low' },
          { id: 'xhigh', name: 'Extra high' },
        ],
      },
    }
  }
  if (method === 'session/set_mode') return {}
  return standardAgent()(method, params, id)
}

/** opencode's vocabulary: two modes, neither of them named like Ari's. */
const LEGACY_MODES_AGENT: AgentHandler = (method, params, id) => {
  if (method === 'session/new') {
    return {
      sessionId: 'sess_acp_1',
      modes: {
        currentModeId: 'build',
        availableModes: [
          { id: 'build', name: 'Build' },
          { id: 'plan', name: 'Plan' },
        ],
      },
    }
  }
  if (method === 'session/set_mode') return {}
  return standardAgent()(method, params, id)
}

async function collectTypes(adapter: ProviderAdapter): Promise<string[]> {
  return (await collectEvents(adapter)).map((event) => event.type)
}

async function collectEvents(adapter: ProviderAdapter): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  const iterator = adapter.start()[Symbol.asyncIterator]()
  while (true) {
    const next = await iterator.next()
    if (next.done === true) break
    events.push(next.value)
  }
  return events
}

/** Mode ids sent through `session/set_mode` on a connection. */
function modeCalls(child: FakeChild): (string | undefined)[] {
  return child.sent
    .filter((m) => m['method'] === 'session/set_mode')
    .map((m) => (m['params'] as { modeId?: string }).modeId)
}

/**
 * Writes a `config_option_update` notification, the way an agent announces
 * that the session's model select has moved.
 */
function pushConfigUpdate(child: FakeChild, currentValue: string): void {
  child.stdout.write(
    `${JSON.stringify({
      jsonrpc: '2.0',
      method: 'session/update',
      params: {
        sessionId: 'sess_acp_1',
        update: {
          sessionUpdate: 'config_option_update',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue,
              options: [
                { value: 'm1', name: 'Model One' },
                { value: 'm2', name: 'Model Two' },
                { value: 'm3', name: 'Model Three' },
              ],
            },
          ],
        },
      },
    })}\n`,
  )
}

/** Notices only: the events that tell a user their pick did not take. */
function noticesOf(events: AgentEvent[]): string[] {
  return events.flatMap((event) => (event.type === 'notice' ? [event.message] : []))
}

describe('createAcpAdapter', () => {
  beforeEach(() => {
    __resetLearnedAcpSelectors()
  })

  it('discovers supported ACP controls and observes Codex lifecycle without enabling child controls', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            method: 'session/update',
            params: {
              sessionId: 'sess_acp_1',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'spawn',
                status: 'completed',
                rawInput: { receiverThreadIds: ['native-child'], prompt: 'Inspect code' },
                _meta: { codex: { collaboration: { tool: 'spawnAgent' } } },
              },
            },
          })}\n`,
        )
      }
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    expect(getProviderCapabilities(adapter)).toMatchObject({
      steering: 'follow-up',
      liveResponses: 'approvals-and-input',
      responsesAfterReconnect: false,
      nativeChildren: {
        visibility: 'unknown',
        inspect: false,
        message: false,
        stop: false,
        approvals: false,
      },
      nativeFork: false,
      nativeHandoff: false,
      processContinuity: 'turn-only',
    })
    const events = await collectEvents(adapter)
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'background-task', id: 'native-child', status: 'running' }),
    )
    expect(events).toContainEqual(
      expect.objectContaining({ type: 'background-task', id: 'native-child', status: 'completed' }),
    )
    expect(getProviderCapabilities(adapter).nativeChildren.visibility).toBe('lifecycle')
    await adapter.dispose()
    expect(adapter.keepsBackgroundWork?.()).toBe(false)
  })

  it('discovers live steering from the handshake and process continuity from pooling', async () => {
    const child = fakeChild()
    script(child, (method, params, id) =>
      method === 'initialize'
        ? { protocolVersion: 1, _meta: { steering: { supported: true } } }
        : standardAgent()(method, params, id),
    )
    const pool = new AcpSessionPool()
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child, undefined, [], null, pool)
    expect(getProviderCapabilities(adapter)).toMatchObject({
      steering: 'live',
      processContinuity: 'between-turns',
      responsesAfterReconnect: false,
    })
    await collectEvents(adapter)
    await adapter.dispose()
    expect(adapter.keepsBackgroundWork?.()).toBe(true)
    expect(child.killed).toBe(false)
    await pool.shutdownAll()
    expect(child.killed).toBe(true)
  })

  it('applies the requested model and permission mode via config options', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, modelId: 'm2', permissionMode: 'full' },
      () => child,
    )
    const configRequests = child.sent.filter(
      (m) => m['method'] === 'session/set_config_option',
    ) as {
      params?: { configId?: string; value?: string }
    }[]
    expect(configRequests.map((r) => r.params?.configId)).toEqual(['model', 'mode'])
    expect(configRequests[0]?.params).toMatchObject({ configId: 'model', value: 'm2' })
    expect(configRequests[1]?.params).toMatchObject({
      configId: 'mode',
      value: 'bypassPermissions',
    })

    await collectTypes(adapter)
    await adapter.dispose()
    expect(child.killed).toBe(true)
  }, 15000)

  it('applies a thought_level config option when the session picked an effort', async () => {
    const child = fakeChild()
    script(child, THOUGHT_LEVEL_AGENT)
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, effort: 'high' }, () => child)
    const thought = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'effort',
    ) as { params?: { value?: string } }[]
    expect(thought.map((r) => r.params?.value)).toEqual(['high'])
    await adapter.dispose()
  }, 15000)

  it('leaves thought_level untouched when the session has no effort pick', async () => {
    const child = fakeChild()
    script(child, THOUGHT_LEVEL_AGENT)
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    expect(child.sent.some((m) => m['method'] === 'session/set_config_option')).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('turns the Codex adapter’s fast mode on, and off again on the kept connection', async () => {
    const child = fakeChild()
    script(child, (method, params, id) =>
      method === 'session/new'
        ? {
            sessionId: 'sess_acp_1',
            configOptions: [
              {
                id: 'fast-mode',
                name: 'Fast mode',
                category: 'model_config',
                type: 'select',
                currentValue: 'off',
                options: [{ value: 'off' }, { value: 'on' }],
              },
            ],
          }
        : THOUGHT_LEVEL_AGENT(method, params, id),
    )
    const pool = new AcpSessionPool()
    const values = () =>
      child.sent
        .filter((frame) => frame['method'] === 'session/set_config_option')
        .map((frame) => frame['params'] as { configId: string; value: string })
        .filter((params) => params.configId === 'fast-mode')
        .map((params) => params.value)
    for (const speed of ['priority', 'priority', null]) {
      const adapter = await createAcpAdapter(
        LAUNCH,
        { ...SESSION, speed },
        () => child,
        undefined,
        [],
        null,
        pool,
      )
      await collectTypes(adapter)
      await adapter.dispose()
    }
    expect(values()).toEqual(['on', 'off'])
    await pool.shutdownAll()
  }, 15000)

  it('runs at standard speed with a notice when the agent has no fast mode', async () => {
    const child = fakeChild()
    script(child, THOUGHT_LEVEL_AGENT)
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, speed: 'fast' }, () => child)
    expect(await collectTypes(adapter)).toContain('notice')
    expect(child.sent.some((m) => m['method'] === 'session/set_config_option')).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('re-queries effort from the options a model switch returns', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/new') {
        return {
          sessionId: 'sess_acp_1',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'plain',
              options: [
                { value: 'plain', name: 'Plain' },
                { value: 'thinker', name: 'Thinker' },
              ],
            },
          ],
        }
      }
      if (method === 'session/set_config_option') {
        const p = params as { configId?: string; value?: string }
        if (p.configId === 'model') {
          return {
            configOptions: [
              {
                id: 'model',
                name: 'Model',
                category: 'model',
                type: 'select',
                currentValue: 'thinker',
                options: [
                  { value: 'plain', name: 'Plain' },
                  { value: 'thinker', name: 'Thinker' },
                ],
              },
              {
                id: 'effort',
                name: 'Effort',
                category: 'thought_level',
                type: 'select',
                currentValue: 'medium',
                options: [
                  { value: 'low', name: 'Low' },
                  { value: 'medium', name: 'Medium' },
                  { value: 'high', name: 'High' },
                ],
              },
            ],
          }
        }
        return { configOptions: [] as unknown[] }
      }
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, modelId: 'thinker', effort: 'high' },
      () => child,
    )
    expect(adapter.advertisedEfforts.options.map((o) => o.id)).toEqual(['low', 'medium', 'high'])
    const thought = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'effort',
    ) as { params?: { value?: string } }[]
    expect(thought.map((r) => r.params?.value)).toEqual(['high'])
    await adapter.dispose()
  }, 15000)

  it('sets pi-style thinking modes via session/set_mode for an effort pick', async () => {
    const child = fakeChild()
    script(child, PI_THINKING_AGENT)
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'allow-edits', effort: 'xhigh' },
      () => child,
    )
    expect(modeCalls(child)).toEqual(['xhigh'])
    await adapter.dispose()
  }, 15000)

  it('does not drive a permission mode axis as thought', async () => {
    const child = fakeChild()
    script(child, LEGACY_MODES_AGENT)
    await expect(
      createAcpAdapter(
        LAUNCH,
        { ...SESSION, permissionMode: 'allow-edits', effort: 'high' },
        () => child,
      ),
    ).rejects.toThrow('no selector')
    expect(modeCalls(child)).toEqual(['build'])
    expect(child.killed).toBe(true)
  }, 15000)

  it('refuses an unadvertised effort before sending the task prompt', async () => {
    const child = fakeChild()
    script(child, THOUGHT_LEVEL_AGENT)
    await expect(
      createAcpAdapter(LAUNCH, { ...SESSION, effort: 'xhigh' }, () => child),
    ).rejects.toThrow('not advertised')
    expect(child.sent.some((message) => message.method === 'session/prompt')).toBe(false)
    expect(child.killed).toBe(true)
  })

  it('fails setup when the advertised effort selector refuses the pick', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/set_config_option') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'effort refused' } })}\n`,
        )
        return undefined
      }
      return THOUGHT_LEVEL_AGENT(method, params, id)
    })
    await expect(
      createAcpAdapter(LAUNCH, { ...SESSION, effort: 'high' }, () => child),
    ).rejects.toThrow('effort refused')
    expect(child.sent.some((message) => message.method === 'session/prompt')).toBe(false)
  })

  it('runs a registry pick on the agent row for that same model', async () => {
    const child = fakeChild()
    // Claude's own vocabulary: version-less ids, versions only in the names.
    const claudeShaped: AgentHandler = (method, params, id) => {
      if (method === 'session/new') {
        return {
          sessionId: 'sess_acp_1',
          configOptions: [
            {
              id: 'model',
              name: 'Model',
              category: 'model',
              type: 'select',
              currentValue: 'default',
              options: [
                { value: 'default', name: 'Default (recommended)', description: 'Opus 5.5' },
                { value: 'opus', name: 'Opus 5.5' },
                { value: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5' },
              ],
            },
          ],
        }
      }
      return CONFIG_OPTIONS_AGENT(method, params, id)
    }
    script(child, claudeShaped)
    // Picked from the registry's list before the agent had reported its own.
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, modelId: 'claude-opus-5-5' },
      () => child,
    )
    const modelRequests = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'model',
    )
    expect(modelRequests.map((m) => (m['params'] as { value?: string }).value)).toEqual(['opus'])
    const notices = (await collectEvents(adapter)).filter((event) => event.type === 'notice')
    expect(notices).toEqual([])
    await adapter.dispose()
  }, 15000)

  it('keeps the agent default when the requested model is not advertised', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, modelId: 'not-offered' },
      () => child,
    )
    // No model change may be sent; the mode mapping still applies its match.
    const modelRequests = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'model',
    )
    expect(modelRequests).toEqual([])
    await collectTypes(adapter)
    await adapter.dispose()
  }, 15000)

  it('says so when the agent does not offer the requested model', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, modelId: 'not-offered' },
      () => child,
    )
    // The turn still runs — on the agent's default, not on the user's pick.
    // Dropping that at `log.debug` is what let the composer keep showing
    // `not-offered` as the active model while every reply came from `m1`.
    const notices = (await collectEvents(adapter)).filter((event) => event.type === 'notice')
    const messages = notices.map((event) => (event.type === 'notice' ? event.message : ''))
    expect(messages).toHaveLength(1)
    expect(messages[0]).toContain('not-offered')
    await adapter.dispose()
  }, 15000)

  it('stays quiet when the requested model is advertised', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'm2' }, () => child)
    const types = await collectTypes(adapter)
    expect(types).not.toContain('notice')
    await adapter.dispose()
  }, 15000)

  it('says so when the agent moves off the picked model mid-turn', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        // The session advertises `m1`, Ari asked for `m2`, and the agent has
        // since moved to `m3` — replies are about to come from a model the
        // composer still shows as `m2`.
        pushConfigUpdate(child, 'm3')
        return { stopReason: 'end_turn' }
      }
      return CONFIG_OPTIONS_AGENT(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'm2' }, () => child)
    const notices = noticesOf(await collectEvents(adapter))
    expect(notices).toHaveLength(1)
    expect(notices[0]).toContain('m3')
    expect(notices[0]).toContain('m2')
    await adapter.dispose()
  }, 15000)

  it('stays quiet when the agent just re-advertises the model already in use', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        // Same value the session already advertised: a re-announcement, not a
        // move. Warning here would put a ⚠ on every ordinary turn.
        pushConfigUpdate(child, 'm1')
        return { stopReason: 'end_turn' }
      }
      return CONFIG_OPTIONS_AGENT(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'm2' }, () => child)
    expect(noticesOf(await collectEvents(adapter))).toEqual([])
    await adapter.dispose()
  }, 15000)

  it('stays quiet when the agent confirms the pick the user asked for', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        pushConfigUpdate(child, 'm2')
        return { stopReason: 'end_turn' }
      }
      return CONFIG_OPTIONS_AGENT(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'm2' }, () => child)
    expect(noticesOf(await collectEvents(adapter))).toEqual([])
    await adapter.dispose()
  }, 15000)

  it('reports a drift only once for the same move', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        pushConfigUpdate(child, 'm3')
        pushConfigUpdate(child, 'm3')
        return { stopReason: 'end_turn' }
      }
      return CONFIG_OPTIONS_AGENT(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'm2' }, () => child)
    expect(noticesOf(await collectEvents(adapter))).toHaveLength(1)
    await adapter.dispose()
  }, 15000)

  it('sends the agent default when the agent advertises it as a choice', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/new') {
        return {
          sessionId: 'sess_acp_1',
          configOptions: [
            {
              id: 'model',
              category: 'model',
              type: 'select',
              currentValue: 'sonnet',
              options: [
                { value: 'default', name: 'Default' },
                { value: 'sonnet', name: 'Sonnet' },
              ],
            },
          ],
        }
      }
      if (method === 'session/set_config_option') return { configOptions: [] as unknown[] }
      return standardAgent()(method, params, id)
    })
    // `default` is Ari's own placeholder id, so it used to be skipped outright —
    // which made switching *back* to the CLI default from a picked model a
    // silent no-op, leaving the previous model answering.
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'default' }, () => child)
    const modelRequests = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'model',
    ) as { params?: { value?: string } }[]
    expect(modelRequests.map((r) => r.params?.value)).toEqual(['default'])
    await adapter.dispose()
  }, 15000)

  it('sends nothing for the placeholder default an agent never offered', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    // No live catalog has landed, so `default` is only `CLI_DEFAULT_MODELS`'
    // placeholder — not something this agent would understand. It must not be
    // sent, and it must not produce a ⚠ about a model nobody picked.
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: 'default' }, () => child)
    const types = await collectTypes(adapter)
    const modelRequests = child.sent.filter(
      (m) =>
        m['method'] === 'session/set_config_option' &&
        (m['params'] as { configId?: string })?.configId === 'model',
    )
    expect(modelRequests).toEqual([])
    expect(types).not.toContain('notice')
    await adapter.dispose()
  }, 15000)

  it('reports the models the agent advertised, in the agent’s own vocabulary', async () => {
    const child = fakeChild()
    script(child, CONFIG_OPTIONS_AGENT)
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    // The picker's catalog for a kind comes from what the runtime a session
    // actually uses advertises. A throwaway probe can fail for reasons that
    // have nothing to do with the session — an uncached npx package under
    // `--no-install` — and the snapshot it falls back to names models this
    // agent will not accept at all.
    expect(adapter.advertisedModels).toEqual([
      { id: 'm1', label: 'Model One' },
      { id: 'm2', label: 'Model Two' },
    ])
    await adapter.dispose()
  }, 15000)

  it('reads each model in one session and restores the starting model', async () => {
    const configOptions = [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'm1',
        options: [
          { value: 'm1', name: 'Model One' },
          { value: 'm2', name: 'Model Two' },
        ],
      },
      {
        id: 'thought_level',
        category: 'thought_level',
        type: 'select',
        currentValue: 'high',
        options: [
          { value: 'low', name: 'Low' },
          { value: 'high', name: 'High' },
        ],
      },
    ]
    const setConfigOption = vi.fn(async (_sessionId: string, _configId: string, value: string) => {
      if (value !== 'm2') return configOptions
      return [
        configOptions[0],
        {
          id: 'thought_level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'max',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'max', name: 'Max' },
          ],
        },
      ]
    })
    const models: CatalogModel[] = [
      { id: 'm1', label: 'Model One' },
      { id: 'm2', label: 'Model Two' },
    ]

    await attachModelEfforts(
      { setConfigOption } as unknown as AcpConnection,
      { sessionId: 's1', configOptions },
      models,
      {
        currentId: 'high',
        options: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High' },
        ],
      },
    )

    expect(models).toEqual([
      {
        id: 'm1',
        label: 'Model One',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High', current: true },
        ],
        effortsSource: 'agent',
      },
      {
        id: 'm2',
        label: 'Model Two',
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'max', label: 'Max', current: true },
        ],
        effortsSource: 'agent',
      },
    ])
    expect(setConfigOption.mock.calls).toEqual([
      ['s1', 'model', 'm2'],
      ['s1', 'model', 'm1'],
    ])
  })

  it('stops probing model efforts at the first timeout but not at a refusal', async () => {
    const configOptions = [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: 'm1',
        options: ['m1', 'm2', 'm3', 'm4'].map((value) => ({ value, name: value })),
      },
    ]
    const setConfigOption = vi.fn(async (_sessionId: string, _configId: string, value: string) => {
      if (value === 'm2') throw new AcpConnectionError('unknown model', -32602)
      throw new AcpConnectionError('session/set_config_option timed out after 10000ms')
    })
    const models: CatalogModel[] = ['m1', 'm2', 'm3', 'm4'].map((id) => ({ id, label: id }))

    await attachModelEfforts(
      { setConfigOption } as unknown as AcpConnection,
      { sessionId: 's1', configOptions },
      models,
      { currentId: null, options: [] },
    )

    expect(setConfigOption.mock.calls).toEqual([
      ['s1', 'model', 'm2'],
      ['s1', 'model', 'm3'],
    ])
    expect(models.every((model) => model.efforts === undefined)).toBe(true)
  })

  it('lifts the version out of a description that opens with the model name', () => {
    expect(
      describeAdvertisedModel('opus', 'Opus', 'Opus 5.5 · Best for everyday, complex tasks'),
    ).toEqual({ id: 'opus', label: 'Opus 5.5', description: 'Best for everyday, complex tasks' })
    expect(
      describeAdvertisedModel('claude-fable-5-1[1m]', 'Fable', 'Fable 5.1 · Most capable'),
    ).toEqual({
      id: 'claude-fable-5-1[1m]',
      label: 'Fable 5.1',
      description: 'Most capable',
      contextHint: '1m',
    })
    // An unrelated description stays a tagline; a missing one adds nothing.
    expect(describeAdvertisedModel('gpt-6-luna', 'GPT-6-Luna', 'Fast and affordable.')).toEqual({
      id: 'gpt-6-luna',
      label: 'GPT-6-Luna',
      description: 'Fast and affordable.',
    })
    expect(describeAdvertisedModel('m1', undefined, undefined)).toEqual({ id: 'm1', label: 'm1' })
    // A sentence that merely opens with the name is a description, not a label.
    expect(describeAdvertisedModel('grok', 'Grok', 'Grok is great for coding')).toEqual({
      id: 'grok',
      label: 'Grok',
      description: 'Grok is great for coding',
    })
    expect(describeAdvertisedModel('m', 'Opus', 'Opus-class reasoning · at lower cost')).toEqual({
      id: 'm',
      label: 'Opus',
      description: 'Opus-class reasoning · at lower cost',
    })
  })

  it('reports nothing for an agent that advertises no model selector', async () => {
    const child = fakeChild()
    script(child, standardAgent())
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    expect(adapter.advertisedModels).toEqual([])
    await adapter.dispose()
  }, 15000)

  it('streams a full turn and closes on the stop reason', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: (params as { sessionId?: string }).sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'hi there' },
              },
            },
          })}\n`,
        )
        return { stopReason: 'end_turn' }
      }
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const types = await collectTypes(adapter)
    expect(types[types.length - 1]).toBe('done')
    expect(types).toContain('text-delta')
    await adapter.dispose()
  }, 15000)

  it('hides the pi-acp startup prelude but keeps the real reply', async () => {
    const child = fakeChild()
    const startupInfo =
      '## Context\n- D:/project/AGENTS.md\n\n## Skills\n- C:/skills/example/SKILL.md\n'
    script(child, (method, params, id) => {
      if (method === 'session/new') {
        return { sessionId: 'sess_acp_1', _meta: { piAcp: { startupInfo } } }
      }
      if (method === 'session/prompt') {
        const sessionId = (params as { sessionId?: string }).sessionId
        for (const text of [startupInfo, 'Hi from Pi.']) {
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              method: 'session/update',
              params: {
                sessionId,
                update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } },
              },
            })}\n`,
          )
        }
        return { stopReason: 'end_turn' }
      }
      return standardAgent()(method, params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const text: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'text-delta') text.push(next.value.text)
    }

    expect(text).toEqual(['Hi from Pi.'])
    await adapter.dispose()
  }, 15000)

  it('delivers steering as a chained follow-up prompt inside the same stream', async () => {
    const child = fakeChild()
    const prompts: string[] = []
    script(child, (method, params) => {
      if (method === 'session/prompt') {
        prompts.push((params as { prompt: { text: string }[] }).prompt[0]?.text ?? '')
        return { stopReason: 'end_turn' }
      }
      return standardAgent()(method, params, undefined)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    // Steering arrives while the first prompt is in flight (it resolves on a
    // later tick, so this genuinely races the stop reason).
    void adapter.steer?.('actually focus on the tests')
    const types = await collectTypes(adapter)

    expect(types[types.length - 1]).toBe('done')
    expect(prompts).toEqual(['say hi', 'actually focus on the tests'])
    await adapter.dispose()
  }, 15000)

  it('reports a steer as undelivered once the transport has closed', async () => {
    const child = fakeChild()
    script(child, (method, params) => standardAgent()(method, params, undefined))
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    await adapter.dispose()

    // Nothing will ever chain the text onto a prompt now, so the caller has to
    // be told to keep the message queued instead of discarding it.
    expect(adapter.steer?.('too late')).toBe(false)
  }, 15000)

  it('refuses a steer once the last prompt has settled', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => standardAgent()(method, params, id))
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    // The turn finished while its transport is still open. A buffered text
    // here would have no prompt left to chain onto and vanish silently.
    await collectEvents(adapter)
    expect(adapter.steer?.('too late')).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('injects a steer into the live prompt through the ACP steering extension', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, _meta: { steering: { supported: true } } }
      }
      if (method === '_session/steering') return { outcome: 'injected' }
      if (method === 'session/prompt') return undefined
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const collected = collectEvents(adapter)
    await vi.waitFor(() =>
      expect(child.sent.some((m) => m['method'] === 'session/prompt')).toBe(true),
    )

    await expect(adapter.steer?.('actually focus on the tests')).resolves.toBe(true)
    expect(child.sent.find((m) => m['method'] === '_session/steering')?.['params']).toEqual({
      sessionId: 'sess_acp_1',
      prompt: [{ type: 'text', text: 'actually focus on the tests' }],
      _meta: { steering: { idleBehavior: 'promptRequired' } },
    })

    const prompt = child.sent.find((m) => m['method'] === 'session/prompt')
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: prompt?.['id'], result: { stopReason: 'end_turn' } })}\n`,
    )
    await collected
    // The injected text joined the running prompt; nothing was chained after it.
    expect(child.sent.filter((m) => m['method'] === 'session/prompt')).toHaveLength(1)
    await adapter.dispose()
  }, 15000)

  it('leaves a steer queued when the steering extension reports an idle session', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, _meta: { steering: { supported: true } } }
      }
      if (method === '_session/steering') {
        return { outcome: 'promptRequired', reason: 'noRunningTurn' }
      }
      if (method === 'session/prompt') return undefined
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const collected = collectEvents(adapter)
    await vi.waitFor(() =>
      expect(child.sent.some((m) => m['method'] === 'session/prompt')).toBe(true),
    )

    // False means the engine keeps the message queued and runs it as a turn;
    // accepting it here would append a user row for text no agent ever saw.
    await expect(adapter.steer?.('try again next turn')).resolves.toBe(false)

    const prompt = child.sent.find((m) => m['method'] === 'session/prompt')
    child.stdout.write(
      `${JSON.stringify({ jsonrpc: '2.0', id: prompt?.['id'], result: { stopReason: 'end_turn' } })}\n`,
    )
    await collected
    await adapter.dispose()
  }, 15000)

  it('reports a buffered steer as lost when the transport dies before it is chained', async () => {
    const child = fakeChild()
    // The prompt's stop reason is delivered and the agent exits in the same
    // breath: the response is already buffered, so the client still resolves
    // the prompt — with the transport closed by the time it looks at it.
    script(child, (method, params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
        )
        child.kill()
        return undefined
      }
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    // Steering lands synchronously, while the prompt is still in flight.
    const collected = collectEvents(adapter)
    expect(adapter.steer?.('actually focus on the tests')).toBe(true)

    // Accepted means the engine has already dequeued it as delivered, so an
    // error event is the only way left to say it never arrived. Taking the
    // text off the buffer before checking `closed` dropped it without a word.
    const events = await collected
    expect(
      events.some((e) => e.type === 'notice' && e.message.includes('actually focus on the tests')),
    ).toBe(true)
  }, 15000)

  it('bridges permission requests into approval events and back', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9001,
            method: 'session/request_permission',
            params: {
              sessionId: 'sess_acp_1',
              toolCall: {
                toolCallId: 't1',
                title: 'Run tests',
                kind: 'execute',
                rawInput: { command: 'vitest' },
              },
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })}\n`,
        )
        // The prompt only completes after the permission round-trips.
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      if (id === 9001) return { outcome: { outcome: 'selected', optionId: 'allow_once' } }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const approvals: { approvalId: string; toolName: string }[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'approval-requested') {
        const event = next.value as { approvalId: string; toolName: string; summaryJson: string }
        approvals.push(event)
        expect(event.toolName).toBe('Run tests')
        expect(JSON.parse(event.summaryJson)).toMatchObject({ rawInput: { command: 'vitest' } })
        adapter.respondApproval(event.approvalId, 'allow')
      }
    }
    expect(approvals.length).toBe(1)
    const reply = child.sent.find((m) => m['id'] === 9001 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    })
    await adapter.dispose()
  }, 15000)

  it('carries every offered option, including several sharing one kind', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9002,
            method: 'session/request_permission',
            params: {
              sessionId: 'sess_acp_1',
              toolCall: { toolCallId: 't1', title: 'Run tests', kind: 'execute' },
              // A session-scoped and a prefix-scoped grant are both
              // `allow_always`; only the id tells them apart.
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'allow_session', name: 'Allow for this session', kind: 'allow_always' },
                { optionId: 'allow_prefix', name: 'Allow every git command', kind: 'allow_always' },
                { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      if (id === 9002) return { outcome: { outcome: 'selected', optionId: 'allow_prefix' } }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    let offered: { optionId: string; name: string; kind: string | null }[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'approval-requested') {
        offered = next.value.options
        adapter.respondApproval(next.value.approvalId, { optionId: 'allow_prefix' })
      }
    }
    expect(offered.map((option) => option.optionId)).toEqual([
      'allow_once',
      'allow_session',
      'allow_prefix',
      'reject_once',
    ])
    expect(offered.map((option) => option.kind)).toEqual([
      'allow_once',
      'allow_always',
      'allow_always',
      'reject_once',
    ])
    // The prefix grant, not the session grant the kind-search would have found
    // first, and not `allow_once` either.
    const reply = child.sent.find((m) => m['id'] === 9002 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_prefix' } },
    })
    await adapter.dispose()
  }, 15000)

  it('auto-answers tool approvals with the default full permissions', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9005,
            method: 'session/request_permission',
            params: {
              sessionId: 'sess_acp_1',
              toolCall: {
                toolCallId: 't1',
                title: 'Run tests',
                kind: 'execute',
                rawInput: { command: 'vitest' },
              },
              options: [
                { optionId: 'allow_once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject_once', name: 'Reject', kind: 'reject_once' },
              ],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: defaultSettings.sessions.defaultPermissionMode },
      () => child,
    )
    const events = await collectEvents(adapter)
    // No approval may reach the user: the agent's own allow option answers it.
    expect(events.some((event) => event.type === 'approval-requested')).toBe(false)
    const reply = child.sent.find((m) => m['id'] === 9005 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    })
    await adapter.dispose()
  }, 15000)

  it('stops asking for that kind of tool once the user picks an always-allow option', async () => {
    const session = { ...SESSION, sessionId: 'ari_always_allow' }
    const child = fakeChild()
    const request = (id: number, toolCallId: string, kind: string): void => {
      child.stdout.write(
        `${JSON.stringify({
          jsonrpc: '2.0',
          id,
          method: 'session/request_permission',
          params: {
            sessionId: 'sess_acp_1',
            toolCall: { toolCallId, title: `Tool ${toolCallId}`, kind },
            options: [
              { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
              { optionId: 'allow', name: 'Allow Once', kind: 'allow_once' },
              { optionId: 'allow_always', name: 'Always Allow', kind: 'allow_always' },
            ],
          },
        })}\n`,
      )
    }
    const onReply = (id: number, then: () => void): void => {
      const timer = setInterval(() => {
        if (!child.sent.some((m) => m['id'] === id && m['method'] === undefined)) return
        clearInterval(timer)
        then()
      }, 5)
    }
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        request(9010, 't1', 'execute')
        // The agent asks again for a second command: that one must not park.
        onReply(9010, () => request(9011, 't2', 'execute'))
        // A different kind of tool still asks.
        onReply(9011, () => request(9012, 't3', 'fetch'))
        onReply(9012, () => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        })
        return undefined
      }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, session, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const events: AgentEvent[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      events.push(next.value)
      if (next.value.type === 'approval-requested') {
        adapter.respondApproval(
          next.value.approvalId,
          next.value.toolName === 'Tool t1' ? { optionId: 'allow_always' } : 'allow',
        )
      }
    }
    expect(
      events.flatMap((event) => (event.type === 'approval-requested' ? [event.toolName] : [])),
    ).toEqual(['Tool t1', 'Tool t3'])
    // The grant covers one kind of tool; the session's mode stays as it was.
    expect(events.map((event) => event.type)).not.toContain('permission-mode')
    const reply = (replyId: number) =>
      child.sent.find((m) => m['id'] === replyId && m['method'] === undefined)
    // The agent's own persistent option goes back as the user picked it.
    expect(reply(9010)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_always' } },
    })
    expect(reply(9011)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow' } },
    })
    await adapter.dispose()
  }, 15000)

  it('does not widen the session when an always-allow option only switches the agent mode', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9012,
            method: 'session/request_permission',
            params: {
              sessionId: 'sess_acp_1',
              toolCall: { toolCallId: 't1', title: 'Ready to code?', kind: 'switch_mode' },
              // Claude's plan exit: the persistent kind names a mode to leave
              // plan for, not a grant covering every later tool.
              options: [
                {
                  optionId: 'acceptEdits',
                  name: 'Yes, and auto-accept edits',
                  kind: 'allow_always',
                },
                {
                  optionId: 'default',
                  name: 'Yes, and manually approve edits',
                  kind: 'allow_once',
                },
                { optionId: 'plan', name: 'No, keep planning', kind: 'reject_once' },
              ],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const types: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      types.push(next.value.type)
      if (next.value.type === 'approval-requested') {
        adapter.respondApproval(next.value.approvalId, { optionId: 'acceptEdits' })
      }
    }
    expect(types).not.toContain('permission-mode')
    await adapter.dispose()
  }, 15000)

  it('does not widen the session when a plain allow falls back to a persistent option', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9013,
            method: 'session/request_permission',
            params: {
              sessionId: 'sess_acp_1',
              toolCall: { toolCallId: 't1', title: 'Run git status', kind: 'execute' },
              // No one-shot allow on offer, so a coarse "allow" resolves to this.
              options: [
                { optionId: 'allow_prefix', name: 'Allow every git command', kind: 'allow_always' },
                { optionId: 'reject', name: 'Deny', kind: 'reject_once' },
              ],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const types: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      types.push(next.value.type)
      if (next.value.type === 'approval-requested') {
        adapter.respondApproval(next.value.approvalId, 'allow')
      }
    }
    expect(child.sent.find((m) => m['id'] === 9013 && m['method'] === undefined)).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_prefix' } },
    })
    expect(types).not.toContain('permission-mode')
    await adapter.dispose()
  }, 15000)

  it('auto-approves only file mutations in allow-edits mode', async () => {
    const child = fakeChild()
    const requests = [
      { id: 9006, kind: 'edit', title: 'Edit file', toolCallId: 't1' },
      { id: 9007, kind: 'execute', title: 'Run tests', toolCallId: 't2' },
    ]
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        for (const request of requests) {
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: request.id,
              method: 'session/request_permission',
              params: {
                sessionId: 'sess_acp_1',
                toolCall: {
                  toolCallId: request.toolCallId,
                  title: request.title,
                  kind: request.kind,
                  rawInput: {},
                },
                options: [{ optionId: 'allow_once', kind: 'allow_once' }],
              },
            })}\n`,
          )
        }
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })

    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'allow-edits' },
      () => child,
    )
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const approvals: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'approval-requested') approvals.push(next.value.approvalId)
    }
    // The edit was answered inline; only the command reached the user.
    expect(approvals).toHaveLength(1)
    const editReply = child.sent.find((m) => m['id'] === 9006 && m['method'] === undefined)
    expect(editReply).toMatchObject({
      result: { outcome: { outcome: 'selected', optionId: 'allow_once' } },
    })
    expect(child.sent.some((m) => m['id'] === 9007 && m['method'] === undefined)).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('surfaces auth walls with an actionable message', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'auth required' } })}\n`,
        )
        return undefined
      }
      return undefined
    })
    await expect(createAcpAdapter(LAUNCH, SESSION, () => child)).rejects.toThrow(
      /not authenticated/,
    )
  }, 15000)

  it('reports the agent-advertised logins for an auth wall on the handshake', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          authMethods: [
            {
              id: 'claude-ai-login',
              name: 'Claude Subscription',
              _meta: {
                'terminal-auth': { command: 'node', args: ['acp.js', '--cli', 'auth', 'login'] },
              },
            },
          ],
        }
      }
      if (method === 'session/new') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'authRequired' } })}\n`,
        )
        return undefined
      }
      return undefined
    })
    const walls: { label: string; logins: { methodId: string }[] }[] = []
    const failure = await createAcpAdapter(
      LAUNCH,
      SESSION,
      () => child,
      (wall) => walls.push(wall),
    ).catch((error: unknown) => error)

    expect(failure).toBeInstanceOf(AcpAuthRequiredError)
    expect(walls).toHaveLength(1)
    expect(walls[0]?.label).toBe('test-agent')
    expect(walls[0]?.logins.map((l) => l.methodId)).toEqual(['claude-ai-login'])
  }, 15000)

  it('reports an auth wall that lands mid-turn, after the session opened', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          authMethods: [{ id: 'console-login', _meta: { 'terminal-auth': { command: 'node' } } }],
        }
      }
      if (method === 'session/new') return { sessionId: 'sess_expiring' }
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32000, message: 'authRequired' } })}\n`,
        )
        return undefined
      }
      return undefined
    })
    const walls: { logins: { methodId: string }[] }[] = []
    const adapter = await createAcpAdapter(
      LAUNCH,
      SESSION,
      () => child,
      (wall) => walls.push(wall),
    )

    const events: string[] = []
    for await (const event of adapter.start()) events.push(event.type)

    expect(events).toContain('error')
    expect(walls[0]?.logins.map((l) => l.methodId)).toEqual(['console-login'])
    await adapter.dispose()
  }, 15000)

  it('resumes via session/load when the agent advertises loadSession', async () => {
    const child = fakeChild()
    script(child, (method) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      }
      if (method === 'session/load') return null // spec: empty body
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      if (method === 'session/new') throw new Error('must not create a fresh session')
      return undefined
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, resumeOf: 'sess_old' },
      () => child,
    )

    const load = child.sent.find((m) => m['method'] === 'session/load') as
      { params?: { sessionId?: string; cwd?: string } } | undefined
    expect(load?.params).toEqual({ sessionId: 'sess_old', cwd: '/w', mcpServers: [] })

    // The resumed id is published so Ari can keep resuming on later turns.
    const first = adapter.start()[Symbol.asyncIterator]()
    const firstEvent = await first.next()
    expect(firstEvent.value).toEqual({ type: 'session-ref', ref: 'sess_old' })
    await adapter.dispose()
  }, 15000)

  it('falls back to a fresh session when session/load fails', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      }
      if (method === 'session/load') {
        child.stdout.write(
          `${JSON.stringify({ jsonrpc: '2.0', id, error: { code: -32602, message: 'unknown session' } })}\n`,
        )
        return undefined
      }
      if (method === 'session/new') return { sessionId: 'sess_fresh' }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return undefined
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, resumeOf: 'sess_gone' },
      () => child,
    )

    expect(child.sent.some((m) => m['method'] === 'session/load')).toBe(true)
    expect(child.sent.some((m) => m['method'] === 'session/new')).toBe(true)
    const first = adapter.start()[Symbol.asyncIterator]()
    expect((await first.next()).value).toEqual({ type: 'session-ref', ref: 'sess_fresh' })
    await adapter.dispose()
  }, 15000)

  it('does not fold session/load history replay into the new turn', async () => {
    const child = fakeChild()
    script(child, (method, params) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      }
      if (method === 'session/load') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 'sess_old',
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'hello from turn 1' },
              },
            },
          })}\n`,
        )
        return null
      }
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: (params as { sessionId?: string }).sessionId,
              update: {
                sessionUpdate: 'agent_message_chunk',
                content: { type: 'text', text: 'four' },
              },
            },
          })}\n`,
        )
        return { stopReason: 'end_turn' }
      }
      if (method === 'session/new') throw new Error('must not create a fresh session')
      return undefined
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, resumeOf: 'sess_old' },
      () => child,
    )
    const events = await collectEvents(adapter)
    const texts = events.filter((e) => e.type === 'text-delta').map((e) => e.text)
    expect(texts).toEqual(['four'])
    await adapter.dispose()
  }, 15000)

  it('prefers session/resume over session/load when the agent advertises it', async () => {
    const child = fakeChild()
    script(child, (method) => {
      if (method === 'initialize') {
        return {
          protocolVersion: 1,
          agentCapabilities: { loadSession: true, sessionCapabilities: { resume: true } },
        }
      }
      if (method === 'session/resume') return { sessionId: 'sess_old' }
      if (method === 'session/load') throw new Error('must use session/resume')
      if (method === 'session/new') throw new Error('must not create a fresh session')
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return undefined
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, resumeOf: 'sess_old' },
      () => child,
    )
    expect(child.sent.some((m) => m['method'] === 'session/resume')).toBe(true)
    expect(child.sent.some((m) => m['method'] === 'session/load')).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('bridges ask_user_question into input-requested and replies as JSON-RPC success', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9101,
            method: '_x.ai/ask_user_question',
            params: {
              questions: [
                {
                  question: 'Which approach?',
                  options: [{ label: 'Conservative' }, { label: 'Rewrite' }],
                },
              ],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const seen: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        seen.push(next.value.prompt)
        adapter.respondInput(next.value.inputId, JSON.stringify({ answers: { '0': 'Rewrite' } }))
      }
    }
    expect(seen).toEqual(['Which approach?'])
    const reply = child.sent.find((m) => m['id'] === 9101 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: {
        outcome: 'accepted',
        answers: { 'Which approach?': 'Rewrite' },
      },
    })
    await adapter.dispose()
  }, 15000)

  it('treats an empty answer as a dismissal and replies cancelled', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9201,
            method: '_x.ai/ask_user_question',
            params: {
              questions: [{ question: 'Which approach?', options: [{ label: 'Conservative' }] }],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        adapter.respondInput(next.value.inputId, '')
      }
    }
    const reply = child.sent.find((m) => m['id'] === 9201 && m['method'] === undefined)
    expect(reply).toMatchObject({ result: { outcome: 'cancelled' } })
    await adapter.dispose()
  }, 15000)

  it('releases a parked question on interrupt so the turn can finish', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9202,
            method: '_x.ai/ask_user_question',
            params: {
              questions: [{ question: 'Which approach?', options: [{ label: 'Conservative' }] }],
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    const seen: string[] = []
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        seen.push(next.value.inputId)
        adapter.interrupt()
      }
    }
    expect(seen).toHaveLength(1)
    const reply = child.sent.find((m) => m['id'] === 9202 && m['method'] === undefined)
    expect(reply).toMatchObject({ result: { outcome: 'cancelled' } })
    expect(child.sent.some((m) => m['method'] === 'session/cancel')).toBe(true)
    await adapter.dispose()
  }, 15000)

  it('answers exit_plan_mode with a success outcome instead of method-not-found', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9102,
            method: '_x.ai/exit_plan_mode',
            params: { planContent: '# Ship it\n\n1. Do the thing.' },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        expect(JSON.parse(next.value.choicesJson ?? '{}')).toMatchObject({
          kind: 'plan-approval',
          planContent: '# Ship it\n\n1. Do the thing.',
        })
        adapter.respondInput(next.value.inputId, 'approved')
      }
    }
    const reply = child.sent.find((m) => m['id'] === 9102 && m['method'] === undefined)
    expect(reply).toMatchObject({ result: { outcome: 'approved' } })
    expect(reply).not.toHaveProperty('error')
    await adapter.dispose()
  }, 15000)

  it('bridges elicitation/create into input-requested', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9103,
            method: 'elicitation/create',
            params: {
              mode: 'form',
              message: 'How should I refactor?',
              requestedSchema: {
                type: 'object',
                properties: {
                  strategy: { type: 'string', enum: ['conservative', 'balanced'] },
                },
              },
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        adapter.respondInput(
          next.value.inputId,
          JSON.stringify({ answers: { strategy: 'balanced' } }),
        )
      }
    }
    const reply = child.sent.find((m) => m['id'] === 9103 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: { action: 'accept', content: { strategy: 'balanced' } },
    })
    await adapter.dispose()
  }, 15000)

  it('bridges an AskUserQuestion elicitation end to end', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          `${JSON.stringify({
            jsonrpc: '2.0',
            id: 9104,
            method: 'elicitation/create',
            params: {
              mode: 'form',
              message: 'Which approach should I take?',
              requestedSchema: {
                type: 'object',
                properties: {
                  question_0: {
                    type: 'string',
                    title: 'Approach',
                    description: 'Which approach should I take?',
                    oneOf: [
                      { const: 'Rewrite', title: 'Rewrite', description: 'Start over' },
                      { const: 'Patch', title: 'Patch' },
                    ],
                  },
                  question_0_custom: {
                    type: 'string',
                    title: 'Other',
                    _meta: {
                      _askUserQuestionCustomAnswer: {
                        questionId: 'question_0',
                        isCustomAnswer: true,
                      },
                    },
                  },
                },
              },
            },
          })}\n`,
        )
        setTimeout(() => {
          child.stdout.write(
            `${JSON.stringify({ jsonrpc: '2.0', id, result: { stopReason: 'end_turn' } })}\n`,
          )
        }, 40)
        return undefined
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(LAUNCH, SESSION, () => child)
    const iterator = adapter.start()[Symbol.asyncIterator]()
    while (true) {
      const next = await iterator.next()
      if (next.done === true) break
      if (next.value.type === 'input-requested') {
        // The companion is where the user's own words go, so the panel asks one
        // question with real choices and answers under `question_0_custom`.
        const payload = JSON.parse(next.value.choicesJson ?? '{}') as {
          questions?: { id: string; options: unknown[] }[]
        }
        expect(payload.questions).toHaveLength(1)
        expect(payload.questions?.[0]?.options).toHaveLength(2)
        adapter.respondInput(
          next.value.inputId,
          JSON.stringify({ answers: { question_0_custom: 'Something else' } }),
        )
      }
    }
    const reply = child.sent.find((m) => m['id'] === 9104 && m['method'] === undefined)
    expect(reply).toMatchObject({
      result: { action: 'accept', content: { question_0_custom: 'Something else' } },
    })
    await adapter.dispose()
  }, 15000)

  it('skips resume when the agent does not advertise loadSession', async () => {
    const child = fakeChild()
    let sawLoad = false
    script(child, (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/load') sawLoad = true
      if (method === 'session/new') return { sessionId: 'sess_new' }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return undefined
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, resumeOf: 'sess_old' },
      () => child,
    )

    expect(sawLoad).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('leaves an agent that advertises no selectors untouched on a fresh session', async () => {
    const child = fakeChild()
    script(child, standardAgent())
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'full' },
      () => child,
    )
    expect(modeCalls(child)).toEqual([])
    expect(child.sent.some((m) => m['method'] === 'session/set_config_option')).toBe(false)
    await adapter.dispose()
  }, 15000)

  it('moves a plan-capable agent into its write mode for the build modes', async () => {
    for (const mode of ['allow-edits', 'full'] as const) {
      __resetLearnedAcpSelectors()
      const child = fakeChild()
      script(child, LEGACY_MODES_AGENT)
      const adapter = await createAcpAdapter(
        LAUNCH,
        { ...SESSION, permissionMode: mode },
        () => child,
      )
      expect(modeCalls(child)).toEqual(['build'])
      await adapter.dispose()
    }
  }, 20000)

  it('selects the planning mode for ask', async () => {
    const child = fakeChild()
    script(child, LEGACY_MODES_AGENT)
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'ask' },
      () => child,
    )
    expect(modeCalls(child)).toEqual(['plan'])
    await adapter.dispose()
  }, 15000)

  /**
   * The reported bug: turn 1 in Ask mode put opencode in `plan`, turn 2 resumed
   * that session, `session/load` answered with the spec's empty body, and the
   * switch to a build mode was never delivered — so the agent kept refusing to
   * write and asked the user to exit plan mode by hand.
   */
  it('re-applies the mode on a resumed session whose load body is empty', async () => {
    const first = fakeChild()
    script(first, LEGACY_MODES_AGENT)
    const askTurn = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'ask' },
      () => first,
    )
    expect(modeCalls(first)).toEqual(['plan'])
    await askTurn.dispose()

    const second = fakeChild()
    script(second, (method, params, id) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      }
      if (method === 'session/load') return null // spec: empty body
      if (method === 'session/new') throw new Error('must not create a fresh session')
      return LEGACY_MODES_AGENT(method, params, id)
    })
    const buildTurn = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'full', resumeOf: 'sess_acp_1' },
      () => second,
    )

    expect(modeCalls(second)).toEqual(['build'])
    await buildTurn.dispose()
  }, 20000)

  it('downgrades a resumed full session when allow-edits has no safe native mode', async () => {
    const fullAndPlanAgent: AgentHandler = (method, params, id) => {
      if (method === 'session/new') {
        return {
          sessionId: 'sess_acp_1',
          modes: {
            currentModeId: 'plan',
            availableModes: [
              { id: 'bypassPermissions', name: 'Bypass permissions' },
              { id: 'plan', name: 'Plan' },
            ],
          },
        }
      }
      if (method === 'session/set_mode') return {}
      return standardAgent()(method, params, id)
    }
    const first = fakeChild()
    script(first, fullAndPlanAgent)
    const fullTurn = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'full' },
      () => first,
    )
    expect(modeCalls(first)).toEqual(['bypassPermissions'])
    await fullTurn.dispose()

    const second = fakeChild()
    script(second, (method, params, id) => {
      if (method === 'initialize') {
        return { protocolVersion: 1, agentCapabilities: { loadSession: true } }
      }
      if (method === 'session/load') return null
      if (method === 'session/new') throw new Error('must not create a fresh session')
      return fullAndPlanAgent(method, params, id)
    })
    const editTurn = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'allow-edits', resumeOf: 'sess_acp_1' },
      () => second,
    )

    expect(modeCalls(second)).toEqual(['plan'])
    await editTurn.dispose()
  }, 20000)

  it('aborts a restrictive turn when the agent offers only full-access modes', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/new') {
        return {
          sessionId: 'sess_acp_1',
          modes: {
            currentModeId: 'bypassPermissions',
            availableModes: [{ id: 'bypassPermissions', name: 'Bypass permissions' }],
          },
        }
      }
      return standardAgent()(method, params, id)
    })

    await expect(
      createAcpAdapter(LAUNCH, { ...SESSION, permissionMode: 'allow-edits' }, () => child),
    ).rejects.toThrow('offers no safe mode')
  }, 15000)
})

describe('publishAdvertisedModels', () => {
  afterEach(() => {
    clearDynamicModels('claude')
    clearDynamicModels('codex')
  })

  it('installs the session agent’s own models as the kind’s live catalog', () => {
    publishAdvertisedModels('claude', [
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus[1m]', label: 'Opus (1M)' },
    ])
    expect(catalogSource('claude')).toBe('live')
    expect(modelsFor('claude')).toEqual([
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus[1m]', label: 'Opus (1M)' },
    ])
  })

  it('keeps the levels the catalog probe read when a turn publishes its models', () => {
    const efforts = [
      { id: 'low', label: 'Low' },
      { id: 'max', label: 'Max', current: true },
    ]
    setDynamicModels('claude', 'live', [
      { id: 'sonnet', label: 'Sonnet', efforts, effortsSource: 'agent' },
      { id: 'opus', label: 'Opus' },
    ])

    publishAdvertisedModels('claude', [
      { id: 'sonnet', label: 'Sonnet' },
      { id: 'opus', label: 'Opus' },
      { id: 'haiku', label: 'Haiku' },
    ])

    expect(modelsFor('claude')).toEqual([
      { id: 'sonnet', label: 'Sonnet', efforts, effortsSource: 'agent' },
      { id: 'opus', label: 'Opus' },
      { id: 'haiku', label: 'Haiku' },
    ])
  })

  it('leaves a usable catalog alone when the agent advertises nothing', () => {
    const before = modelsFor('codex')
    publishAdvertisedModels('codex', [])
    // An agent with no model selector is not evidence that the kind has no
    // models — replacing the catalog with nothing would empty the picker.
    expect(modelsFor('codex')).toEqual(before)
    expect(catalogSource('codex')).not.toBe('live')
  })
})

describe('launchWithEffort', () => {
  it('prepends --effort on a grok native ACP launch', () => {
    expect(
      launchWithEffort(
        { label: 'grok (native ACP)', command: 'grok', args: ['agent', 'stdio'] },
        'high',
      ),
    ).toEqual({
      label: 'grok (native ACP)',
      command: 'grok',
      args: ['--effort', 'high', 'agent', 'stdio'],
    })
  })

  it('leaves other agents untouched', () => {
    const launch = { label: 'opencode (native ACP)', command: 'opencode', args: ['acp'] }
    expect(launchWithEffort(launch, 'high')).toBe(launch)
  })
})

describe('pickAgentMode', () => {
  it("maps Ari's modes onto claude-code's vocabulary", () => {
    const modes = ['default', 'acceptEdits', 'bypassPermissions', 'plan']
    expect(pickAgentMode(modes, 'ask')).toBe('default')
    expect(pickAgentMode(modes, 'allow-edits')).toBe('acceptEdits')
    expect(pickAgentMode(modes, 'full')).toBe('bypassPermissions')
  })

  /**
   * claude-agent-acp lists `auto` (classifier-approved permissions) before
   * `bypassPermissions`. Full auto must take the real bypass: `auto` sends
   * every tool call through a safety-classifier model, and when that model is
   * unavailable the whole session stalls with "auto mode cannot determine
   * the safety of Bash".
   */
  it('prefers bypassPermissions over the classifier-based auto mode', () => {
    const modes = ['auto', 'default', 'acceptEdits', 'plan', 'dontAsk', 'bypassPermissions']
    expect(pickAgentMode(modes, 'full')).toBe('bypassPermissions')
    // Without an advertised bypass (e.g. running as root), auto is still the
    // best available approximation of Full auto.
    const noBypass = ['auto', 'default', 'acceptEdits', 'plan', 'dontAsk']
    expect(pickAgentMode(noBypass, 'full')).toBe('auto')
  })

  it("maps Ari's modes onto opencode's build/plan pair", () => {
    const modes = ['build', 'plan']
    expect(pickAgentMode(modes, 'ask')).toBe('plan')
    expect(pickAgentMode(modes, 'allow-edits')).toBe('build')
    expect(pickAgentMode(modes, 'full')).toBe('build')
  })

  it('falls back to unknown non-planning modes only for full permissions', () => {
    const modes = ['plan', 'somethingUnnamed']
    expect(pickAgentMode(modes, 'allow-edits')).toBeNull()
    expect(pickAgentMode(modes, 'full')).toBe('somethingUnnamed')
  })

  it.each([
    'bypassPermissions',
    'auto',
    'yolo',
    'danger-full-access',
    'dontAsk',
    'workspace-full-access',
    'auto-edit',
    'bypass-edits',
    'read-only-workspace',
    'plan-edit',
  ])('never selects %s for allow-edits', (unsafeMode) => {
    expect(pickAgentMode(['plan', unsafeMode], 'allow-edits')).toBeNull()
    expect(pickAgentMode([unsafeMode, 'acceptEdits'], 'allow-edits')).toBe('acceptEdits')
  })

  it.each(['acceptEdits', 'workspace-write', 'build', 'code', 'editing'])(
    'selects recognized edit mode %s without escalating',
    (safeMode) => {
      expect(pickAgentMode(['bypassPermissions', 'auto', safeMode], 'allow-edits')).toBe(safeMode)
    },
  )

  it('never guesses for ask, so an unknown agent keeps its default', () => {
    expect(pickAgentMode(['somethingUnnamed'], 'ask')).toBeNull()
    expect(pickAgentMode([], 'full')).toBeNull()
    expect(pickAgentMode([undefined, ''], 'allow-edits')).toBeNull()
  })

  it('refuses to answer a build mode with a read-only mode', () => {
    expect(pickAgentMode(['plan', 'readOnly', 'chat'], 'full')).toBeNull()
  })

  it("leaves an axis that is not about permissions alone (pi's thinking levels)", () => {
    // pi's ACP adapter models `modes` as reasoning effort, so the build-mode
    // escape hatch used to answer with `off` and mute the agent's thinking.
    const thinking = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh']
    expect(pickAgentMode(thinking, 'ask')).toBeNull()
    expect(pickAgentMode(thinking, 'allow-edits')).toBeNull()
    expect(pickAgentMode(thinking, 'full')).toBeNull()
  })
})

describe('AcpDriver', () => {
  it('keeps the original connection error for an ACP-only provider', async () => {
    const driver = new AcpDriver(
      'qoder',
      { label: 'Qoder', command: 'ari-missing-qoder-bin', args: ['--acp'] },
      null,
    )
    await expect(driver.create({ ...SESSION, workspacePath: process.cwd() })).rejects.toThrow(
      /Qoder (?:failed to spawn|initialization failed)/,
    )
  })
  it('falls back to the legacy driver when no launch is available', async () => {
    const fallbackCreate = vi.fn(async (): Promise<ProviderAdapter> => ({
      start: () => ({ [Symbol.asyncIterator]: () => emptyIterator() }),
      interrupt: () => undefined,
      dispose: async () => undefined,
    }))
    const driver = new AcpDriver('claude', null, { kind: 'claude', create: fallbackCreate })
    await driver.create(SESSION)
    expect(fallbackCreate).toHaveBeenCalledWith(SESSION)
  })

  it('falls back when the ACP handshake fails', async () => {
    const fallbackCreate = vi.fn(async (): Promise<ProviderAdapter> => ({
      start: () => ({ [Symbol.asyncIterator]: () => emptyIterator() }),
      interrupt: () => undefined,
      dispose: async () => undefined,
    }))
    const driver = new AcpDriver(
      'opencode',
      { label: 'broken', command: 'ari-missing-bin-xyz', args: [] },
      { kind: 'opencode', create: fallbackCreate },
    )
    const adapter = await driver.create({ ...SESSION, workspacePath: process.cwd() })
    expect(fallbackCreate).toHaveBeenCalledTimes(1)
    expect(typeof adapter.start).toBe('function')
  }, 20000)

  it('throws when neither transport exists', async () => {
    const driver = new AcpDriver('pi', null, null)
    await expect(driver.create(SESSION)).rejects.toThrow(/no transport available/)
  })

  it('takes system instructions only for an agent whose two transports both deliver them', () => {
    const create = async (): Promise<ProviderAdapter> => {
      throw new Error('unused')
    }
    const claudeCli = { kind: 'claude' as const, systemInstructions: true, create }
    expect(new AcpDriver('claude', null, claudeCli).systemInstructions).toBe(true)
    expect(new AcpDriver('claude', null, { kind: 'claude', create }).systemInstructions).toBe(false)
    expect(
      new AcpDriver('codex', null, { kind: 'codex', systemInstructions: true, create })
        .systemInstructions,
    ).toBe(false)
    expect(systemInstructionsMeta('claude', 'Note.')).toEqual({ systemPrompt: { append: 'Note.' } })
    expect(systemInstructionsMeta('claude', null)).toBeNull()
    expect(systemInstructionsMeta('codex', 'Note.')).toBeNull()
    const native = { label: 'antigravity (native ACP)', command: 'agy', args: ['acp'] }
    expect(new AcpDriver('antigravity', native, null).systemInstructions).toBe(true)
    expect(new AcpDriver('antigravity', null, null).systemInstructions).toBe(false)
    expect(systemInstructionsMeta('antigravity', 'Note.')).toEqual({
      antigravity: { systemPrompt: { append: 'Note.' } },
    })
    expect(systemInstructionsMeta('antigravity', null)).toBeNull()
  })
})

describe('object-shaped ACP session capabilities', () => {
  it('accepts an object-shaped resume declaration as well as older boolean declarations', () => {
    expect(
      sessionResumeSupported({ agentCapabilities: { sessionCapabilities: { resume: {} } } }),
    ).toBe(true)
    expect(
      sessionResumeSupported({ agentCapabilities: { sessionCapabilities: { resume: true } } }),
    ).toBe(true)
    expect(
      sessionResumeSupported({ agentCapabilities: { sessionCapabilities: { resume: false } } }),
    ).toBe(false)
    expect(sessionResumeSupported({})).toBe(false)
  })
})

describe('new ACP runtime compatibility', () => {
  beforeEach(() => __resetLearnedAcpSelectors())
  it('sends provider-default reasoning as its exact empty wire value', async () => {
    const child = fakeChild()
    script(child, (method, params, id) => {
      if (method === 'session/new')
        return {
          sessionId: 'agent-default',
          configOptions: [
            {
              id: 'reasoning_effort',
              category: 'thought_level',
              type: 'select',
              currentValue: 'high',
              options: [
                { value: '', name: 'Provider default' },
                { value: 'high', name: 'High' },
              ],
            },
          ],
        }
      if (method === 'session/set_config_option') return {}
      return standardAgent()(method, params, id)
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, effort: 'provider-default' },
      () => child,
    )
    for await (const _event of adapter.start()) {
      /* drain */
    }
    expect(child.sent).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: { sessionId: 'agent-default', configId: 'reasoning_effort', value: '' },
      }),
    )
    await adapter.dispose()
  })
  it('uses earlier tool metadata for id-only Allow edits requests', async () => {
    const child = fakeChild()
    script(child, (method, _params, id) => {
      if (method === 'session/prompt') {
        child.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            method: 'session/update',
            params: {
              sessionId: 's',
              update: {
                sessionUpdate: 'tool_call',
                toolCallId: 'edit1',
                title: 'Edit a file',
                kind: 'edit',
                status: 'pending',
                rawInput: { path: '/w/file.txt' },
              },
            },
          }) + '\n',
        )
        child.stdout.write(
          JSON.stringify({
            jsonrpc: '2.0',
            id: 'permit1',
            method: 'session/request_permission',
            params: {
              sessionId: 's',
              toolCall: { toolCallId: 'edit1' },
              options: [
                { optionId: 'allow-once', name: 'Allow once', kind: 'allow_once' },
                { optionId: 'reject-once', name: 'Reject once', kind: 'reject_once' },
              ],
            },
          }) + '\n',
        )
        return { stopReason: 'end_turn' }
      }
      return standardAgent()(method, _params, id)
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'allow-edits' },
      () => child,
    )
    const events: AgentEvent[] = []
    for await (const event of adapter.start()) events.push(event)
    expect(events.some((event) => event.type === 'approval-requested')).toBe(false)
    expect(child.sent).toContainEqual({
      jsonrpc: '2.0',
      id: 'permit1',
      result: { outcome: { outcome: 'selected', optionId: 'allow-once' } },
    })
    await adapter.dispose()
  })
  it('keeps grouped model wire values intact and sends the selected value', async () => {
    const first = JSON.stringify(['provider-official', 'model-flash'])
    const second = JSON.stringify(['custom', 'model-pro'])
    const options = [
      {
        id: 'model',
        category: 'model',
        type: 'select',
        currentValue: first,
        options: [
          {
            group: 'provider-official',
            name: 'Official',
            options: [{ value: first, name: 'Flash' }],
          },
          { group: 'custom', name: 'Custom', options: [{ value: second, name: 'Pro' }] },
        ],
      },
    ]
    expect(modelsFromConfigOptions(options).map((model) => model.id)).toEqual([first, second])
    expect(modelsFromConfigOptions(options).map((model) => model.label)).toEqual([
      'Official / Flash',
      'Custom / Pro',
    ])
    const child = fakeChild()
    script(child, (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new') return { sessionId: 'grouped1', configOptions: options }
      if (method === 'session/set_config_option') return { configOptions: options }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const adapter = await createAcpAdapter(LAUNCH, { ...SESSION, modelId: second }, () => child)
    for await (const _event of adapter.start()) {
      /* drain */
    }
    expect(child.sent).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: { sessionId: 'grouped1', configId: 'model', value: second },
      }),
    )
    await adapter.dispose()
  })

  it('uses Muse permission labels while preserving opaque option ids', async () => {
    const child = fakeChild()
    script(child, (method) => {
      if (method === 'initialize') return { protocolVersion: 1 }
      if (method === 'session/new')
        return {
          sessionId: 'muse1',
          configOptions: [
            {
              id: 'approval',
              category: 'mode',
              type: 'select',
              currentValue: 'c',
              options: [
                { value: 'a', name: 'Deny unmatched actions' },
                { value: 'b', name: 'Allow all' },
                { value: 'c', name: 'Ask before unmatched actions' },
              ],
            },
          ],
        }
      if (method === 'session/prompt') return { stopReason: 'end_turn' }
      return {}
    })
    const adapter = await createAcpAdapter(
      LAUNCH,
      { ...SESSION, permissionMode: 'full' },
      () => child,
    )
    for await (const _event of adapter.start()) {
      /* drain */
    }
    expect(child.sent).toContainEqual(
      expect.objectContaining({
        method: 'session/set_config_option',
        params: { sessionId: 'muse1', configId: 'approval', value: 'b' },
      }),
    )
    await adapter.dispose()
  })

  it.each([
    ['ask', 'default'],
    ['allow-edits', 'accept-edits'],
    ['full', 'auto'],
  ] as const)(
    'applies AGY model, effort, and %s permissions using its real selectors',
    async (permissionMode, mode) => {
      const child = fakeChild()
      const options = [
        {
          id: 'model',
          category: 'model',
          type: 'select',
          currentValue: 'claude-sonnet-4-6',
          options: [
            { value: 'claude-sonnet-4-6', name: 'Claude Sonnet' },
            { value: 'gemini-3.8-flash', name: 'Gemini Flash' },
          ],
        },
        {
          id: 'thought_level',
          category: 'thought_level',
          type: 'select',
          currentValue: 'high',
          options: [
            { value: 'low', name: 'Low' },
            { value: 'medium', name: 'Medium' },
            { value: 'high', name: 'High' },
          ],
        },
        {
          id: 'mode',
          category: 'mode',
          type: 'select',
          currentValue: 'default',
          options: [
            { value: 'default', name: 'Default' },
            { value: 'accept-edits', name: 'Accept edits' },
            { value: 'auto', name: 'Auto' },
            { value: 'plan', name: 'Plan' },
          ],
        },
      ]
      let promptId: number | undefined
      script(child, (method, params, id) => {
        if (method === 'session/new') return { sessionId: 'agy1', configOptions: options }
        if (method === 'session/set_config_option') {
          const pick = params as { configId: string; value: string }
          if (pick.configId === 'model')
            child.stdout.write(
              `${JSON.stringify({
                jsonrpc: '2.0',
                method: 'session/update',
                params: {
                  sessionId: 'agy1',
                  update: { sessionUpdate: 'config_option_update', configOptions: options },
                },
              })}\n`,
            )
          const option = options.find((option) => option.id === pick.configId)
          if (option) option.currentValue = pick.value
          return { configOptions: options }
        }
        if (method === 'session/prompt') {
          promptId = id
          child.stdout.write(
            `${JSON.stringify({
              jsonrpc: '2.0',
              id: 9001,
              method: 'session/request_permission',
              params: {
                sessionId: 'agy1',
                toolCall: { toolCallId: 'edit1', title: 'Write marker.txt', kind: 'edit' },
                options: [
                  { optionId: 'allow', name: 'Allow', kind: 'allow_once' },
                  { optionId: 'deny', name: 'Deny', kind: 'reject_once' },
                ],
              },
            })}\n`,
          )
          return undefined
        }
        return standardAgent()(method, params, id)
      })
      child.stdin.on('data', (chunk: string) => {
        for (const line of chunk.toString().trim().split('\n')) {
          const message = JSON.parse(line) as { id?: number; method?: string }
          if (message.id === 9001 && !message.method)
            child.stdout.write(
              `${JSON.stringify({ jsonrpc: '2.0', id: promptId, result: { stopReason: 'end_turn' } })}\n`,
            )
        }
      })
      const launch = { label: 'antigravity (native ACP)', command: 'agy', args: ['acp'] }
      const adapter = await createAcpAdapter(
        launch,
        { ...SESSION, permissionMode, effort: 'low' },
        () => child,
        undefined,
        [],
        systemInstructionsMeta('antigravity', 'Marker.'),
      )
      const events: AgentEvent[] = []
      for await (const event of adapter.start()) {
        events.push(event)
        if (event.type === 'approval-requested') adapter.respondApproval(event.approvalId, 'allow')
      }
      expect(events.filter((event) => event.type === 'error')).toEqual([])
      expect(events.some((event) => event.type === 'approval-requested')).toBe(
        permissionMode === 'ask',
      )
      expect(child.sent).toContainEqual(
        expect.objectContaining({
          id: 9001,
          result: { outcome: { outcome: 'selected', optionId: 'allow' } },
        }),
      )
      for (const [configId, value] of [
        ['model', 'gemini-3.8-flash'],
        ['thought_level', 'low'],
        ['mode', mode],
      ])
        expect(child.sent).toContainEqual(
          expect.objectContaining({
            method: 'session/set_config_option',
            params: { sessionId: 'agy1', configId, value },
          }),
        )
      expect(adapter.advertisedModels.map((model) => model.id)).toEqual(['gemini-3.8-flash'])
      await adapter.dispose()
    },
  )

  it('keeps Antigravity permission bypass out of limited sessions and background probes', () => {
    const launch: AcpLaunch = {
      label: 'antigravity (native ACP)',
      command: 'agy',
      args: ['acp'],
      permissionModeArgs: { full: ['--dangerously-skip-permissions'] },
    }
    expect(launchForSession(launch, { ...SESSION, permissionMode: 'full' }).args).toEqual([
      'acp',
      '--dangerously-skip-permissions',
    ])
    expect(launchForSession(launch, SESSION).args).toEqual(['acp'])
    expect(launchForSession(launch, { ...SESSION, permissionMode: 'allow-edits' }).args).toEqual([
      'acp',
    ])
    expect(launch.args).toEqual(['acp'])
  })

  it('applies a runtime sandbox boundary without carrying Full into a limited turn', () => {
    const sandboxed: AcpLaunch = {
      label: 'sandboxed (native ACP)',
      command: 'agent',
      args: ['--acp'],
      permissionModeEnv: {
        ask: { AGENT_PERMISSION_MODE: 'workspace-write' },
        full: { AGENT_PERMISSION_MODE: 'danger-full-access' },
      },
    }
    expect(launchForSession(sandboxed, { ...SESSION, permissionMode: 'full' }).env).toEqual({
      AGENT_PERMISSION_MODE: 'danger-full-access',
    })
    expect(launchForSession(sandboxed, SESSION).env).toEqual({
      AGENT_PERMISSION_MODE: 'workspace-write',
    })
    const muse: AcpLaunch = {
      label: 'muse (native ACP)',
      command: 'muse',
      args: ['acp'],
      permissionModeArgs: { full: ['--disable-sandbox'] },
    }
    expect(launchForSession(muse, { ...SESSION, permissionMode: 'full' }).args).toEqual([
      'acp',
      '--disable-sandbox',
    ])
    expect(launchForSession(muse, SESSION).args).toEqual(['acp'])
    expect(muse.args).toEqual(['acp'])
  })
})

describe('shouldFallBack', () => {
  it('retries ordinary transport failures on the legacy CLI', () => {
    expect(shouldFallBack(new AcpConnectionError('broken exited mid-request'))).toBe(true)
    expect(shouldFallBack(new Error('ENOENT'))).toBe(true)
  })

  it('refuses to retry an auth wall — both transports share one credential store', () => {
    expect(shouldFallBack(new AcpAuthRequiredError('sign in again', []))).toBe(false)
  })
})

async function* emptyIterator(): AsyncGenerator<never, void, undefined> {}
