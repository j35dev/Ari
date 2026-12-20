import { describe, expect, it } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import {
  applyEvent,
  applyEventToDraft,
  initialReadModel,
  projectEvents,
  type UnstampedEvent,
} from './projection'

const session = {
  id: 'sess_1',
  projectId: 'proj_1',
  title: 'Fix bug',
  driverKind: 'claude' as const,
  modelId: null,
  permissionMode: 'ask' as const,
  status: 'idle' as const,
  createdAt: 1000,
  updatedAt: 1000,
}

function ev(seq: number, partial: UnstampedEvent): JournalEvent {
  return { ...partial, seq, at: 1000 + seq, sessionId: 'sess_1' }
}

describe('session projection', () => {
  it('dates a session by its latest prompt, not its creation', () => {
    const prompt = (id: string) => ({
      id,
      sessionId: session.id,
      turnId: null,
      role: 'user' as const,
      parts: [{ type: 'text' as const, text: id }],
      createdAt: 0,
    })
    const state = projectEvents([
      ev(0, { type: 'session.created', session }),
      ev(1, { type: 'user.message.added', message: prompt('first') }),
      ev(5000, { type: 'user.message.added', message: prompt('next day') }),
    ])
    expect(state.session?.createdAt).toBe(1000)
    expect(state.session?.updatedAt).toBe(6000)
  })

  it('retains only a running native child’s approval after parent settlement, until the child stops', () => {
    const state = projectEvents([
      ev(1, { type: 'turn.started', turnId: 'turn' }),
      ev(2, {
        type: 'background.task.updated',
        taskId: 'call',
        nativeTaskId: 'native',
        providerItemId: 'call',
        kind: 'subagent',
        label: 'Fixture',
        status: 'running',
      }),
      ev(3, {
        type: 'approval.requested',
        approvalId: 'root',
        toolName: 'Bash',
        summaryJson: '{}',
        options: [],
      }),
      ev(4, {
        type: 'approval.requested',
        approvalId: 'child',
        taskId: 'native',
        toolName: 'Bash',
        summaryJson: '{}',
        options: [],
      }),
      ev(5, { type: 'turn.settled', turnId: 'turn', stopReason: 'completed', errorMessage: null }),
    ])
    expect(state.pendingApprovals.map((a) => a.approvalId)).toEqual(['child'])
    const stopped = applyEvent(
      state,
      ev(6, {
        type: 'background.task.updated',
        taskId: 'call',
        kind: 'subagent',
        label: 'Fixture',
        status: 'stopped',
      }),
    )
    expect(stopped.pendingApprovals).toEqual([])
  })
  it('does not regress confirmed delivery, consumption or request resolution under stale updates', () => {
    const message = {
      messageId: 'inbox',
      senderSessionId: 'worker',
      recipientSessionId: session.id,
      text: 'Question',
      createdAt: 1,
      status: 'pending' as const,
      turnId: null,
      consumedAt: null,
      request: {
        kind: 'input' as const,
        requestId: 'question',
        sourceTurnId: 'source',
        ownerSessionId: session.id,
        resolvedAt: null,
      },
    }
    const state = projectEvents([
      ev(0, { type: 'coordination.updated', message }),
      ev(1, {
        type: 'coordination.updated',
        message: { ...message, status: 'delivered', turnId: 'target' },
      }),
      ev(2, { type: 'coordination.updated', message: { ...message, status: 'delivering' } }),
      ev(3, {
        type: 'coordination.updated',
        message: {
          ...message,
          status: 'consumed',
          consumedAt: 42,
          request: { ...message.request, resolvedAt: 43 },
        },
      }),
      ev(4, { type: 'coordination.updated', message }),
    ])
    expect(state.inbox?.inbox).toMatchObject({
      status: 'consumed',
      consumedAt: 42,
      request: { resolvedAt: 43 },
    })
    const delivered = projectEvents([
      ev(0, {
        type: 'coordination.updated',
        message: { ...message, status: 'delivered', turnId: 'target' },
      }),
      ev(1, { type: 'coordination.updated', message: { ...message, status: 'delivering' } }),
    ])
    expect(delivered.inbox?.inbox).toMatchObject({ status: 'delivered', turnId: 'target' })
  })

  it('keeps the newest source completion when an older mirror arrives later', () => {
    const state = projectEvents([
      ev(0, {
        type: 'child.session.settled',
        childSessionId: 'worker',
        turnId: 'new',
        stopReason: 'completed',
        settledAt: 200,
      }),
      ev(1, {
        type: 'child.session.settled',
        childSessionId: 'worker',
        turnId: 'old',
        stopReason: 'error',
        settledAt: 100,
      }),
    ])
    expect(state.childCompletions?.worker).toMatchObject({
      turnId: 'new',
      stopReason: 'completed',
      settledAt: 200,
    })
  })
  it('replays switches, discards stale refs, and consumes the handoff once', () => {
    const events = [
      ev(0, { type: 'session.created', session: { ...session, projectId: 'helm' } }),
      ev(1, { type: 'session.ref.observed', ref: 'claude-old' }),
      ev(2, { type: 'turn.started', turnId: 'running' }),
      ev(3, {
        type: 'session.provider.switched',
        driverKind: 'opencode',
        modelId: 'new',
        effort: null,
        afterTurnId: 'running',
        afterMessageId: null,
      }),
      ev(4, { type: 'session.ref.observed', ref: 'claude-late', contextSeq: 0 }),
    ]
    const switched = projectEvents(events)
    expect(switched.providerSessionId).toBeNull()
    expect(switched.providerContextSeq).toBe(3)
    expect(switched.providerHandoffPending).toBe(true)
    expect(switched.activeTurnId).toBe('running')
    const next = applyEvent(switched, ev(5, { type: 'turn.started', turnId: 'next' }))
    expect(next.providerHandoffPending).toBe(true)
    expect(
      applyEvent(next, ev(6, { type: 'session.provider.context.started', contextSeq: 3 }))
        .providerHandoffPending,
    ).toBe(false)
    expect(
      applyEvent(next, ev(6, { type: 'session.provider.context.started', contextSeq: 0 }))
        .providerHandoffPending,
    ).toBe(true)
    expect(
      applyEvent(next, ev(6, { type: 'session.ref.observed', ref: 'opencode-new', contextSeq: 3 }))
        .providerSessionId,
    ).toBe('opencode-new')
    expect(
      applyEvent(next, ev(6, { type: 'session.ref.observed', ref: 'opencode-new', contextSeq: 3 }))
        .providerHandoffPending,
    ).toBe(true)
    const back = applyEvent(
      next,
      ev(7, {
        type: 'session.provider.switched',
        driverKind: 'claude',
        modelId: 'opus',
        effort: 'high',
        afterTurnId: 'next',
        afterMessageId: null,
      }),
    )
    expect(back.providerSessionId).toBeNull()
    expect(
      applyEvent(back, ev(8, { type: 'session.ref.observed', ref: 'claude-old' }))
        .providerSessionId,
    ).toBeNull()
    expect(
      applyEvent(back, ev(9, { type: 'session.ref.observed', ref: 'opencode-late', contextSeq: 3 }))
        .providerSessionId,
    ).toBeNull()
    expect(applyEventToDraft(initialReadModel(), events[0]!)).toEqual(projectEvents([events[0]!]))
    expect(events.reduce(applyEvent, initialReadModel())).toEqual(switched)
  })

  it('starts empty and folds session.created', () => {
    let state = initialReadModel()
    expect(state.status).toBe('unknown')
    state = applyEvent(state, ev(0, { type: 'session.created', session }))
    expect(state.session?.title).toBe('Fix bug')
    expect(state.status).toBe('idle')
    expect(state.lastSeq).toBe(0)
  })

  it('accumulates assistant parts into one streaming message', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(
      state,
      ev(2, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [{ type: 'text', text: 'Hel' }],
      }),
    )
    state = applyEvent(
      state,
      ev(3, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [{ type: 'text', text: 'lo' }],
      }),
    )
    expect(state.messages).toHaveLength(1)
    expect(state.messages[0]?.parts[0]).toEqual({ type: 'text', text: 'Hel' })
    expect(state.messages[0]?.parts[1]).toEqual({ type: 'text', text: 'lo' })
    expect(state.streamingMessageId).toBe('msg_1')
    expect(state.activeTurnId).toBe('turn_1')
  })

  it('replaces a repeated tool call in place on both fold paths', () => {
    const call = (argsJson: string) => ({
      type: 'tool-call' as const,
      callId: 'c1',
      name: 'execute',
      argsJson,
    })
    const events = [
      ev(0, { type: 'session.created', session }),
      ev(1, { type: 'turn.started', turnId: 'turn_1' }),
      ev(2, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [{ type: 'text', text: 'Running it.' }, call('{"input":{}}')],
      }),
      ev(3, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [{ type: 'text', text: 'Meanwhile.' }],
      }),
      ev(4, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [call('{"input":{"command":"ls"}}')],
      }),
      ev(5, {
        type: 'assistant.parts.appended',
        messageId: 'msg_1',
        parts: [{ type: 'tool-result', callId: 'c1', resultJson: '"ok"', isError: false }],
      }),
    ]
    const expected = [
      { type: 'text', text: 'Running it.' },
      call('{"input":{"command":"ls"}}'),
      { type: 'text', text: 'Meanwhile.' },
      { type: 'tool-result', callId: 'c1', resultJson: '"ok"', isError: false },
    ]

    const immutable = events.slice(0, 4).reduce(applyEvent, initialReadModel())
    const before = immutable.messages[0]
    const after = applyEvent(immutable, events[4]!)
    // The earlier snapshot is untouched.
    expect(before?.parts[1]).toEqual(call('{"input":{}}'))
    expect(after.messages[0]?.parts).toEqual(expected.slice(0, 3))
    expect(applyEvent(after, events[5]!).messages[0]?.parts).toEqual(expected)

    expect(projectEvents(events).messages[0]?.parts).toEqual(expected)

    // Two announcements in one append still make one part.
    const sameEvent = projectEvents([
      ev(0, { type: 'session.created', session }),
      ev(1, {
        type: 'assistant.parts.appended',
        messageId: 'msg_2',
        parts: [call('{"input":{}}'), call('{"input":{"command":"ls"}}')],
      }),
    ])
    expect(sameEvent.messages[0]?.parts).toEqual([call('{"input":{"command":"ls"}}')])
  })

  it('clears streaming + active turn on settle and tracks approvals lifecycle', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(
      state,
      ev(2, {
        type: 'approval.requested',
        approvalId: 'a1',
        toolName: 'bash',
        summaryJson: '{}',
        options: [],
      }),
    )
    expect(state.pendingApprovals).toHaveLength(1)
    expect(state.status).toBe('idle') // status changes arrive as explicit events
    state = applyEvent(
      state,
      ev(3, {
        type: 'session.status.changed',
        from: 'running',
        to: 'waiting-approval',
        reason: null,
      }),
    )
    expect(state.status).toBe('waiting-approval')
    state = applyEvent(
      state,
      ev(4, { type: 'approval.responded', approvalId: 'a1', decision: 'allow' }),
    )
    expect(state.pendingApprovals).toHaveLength(0)
    state = applyEvent(
      state,
      ev(5, {
        type: 'turn.settled',
        turnId: 'turn_1',
        stopReason: 'completed',
        errorMessage: null,
      }),
    )
    expect(state.activeTurnId).toBeNull()
    expect(state.streamingMessageId).toBeNull()
  })

  it('keeps the latest checkpoint per turn and tracks lastSeq across out-of-order folds', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(9, { type: 'checkpoint.captured', turnId: 't1', gitRef: 'r1' }))
    state = applyEvent(state, ev(4, { type: 'checkpoint.captured', turnId: 't1', gitRef: 'r2' }))
    expect(state.checkpoints).toEqual([{ turnId: 't1', gitRef: 'r2' }])
    expect(state.lastSeq).toBe(9)
  })

  it('defaults archived/pinned to false and folds session.updated flag patches', () => {
    // Pre-M18.2 journal shape: no flags on session.created at all.
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    expect(state.session?.archived).toBe(false)
    expect(state.session?.pinned).toBe(false)

    state = applyEvent(state, ev(1, { type: 'session.updated', pinned: true }))
    expect(state.session?.pinned).toBe(true)
    expect(state.session?.archived).toBe(false)

    state = applyEvent(state, ev(2, { type: 'session.updated', archived: true, pinned: false }))
    expect(state.session?.archived).toBe(true)
    expect(state.session?.pinned).toBe(false)

    // A full replay lands on the same folded state.
    const replayed = projectEvents([
      ev(0, { type: 'session.created', session }),
      ev(1, { type: 'session.updated', pinned: true }),
      ev(2, { type: 'session.updated', archived: true, pinned: false }),
    ])
    expect(replayed.session?.archived).toBe(true)
    expect(replayed.session?.pinned).toBe(false)
  })

  it('folds a thought/reasoning effort onto the session', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    expect(state.session?.effort).toBeUndefined()
    state = applyEvent(state, ev(1, { type: 'session.updated', effort: 'high' }))
    expect(state.session?.effort).toBe('high')
    state = applyEvent(state, ev(2, { type: 'session.updated', effort: null }))
    expect(state.session?.effort).toBeNull()
  })

  it('tracks agent questions from request to answered input', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(
      state,
      ev(2, { type: 'input.requested', inputId: 'q1', prompt: 'Proceed?', choicesJson: null }),
    )
    expect(state.pendingInputs).toEqual([{ inputId: 'q1', prompt: 'Proceed?', choicesJson: null }])
    state = applyEvent(state, ev(3, { type: 'input.responded', inputId: 'q1', value: 'yes' }))
    expect(state.pendingInputs).toHaveLength(0)
  })

  it('drops parked questions and approvals when the turn settles', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(
      state,
      ev(2, { type: 'input.requested', inputId: 'q1', prompt: 'Proceed?', choicesJson: null }),
    )
    state = applyEvent(
      state,
      ev(3, {
        type: 'approval.requested',
        approvalId: 'ap_1',
        toolName: 'bash',
        summaryJson: '{}',
        options: [],
      }),
    )
    expect(state.pendingInputs).toHaveLength(1)
    expect(state.pendingApprovals).toHaveLength(1)
    // Stopping mid-question settles the turn without answering it; the parked
    // prompts must go away so a later answer is rejected instead of stuck.
    state = applyEvent(
      state,
      ev(4, {
        type: 'turn.settled',
        turnId: 'turn_1',
        stopReason: 'interrupted',
        errorMessage: null,
      }),
    )
    expect(state.pendingInputs).toHaveLength(0)
    expect(state.pendingApprovals).toHaveLength(0)
  })

  it('restores the message queue from enqueued/dequeued events', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(state, ev(2, { type: 'message.enqueued', text: 'first', attachments: [] }))
    state = applyEvent(state, ev(3, { type: 'message.enqueued', text: 'second', attachments: [] }))
    expect(state.queuedMessages).toEqual([
      { text: 'first', attachments: [] },
      { text: 'second', attachments: [] },
    ])
    state = applyEvent(state, ev(4, { type: 'message.dequeued', text: 'first', attachments: [] }))
    expect(state.queuedMessages).toEqual([{ text: 'second', attachments: [] }])
    // A full replay (reload path) restores the same queue.
    expect(
      projectEvents([
        ev(0, { type: 'session.created', session }),
        ev(1, { type: 'turn.started', turnId: 'turn_1' }),
        ev(2, { type: 'message.enqueued', text: 'first', attachments: [] }),
        ev(3, { type: 'message.enqueued', text: 'second', attachments: [] }),
        ev(4, { type: 'message.dequeued', text: 'first', attachments: [] }),
      ]).queuedMessages,
    ).toEqual([{ text: 'second', attachments: [] }])
    // Dequeuing unknown text is a no-op.
    const noop = applyEvent(
      projectEvents([ev(0, { type: 'session.created', session })]),
      ev(1, { type: 'message.dequeued', text: 'ghost', attachments: [] }),
    )
    expect(noop.queuedMessages).toEqual([])
  })

  it('keeps queued attachments with their message and dequeues by image set', () => {
    const ref = { id: 'att_1', name: 'a.png', mimeType: 'image/png', size: 3 }
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'turn.started', turnId: 'turn_1' }))
    state = applyEvent(state, ev(2, { type: 'message.enqueued', text: 'same', attachments: [] }))
    state = applyEvent(state, ev(3, { type: 'message.enqueued', text: 'same', attachments: [ref] }))
    // A text-only dequeue removes the text-only entry, not the imaged one.
    state = applyEvent(state, ev(4, { type: 'message.dequeued', text: 'same', attachments: [] }))
    expect(state.queuedMessages).toEqual([{ text: 'same', attachments: [ref] }])
    state = applyEvent(state, ev(5, { type: 'message.dequeued', text: 'same', attachments: [ref] }))
    expect(state.queuedMessages).toEqual([])
  })

  it('accumulates token usage and keeps cost null until a price arrives', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    expect(state.usage).toEqual({ inputTokens: 0, outputTokens: 0, costUsd: null })
    state = applyEvent(
      state,
      ev(1, { type: 'usage.recorded', inputTokens: 10, outputTokens: 4, costUsd: 0.01 }),
    )
    state = applyEvent(
      state,
      ev(2, { type: 'usage.recorded', inputTokens: 5, outputTokens: 6, costUsd: null }),
    )
    state = applyEvent(
      state,
      ev(3, { type: 'usage.recorded', inputTokens: 1, outputTokens: 2, costUsd: 0.005 }),
    )
    expect(state.usage).toEqual({ inputTokens: 16, outputTokens: 12, costUsd: 0.015 })
  })

  it('projectEvents folds a full list in order', () => {
    const model = projectEvents([
      ev(0, { type: 'session.created', session }),
      ev(1, {
        type: 'user.message.added',
        message: {
          id: 'm1',
          sessionId: 'sess_1',
          turnId: null,
          role: 'user',
          parts: [{ type: 'text', text: 'hi' }],
          createdAt: 1001,
        },
      }),
    ])
    expect(model.messages).toHaveLength(1)
    expect(model.lastSeq).toBe(1)
  })

  it('folds child.session.destroyed and caps childEvents at 200', () => {
    let state = applyEvent(initialReadModel(), ev(0, { type: 'session.created', session }))
    state = applyEvent(state, ev(1, { type: 'child.session.destroyed', childSessionId: 'child_1' }))
    expect(state.childEvents?.at(-1)?.type).toBe('child.session.destroyed')
    for (let i = 0; i < 210; i++) {
      state = applyEvent(
        state,
        ev(2 + i, { type: 'child.session.stopped', childSessionId: `c${i}` }),
      )
    }
    expect(state.childEvents).toHaveLength(200)
  })

  describe('replay draft fold', () => {
    const transcript = (): JournalEvent[] => {
      const events: JournalEvent[] = [ev(0, { type: 'session.created', session })]
      const push = (event: UnstampedEvent): void => {
        events.push(ev(events.length, event))
      }
      for (let turn = 0; turn < 3; turn++) {
        push({ type: 'turn.started', turnId: `turn_${turn}` })
        push({
          type: 'user.message.added',
          message: {
            id: `u${turn}`,
            sessionId: 'sess_1',
            turnId: `turn_${turn}`,
            role: 'user',
            parts: [{ type: 'text', text: 'go' }],
            createdAt: 1,
          },
        })
        push({
          type: 'assistant.parts.appended',
          messageId: `a${turn}`,
          parts: [{ type: 'text', text: 'a' }],
        })
        push({
          type: 'approval.requested',
          approvalId: `ap${turn}`,
          toolName: 'bash',
          summaryJson: '{}',
          options: [],
        })
        push({
          type: 'assistant.parts.appended',
          messageId: `a${turn}`,
          parts: [{ type: 'text', text: 'b' }],
        })
        // A late part for an earlier message, not the newest one.
        if (turn > 0)
          push({
            type: 'assistant.parts.appended',
            messageId: 'a0',
            parts: [{ type: 'text', text: 'late' }],
          })
        push({
          type: 'turn.settled',
          turnId: `turn_${turn}`,
          stopReason: 'completed',
          errorMessage: null,
        })
      }
      return events
    }

    it('lands on the same model as the pure fold', () => {
      const events = transcript()
      expect(projectEvents(events)).toEqual(events.reduce(applyEvent, initialReadModel()))
    })

    it('never mutates the events it folds', () => {
      const events = transcript()
      const before = structuredClone(events)
      projectEvents(events)
      projectEvents(events)
      expect(events).toEqual(before)
    })

    it('replays a long streamed reply in linear time', () => {
      const count = 20_000
      let draft = applyEventToDraft(initialReadModel(), ev(0, { type: 'session.created', session }))
      const start = performance.now()
      for (let seq = 1; seq <= count; seq++) {
        draft = applyEventToDraft(
          draft,
          ev(seq, {
            type: 'assistant.parts.appended',
            messageId: 'm1',
            parts: [{ type: 'text', text: 'x' }],
          }),
        )
      }
      // The pure fold copies the growing parts array per event: ~200M copies.
      expect(performance.now() - start).toBeLessThan(500)
      expect(draft.messages[0]?.parts).toHaveLength(count)
      expect(draft.lastSeq).toBe(count)
    })
  })
})
