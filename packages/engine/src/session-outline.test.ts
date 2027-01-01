import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Message } from '@ari/contracts/message'
import type { Session } from '@ari/contracts/session'
import { ConversationDatabase } from './conversation-database'
import { finalAssistantText } from './delegation-state'
import type { SessionReadModel } from './projection'
import { forEachOutline, outlineOf } from './session-outline'
import { SessionStore } from './session-store'

let rootDir: string
let stores: SessionStore[]

const session = (id: string): Session => ({
  id,
  projectId: 'project',
  title: id,
  driverKind: 'codex',
  modelId: 'model',
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
})

function open(storage?: 'jsonl'): SessionStore {
  const store = new SessionStore({ rootDir, ...(storage ? { storage } : {}) })
  stores.push(store)
  return store
}

/** Two asked turns whose replies quote the very text a user message is found by. */
async function write(store: SessionStore, id: string): Promise<void> {
  const long = 'x'.repeat(3_000)
  const asks: Pick<Message, 'id' | 'turnId' | 'origin'>[] = [
    { id: 'ask1', turnId: 'turn1' },
    { id: long, turnId: `turn2${long}`, origin: { kind: 'session', sessionId: 'lead' } },
  ]
  await store.append(id, { type: 'session.created', session: session(id) })
  for (const [index, ask] of asks.entries()) {
    const turnId = ask.turnId!
    await store.append(id, { type: 'turn.started', turnId })
    await store.append(id, {
      type: 'user.message.added',
      message: {
        ...ask,
        sessionId: id,
        role: 'user',
        parts: [{ type: 'text', text: 'Hello' }],
        createdAt: 2,
      },
    })
    await store.append(id, {
      type: 'assistant.parts.appended',
      messageId: `reply${index}`,
      parts: [{ type: 'text', text: '{"role":"user"} said the reply' }],
    })
    if (index === 0)
      await store.append(id, {
        type: 'turn.settled',
        turnId,
        stopReason: 'completed',
        errorMessage: null,
      })
  }
  await store.append(id, {
    type: 'input.requested',
    inputId: 'question',
    prompt: 'Which one?',
    choicesJson: null,
  })
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ari-outline-'))
  stores = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(stores.map((store) => store.close()))
  await rm(rootDir, { recursive: true, force: true })
})

it('reads everything a full load does but the messages, without opening the transcript', async () => {
  const writer = open()
  await write(writer, 'one')
  const full = await writer.load('one')
  expect(await writer.loadOutline('one')).toEqual(outlineOf(full))
  await writer.close()

  const transcript = vi.spyOn(ConversationDatabase.prototype, 'get')
  // The second store finds the asks already worked out by the first.
  for (let start = 0; start < 2; start++) {
    const store = open()
    const outline = await store.loadOutline('one')
    expect(outline).toEqual(outlineOf(full))
    expect(outline).not.toHaveProperty('messages')
    expect(outline?.asks).toEqual([
      { turnId: 'turn1' },
      { turnId: full.activeTurnId, origin: { kind: 'session', sessionId: 'lead' } },
    ])
    expect(await store.loadOutline('missing')).toBeNull()
    expect(transcript).not.toHaveBeenCalledWith('one')
    await store.close()
  }
  // It never stands in for the conversation itself.
  const store = open()
  await store.loadOutline('one')
  expect((await store.load('one')).messages).toEqual(full.messages)
  expect(transcript).toHaveBeenCalledWith('one')
})

it('is not out of date when events land after it was read', async () => {
  const writer = open()
  await write(writer, 'one')
  await writer.close()

  const store = open()
  const held = await store.loadOutline('one')
  const before = structuredClone(held)
  const [, , during] = await Promise.all([
    store.append('one', { type: 'input.responded', inputId: 'question', value: 'This' }),
    // Not a saved event yet: streamed text is written a moment later.
    store.append('one', {
      type: 'assistant.parts.appended',
      messageId: 'reply1',
      parts: [{ type: 'text', text: 'more' }],
    }),
    store.loadOutline('one'),
  ])
  expect(held).toEqual(before)
  expect(during).toEqual(outlineOf(await store.load('one')))
  expect(during?.pendingInputs).toEqual([])
  await store.append('one', {
    type: 'user.message.added',
    message: {
      id: 'steer',
      sessionId: 'one',
      turnId: during!.activeTurnId,
      role: 'user',
      parts: [],
      createdAt: 3,
    },
  })
  await store.close()

  // Nothing told the saved asks about that message; their seq gives them away.
  const reopened = open()
  const outline = await reopened.loadOutline('one')
  expect(outline?.asks).toHaveLength(3)
  expect(outline).toEqual(outlineOf(await reopened.load('one')))
})

it('imports a conversation from before SQLite once, and keeps it open', async () => {
  const legacy = open('jsonl')
  await write(legacy, 'one')
  const full = await legacy.load('one')
  expect(await legacy.loadOutline('one')).toEqual(outlineOf(full))
  await legacy.closeJournal('one')
  await legacy.close()

  const saved = vi.spyOn(ConversationDatabase.prototype, 'save')
  const transcript = vi.spyOn(ConversationDatabase.prototype, 'get')
  const store = open()
  expect(await store.loadOutline('one')).toEqual(outlineOf(full))
  expect(saved).toHaveBeenCalledTimes(1)
  transcript.mockClear()
  expect((await store.load('one')).messages).toEqual(full.messages)
  expect(transcript).not.toHaveBeenCalled()
  await store.close()

  expect(await open().loadOutline('one')).toEqual(outlineOf(full))
  expect(saved).toHaveBeenCalledTimes(1)
})

it('skips a session that cannot be read and still walks the others', async () => {
  const writer = open()
  for (const id of ['one', 'broken', 'failing', 'last']) await write(writer, id)
  await writer.close()
  const database = new DatabaseSync(join(rootDir, 'conversations.sqlite'))
  database.prepare("UPDATE conversations SET state_json='{' WHERE id='broken'").run()
  database.close()
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
  const seen: string[] = []
  const rows = ['one', 'broken', 'failing', 'last'].map((id) => ({ id }))
  await forEachOutline(open(), rows, (outline, row) => {
    if (row.id === 'failing') throw new Error('work failed')
    seen.push(outline.session!.id)
  })
  expect(seen).toEqual(['one', 'last'])
  expect(warn).toHaveBeenCalledTimes(2)
})

it('cannot be handed to code that reads what was said', () => {
  const outline = outlineOf({ messages: [] } as unknown as SessionReadModel)
  // @ts-expect-error An outline has no messages.
  expect(() => finalAssistantText(outline, 'turn1', 10)).toThrow()
})

it('knows when the running turn began, without opening the transcript', async () => {
  const writer = open()
  await write(writer, 'one')
  const turnId = 'turn3'
  const began = (await writer.append('one', { type: 'turn.started', turnId, at: 77 })).at
  expect(began).toBe(77)
  expect(await writer.turnStartedAt('one', turnId)).toBe(began)
  await writer.close()

  const transcript = vi.spyOn(ConversationDatabase.prototype, 'get')
  const store = open()
  expect(await store.turnStartedAt('one', turnId)).toBe(began)
  expect(await store.turnStartedAt('one', 'turn1')).toBeNull()
  expect(await store.turnStartedAt('missing', turnId)).toBeNull()
  expect(transcript).not.toHaveBeenCalledWith('one')
})
