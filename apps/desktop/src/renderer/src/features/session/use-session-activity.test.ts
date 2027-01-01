import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import type { RunningSession } from '@ari/contracts/rpc'
import { ACTIVE_SETTLE_LINGER_MS } from './session-activity'
import { useSessionActivity } from './use-session-activity'

const rpcMocks = vi.hoisted(() => ({
  subscribe: vi.fn(),
  invoke: vi.fn(),
}))

vi.mock('../../lib/rpc', () => ({ rpc: rpcMocks }))

const subscribeMock = rpcMocks.subscribe as unknown as Mock<
  (name: string, params: Record<string, unknown>, onEvent: (payload: unknown) => void) => () => void
>

type ActivityApi = ReturnType<typeof useSessionActivity>

function renderActivity(visible: readonly string[] = []): {
  api: () => ActivityApi
  fire: (payload: unknown) => void
  rerender: (visible: readonly string[]) => void
} {
  let onEvent: ((payload: unknown) => void) | undefined
  subscribeMock.mockImplementation((_name, _params, handler) => {
    onEvent = handler
    return () => undefined
  })
  const { result, rerender } = renderHook(
    ({ visible }: { visible: readonly string[] }) => useSessionActivity(visible),
    { initialProps: { visible } },
  )
  return {
    api: () => result.current,
    fire: (payload) => {
      act(() => {
        onEvent?.(payload)
      })
    },
    rerender: (next) => {
      rerender({ visible: next })
    },
  }
}

beforeEach(() => {
  rpcMocks.invoke.mockReset().mockResolvedValue([])
})
afterEach(() => {
  vi.useRealTimers()
})

describe('useSessionActivity', () => {
  it('keeps a live count of approvals and questions, including simultaneous requests', () => {
    const { api, fire } = renderActivity()
    fire({ sessionId: 's1', event: { type: 'approval.requested', approvalId: 'a' } })
    fire({ sessionId: 's1', event: { type: 'input.requested', inputId: 'q' } })
    expect(api().attentionCountOf('s1')).toBe(2)
    fire({ sessionId: 's1', event: { type: 'approval.responded', approvalId: 'a' } })
    expect(api().attentionCountOf('s1')).toBe(1)
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed' } })
    expect(api().attentionCountOf('s1')).toBe(0)
  })

  it('keeps a session working while its native agents run on after the reply, then marks their finish', () => {
    vi.useFakeTimers()
    const { api, fire } = renderActivity(['s1'])
    const native = (taskId: string, status: string, at: number) =>
      fire({
        sessionId: 's1',
        event: {
          type: 'background.task.updated',
          kind: 'subagent',
          taskId,
          status,
          at,
        },
      })
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 10 } })
    native('a', 'running', 11)
    native('b', 'running', 12)
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 11 })
    act(() => vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS * 2))
    native('a', 'completed', 21)
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 12 })
    native('b', 'completed', 22)
    expect(api().activityOf('s1')).toEqual({ phase: 'done', startedAt: null, settledAt: 22 })
    act(() => vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS))
    expect(api().activityOf('s1')).toBeUndefined()
  })

  it('reads as working while the agent itself works between turns, through an approval', () => {
    const { api, fire } = renderActivity()
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })
    fire({ sessionId: 's1', betweenTurns: true })
    expect(api().activityOf('s1')?.phase).toBe('working')
    fire({ sessionId: 's1', event: { type: 'approval.requested', approvalId: 'a' } })
    expect(api().activityOf('s1')?.phase).toBe('paused')
    fire({ sessionId: 's1', event: { type: 'approval.responded', approvalId: 'a' } })
    expect(api().activityOf('s1')?.phase).toBe('working')
    fire({ sessionId: 's1', betweenTurns: false })
    expect(api().activityOf('s1')?.phase).toBe('done')
  })

  it('does not read a shell left running as work', () => {
    const { api, fire } = renderActivity()
    const event = { type: 'background.task.updated', kind: 'shell', taskId: 'dev' }
    fire({ sessionId: 's1', event: { ...event, status: 'running' } })
    expect(api().activityOf('s1')).toBeUndefined()
  })

  it('keeps approvals visible and does not settle a live main turn when an agent finishes', () => {
    const { api, fire } = renderActivity()
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 10 } })
    fire({
      sessionId: 's1',
      event: {
        type: 'background.task.updated',
        kind: 'subagent',
        taskId: 'a',
        status: 'running',
        at: 11,
      },
    })
    fire({ sessionId: 's1', event: { type: 'approval.requested' } })
    expect(api().activityOf('s1')?.phase).toBe('paused')
    fire({
      sessionId: 's1',
      event: {
        type: 'background.task.updated',
        kind: 'subagent',
        taskId: 'a',
        status: 'completed',
        at: 12,
      },
    })
    expect(api().activityOf('s1')?.phase).toBe('paused')
    fire({ sessionId: 's1', event: { type: 'approval.responded' } })
    expect(api().activityOf('s1')?.phase).toBe('working')
  })

  it('shows a native failure after the group finishes and clears it when visited', () => {
    const { api, fire } = renderActivity()
    const native = (taskId: string, status: string) =>
      fire({
        sessionId: 's1',
        event: {
          type: 'background.task.updated',
          kind: 'subagent',
          taskId,
          status,
        },
      })
    native('a', 'running')
    native('b', 'running')
    native('a', 'failed')
    expect(api().activityOf('s1')?.phase).toBe('working')
    native('b', 'completed')
    expect(api().activityOf('s1')?.phase).toBe('error')
    act(() => api().acknowledge('s1'))
    expect(api().activityOf('s1')).toBeUndefined()
  })

  it('keeps queued work through acknowledgement and settle fades until it runs or is removed', () => {
    vi.useFakeTimers()
    const { api, fire } = renderActivity(['s1'])
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed' } })
    fire({ sessionId: 's1', event: { type: 'message.enqueued' } })
    act(() => {
      api().acknowledge('s1')
      vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS)
    })
    expect(api().activityOf('s1')).toEqual({ phase: 'queued', startedAt: null, queued: [''] })
    fire({ sessionId: 's1', event: { type: 'message.dequeued' } })
    expect(api().activityOf('s1')).toBeUndefined()
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 30 } })
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 30 })
  })

  it.each([true, false])(
    'preserves pending messages after an error badge is cleared (visible: %s)',
    (visible) => {
      vi.useFakeTimers()
      const { api, fire } = renderActivity(visible ? ['s1'] : [])
      fire({ sessionId: 's1', event: { type: 'turn.started' } })
      fire({ sessionId: 's1', event: { type: 'message.enqueued' } })
      fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'error' } })
      expect(api().activityOf('s1')?.phase).toBe('error')
      act(() => {
        if (visible) vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS)
        else api().acknowledge('s1')
      })
      expect(api().activityOf('s1')).toEqual({ phase: 'queued', startedAt: null, queued: [''] })
      act(() => {
        api().forget('s1')
      })
      expect(api().activityOf('s1')).toBeUndefined()
    },
  )
  it('keeps the lookup identity until some activity changes', () => {
    const { api, fire, rerender } = renderActivity()
    const before = api().activityOf
    rerender(['s2'])
    expect(api().activityOf).toBe(before)
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 10 } })
    expect(api().activityOf).not.toBe(before)
  })

  it('ignores journal replay frames so a reload cannot resurrect a dead turn', () => {
    const { api, fire } = renderActivity()
    fire({
      sessionId: 's1',
      replay: true,
      event: { type: 'turn.started', at: 1 },
    })
    expect(api().activityOf('s1')).toBeUndefined()
  })

  it('keeps a background settle stuck until acknowledged', () => {
    vi.useFakeTimers()
    const { api, fire } = renderActivity(['other'])
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 10 } })
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })
    expect(api().activityOf('s1')?.phase).toBe('done')

    // No fade timer for unseen settles: time passing changes nothing.
    act(() => {
      vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS * 10)
    })
    expect(api().activityOf('s1')?.phase).toBe('done')

    act(() => {
      api().acknowledge('s1')
    })
    expect(api().activityOf('s1')).toBeUndefined()
  })

  it('fades every visible pane on its own timer', () => {
    vi.useFakeTimers()
    const { api, fire, rerender } = renderActivity(['s1'])
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })

    // A second pane opens and settles while the first is still fading: its
    // timer must not cancel the one already running.
    rerender(['s1', 's2'])
    fire({ sessionId: 's2', event: { type: 'turn.settled', stopReason: 'completed', at: 21 } })
    expect(api().activityOf('s1')?.phase).toBe('done')
    expect(api().activityOf('s2')?.phase).toBe('done')

    act(() => {
      vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS)
    })
    expect(api().activityOf('s1')).toBeUndefined()
    expect(api().activityOf('s2')).toBeUndefined()
  })

  it('stops fading a settle the moment a new turn starts in that pane', () => {
    vi.useFakeTimers()
    const { api, fire } = renderActivity(['s1', 's2'])
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })
    fire({ sessionId: 's2', event: { type: 'turn.settled', stopReason: 'completed', at: 20 } })
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 21 } })

    act(() => {
      vi.advanceTimersByTime(ACTIVE_SETTLE_LINGER_MS)
    })
    expect(api().activityOf('s1')?.phase).toBe('working')
    expect(api().activityOf('s2')).toBeUndefined()
  })

  it('acknowledge leaves live phases alone; forget clears anything', () => {
    const { api, fire } = renderActivity(['other'])
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 10 } })

    act(() => {
      api().acknowledge('s1')
    })
    expect(api().activityOf('s1')?.phase).toBe('working')

    act(() => {
      api().forget('s1')
    })
    expect(api().activityOf('s1')).toBeUndefined()
  })
})

describe('what already ran when the window opened', () => {
  const running = (sessionId: string, more: Partial<RunningSession> = {}): RunningSession => ({
    sessionId,
    lastSeq: 10,
    turn: { startedAt: 5 },
    approvals: [],
    inputs: [],
    queued: [],
    subagents: [],
    betweenTurns: false,
    ...more,
  })
  /** The answer comes when the test says so, as live events may be faster. */
  function opening(visible: readonly string[] = []) {
    let answer!: (sessions: RunningSession[]) => void
    let refuse!: (error: Error) => void
    rpcMocks.invoke.mockImplementation(
      () =>
        new Promise<RunningSession[]>((resolve, reject) => {
          answer = resolve
          refuse = reject
        }),
    )
    return {
      ...renderActivity(visible),
      answer: (...sessions: RunningSession[]) => act(async () => answer(sessions)),
      refuse: () => act(async () => refuse(new Error('closed'))),
    }
  }

  it('marks working, waiting and queued agents before anything happens live', async () => {
    const { api, answer } = opening()
    expect(rpcMocks.invoke.mock.calls).toEqual([['session.running']])
    await answer(
      running('working'),
      running('asks', { inputs: ['q'] }),
      running('approval', { approvals: ['a'], inputs: ['q'], queued: ['m'] }),
      running('queued', { turn: null, queued: ['m1', 'm2'] }),
      running('helpers', { turn: null, subagents: [{ taskId: 't', startedAt: 7 }] }),
      running('between', { turn: null, betweenTurns: true }),
    )
    expect(api().activityOf('working')).toEqual({ phase: 'working', startedAt: 5 })
    expect(api().activityOf('asks')).toEqual({
      phase: 'paused',
      startedAt: 5,
      pauseReason: 'input',
    })
    expect(api().attentionCountOf('asks')).toBe(1)
    expect(api().activityOf('approval')).toMatchObject({ phase: 'paused', queued: ['m'] })
    expect(api().attentionCountOf('approval')).toBe(2)
    expect(api().activityOf('queued')).toEqual({
      phase: 'queued',
      startedAt: null,
      queued: ['m1', 'm2'],
    })
    expect(api().activityOf('helpers')).toEqual({ phase: 'working', startedAt: 7 })
    expect(api().activityOf('between')?.phase).toBe('working')
    expect(api().activityOf('idle')).toBeUndefined()
  })

  it('goes on from there with live events', async () => {
    const { api, fire, answer } = opening()
    await answer(running('s1', { inputs: ['q'], queued: ['m'] }))
    fire({ sessionId: 's1', event: { type: 'input.responded', inputId: 'q', seq: 11 } })
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 5, queued: ['m'] })
    expect(api().attentionCountOf('s1')).toBe(0)
    fire({ sessionId: 's1', event: { type: 'user.message.added', message: { id: 'm' }, seq: 12 } })
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', seq: 13 } })
    expect(api().activityOf('s1')?.phase).toBe('done')
  })

  it('lets a live event that came first win over the older answer', async () => {
    const { api, fire, answer } = opening()
    const settled = { type: 'turn.settled', stopReason: 'interrupted', seq: 11 }
    fire({ sessionId: 'settled', event: settled })
    fire({ sessionId: 'answered', event: { type: 'input.responded', inputId: 'q', seq: 11 } })
    fire({ sessionId: 'rested', betweenTurns: false })
    await answer(
      running('settled', { inputs: ['q'] }),
      running('answered', { inputs: ['q'] }),
      running('rested', { turn: null, betweenTurns: true }),
    )
    expect(api().activityOf('settled')).toBeUndefined()
    expect(api().attentionCountOf('settled')).toBe(0)
    expect(api().activityOf('answered')).toEqual({ phase: 'working', startedAt: 5 })
    expect(api().attentionCountOf('answered')).toBe(0)
    // It reported back, which is news just as it is live.
    expect(api().activityOf('rested')?.phase).toBe('done')
  })

  it('does not count an event twice that the answer already holds', async () => {
    const { api, fire, answer } = opening()
    fire({ sessionId: 's1', event: { type: 'turn.settled', stopReason: 'completed', seq: 8 } })
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 5, seq: 9 } })
    fire({ sessionId: 's1', event: { type: 'message.enqueued', id: 'm', seq: 10 } })
    fire({ sessionId: 's1', event: { type: 'message.enqueued', id: 'n', seq: 11 } })
    await answer(running('s1', { queued: ['m'] }))
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 5, queued: ['m', 'n'] })
  })

  it('gives a chat that was deleted meanwhile no mark back', async () => {
    const { api, fire, answer } = opening()
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 5, seq: 10 } })
    act(() => api().forget('s1'))
    await answer(running('s1', { inputs: ['q'] }))
    expect(api().activityOf('s1')).toBeUndefined()
    expect(api().attentionCountOf('s1')).toBe(0)
  })

  it('keeps the live marks when there is no answer', async () => {
    const { api, fire, refuse } = opening()
    fire({ sessionId: 's1', event: { type: 'turn.started', at: 5, seq: 10 } })
    await refuse()
    expect(api().activityOf('s1')).toEqual({ phase: 'working', startedAt: 5 })
  })
})
