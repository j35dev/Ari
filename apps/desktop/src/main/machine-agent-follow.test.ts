// @vitest-environment node
import { expect, it, vi } from 'vitest'
import { MAX_AGENT_EVENTS_WAIT_MS, REMOTE_PARENT_ID } from '@ari/contracts/remote'
import { MachineAgentFollower, type FollowHost } from './machine-agent-follow'
import { TIMEOUT_MS } from './machines-network'

type Answer = { events: unknown[]; last: number; more: boolean }
const note = (seq: number) => ({
  type: 'coordination.updated',
  seq,
  at: 1,
  sessionId: 'there',
  message: {
    messageId: `note-${seq}`,
    senderSessionId: 'there',
    recipientSessionId: REMOTE_PARENT_ID,
    text: `Note ${seq}`,
    createdAt: 1,
    status: 'consumed',
    turnId: null,
    consumedAt: 1,
  },
})

/** An agent that works, on a machine that answers with what `events` makes up. */
function follow(events: (after: number) => Answer, more: Partial<FollowHost> = {}) {
  const session = { id: 'sess_child', machine: { id: 'machine', name: 'sandbox' } }
  const model = { session, activeTurnId: 'turn_1', queuedMessages: [], messages: [] }
  const asked = vi.fn(async (_session: unknown, after: number) => events(after))
  const host = {
    store: {
      loadExisting: async () => model,
      openJournal: async () => ({ async *readByChunk() {} }),
    },
    connected: () => true,
    events: asked,
    tell: vi.fn(async () => undefined),
    heard: vi.fn(),
    lost: vi.fn(),
    ...more,
  }
  const follower = new MachineAgentFollower(host as unknown as FollowHost)
  follower.follow(session.id)
  return { host, asked, follower, id: session.id }
}

it('asks for news with time to spare before this PC gives up on an answer', () => {
  expect(MAX_AGENT_EVENTS_WAIT_MS).toBeLessThan(TIMEOUT_MS - 3_000)
})

it.each([
  ['says there is more and sends nothing', (after: number) => ({ events: [], last: after, more: true })],
  ['counts on and sends nothing', (after: number) => ({ events: [], last: after + 1, more: true })],
  ['answers at once without news', (after: number) => ({ events: [], last: after, more: false })],
  ['sends what is no entry', (after: number) => ({ events: [{}], last: after + 1, more: true })],
])('does not ask in a loop when a machine %s', async (_what, events) => {
  const { asked, follower } = follow(events)
  await new Promise((resolve) => setTimeout(resolve, 400))
  expect(asked.mock.calls.length).toBeLessThanOrEqual(2)
  await follower.close()
})

it('stops listening to an agent that turns to its parent again and again, until it is written to', async () => {
  const { host, follower, id } = follow((after) => ({
    events: [note(after + 1)],
    last: after + 1,
    more: true,
  }))
  const told = host.tell as unknown as { mock: { calls: [unknown, string][] } }
  await vi.waitFor(() => expect(told.mock.calls.at(-1)?.[1]).toContain('Ari stopped listening'))
  const times = told.mock.calls.length
  expect(times).toBe(26)
  follower.follow(id)
  await new Promise((resolve) => setTimeout(resolve, 50))
  expect(told.mock.calls).toHaveLength(times)
  follower.listen(id)
  follower.follow(id)
  await vi.waitFor(() => expect(told.mock.calls.length).toBeGreaterThan(times))
  await follower.close()
})

it('can be stopped while a message waits for the parent, which may be deleting the agent', async () => {
  const tell = vi.fn(() => new Promise<void>(() => undefined))
  const { follower, id } = follow((after) => ({ events: [note(after + 1)], last: after + 1, more: false }), {
    tell,
  })
  await vi.waitFor(() => expect(tell).toHaveBeenCalled())
  await follower.stop(id)
})

it('says that an agent is out of reach when its entries cannot be kept', async () => {
  const { host, follower } = follow((after) => ({ events: [note(after + 1)], last: after + 1, more: false }), {
    tell: () => Promise.reject(new Error('disk full')),
  })
  await vi.waitFor(() => expect(host.lost).toHaveBeenCalled())
  expect(host.heard).not.toHaveBeenCalled()
  await follower.close()
})
