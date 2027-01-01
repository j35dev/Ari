import { sessionSummarySchema } from './session'
import { expect, it } from 'vitest'
import type { ChildTask } from './agent-control'
import {
  chiefBoard,
  chiefCounts,
  chiefCreateSchema,
  chiefLookSchema,
  chiefPatchSchema,
  chiefSchema,
  withChiefAgent,
} from './chiefs'
import type { OrchestrationTask } from './orchestration'

const chief = chiefSchema.parse({
  id: 'chief_abc123',
  projectId: 'p1',
  name: 'Morgan',
  look: { shape: 'gem', colour: 0 },
  driverKind: 'claude',
  modelId: 'opus',
  effort: 'high',
  permissionMode: 'full',
  instructions: '',
  maxAgents: 3,
  sessionId: null,
  createdAt: 1,
  updatedAt: 1,
})

it('takes only a bot’s shape and colour as a look', () => {
  const look = { shape: 'gem', colour: 7 }
  expect(chiefLookSchema.parse(look)).toEqual(look)
  for (const bad of [
    { ...look, shape: 'star' },
    { ...look, colour: 8 },
    { shape: 'gem' },
    // Every Chief wears the one Chief style, so a record never names a style.
    { ...look, style: 'flat' },
  ])
    expect(chiefLookSchema.safeParse(bad).success).toBe(false)
})

it('refuses to move a Chief to another project or chat through an edit', () => {
  expect(chiefPatchSchema.safeParse({ name: 'Robin', maxAgents: 1 }).success).toBe(true)
  for (const bad of [{ projectId: 'p2' }, { sessionId: 's' }, { maxAgents: 0 }, { name: '  ' }])
    expect(chiefPatchSchema.safeParse(bad).success).toBe(false)
  // The model is the user's choice, so leaving it out is an error rather than a default.
  expect(
    chiefCreateSchema.safeParse({ projectId: 'p1', name: 'Morgan', driverKind: 'claude' }).success,
  ).toBe(false)
})

it('takes what a window made for Ari 0.6.0 still sends, and refuses any other field', () => {
  const made = { projectId: 'p1', name: 'Morgan', driverKind: 'claude', modelId: 'opus' }
  for (const agents of [null, { driverKind: 'codex', modelId: null, effort: 'low' }]) {
    expect(chiefCreateSchema.safeParse({ ...made, agents }).success).toBe(true)
    expect(chiefPatchSchema.safeParse({ agents }).success).toBe(true)
  }
  expect(chiefCreateSchema.safeParse({ ...made, helpers: null }).success).toBe(false)
  expect(chiefPatchSchema.safeParse({ helpers: null }).success).toBe(false)
})

it("fills in what a launch leaves out from the Chief's own provider and model", () => {
  const own = { driverKind: 'claude', modelId: 'opus', effort: 'high' }
  expect(withChiefAgent({}, chief)).toEqual(own)
  expect(withChiefAgent({ effort: 'medium' }, chief)).toEqual({ ...own, effort: 'medium' })
  // Another model has its own efforts, and another provider its own models.
  expect(withChiefAgent({ modelId: 'other' }, chief)).toEqual({
    driverKind: 'claude',
    modelId: 'other',
    effort: null,
  })
  expect(withChiefAgent({ driverKind: 'pi' as const }, chief)).toEqual({ driverKind: 'pi' })
  expect(withChiefAgent({ modelId: 'x' }, null)).toEqual({ modelId: 'x' })
})

function delegated(
  id: string,
  workState: ChildTask['workState'],
  stop?: 'error' | 'interrupted',
): ChildTask {
  return {
    sessionId: id,
    title: `Work ${id}`,
    driverKind: 'claude',
    modelId: 'opus',
    workState,
    latestTurn: stop ? { turnId: 't', stopReason: stop, settledAt: 1 } : null,
  } as ChildTask
}

function task(
  id: string,
  activity: Partial<OrchestrationTask['currentActivity']>,
  extra: Partial<OrchestrationTask> = {},
): OrchestrationTask {
  return {
    taskId: id,
    title: `Task ${id}`,
    driverKind: 'codex',
    modelId: 'gpt',
    effort: 'low',
    native: false,
    attempts: [],
    currentAttemptId: null,
    results: [],
    currentResultId: null,
    stopRequestedAt: null,
    child: null,
    currentActivity: { decisionOwner: null, waitReason: null, freshness: 'live', ...activity },
    ...extra,
  } as unknown as OrchestrationTask
}

const ids = (board: ReturnType<typeof chiefBoard>) =>
  Object.fromEntries(Object.entries(board).map(([key, cards]) => [key, cards.map((c) => c.id)]))

it('sorts delegated sessions into the four columns', () => {
  const board = chiefBoard([
    delegated('new', 'not_started'),
    delegated('queued', 'queued'),
    delegated('busy', 'working'),
    delegated('asks-chief', 'blocked_on_parent'),
    delegated('asks-user', 'blocked_on_user'),
    delegated('finished', 'result_available'),
    delegated('broke', 'result_available', 'error'),
    delegated('cut-off', 'result_available', 'interrupted'),
  ])
  expect(ids(board)).toEqual({
    planned: ['new', 'queued'],
    working: ['busy', 'asks-chief'],
    'needs-you': ['asks-user', 'broke', 'cut-off'],
    done: ['finished'],
  })
  expect(chiefCounts(board)).toEqual({ planned: 2, working: 2, 'needs-you': 3, done: 1 })
  expect(board.planned[1]).toEqual({
    id: 'queued',
    column: 'planned',
    title: 'Work queued',
    agent: { driverKind: 'claude', modelId: 'opus', effort: null },
    sessionId: 'queued',
    state: 'queued',
    status: 'Queued',
  })
})

it('sorts tasks by what holds them up, and leaves out an agent’s own helpers', () => {
  const board = chiefBoard([
    task('after-another', { phase: 'waiting', waitReason: 'dependencies' }),
    task('no-room', { phase: 'waiting', waitReason: 'capacity' }),
    task('running', { phase: 'working' }, {
      currentAttemptId: 'a2',
      attempts: [
        { attemptId: 'a1', sessionId: 'old' },
        { attemptId: 'a2', sessionId: 'now' },
      ],
    } as unknown as Partial<OrchestrationTask>),
    task('approval', { phase: 'waiting', decisionOwner: 'human' }),
    task('merged', { phase: 'ended', terminalStatus: 'completed' }, {
      currentResultId: 'r',
      results: [{ resultId: 'r', reviewState: 'integrated' }],
    } as unknown as Partial<OrchestrationTask>),
    task('helper', { phase: 'working' }, {
      native: { kind: 'subagent' },
    } as unknown as Partial<OrchestrationTask>),
  ])
  expect(ids(board)).toEqual({
    planned: ['after-another', 'no-room'],
    working: ['running'],
    'needs-you': ['approval'],
    done: ['merged'],
  })
  expect(board.planned[0]).toMatchObject({ sessionId: null, status: 'Waiting for prerequisites' })
  expect(board.working[0]).toMatchObject({
    sessionId: 'now',
    agent: { driverKind: 'codex', modelId: 'gpt', effort: 'low' },
  })
  expect(board.done[0]?.status).toBe('Integrated')
})

it('never calls work done that a restart cut off, unless somebody stopped or accepted it', () => {
  const cut = { phase: 'ended', terminalStatus: 'interrupted' } as const
  const board = chiefBoard([
    task('cut-off', cut),
    task('stopped', cut, { stopRequestedAt: 1 }),
    task('accepted', cut, {
      currentResultId: 'r',
      results: [{ resultId: 'r', reviewState: 'accepted' }],
    } as unknown as Partial<OrchestrationTask>),
  ])
  expect(board['needs-you'].map((card) => [card.id, card.status])).toEqual([
    ['cut-off', 'Interrupted'],
  ])
  expect(board.done.map((card) => [card.id, card.status])).toEqual([
    ['stopped', 'Stopped'],
    ['accepted', 'Accepted'],
  ])
})

it('reads a session list whose Chief mark is from a newer Ari, without the mark', () => {
  const row = { id: 's', projectId: 'p', title: 't', updatedAt: 1, messageCount: 0 }
  const chief = {
    id: 'chief_abc123',
    name: 'Rhea',
    look: { shape: 'gem', colour: 1 },
    createdAt: 1,
  }
  expect(sessionSummarySchema.parse({ ...row, chief })).toEqual({ ...row, chief })
  const newer = { ...chief, look: { shape: 'not-drawn-yet', colour: 1 } }
  expect(sessionSummarySchema.parse({ ...row, chief: newer }).chief).toBeUndefined()
})
