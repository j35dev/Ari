// @vitest-environment node
import { expect, it } from 'vitest'
import { journalEventSchema, type JournalEvent } from '@ari/contracts/events'
import { REMOTE_PARENT_ID } from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import { projectEvents, type UnstampedEvent } from '@ari/engine/projection'
import { copiedEntry } from './machine-agent-events'

const child: Session = {
  id: 'child',
  projectId: 'project',
  parentSessionId: 'parent',
  title: 'There',
  driverKind: 'codex',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  machine: { id: 'machine', name: 'sandbox' },
  createdAt: 1,
  updatedAt: 1,
}
const model = (...events: UnstampedEvent[]) =>
  projectEvents(
    [{ type: 'session.created', session: child } as UnstampedEvent, ...events].map(
      (event, seq) => ({ seq, at: seq, sessionId: 'child', ...event }) as JournalEvent,
    ),
  )
/** An entry as the machine sends it, with names of sessions a hostile one would pick. */
const sent = (event: Record<string, unknown>) => ({
  seq: 40,
  at: 1,
  sessionId: 'parent',
  ...event,
})
const message = (id: string, more: Record<string, unknown> = {}) =>
  sent({
    type: 'user.message.added',
    message: {
      id,
      sessionId: 'parent',
      turnId: 'turn',
      role: 'user',
      parts: [{ type: 'text', text: 'Do it' }],
      createdAt: 1,
      ...more,
    },
  })
const held = (id: string) =>
  ({
    type: 'message.enqueued',
    id,
    text: 'Do it',
    attachments: [],
    held: true,
    origin: { kind: 'session', sessionId: 'parent' },
  }) as unknown as UnstampedEvent

it('writes an entry only into the chat it belongs to, with its number there', () => {
  const copy = copiedEntry(message('m1'), model())
  expect(copy).toMatchObject({
    kind: 'event',
    remoteSeq: 40,
    event: { type: 'user.message.added', remoteSeq: 40, message: { sessionId: 'child' } },
  })
  expect((copy as { event: object }).event).not.toHaveProperty('sessionId')
})

it.each([
  ['session.created', { session: { ...child, permissionMode: 'full' } }],
  ['session.updated', { permissionMode: 'full' }],
  ['child.session.settled', { childSessionId: 'x', turnId: 't', stopReason: 'completed' }],
  ['message.enqueued', { id: 'q', text: 'x', attachments: [] }],
  ['session.ref.observed', { ref: 'another-conversation' }],
])('takes no %s from a machine', (type, event) => {
  const raw = sent({ type, ...event })
  expect(journalEventSchema.safeParse(raw).success).toBe(true)
  expect(copiedEntry(raw, model())).toBeNull()
})

it('believes this PC, not the machine, about who a message is from', () => {
  const claimed = { origin: { kind: 'session', sessionId: 'parent' } }
  const origin = (raw: unknown, state: ReturnType<typeof model>) =>
    (copiedEntry(raw, state) as unknown as { event: { message: { origin?: unknown } } }).event.message
      .origin
  expect(origin(message('m1', claimed), model())).toBeUndefined()
  expect(origin(message('m1'), model(held('m1')))).toEqual({ kind: 'session', sessionId: 'parent' })
})

it('takes an answer to a message only for one that this PC sent', () => {
  const dequeued = sent({ type: 'message.dequeued', id: 'm1', text: 'Other text', attachments: [] })
  expect(copiedEntry(dequeued, model())).toBeNull()
  // Gone from the queue and never said: the parent would wait for it in vain.
  expect(copiedEntry(dequeued, model(held('m1')))).toEqual({ kind: 'dropped', remoteSeq: 40 })
  // After the message itself, which is the usual order.
  const asked = copiedEntry(message('m1'), model(held('m1'))) as unknown as { event: UnstampedEvent }
  expect(copiedEntry(dequeued, model(held('m1'), asked.event))).toMatchObject({
    event: { type: 'message.dequeued', id: 'm1' },
  })
})

it('takes each message once, and no name that every object has for a note of this PC', () => {
  const first = copiedEntry(message('m1'), model(held('m1'))) as unknown as { event: UnstampedEvent }
  expect(copiedEntry(message('m1'), model(held('m1'), first.event))).toBeNull()
  for (const id of ['constructor', '__proto__', 'toString'])
    expect(copiedEntry(message(id), model(held('m1')))).toMatchObject({ event: { message: { id } } })
})

it('turns a message to the parent into one, and drops those between other sessions', () => {
  const note = (recipientSessionId: string) =>
    sent({
      type: 'coordination.updated',
      message: {
        messageId: 'n1',
        senderSessionId: 'child',
        recipientSessionId,
        text: 'Which one?',
        createdAt: 1,
        status: 'pending',
        turnId: null,
        consumedAt: null,
      },
    })
  expect(copiedEntry(note(REMOTE_PARENT_ID), model())).toEqual({
    kind: 'message',
    remoteSeq: 40,
    messageId: 'n1',
    text: 'Which one?',
  })
  expect(copiedEntry(note('parent'), model())).toBeNull()
})

it('ends only the turn that runs, once', () => {
  const settled = (turnId: string) =>
    sent({ type: 'turn.settled', turnId, stopReason: 'completed' })
  const running = model({ type: 'turn.started', turnId: 'turn' } as UnstampedEvent)
  expect(copiedEntry(settled('turn'), running)).toMatchObject({ event: { turnId: 'turn' } })
  expect(copiedEntry(settled('other'), running)).toBeNull()
  expect(copiedEntry(settled('turn'), model())).toBeNull()
})

it('keeps file names, approvals of this PC and negative prices out', () => {
  const image = {
    type: 'image',
    attachmentId: 'own-file',
    name: 'shot.png',
    mimeType: 'image/png',
    size: 1,
  }
  const parts = copiedEntry(
    sent({ type: 'assistant.parts.appended', messageId: 'm1', parts: [image] }),
    model(),
  )
  expect(JSON.stringify(parts)).not.toContain('own-file')
  expect(JSON.stringify(parts)).toContain('shot.png')
  expect(
    copiedEntry(
      sent({ type: 'approval.responded', approvalId: 'ari_delegate_1', optionId: 'allow' }),
      model(),
    ),
  ).toBeNull()
  const usage = copiedEntry(
    sent({
      type: 'usage.recorded',
      turnId: 'turn',
      inputTokens: 1,
      outputTokens: 1,
      costUsd: -5,
    }),
    model(),
  )
  expect(usage).toMatchObject({ event: { costUsd: null } })
})
