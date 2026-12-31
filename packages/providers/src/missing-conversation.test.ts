import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { AcpDriver, isMissingSession } from './acp/acp-driver'
import { AcpAuthRequiredError, AcpConnectionError } from './acp/connection'
import { AsyncQueue } from './claude/async-queue'
import { ClaudeDriver, type ClaudeQuery } from './claude/claude-driver'
import { mapClaudeLine } from './claude/mapper'
import { CodexDriver } from './codex/codex-driver'
import type { AdapterSession, Driver, ProviderAdapter } from './driver'
import { ConversationMissingError, saysConversationMissing } from './missing-conversation'
import { streamProcessEvents } from './process-stream'
import { PiDriver } from './pi/pi-driver'
import type { PiSpawn } from './pi/rpc-connection'
import { QoderDriver, type QoderQuery } from './qoder/qoder-driver'

const ID = '11111111-2222-4333-8444-555555555555'
const SESSION: AdapterSession = {
  sessionId: 'ari',
  workspacePath: process.cwd(),
  prompt: 'Hello',
  modelId: null,
  permissionMode: 'ask',
  resumeOf: ID,
}

/** What Claude Code 2 prints for a resume id it has no transcript of, trimmed. */
const CLAUDE_RESULT = {
  type: 'result',
  subtype: 'error_during_execution',
  is_error: true,
  num_turns: 0,
  session_id: ID,
  total_cost_usd: 0,
  usage: { input_tokens: 0, output_tokens: 0 },
  modelUsage: {},
  errors: [`No conversation found with session ID: ${ID}`],
  startup_failure_reason: 'resume_target_not_found',
}

async function collect(stream: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const events: AgentEvent[] = []
  for await (const event of stream) events.push(event)
  return events
}

function neverUsed(): Driver & { create: ReturnType<typeof vi.fn> } {
  return { kind: 'claude', create: vi.fn(() => Promise.reject(new Error('fallback was used'))) }
}

function child() {
  return Object.assign(new EventEmitter(), {
    pid: undefined,
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    stderr: new PassThrough(),
    exitCode: null as number | null,
    killed: false,
    kill: () => true,
  })
}

describe('recognising a conversation that no longer exists', () => {
  it.each([
    `No conversation found with session ID: ${ID}`,
    `No session found matching '${ID}'`,
    `no rollout found for thread id ${ID}`,
    `Session not found: ${ID}`,
    `thread ${ID} not found`,
    'Invalid session identifier "old".',
    `Session "${ID}" has no resumable content.`,
  ])('reads %s', (text) => {
    expect(saysConversationMissing(text)).toBe(true)
  })

  it.each([
    'Not logged in · Please run /login',
    'Session not found. Please sign in again.',
    'Authentication session not found',
    'OAuth token has expired',
    'fetch failed: ENOTFOUND api.anthropic.com',
    'getaddrinfo: host not found',
    'You have hit your session limit · resets 5pm',
    '429 rate limit exceeded for this conversation',
    'Model not found: gpt-9',
    'File not found: session.ts',
    'The conversation is longer than this model’s context window',
    'Session expired',
  ])('leaves %s alone', (text) => {
    expect(saysConversationMissing(text)).toBe(false)
  })
})

describe('Claude', () => {
  function query(run: (stream: AsyncQueue<unknown>) => void, ready?: () => Promise<never>) {
    const stream = new AsyncQueue<unknown>()
    run(stream)
    return Object.assign(stream, {
      interrupt: async () => undefined,
      close: () => stream.end(),
      ...(ready ? { initializationResult: ready } : {}),
    }) as unknown as ClaudeQuery
  }

  it('marks the result, by its reason or by the words of an older CLI', () => {
    const { startup_failure_reason: _reason, ...older } = CLAUDE_RESULT
    for (const line of [CLAUDE_RESULT, older])
      expect(mapClaudeLine(JSON.stringify(line))).toContainEqual(
        expect.objectContaining({ type: 'error', reason: 'conversation-missing' }),
      )
    const other = { ...older, errors: ['Not logged in'] }
    expect(mapClaudeLine(JSON.stringify(other)).find((event) => event.type === 'error')).toEqual({
      type: 'error',
      message: 'Not logged in',
      rawJson: null,
    })
  })

  it('refuses the launch instead of trying its other transport', async () => {
    const fallback = neverUsed()
    const driver = new ClaudeDriver('claude', {
      pool: null,
      fallback,
      query: () =>
        query(
          (stream) =>
            setTimeout(() => {
              stream.push(CLAUDE_RESULT)
              stream.end()
            }, 20),
          () => Promise.reject(new Error('Claude Code process exited with code 1')),
        ),
    })
    await expect(driver.create(SESSION)).rejects.toBeInstanceOf(ConversationMissingError)
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Inspect a mock; the provider method is not invoked here.
    expect(fallback.create).not.toHaveBeenCalled()
  })

  it('still uses its other transport for any other failed start', async () => {
    const adapter = {} as ProviderAdapter
    const fallback: Driver = { kind: 'claude', create: vi.fn(async () => adapter) }
    const driver = new ClaudeDriver('claude', {
      pool: null,
      fallback,
      query: () =>
        query(
          (stream) => stream.end(),
          () => Promise.reject(new Error('spawn EPERM')),
        ),
    })
    expect(await driver.create(SESSION)).toBe(adapter)
  })
})

describe('ACP agents', () => {
  const refused = (message: string, code: number, data?: unknown) =>
    new AcpConnectionError(message, code, 'refused', data)

  it.each([
    ['Antigravity', refused(`Session not found: ${ID}`, -32002)],
    ['Grok', refused('Path not found.', -32603, { code: 'FS_NOT_FOUND' })],
    [
      'Qoder',
      refused('Invalid session identifier.', -32602, { code: 'INVALID_SESSION_IDENTIFIER' }),
    ],
    ['Codex', refused('Internal error', -32603, `no rollout found for thread id ${ID}`)],
  ])('knows a missing session from %s', (_name, error) => {
    expect(isMissingSession(error)).toBe(true)
  })

  it.each([
    ['a sign-in wall', new AcpAuthRequiredError('Authentication required', [])],
    ['an internal error', refused('Internal error: service failure', -32603, { service: 'x' })],
    ['a lost connection', new AcpConnectionError('Session not found', null, 'uncertain')],
    ['a crash', new Error('Session not found')],
  ])('does not take %s for one', (_name, error) => {
    expect(isMissingSession(error)).toBe(false)
  })

  it('passes it on without opening an empty session or using the fallback', async () => {
    const fallback = neverUsed()
    // A real process, since the driver starts its own: a tiny agent that has lost the session.
    const agent = `require('readline').createInterface({input:process.stdin}).on('line',(l)=>{const m=JSON.parse(l);const r=m.method==='initialize'?{result:{protocolVersion:1,agentCapabilities:{loadSession:true}}}:m.method==='session/load'?{error:{code:-32002,message:'Session not found'}}:{error:{code:-32603,message:'unexpected '+m.method}};if(m.id!==undefined)console.log(JSON.stringify({jsonrpc:'2.0',id:m.id,...r}))})`
    const driver = new AcpDriver(
      'antigravity',
      { label: 'fake', command: process.execPath, args: ['-e', agent] },
      fallback,
    )
    await expect(driver.create(SESSION)).rejects.toBeInstanceOf(ConversationMissingError)
    // eslint-disable-next-line @typescript-eslint/unbound-method -- Inspect a mock; the provider method is not invoked here.
    expect(fallback.create).not.toHaveBeenCalled()
  })
})

describe('Codex', () => {
  function driver(message: string) {
    const legacy = vi.fn(() => {
      const process = child()
      queueMicrotask(() => {
        process.stdout.end()
        process.stderr.end()
        process.emit('close', 0)
      })
      return process as never
    })
    const codex = new CodexDriver('codex', {
      probe: { supportsAppServer: async () => true },
      spawnLegacy: legacy,
      spawnAppServer: () => {
        const server = child()
        server.stdin.on('data', (chunk: Buffer) => {
          for (const line of chunk.toString('utf8').split('\n').filter(Boolean)) {
            const { id, method } = JSON.parse(line) as { id?: number; method: string }
            if (id === undefined) continue
            const answer =
              method === 'thread/resume' ? { error: { code: -32600, message } } : { result: {} }
            server.stdout.write(`${JSON.stringify({ id, ...answer })}\n`)
          }
        })
        return Object.assign(server, {
          kill: () => {
            server.stdout.end()
            server.emit('close', 0)
            server.emit('exit', 0)
            return true
          },
        }) as never
      },
    })
    return { codex, legacy }
  }

  it('refuses the launch instead of trying exec with the same id', async () => {
    const { codex, legacy } = driver(`no rollout found for thread id ${ID}`)
    await expect(codex.create(SESSION)).rejects.toBeInstanceOf(ConversationMissingError)
    expect(legacy).not.toHaveBeenCalled()
  })

  it('still falls back to exec for any other refusal', async () => {
    const { codex, legacy } = driver('unsupported parameter')
    await codex.create(SESSION)
    expect(legacy).toHaveBeenCalledOnce()
  })
})

it('marks it on the exit of a one-shot CLI, only when the turn resumed something', async () => {
  const run = (resuming: boolean) => {
    const process = child()
    const events = collect(streamProcessEvents(process, () => [], { label: 'hermes', resuming }))
    process.stderr.end(`Session not found: ${ID}\n`)
    process.stdout.end()
    setTimeout(() => process.emit('close', 1), 5)
    return events
  }
  expect((await run(true))[0]).toMatchObject({ type: 'error', reason: 'conversation-missing' })
  expect((await run(false))[0]).not.toHaveProperty('reason')
})

it('marks it when Pi exits without finding the session', async () => {
  const process = child()
  const spawn = vi.fn(() => process) as unknown as PiSpawn
  const adapter = await new PiDriver('pi', { spawn }).create(SESSION)
  const events = collect(adapter.start())
  process.stderr.end(`No session found matching '${ID}'\n`)
  process.stdout.end()
  setTimeout(() => {
    process.exitCode = 1
    process.emit('exit', 1, null)
    process.emit('close', 1, null)
  }, 5)
  expect(await events).toContainEqual(
    expect.objectContaining({ type: 'error', reason: 'conversation-missing' }),
  )
  await adapter.dispose()
})

it('refuses a Qoder launch instead of trying its other transport', async () => {
  const fallback = neverUsed()
  const stream = new AsyncQueue<unknown>()
  const driver = new QoderDriver('qodercli', {
    pool: null,
    fallback,
    query: () =>
      Object.assign(stream, {
        initializationResult: () => Promise.reject(new Error('Invalid session identifier "x".')),
        interrupt: async () => undefined,
        close: async () => stream.end(),
      }) as unknown as QoderQuery,
  })
  await expect(driver.create(SESSION)).rejects.toBeInstanceOf(ConversationMissingError)
  // eslint-disable-next-line @typescript-eslint/unbound-method -- Inspect a mock; the provider method is not invoked here.
  expect(fallback.create).not.toHaveBeenCalled()
})
