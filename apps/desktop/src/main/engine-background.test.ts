// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { SessionStore } from '@ari/engine/session-store'
import { DriverRegistry } from '@ari/providers/registry'
import type { Driver, ProviderAdapter } from '@ari/providers/driver'
import { Engine } from './engine'

let root: string
let store: SessionStore

// Journal I/O can be slow on a loaded Windows runner; assertions stay bounded.
const waitForJournal = (assertion: () => unknown | Promise<unknown>) =>
  vi.waitFor(assertion, { timeout: 10_000 })

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-background-'))
  store = new SessionStore({ storage: 'jsonl', rootDir: root })
  await store.append('sess_1', {
    type: 'session.created',
    session: {
      id: 'sess_1',
      projectId: root,
      title: 'Background',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
  })
})

afterEach(async () => {
  await store.closeJournal('sess_1')
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const shell: AgentEvent = {
  type: 'background-task',
  id: 'call_bg',
  kind: 'shell',
  label: 'Run the test suite',
  status: 'running',
  detail: null,
}

/** One turn per adapter: emits `events`, then reports whether it was parked. */
function driverOf(turns: { events: AgentEvent[]; keeps: boolean; continues?: boolean }[]): Driver {
  return {
    kind: 'claude',
    create: () => {
      const turn = turns.shift() ?? { events: [], keeps: false }
      const adapter: ProviderAdapter = {
        start: () => ({
          async *[Symbol.asyncIterator]() {
            for (const event of turn.events) yield event
            yield { type: 'done' } as AgentEvent
          },
        }),
        interrupt: () => undefined,
        dispose: () => Promise.resolve(),
        keepsBackgroundWork: () => turn.keeps,
        continuesBackgroundWork: () => turn.continues === true,
      }
      return Promise.resolve(adapter)
    },
  }
}

function engineWith(
  driver?: Driver,
  publishBetweenTurns?: (sessionId: string, working: boolean) => void,
): Engine {
  const registry = new DriverRegistry()
  if (driver) registry.register(driver)
  return new Engine({
    store,
    registry,
    publish: () => undefined,
    ...(publishBetweenTurns ? { publishBetweenTurns } : {}),
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
  })
}

async function runTurn(engine: Engine, text: string): Promise<void> {
  await engine.dispatch({ type: 'turn.start', sessionId: 'sess_1', text, attachments: [] })
  await vi.waitFor(async () => expect((await store.load('sess_1')).activeTurnId).toBeNull(), {
    timeout: 10_000,
  })
  await engine.quiesce('sess_1')
}

describe('background output', () => {
  it('closes stale native activity if the next adapter cannot be created', async () => {
    const scripted = driverOf([{ events: [{ ...shell, kind: 'subagent' }], keeps: true }])
    let created = false
    const engine = engineWith({
      kind: 'claude',
      create: async (session) => {
        if (created) throw new Error('process ended while resuming')
        created = true
        return scripted.create(session)
      },
    })
    await runTurn(engine, 'start research')
    await runTurn(engine, 'let me know when it is done')
    expect((await store.load('sess_1')).backgroundTasks?.[0]).toMatchObject({
      status: 'stopped',
      detail: 'The agent could not continue',
    })
  })
  it('keeps native agents running across a turn that reuses their process', async () => {
    const native: AgentEvent = { ...shell, kind: 'subagent', label: 'Read orchestration' }
    const engine = engineWith(
      driverOf([
        { events: [native], keeps: true },
        { events: [], keeps: true, continues: true },
      ]),
    )
    await runTurn(engine, 'start the research')
    const startedAt = (await store.load('sess_1')).backgroundTasks?.[0]?.startedAt
    await runTurn(engine, 'let me know when it is done')
    expect((await store.load('sess_1')).backgroundTasks?.[0]).toMatchObject({
      status: 'running',
      startedAt,
      endedAt: null,
    })
    engine.recordBackground('sess_1', [
      { ...native, status: 'completed', detail: 'Research finished' },
    ])
    await waitForJournal(async () =>
      expect((await store.load('sess_1')).backgroundTasks?.[0]?.status).toBe('completed'),
    )
  })

  it('records a native completion report while disposal still fences the previous turn', async () => {
    const engine: Engine = engineWith({
      kind: 'claude',
      create: async () => ({
        start: async function* () {
          yield shell
          yield { type: 'done' } as AgentEvent
        },
        interrupt: () => undefined,
        keepsBackgroundWork: () => true,
        dispose: async () => {
          engine.recordBackground('sess_1', [
            { ...shell, status: 'completed', detail: 'Finished during disposal' },
            { type: 'text-delta', text: 'The research finished.' },
          ])
        },
      }),
    })
    await runTurn(engine, 'research')
    await waitForJournal(async () => {
      const model = await store.load('sess_1')
      expect(model.backgroundTasks?.[0]).toMatchObject({
        status: 'completed',
        detail: 'Finished during disposal',
      })
      expect(
        model.messages.some(
          (message) =>
            message.turnId === null &&
            message.parts.some(
              (part) => part.type === 'text' && part.text === 'The research finished.',
            ),
        ),
      ).toBe(true)
    })
  })
  it('journals what an agent reports between turns as one agent message', async () => {
    const engine = engineWith()
    engine.recordBackground('sess_1', [
      { type: 'tool-started', callId: 'c1', name: 'Bash', argsJson: '{"command":"npm test"}' },
    ])
    engine.recordBackground('sess_1', [
      { type: 'tool-completed', callId: 'c1', resultJson: '"ok"', isError: false },
      { type: 'text-delta', text: 'Tests ' },
      { type: 'text-delta', text: 'passed.' },
    ])
    await waitForJournal(async () => {
      const model = await store.load('sess_1')
      expect(model.messages).toHaveLength(1)
      expect(model.messages[0]).toMatchObject({
        role: 'assistant',
        turnId: null,
        parts: [
          { type: 'tool-call', callId: 'c1', name: 'Bash' },
          { type: 'tool-result', callId: 'c1', isError: false },
          { type: 'text', text: 'Tests passed.' },
        ],
      })
    })
  })

  it('says when an agent works on its own, and stops saying so once its process is gone', async () => {
    const told = vi.fn()
    const engine = engineWith(undefined, told)
    engine.recordBackground('sess_1', [{ type: 'between-turns', working: true }])
    engine.recordBackground('sess_1', [{ type: 'between-turns', working: true }])
    expect(engine.worksBetweenTurns('sess_1')).toBe(true)
    await engine.releaseBackgroundTasks('sess_1', 'The agent process ended')
    expect(engine.worksBetweenTurns('sess_1')).toBe(false)
    expect(told.mock.calls).toEqual([
      ['sess_1', true],
      ['sess_1', false],
    ])
    expect((await store.load('sess_1')).messages).toHaveLength(0)
  })

  it('keeps a turn’s shell running while its process is parked, until the next turn', async () => {
    const engine = engineWith(
      driverOf([
        { events: [shell], keeps: true },
        { events: [], keeps: true },
      ]),
    )
    await runTurn(engine, 'start the tests in the background')
    let model = await store.load('sess_1')
    expect(model.backgroundTasks).toEqual([
      expect.objectContaining({ id: 'call_bg', status: 'running', endedAt: null }),
    ])

    await runTurn(engine, 'anything else?')
    model = await store.load('sess_1')
    expect(model.backgroundTasks).toEqual([
      expect.objectContaining({ id: 'call_bg', status: 'completed' }),
    ])
  }, 20_000)

  it('ends background work with a turn whose process was not kept', async () => {
    const engine = engineWith(driverOf([{ events: [shell], keeps: false }]))
    await runTurn(engine, 'start the tests')
    const model = await store.load('sess_1')
    expect(model.backgroundTasks).toEqual([
      expect.objectContaining({ id: 'call_bg', status: 'stopped', detail: 'Ended with the turn' }),
    ])
  }, 20_000)

  it('releases what the journal shows running once the process is gone', async () => {
    const engine = engineWith()
    engine.recordBackground('sess_1', [shell])
    await waitForJournal(async () =>
      expect((await store.load('sess_1')).backgroundTasks?.[0]?.status).toBe('running'),
    )
    await engine.releaseBackgroundTasks('sess_1', 'The agent process ended')
    const model = await store.load('sess_1')
    expect(model.backgroundTasks?.[0]).toMatchObject({
      status: 'stopped',
      detail: 'The agent process ended',
    })
  })
})
