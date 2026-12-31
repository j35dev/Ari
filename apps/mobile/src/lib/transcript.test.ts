import { describe, expect, it, vi } from 'vitest'
import { transcriptMark, type Message } from '@ari/contracts/message'
import {
  applyEvents,
  fromSnapshot,
  prependPage,
  readSnapshot,
  type StreamedEvent,
  type TranscriptSnapshot,
  type TranscriptUpdate,
} from './transcript'

function message(id: string, role: Message['role'], text: string): Message {
  return { id, sessionId: 's', turnId: null, role, parts: [{ type: 'text', text }], createdAt: 1 }
}
function snapshot(fields: Partial<TranscriptSnapshot> = {}): TranscriptSnapshot {
  return {
    session: {
      id: 's',
      projectId: 'p',
      title: 'Session',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
    summary: {
      id: 's',
      projectId: 'p',
      title: 'Session',
      updatedAt: 1,
      messageCount: 2,
      status: 'idle',
    },
    seq: 10,
    messages: [message('u1', 'user', 'Hi'), message('a1', 'assistant', 'Hello')],
    pendingApprovals: [],
    pendingInputs: [],
    ...fields,
  }
}
const event = (seq: number, body: Record<string, unknown>): StreamedEvent => ({
  seq,
  event: { seq, at: 50, sessionId: 's', ...body },
})

describe('sub-agents the agent runs in the background', () => {
  const worker = (seq: number, taskId: string, body: Record<string, unknown> = {}) =>
    event(seq, {
      type: 'background.task.updated',
      taskId,
      kind: 'subagent',
      label: `Job ${taskId}`,
      status: 'running',
      ...body,
    })

  it('lists those running as the chat is opened, and follows them from there', () => {
    const start = fromSnapshot({ ...snapshot(), workers: [{ id: 'w1', label: 'Job w1' }] }, null)
    expect(start.workers).toEqual([{ id: 'w1', label: 'Job w1' }])
    const { transcript } = applyEvents(start, [
      worker(11, 'w2'),
      worker(12, 'shell', { kind: 'shell' }),
      worker(13, 'w1', { status: 'completed' }),
      // A later report may leave the label out; the first one stands.
      worker(14, 'w2', { label: '' }),
    ])
    expect(transcript.workers).toEqual([{ id: 'w2', label: 'Job w2' }])
  })

  it('does not read the chat again for each step a known one reports', () => {
    const start = fromSnapshot({ ...snapshot(), workers: [{ id: 'w1', label: 'Job w1' }] }, null)
    const { transcript, reconcile } = applyEvents(start, [worker(11, 'w1', { detail: 'Reading' })])
    expect(reconcile).toBe('none')
    expect(transcript.workers).toBe(start.workers)
  })

  it('keeps what it saw live when an older desktop does not list them', () => {
    const live = applyEvents(fromSnapshot(snapshot(), null), [worker(11, 'w1')]).transcript
    expect(fromSnapshot({ ...snapshot(), seq: 11 }, live).workers).toEqual(live.workers)
  })
})

describe('reading again what is already held', () => {
  const { messages, ...state } = snapshot({ seq: 11 })
  const reply = message('a2', 'assistant', 'More')
  const update = (fields: Partial<TranscriptUpdate> = {}): TranscriptUpdate => ({
    ...state,
    events: [
      event(11, { type: 'assistant.parts.appended', messageId: 'a2', parts: reply.parts, at: 1 }),
    ],
    mark: transcriptMark([...messages, reply]),
    ...fields,
  })
  const page = snapshot({ seq: 11, messages: [message('new', 'user', 'From the page')] })

  it('says how far it got, folds what is newer and keeps the messages it has', async () => {
    const held = fromSnapshot(snapshot(), null)
    const get = vi.fn(async () => update())
    const read = await readSnapshot(get, held)
    expect(get.mock.calls).toEqual([[{ known: 10 }]])
    expect(read?.messages).toEqual([...messages, reply])
    const next = fromSnapshot(read!, held)
    expect(next.seq).toBe(11)
    expect(next.messages[0]).toBe(held.messages[0])
  })

  it.each([
    ['folds to something else than the computer has', { mark: 'other' }],
    ['leaves an event out', { events: [], seq: 11 }],
    ['cannot be folded', { events: [{ seq: 11, event: 'unknown' }] }],
  ])('reads the page when the answer %s', async (_what, fields) => {
    const get = vi.fn(async ({ known }: { known?: number }) =>
      known === undefined ? page : update(fields),
    )
    expect(await readSnapshot(get, fromSnapshot(snapshot(), null))).toBe(page)
    expect(get.mock.calls).toEqual([[{ known: 10 }], [{}]])
  })

  it('takes the page an older computer answers with, and hears that the session is gone', async () => {
    const held = fromSnapshot(snapshot(), null)
    const older = vi.fn(async () => page)
    expect(await readSnapshot(older, held)).toBe(page)
    expect(older).toHaveBeenCalledOnce()
    expect(await readSnapshot(async () => null, held)).toBeNull()
  })

  it('asks for the page while nothing is held or something was missed, until a page came', async () => {
    const start = fromSnapshot(snapshot(), null)
    const get = vi.fn(async () => page)
    const gap = applyEvents(start, [event(12, { type: 'turn.started', turnId: 't' })])
    const rewritten = applyEvents(start, [
      event(11, { type: 'assistant.parts.appended', messageId: 'a1', parts: [], replayFromSeq: 9 }),
    ])
    for (const { transcript, reconcile } of [gap, rewritten]) {
      expect(reconcile).toBe('now')
      // What streams in afterwards does not make up for it.
      const later = applyEvents(transcript, [event(13, { type: 'usage.recorded' })]).transcript
      expect(later.whole).toBe(false)
      await readSnapshot(get, later)
      expect(fromSnapshot(page, later).whole).toBe(true)
    }
    await readSnapshot(get, null)
    expect(get.mock.calls).toEqual([[{}], [{}], [{}]])
  })

  it('files a reply under the turn that is running when it begins', () => {
    const begins = (seq: number, messageId: string): StreamedEvent =>
      event(seq, { type: 'assistant.parts.appended', messageId, parts: reply.parts })
    const { transcript } = applyEvents(fromSnapshot(snapshot({ activeTurnId: 't1' }), null), [
      begins(11, 'a2'),
      event(12, { type: 'turn.settled', turnId: 't1' }),
      event(13, { type: 'turn.started', turnId: 't2' }),
      begins(14, 'a3'),
    ])
    expect(transcript.messages.slice(2).map((entry) => entry.turnId)).toEqual(['t1', 't2'])
  })
})

describe('the phone transcript', () => {
  it('streams a reply into the message it belongs to without touching the others', () => {
    const start = fromSnapshot(snapshot(), null)
    const { transcript, reconcile } = applyEvents(start, [
      event(11, { type: 'session.status.changed', from: 'idle', to: 'running', reason: null }),
      event(12, { type: 'user.message.added', message: message('u2', 'user', 'More') }),
      event(13, {
        type: 'assistant.parts.appended',
        messageId: 'a2',
        parts: [{ type: 'text', text: 'Wor', streamId: 'x' }],
      }),
      event(14, {
        type: 'assistant.parts.appended',
        messageId: 'a2',
        parts: [{ type: 'text', text: 'king', streamId: 'x' }],
      }),
    ])
    expect(reconcile).toBe('none')
    expect(transcript.seq).toBe(14)
    expect(transcript.session.status).toBe('running')
    expect(transcript.summary.live).toBe(true)
    expect(transcript.messages.map((entry) => entry.id)).toEqual(['u1', 'a1', 'u2', 'a2'])
    expect(transcript.messages[3]?.parts).toEqual([
      { type: 'text', text: 'Working', streamId: 'x' },
    ])
    // Earlier messages keep their identity, so only the streaming one re-renders.
    expect(transcript.messages[0]).toBe(start.messages[0])
    expect(transcript.messages[1]).toBe(start.messages[1])
  })

  it('ignores what it already has and asks for a read when the stream skips ahead', () => {
    const start = fromSnapshot(snapshot(), null)
    const repeat = applyEvents(start, [
      event(9, { type: 'user.message.added', message: message('old', 'user', 'x') }),
    ])
    expect(repeat.transcript.messages).toHaveLength(2)
    expect(repeat.reconcile).toBe('none')
    const gap = applyEvents(start, [event(15, { type: 'turn.started', turnId: 't' })])
    expect(gap.reconcile).toBe('now')
  })

  it('opens and closes approvals and questions as they stream', () => {
    const start = fromSnapshot(snapshot(), null)
    const asked = applyEvents(start, [
      event(11, {
        type: 'approval.requested',
        approvalId: 'ap',
        toolName: 'Bash',
        summaryJson: '{}',
        options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }],
      }),
      event(12, { type: 'input.requested', inputId: 'in', prompt: 'Which?', choicesJson: null }),
    ]).transcript
    expect(asked.pendingApprovals.map((entry) => entry.approvalId)).toEqual(['ap'])
    expect(asked.pendingInputs.map((entry) => entry.inputId)).toEqual(['in'])
    const answered = applyEvents(asked, [
      event(13, { type: 'approval.responded', approvalId: 'ap', optionId: 'allow' }),
      event(14, { type: 'input.responded', inputId: 'in', value: 'this' }),
    ]).transcript
    expect(answered.pendingApprovals).toEqual([])
    expect(answered.pendingInputs).toEqual([])
  })

  it('asks for a read after events only the desktop can describe', () => {
    const start = fromSnapshot(snapshot(), null)
    expect(
      applyEvents(start, [event(11, { type: 'child.session.spawned', childSessionId: 'c' })])
        .reconcile,
    ).toBe('soon')
    expect(
      applyEvents(start, [
        event(11, { type: 'turn.settled', turnId: 't', stopReason: 'completed' }),
      ]).reconcile,
    ).toBe('soon')
    expect(
      applyEvents(start, [
        event(11, {
          type: 'assistant.parts.appended',
          messageId: 'a1',
          parts: [],
          replayFromSeq: 3,
        }),
      ]).reconcile,
    ).toBe('now')
  })

  it('re-applies streamed events that are newer than a read that raced them', () => {
    const start = fromSnapshot(snapshot(), null)
    const streamed = [
      event(11, { type: 'user.message.added', message: message('u2', 'user', 'Raced') }),
    ]
    const live = applyEvents(start, streamed).transcript
    // The read was taken before event 11 reached the desktop's projection.
    const merged = fromSnapshot(snapshot({ seq: 10 }), live, streamed)
    expect(merged.seq).toBe(11)
    expect(merged.messages.map((entry) => entry.id)).toEqual(['u1', 'a1', 'u2'])
  })

  it('keeps pages scrolled back to across a reconcile of the newest page', () => {
    const newest = fromSnapshot(
      snapshot({
        messages: [message('m3', 'user', 'c'), message('m4', 'assistant', 'd')],
        earlier: 2,
      }),
      null,
    )
    expect(newest.earlier).toBe(2)
    const older = prependPage(newest, {
      messages: [message('m1', 'user', 'a'), message('m2', 'assistant', 'b')],
      earlier: 0,
    })
    expect(older.messages.map((entry) => entry.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(older.earlier).toBe(0)
    const reconciled = fromSnapshot(
      snapshot({
        messages: [message('m3', 'user', 'c'), message('m4', 'assistant', 'd')],
        earlier: 2,
      }),
      older,
    )
    expect(reconciled.messages.map((entry) => entry.id)).toEqual(['m1', 'm2', 'm3', 'm4'])
    expect(reconciled.earlier).toBe(0)
    expect(reconciled.messages[0]).toBe(older.messages[0])
  })

  it('applies renames, model and mode changes to the session it shows', () => {
    const start = fromSnapshot(snapshot(), null)
    const { transcript } = applyEvents(start, [
      event(11, {
        type: 'session.updated',
        title: 'Renamed',
        modelId: 'opus',
        permissionMode: 'auto',
        archived: true,
      }),
    ])
    expect(transcript.session).toMatchObject({
      title: 'Renamed',
      modelId: 'opus',
      permissionMode: 'auto',
      archived: true,
    })
    expect(transcript.summary.title).toBe('Renamed')
  })

  it('keeps the queue as messages join and leave it', () => {
    const waiting = { text: 'First', attachments: [] }
    const start = fromSnapshot(snapshot({ queuedMessages: [waiting] }), null)
    const joined = applyEvents(start, [event(11, { type: 'message.enqueued', text: 'Second' })])
    expect(joined.transcript.queued?.map((entry) => entry.text)).toEqual(['First', 'Second'])
    const left = applyEvents(joined.transcript, [
      event(12, { type: 'message.dequeued', text: 'First' }),
    ])
    expect(left.transcript.queued?.map((entry) => entry.text)).toEqual(['Second'])
    // An older computer never said what is queued, so nothing is claimed about it.
    const silent = applyEvents(fromSnapshot(snapshot(), null), [
      event(11, { type: 'message.enqueued', text: 'Second' }),
    ])
    expect(silent.transcript.queued).toBeNull()
  })

  it('follows a message from sending to read, or to not sent when the turn stops', () => {
    const sent = (delivery: string) => ({
      id: 'msg_1',
      text: 'Also this',
      attachments: [],
      delivery,
    })
    const start = applyEvents(fromSnapshot(snapshot({ queuedMessages: [] }), null), [
      event(11, { type: 'message.enqueued', ...sent('sending') }),
    ]).transcript
    expect(start.queued).toMatchObject([{ id: 'msg_1', delivery: 'sending' }])

    const read = applyEvents(start, [
      event(12, {
        type: 'user.message.added',
        message: {
          id: 'msg_1',
          sessionId: 'session-1',
          turnId: 'turn-1',
          role: 'user',
          createdAt: 12,
          parts: [{ type: 'text', text: 'Also this' }],
        },
      }),
    ]).transcript
    expect(read.queued).toEqual([])
    expect(read.messages.at(-1)?.id).toBe('msg_1')

    const stopped = applyEvents(start, [
      event(12, { type: 'message.dequeued', ...sent('stopped') }),
    ]).transcript
    expect(stopped.queued).toEqual([])
    expect(stopped.unsent).toMatchObject([{ id: 'msg_1', delivery: 'stopped' }])
  })
})
