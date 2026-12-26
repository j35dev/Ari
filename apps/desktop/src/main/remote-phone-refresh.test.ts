// @vitest-environment node
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessagePart } from '@ari/contracts/message'
import type { UnstampedEvent } from '@ari/engine/projection'
import { SessionStore } from '@ari/engine/session-store'
import { DriverRegistry } from '@ari/providers/registry'
import { PairingService } from '@ari/remote-gateway/pairing'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import {
  applyEvents,
  fromSnapshot,
  readSnapshot,
  type StreamedEvent,
  type Transcript,
  type TranscriptSnapshot,
  type TranscriptUpdate,
} from '../../../mobile/src/lib/transcript'
import { Engine } from './engine'
import { createRemoteHost } from './remote-host'

const CALLER: RemoteCaller = { deviceId: 'dev_phone', projectIds: ['proj_1'] }
const ID = 'sess_1'
const cleanups: (() => Promise<unknown>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup()
})

/** What crosses the network: JSON, so nothing the desktop keeps is shared with the phone. */
const wire = <T>(value: T): T => JSON.parse(JSON.stringify(value)) as T

/** A desktop with one session in a real store, answering through the real remote host. */
async function desktop() {
  const root = await mkdtemp(join(tmpdir(), 'ari-phone-refresh-'))
  cleanups.push(() => rm(root, { recursive: true, force: true }))
  const store = new SessionStore({ rootDir: root })
  cleanups.push(() => store.close())
  const engine = new Engine({
    store,
    registry: new DriverRegistry(),
    publish: () => undefined,
    resolveWorkspace: async () => root,
    git: { captureCheckpoint: async () => ({ ok: true, value: null }) },
  })
  cleanups.push(() => engine.shutdown())
  const replaySession = vi.spyOn(engine, 'replaySession')
  const host = createRemoteHost({
    engine,
    store,
    driverKinds: ['claude'],
    defaultPermissionMode: () => 'ask',
    defaultDriverKind: () => 'claude',
    hasProject: async () => true,
    listProjects: async () => [{ id: 'proj_1', name: 'Ari' }],
    listModels: async () => [],
    pairing: new PairingService({ projectIds: () => ['proj_1'] }),
    mintSessionId: () => 'sess_new',
  } as Parameters<typeof createRemoteHost>[0])
  const add = (event: UnstampedEvent): Promise<JournalEvent> => store.append(ID, event)
  const get = async (params: object): Promise<TranscriptSnapshot | TranscriptUpdate> =>
    wire(
      (await host.query(CALLER, 'session.get', { sessionId: ID, ...params })) as
        TranscriptSnapshot | TranscriptUpdate,
    )
  await add({
    type: 'session.created',
    session: {
      id: ID,
      projectId: 'proj_1',
      title: 'A chat',
      driverKind: 'claude',
      modelId: null,
      permissionMode: 'ask',
      status: 'idle',
      createdAt: 1,
      updatedAt: 1,
    },
  })
  return { store, host, add, get, replaySession }
}
type Desktop = Awaited<ReturnType<typeof desktop>>

/** The phone's copy, read and followed as `useTranscript` does. */
class Phone {
  held: Transcript | null = null
  recent: StreamedEvent[] = []
  pages = 0
  updates = 0
  constructor(private readonly get: Desktop['get']) {}
  async read(during: () => Promise<void> = async () => undefined): Promise<void> {
    const snapshot = await readSnapshot(async (known) => {
      const answer = await this.get({ limit: 40, ...known })
      if ('events' in answer) this.updates++
      else this.pages++
      // The stream goes on while the answer is on its way.
      await during()
      return answer
    }, this.held)
    this.held = fromSnapshot(snapshot!, this.held, this.recent)
  }
  stream(events: StreamedEvent[]): void {
    if (this.held === null || events.length === 0) return
    this.recent.push(...events)
    this.held = applyEvents(this.held, events).transcript
  }
}

/**
 * The frames whose loss the phone can notice and a page makes up for: newer
 * than its copy, followed by another, and not about a message so far back that
 * the page leaves it out, which keeps what it missed as it always did.
 */
function losable(held: Transcript, flying: StreamedEvent[]): StreamedEvent[] {
  return flying.slice(0, -1).filter(({ seq, event }) => {
    const { messageId } = event as { messageId?: string }
    const at = held.messages.findIndex((message) => message.id === messageId)
    return seq > held.seq && (at < 0 || held.messages.length - at <= 20)
  })
}

/** The phone holds exactly what reading the whole session afresh would give it. */
async function expectFresh(phone: Phone, get: Desktop['get']): Promise<void> {
  const all = (await get({})) as TranscriptSnapshot
  const held = phone.held!
  const fresh = fromSnapshot(all, null)
  expect(wire(held)).toEqual(
    wire({ ...fresh, messages: fresh.messages.slice(held.earlier), earlier: held.earlier }),
  )
}

const text = (value: string, more: object = {}): MessagePart => ({
  type: 'text',
  text: value,
  ...more,
})
const said = (id: string, value: string): UnstampedEvent => ({
  type: 'user.message.added',
  message: {
    id,
    sessionId: ID,
    turnId: null,
    role: 'user',
    parts: [text(value)],
    createdAt: 1,
  },
})
const replied = (messageId: string, ...parts: MessagePart[]): UnstampedEvent => ({
  type: 'assistant.parts.appended',
  messageId,
  parts,
})

/** Repeatable randomness, so a failing seed can be run again. */
function random(seed: number) {
  const next = (): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
    return seed / 0x7fffffff
  }
  const below = (count: number): number => Math.floor(next() * count)
  return { below, chance: (share: number) => next() < share }
}

/** One more thing a session can do, chosen at random; it stays a session that could happen. */
function happenings({ below, chance }: ReturnType<typeof random>) {
  let ids = 0
  let turn: string | null = null
  const replies: string[] = []
  const calls: { reply: string; callId: string }[] = []
  const queue: string[] = []
  const asked: string[] = []
  const words = (): string => 'the phone keeps its copy '.slice(0, 1 + below(24))
  return (): UnstampedEvent => {
    const id = `${++ids}`
    if (turn === null && chance(0.4)) return { type: 'turn.started', turnId: (turn = `turn_${id}`) }
    const reply = replies.at(-1)
    switch (below(16)) {
      case 0:
        return said(`user_${id}`, words())
      case 1:
        replies.push(`reply_${id}`)
        return replied(`reply_${id}`, text(words(), chance(0.5) ? { streamId: 'a' } : {}))
      case 2: {
        if (reply === undefined) break
        const call = { reply, callId: `call_${id}` }
        calls.push(call)
        return replied(reply, {
          type: 'tool-call',
          callId: call.callId,
          name: 'Read',
          argsJson: JSON.stringify({ path: words() }),
        })
      }
      case 3:
      case 4: {
        // A result may come late, twice, or for a reply that is no longer the last.
        const call = calls[below(calls.length)]
        if (call === undefined) break
        return replied(call.reply, {
          type: 'tool-result',
          callId: call.callId,
          resultJson: JSON.stringify(words()),
          isError: chance(0.1),
          ...(chance(0.5) ? { isPartial: true } : {}),
        })
      }
      case 5: {
        const call = calls[below(calls.length)]
        if (call === undefined) break
        // A provider announces a call again once its input is known.
        return replied(call.reply, {
          type: 'tool-call',
          callId: call.callId,
          name: 'Read',
          argsJson: JSON.stringify({ path: words(), again: true }),
        })
      }
      case 6: {
        const last = turn
        if (last === null) break
        turn = null
        return {
          type: 'turn.settled',
          turnId: last,
          stopReason: chance(0.8) ? 'completed' : 'interrupted',
          errorMessage: null,
        }
      }
      case 7:
        queue.push(`queued ${id}`)
        return { type: 'message.enqueued', text: `queued ${id}`, attachments: [] }
      case 8: {
        const next = queue.splice(below(queue.length), 1)[0]
        if (next === undefined) break
        return { type: 'message.dequeued', text: next, attachments: [] }
      }
      case 9:
        asked.push(id)
        return {
          type: 'approval.requested',
          approvalId: id,
          toolName: 'Bash',
          summaryJson: '{}',
          options: [],
        }
      case 10: {
        const approvalId = asked.pop()
        if (approvalId === undefined) break
        return { type: 'approval.responded', approvalId }
      }
      case 11:
        return {
          type: 'background.task.updated',
          taskId: `agent_${below(4)}`,
          kind: chance(0.8) ? 'subagent' : 'shell',
          label: words(),
          status: chance(0.5) ? 'running' : 'completed',
        }
      case 12:
        return { type: 'session.updated', title: `Title ${id}`, archived: chance(0.2) }
      case 13:
        return {
          type: 'session.status.changed',
          from: 'idle',
          to: chance(0.5) ? 'running' : 'idle',
          reason: null,
        }
    }
    if (reply === undefined) return said(`user_${id}`, words())
    return replied(
      reply,
      chance(0.3)
        ? { type: 'thinking', text: words(), streamId: 'b' }
        : text(words(), chance(0.5) ? { streamId: 'a', replace: chance(0.1) } : {}),
    )
  }
}

describe('a phone that reads only what is newer', () => {
  it.each(Array.from({ length: 12 }, (_, seed) => seed + 1))(
    'holds what a fresh read gives, whatever the session and the connection did (seed %i)',
    async (seed) => {
      const { store, add, get } = await desktop()
      const { below, chance } = random(seed)
      const happen = happenings({ below, chance })
      const phone = new Phone(get)
      let flying: StreamedEvent[] = []
      let online = true
      let expected = 1
      cleanups.push(async () => stop())
      const stop = store.subscribe((event) => {
        if (online) flying.push(wire({ seq: event.seq, event }))
      })
      const arrive = (count = flying.length): void => phone.stream(flying.splice(0, count))
      const more = async (count: number): Promise<void> => {
        for (let left = count; left > 0; left--) await add(happen())
      }
      await more(below(120))
      flying = []
      await phone.read()
      for (let step = 0; step < 60; step++) {
        await more(1 + below(12))
        if (chance(0.1)) {
          // The connection drops: what was on its way is lost, and so is what follows.
          online = false
          flying = []
          await more(below(30))
          online = true
          await phone.read()
        } else if (chance(0.15) && losable(phone.held!, flying).length > 0) {
          // One frame never arrives, though the connection stays.
          const some = losable(phone.held!, flying)
          const lost = some[below(some.length)]
          flying = flying.filter((frame) => frame !== lost)
          arrive()
          expect(phone.held!.whole).toBe(false)
          expected++
          await phone.read()
        } else if (chance(0.5)) arrive(below(flying.length + 1))
        if (chance(0.4))
          await phone.read(async () => {
            await more(below(6))
            arrive(below(flying.length + 1))
          })
        if (chance(0.5)) {
          arrive()
          await phone.read()
          await expectFresh(phone, get)
        }
      }
      arrive()
      await phone.read()
      await expectFresh(phone, get)
      // Only the first read and a missed frame are worth a page; anything else is the old cost back.
      expect(phone.pages).toBe(expected)
      expect(phone.updates).toBeGreaterThan(20)
    },
  )

  it('files a reply streamed after opening mid-turn under the turn in progress', async () => {
    const { add, get } = await desktop()
    await add({ type: 'turn.started', turnId: 'turn_1' })
    const phone = new Phone(get)
    await phone.read()
    const event = await add(replied('reply_1', text('Hello')))
    phone.stream([wire({ seq: event.seq, event })])
    expect(phone.held!.messages[0]!.turnId).toBe('turn_1')
    await phone.read()
    expect(phone).toMatchObject({ pages: 1, updates: 1 })
  })

  it('reads a page once the desktop lost its last events and wrote others in their place', async () => {
    const before = await desktop()
    const after = await desktop()
    for (const { add } of [before, after]) {
      await add(said('user_1', 'Go on'))
      await add(replied('reply_1', text('One')))
    }
    const phone = new Phone((params) => current.get(params))
    let current = before
    await before.add(replied('reply_1', text(' and two')))
    await phone.read()
    current = after
    await after.add(replied('reply_1', text(' or three')))
    await after.add(replied('reply_1', text(', or four')))
    await phone.read()
    expect(phone).toMatchObject({ pages: 2, updates: 1 })
    await expectFresh(phone, after.get)
  })

  it('sends neither messages nor history to a phone that holds everything', async () => {
    const { add, get, replaySession } = await desktop()
    for (let index = 0; index < 50; index++) await add(said(`user_${index}`, 'x'.repeat(2000)))
    const phone = new Phone(get)
    await phone.read()
    const kept = phone.held!.messages
    const answer = await get({ limit: 40, known: phone.held!.seq })
    expect(answer).toMatchObject({ events: [], seq: phone.held!.seq })
    expect(answer).not.toHaveProperty('messages')
    expect(JSON.stringify(answer).length).toBeLessThan(2000)
    expect(replaySession).not.toHaveBeenCalled()
    await phone.read()
    phone.held!.messages.forEach((message, index) => expect(message).toBe(kept[index]))
  })

  it('sends the page when the phone is ahead, too far behind, or missing too much text', async () => {
    const { add, get } = await desktop()
    await add(said('user_1', 'Go on'))
    const start = ((await get({ limit: 40 })) as TranscriptSnapshot).seq
    const page = async (known: number): Promise<boolean> =>
      'messages' in (await get({ limit: 40, known }))
    expect(await page(start + 1)).toBe(true)
    expect(await page(start)).toBe(false)
    await add(replied('reply_1', text('x'.repeat(600_000))))
    expect(await page(start)).toBe(true)
    expect(await page(start + 1)).toBe(false)
    for (let index = 0; index < 2001; index++) await add(replied('reply_2', text('y')))
    expect(await page(start + 1)).toBe(true)
    expect(await page(start + 2)).toBe(false)
  })
})
