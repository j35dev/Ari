// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from '@ari/engine/session-store'
import { runningSessions } from './running-sessions'
import { useTempDirs } from './testing/temp-dirs'

const temporary = useTempDirs()
const nothingRuns = { liveTurnId: () => null, worksBetweenTurns: () => false }
let rootDir: string
let store: SessionStore

beforeEach(() => {
  rootDir = temporary('ari-running-sessions-')
  store = new SessionStore({ rootDir })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await store.close()
})

async function chat(id: string, more: Partial<Session> = {}): Promise<void> {
  await store.append(id, {
    type: 'session.created',
    session: {
      id,
      projectId: 'project',
      title: id,
      driverKind: 'codex',
      modelId: 'model',
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
      ...more,
    },
  })
}
const machine = { machine: { id: 'box', name: 'Sandbox' } }
const ask = (id: string) =>
  store.append(id, { type: 'input.requested', inputId: 'q', prompt: 'Which?', choicesJson: null })
const start = (id: string) =>
  store.append(id, { type: 'turn.started', turnId: `turn_${id}`, at: 50 })

it('tells after a restart what agents on other machines were doing, without opening a chat', async () => {
  await chat('waiting', machine)
  await start('waiting')
  await ask('waiting')
  await store.append('waiting', {
    type: 'approval.requested',
    approvalId: 'a',
    toolName: 'Bash',
    summaryJson: '{}',
    options: [],
  })
  await store.append('waiting', {
    type: 'message.enqueued',
    id: 'm',
    text: 'Next',
    attachments: [],
  })
  await chat('helpers', machine)
  for (const [taskId, kind, status] of [
    ['done', 'subagent', 'completed'],
    ['on', 'subagent', 'running'],
    ['server', 'shell', 'running'],
  ] as const)
    await store.append('helpers', {
      type: 'background.task.updated',
      taskId,
      kind,
      label: taskId,
      status,
      at: 60,
    })
  await chat('idle', machine)
  // The same left-overs of a chat on this PC belong to a turn that is gone.
  await chat('here')
  await start('here')
  await ask('here')
  await store.close()

  store = new SessionStore({ rootDir })
  const opened = vi.spyOn(SessionStore.prototype, 'load')
  const found = await runningSessions(store, nothingRuns)
  expect(found.sort((a, b) => a.sessionId.localeCompare(b.sessionId))).toEqual([
    {
      sessionId: 'helpers',
      lastSeq: 3,
      turn: null,
      approvals: [],
      inputs: [],
      queued: [],
      subagents: [{ taskId: 'on', startedAt: 60 }],
      betweenTurns: false,
    },
    {
      sessionId: 'waiting',
      lastSeq: 4,
      turn: { startedAt: 50 },
      approvals: ['a'],
      inputs: ['q'],
      queued: ['m'],
      subagents: [],
      betweenTurns: false,
    },
  ])
  expect(opened).not.toHaveBeenCalled()
})

it('tells a reloaded window which turns this process runs itself, and no others', async () => {
  for (const id of ['runs', 'between', 'left']) await chat(id)
  await start('runs')
  await start('left')
  const found = await runningSessions(store, {
    liveTurnId: (id) => (id === 'runs' ? 'turn_runs' : null),
    worksBetweenTurns: (id) => id === 'between',
  })
  expect(
    found.map(({ sessionId, turn, betweenTurns }) => ({ sessionId, turn, betweenTurns })),
  ).toEqual(
    expect.arrayContaining([
      { sessionId: 'runs', turn: { startedAt: 50 }, betweenTurns: false },
      { sessionId: 'between', turn: null, betweenTurns: true },
    ]),
  )
  expect(found).toHaveLength(2)
})
