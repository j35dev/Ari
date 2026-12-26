// @vitest-environment node
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from '@ari/engine/session-store'
import { DriverRegistry } from '@ari/providers/registry'
import { PairingService } from '@ari/remote-gateway/pairing'
import { ConversationDatabase } from '../../../../packages/engine/src/conversation-database'
import { Engine } from './engine'
import { createRemoteHost } from './remote-host'

/**
 * A phone or another computer that comes back asks for the events after the
 * last one it holds. It must get what a full read would give it, without the
 * host reading the whole conversation.
 */
let root: string
const open: { store: SessionStore; engine: Engine }[] = []
const CALLER = { deviceId: 'phone', projectIds: ['p'] }
const session: Session = {
  id: 's',
  projectId: 'p',
  title: 's',
  driverKind: 'codex',
  modelId: 'm',
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-resume-'))
})
afterEach(async () => {
  vi.restoreAllMocks()
  await close()
  await rm(root, { recursive: true, force: true, maxRetries: 6, retryDelay: 50 })
})
async function close(): Promise<void> {
  for (const { store, engine } of open.splice(0)) {
    await engine.shutdown()
    await store.close()
  }
}
function start() {
  const store = new SessionStore({ rootDir: root })
  const engine = new Engine({ store, registry: new DriverRegistry(), publish: () => undefined })
  open.push({ store, engine })
  const host = createRemoteHost({
    engine,
    store,
    driverKinds: ['codex'],
    defaultPermissionMode: () => 'ask',
    defaultDriverKind: () => 'codex',
    hasProject: async () => true,
    listProjects: async () => [{ id: 'p', name: 'Project' }],
    listModels: async () => [],
    pairing: new PairingService(),
    mintSessionId: () => 'new',
  })
  const phone = async (after: number) => (await host.replay(CALLER, 's', after))!
  const computer = async (afterSeq: number | undefined, throughSeq: number) => {
    const events: JournalEvent[] = []
    const result = await host.replayRange!(
      CALLER,
      's',
      {
        ...(afterSeq === undefined ? {} : { afterSeq }),
        throughSeq,
        signal: new AbortController().signal,
      },
      async (chunk) => {
        events.push(...chunk)
      },
    )
    return { ...result, events }
  }
  return { store, engine, phone, computer }
}
/** The saved rows of the conversation, optionally after damaging the closed database. */
function rows(damage?: (db: DatabaseSync) => void): { id: number; first: number; last: number }[] {
  const db = new DatabaseSync(join(root, 'conversations.sqlite'))
  try {
    damage?.(db)
    return db
      .prepare('SELECT id, first_seq AS first, last_seq AS last FROM conversation_history')
      .all() as { id: number; first: number; last: number }[]
  } finally {
    db.close()
  }
}
function random(seed: number): (below: number) => number {
  let state = seed
  return (below) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0
    return state % below
  }
}
const text = (length: number) => ({
  type: 'assistant.parts.appended' as const,
  messageId: 'reply',
  parts: [{ type: 'text' as const, text: 'x'.repeat(length) }],
})
/** Streamed text and small events, saved after a random number of them. */
async function converse(store: SessionStore, count: number, next = random(1)): Promise<void> {
  await store.append('s', { type: 'session.created', session })
  for (let i = 1; i < count; i++) {
    if (next(4)) await store.append('s', text(1 + next(3000)))
    else await store.append('s', { type: 'session.updated', title: `Title ${i}` })
    if (!next(12)) await store.flush('s')
  }
  await store.flush('s')
}
const seqs = (events: readonly JournalEvent[]) => events.map((event) => event.seq)

describe('resuming a conversation from a cursor', () => {
  it.each([1, 2, 3, 4, 5])('gives exactly what a full read gives (seed %s)', async (seed) => {
    const next = random(seed)
    const { store, engine, phone, computer } = start()
    const count = 150 + next(250)
    await converse(store, count, next)
    const all = await engine.replaySession('s')
    const last = count - 1
    expect(seqs(all)).toEqual(Array.from({ length: count }, (_, seq) => seq))
    const cursors = new Set([0, 1, last - 1, last, last + 1, last + 50])
    for (const row of rows()) {
      cursors.add(row.first)
      cursors.add(row.last)
      cursors.add(Math.floor((row.first + row.last) / 2))
    }
    for (const cursor of cursors) {
      const rest = all.slice(cursor + 1)
      expect(await phone(cursor)).toEqual(rest)
      expect(await computer(cursor, last)).toEqual(
        cursor > last
          ? {
              outcome: 'incomplete',
              seq: cursor,
              reason: 'resume sequence exceeds host history',
              events: [],
            }
          : { outcome: 'complete', seq: last, reason: null, events: rest },
      )
    }
    // A stream that began while the chat grew stops at the point it announced.
    const through = 1 + next(last - 1)
    const from = next(through)
    expect(await computer(from, through)).toMatchObject({
      outcome: 'complete',
      seq: through,
      events: all.slice(from + 1, through + 1),
    })
  })

  it('reads only the rows that hold the missed events, however long the history', async () => {
    const { store, phone, computer } = start()
    await store.append('s', { type: 'session.created', session })
    for (let i = 0; i < 200; i++) {
      await store.append('s', text(10))
      await store.flush('s')
    }
    const read = vi.spyOn(ConversationDatabase.prototype, 'history')
    const rowsRead = async (work: Promise<unknown>) => {
      read.mockClear()
      await work
      const batches = await Promise.all(
        read.mock.results.map((result) => result.value as Promise<unknown[]>),
      )
      return batches.flat().length
    }
    expect(rows().length).toBeGreaterThan(200)
    expect(await rowsRead(phone(200))).toBe(0)
    expect(await rowsRead(phone(197))).toBe(3)
    expect(await rowsRead(computer(200, 200))).toBe(0)
    expect(await rowsRead(computer(197, 200))).toBe(3)
  })

  it('includes events that are not saved yet', async () => {
    const { store, phone, computer } = start()
    await converse(store, 40)
    const saves = vi.spyOn(ConversationDatabase.prototype, 'save')
    for (let i = 0; i < 5; i++) await store.append('s', text(10))
    expect(saves).not.toHaveBeenCalled()
    expect(seqs(await phone(37))).toEqual([38, 39, 40, 41, 42, 43, 44])
    await store.append('s', text(10))
    expect(seqs((await computer(43, 45)).events)).toEqual([44, 45])
  })

  describe('with part of the saved history lost', () => {
    const REMOVE = 'DELETE FROM conversation_history WHERE id=?'
    const DAMAGE = "UPDATE conversation_history SET payload=x'00' WHERE id=?"
    async function lose(sql: string) {
      await converse(start().store, 200)
      await close()
      const saved = rows()
      const lost = saved[Math.floor(saved.length / 2)]!
      rows((db) => db.prepare(sql).run(lost.id))
      return { lost, ...start() }
    }

    it.each([REMOVE, DAMAGE])('still resumes a reader that is past it (%s)', async (sql) => {
      const { lost, phone, computer } = await lose(sql)
      const rest = Array.from({ length: 199 - lost.last }, (_, i) => lost.last + 1 + i)
      expect(seqs(await phone(lost.last))).toEqual(rest)
      const resumed = await computer(lost.last, 199)
      expect(resumed).toMatchObject({ outcome: 'complete', seq: 199 })
      expect(seqs(resumed.events)).toEqual(rest)
      // Only opening the whole conversation needs the lost part, and says so.
      expect(await computer(undefined, 199)).toMatchObject({ outcome: 'incomplete' })
    })

    it('tells a reader before a gap that history is incomplete', async () => {
      const { lost, engine, phone, computer } = await lose(REMOVE)
      const cursor = lost.first - 3
      expect(await computer(cursor, 199)).toMatchObject({
        outcome: 'incomplete',
        seq: lost.first - 1,
        reason: 'journal sequence or event is invalid',
      })
      const all = await engine.replaySession('s')
      expect(await phone(cursor)).toEqual(all.filter((event) => event.seq > cursor))
    })

    it('fails a reader before a damaged row', async () => {
      const { lost, phone, computer } = await lose(DAMAGE)
      const cursor = lost.first - 3
      const resumed = await computer(cursor, 199)
      expect(resumed).toMatchObject({
        outcome: 'incomplete',
        reason: 'journal could not be read completely',
      })
      expect(resumed.seq).toBe(resumed.events.at(-1)?.seq ?? cursor)
      await expect(phone(cursor)).rejects.toThrow()
    })
  })

  describe('from a conversation kept by an older release', () => {
    async function legacy(order: number[]): Promise<void> {
      const line = (seq: number) =>
        JSON.stringify({
          ...(seq === 0 ? { type: 'session.created', session } : text(1000)),
          sessionId: 's',
          seq,
          at: seq + 1,
        })
      await mkdir(join(root, 's'))
      await writeFile(join(root, 's', 'journal.0000.jsonl'), order.map(line).join('\n') + '\n')
    }
    const range = (from: number, to: number) =>
      Array.from({ length: to - from + 1 }, (_, i) => from + i)

    it('imports it and resumes', async () => {
      await legacy(range(0, 400))
      const { phone, computer } = start()
      expect(seqs((await computer(390, 400)).events)).toEqual(range(391, 400))
      expect(seqs(await phone(395))).toEqual(range(396, 400))
    })

    it.each([
      ['skips events', [...range(0, 150), ...range(200, 400)]],
      ['repeats events', [...range(0, 300), ...range(150, 280)]],
      ['repeats events and goes on', [...range(0, 300), ...range(150, 280), ...range(301, 500)]],
    ])('gives a phone what a full read gives when it %s', async (_name, order) => {
      await legacy(order)
      const { engine, phone } = start()
      const all = await engine.replaySession('s')
      expect(seqs(all)).toEqual(order)
      expect(rows().length).toBeGreaterThan(2)
      const held = (events: JournalEvent[]) => [...new Set(seqs(events))].sort((a, b) => a - b)
      for (const cursor of [0, 100, 149, 150, 175, 260, 279, 280, 290, 299, 300, 320, 399])
        expect(held(await phone(cursor))).toEqual(held(all.filter((event) => event.seq > cursor)))
    })
  })
})
