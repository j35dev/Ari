import { mkdtemp, readFile, readdir, rm, appendFile, copyFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { Worker } from 'node:worker_threads'
import { gzipSync } from 'node:zlib'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@ari/contracts/session'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessagePart } from '@ari/contracts/message'
import { SessionStore } from './session-store'
import { Journal } from './journal'
import { projectEvents } from './projection'
import { ConversationDatabase } from './conversation-database'

let rootDir: string
let stores: SessionStore[]
const session: Session = {
  id: 'conversation_test',
  projectId: 'project',
  title: 'Saved conversation',
  driverKind: 'codex',
  modelId: 'model',
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}
function createStore(storage?: 'jsonl'): SessionStore {
  const store = new SessionStore({ rootDir, ...(storage ? { storage } : {}) })
  stores.push(store)
  return store
}
async function createTurn(store: SessionStore): Promise<void> {
  await store.append(session.id, { type: 'session.created', session })
  await store.append(session.id, { type: 'turn.started', turnId: 'turn1' })
  await store.append(session.id, {
    type: 'user.message.added',
    message: {
      id: 'user1',
      sessionId: session.id,
      turnId: 'turn1',
      role: 'user',
      parts: [{ type: 'text', text: 'Hello' }],
      createdAt: 2,
    },
  })
}
beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ari-conversations-'))
  stores = []
})
afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all(stores.map((store) => store.close()))
  await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('SQLite conversations', () => {
  it('does not create files while checking or listing a new installation', async () => {
    const store = createStore()
    expect(await store.loadExisting('missing')).toBeNull()
    expect(await store.listSessions()).toEqual([])
    expect(await readdir(rootDir)).toEqual([])
  })

  it.each(['sqlite', 'jsonl'] as const)(
    'deletes an unopened archived conversation without loading its transcript (%s)',
    async (storage) => {
      const writer = createStore(storage === 'jsonl' ? 'jsonl' : undefined)
      await createTurn(writer)
      await writer.append(session.id, { type: 'session.updated', archived: true })
      await writer.closeJournal(session.id)
      await writer.close()

      const databaseRead = vi.spyOn(ConversationDatabase.prototype, 'get')
      const journalRead = vi.spyOn(Journal.prototype, 'readByChunk')
      const store = createStore()
      expect(await store.destroyArchived(session.id)).toBe(true)
      expect(databaseRead).not.toHaveBeenCalled()
      expect(journalRead).not.toHaveBeenCalled()
      expect(await store.listSessions()).toEqual([])
      if (storage === 'jsonl') expect(await readdir(rootDir)).toEqual([])
    },
  )

  it('reopens complete messages and resumes the exact provider context without replaying history', async () => {
    const store = createStore()
    await createTurn(store)
    await store.append(session.id, { type: 'session.ref.observed', ref: 'provider-thread' })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'thinking', text: 'Reasoning' }],
    })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'Hello ' }],
    })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'again' }],
    })
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    const expected = await store.load(session.id)
    await store.close()
    const reader = createStore()
    const replay = vi.spyOn(Journal.prototype, 'readAll')
    expect(await reader.load(session.id)).toEqual(expected)
    expect(replay).not.toHaveBeenCalled()
    expect((await reader.load(session.id)).providerSessionId).toBe('provider-thread')
    expect((await reader.listSessions())[0]?.messageCount).toBe(2)
    expect(await readdir(rootDir)).not.toContain(session.id)
  })

  it('saves a partial stream on close and preserves sequence-perfect remote replay', async () => {
    const store = createStore()
    const observed: JournalEvent[] = []
    store.subscribe((event) => observed.push(event))
    await createTurn(store)
    for (let n = 0; n < 50; n++)
      await store.append(session.id, {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [{ type: 'text', text: `${n},` }],
      })
    await store.close()
    const reader = createStore()
    const entries = await (await reader.openJournal(session.id)).readAll()
    const replayed = entries.flatMap((entry) => (entry.kind === 'value' ? [entry.value] : []))
    expect(replayed).toEqual(observed)
    expect(replayed.map((event) => event.seq)).toEqual(replayed.map((_, index) => index))
    expect(await reader.load(session.id)).toEqual(projectEvents(replayed))
  })

  it.each(['sqlite', 'jsonl'] as const)(
    'still tells a turn that Ari cut off from one that was stopped after a reopening (%s)',
    async (storage) => {
      for (const cutOff of [true, undefined]) {
        const reopen = () => createStore(storage === 'jsonl' ? 'jsonl' : undefined)
        const writer = reopen()
        const id = `${session.id}_${String(cutOff)}`
        await writer.append(id, { type: 'session.created', session: { ...session, id } })
        await writer.append(id, { type: 'turn.started', turnId: 'turn1' })
        await writer.append(id, {
          type: 'turn.settled',
          turnId: 'turn1',
          stopReason: 'interrupted',
          errorMessage: null,
          ...(cutOff ? { cutOff } : {}),
        })
        await writer.close()
        expect((await reopen().load(id)).lastTurn?.cutOff).toBe(cutOff)
      }
    },
  )

  it('reopens queued work, approval choices, usage and provider switches', async () => {
    const store = createStore()
    await createTurn(store)
    await store.append(session.id, {
      type: 'message.enqueued',
      text: 'Follow up',
      attachments: [],
      held: true,
      origin: { kind: 'human' },
    })
    await store.append(session.id, {
      type: 'approval.requested',
      approvalId: 'approval1',
      toolName: 'shell',
      summaryJson: '{}',
      options: [{ optionId: 'allow', kind: 'allow_once', name: 'Allow' }],
    })
    await store.append(session.id, { type: 'session.ref.observed', ref: 'old-thread' })
    await store.append(session.id, {
      type: 'session.provider.switched',
      driverKind: 'claude',
      modelId: 'new-model',
      effort: 'high',
      afterTurnId: 'turn1',
      afterMessageId: null,
    })
    await store.append(session.id, {
      type: 'usage.recorded',
      inputTokens: 123,
      outputTokens: 12,
      cachedInputTokens: 0,
      costUsd: 0.01,
    })
    const expected = await store.load(session.id)
    await store.close()
    const reader = createStore()
    expect(await reader.load(session.id)).toEqual(expected)
    expect((await reader.load(session.id)).providerSessionId).toBeNull()
    expect((await reader.usageSummary()).totals.inputTokens).toBe(123)
  })

  it('imports a legacy conversation once without rewriting its original journal', async () => {
    const legacy = createStore('jsonl')
    await createTurn(legacy)
    await legacy.append(session.id, { type: 'session.ref.observed', ref: 'legacy-thread' })
    await legacy.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'Saved before upgrade' }],
    })
    await legacy.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    const expected = await legacy.load(session.id)
    await legacy.closeJournal(session.id)
    const path = join(rootDir, session.id, 'journal.0000.jsonl')
    const original = await readFile(path, 'utf8')
    const store = createStore()
    expect((await store.listSessions()).map((row) => row.id)).toEqual([session.id])
    expect(await store.load(session.id)).toEqual(expected)
    await store.append(session.id, { type: 'session.updated', title: 'After upgrade' })
    expect(await readFile(path, 'utf8')).toBe(original)
    await store.close()
    expect((await createStore().load(session.id)).session?.title).toBe('After upgrade')
  })

  it.each(['sqlite', 'jsonl'] as const)(
    'shows an Aria chat saved under a generated title as Aria, and keeps what was saved (%s)',
    async (storage) => {
      const aria = { ...session, projectId: 'helm', title: 'New session' }
      const old = createStore(storage === 'jsonl' ? 'jsonl' : undefined)
      await old.append(aria.id, { type: 'session.created', session: aria })
      await old.append(aria.id, { type: 'session.updated', title: 'Fix the flaky build' })
      await old.append(aria.id, {
        type: 'usage.recorded',
        inputTokens: 5,
        outputTokens: 1,
        costUsd: null,
      })
      await old.closeJournal(aria.id)
      await old.close()
      // As an earlier version saved them: the generated title in every derived copy.
      const stale = (json: string): string =>
        json.replaceAll('"title":"Aria"', '"title":"Fix the flaky build"')
      if (storage === 'sqlite') {
        const raw = new DatabaseSync(join(rootDir, 'conversations.sqlite'))
        const row = raw.prepare('SELECT state_json,index_json FROM conversations').get() as {
          state_json: string
          index_json: string
        }
        raw
          .prepare('UPDATE conversations SET state_json=?,index_json=?')
          .run(stale(row.state_json), stale(row.index_json))
        raw.close()
      } else {
        const path = join(rootDir, aria.id, 'index.json')
        await writeFile(path, stale(await readFile(path, 'utf8')))
      }

      const store = createStore()
      expect((await store.listSessions()).map((row) => row.title)).toEqual(['Aria'])
      expect((await store.usageSummary()).rows.map((row) => row.title)).toEqual(['Aria'])
      expect((await store.loadOutline(aria.id))?.session?.title).toBe('Aria')
      expect((await store.load(aria.id)).session?.title).toBe('Aria')
      const history: unknown[] = []
      for await (const chunk of (await store.openJournal(aria.id)).readByChunk())
        for (const entry of chunk) if (entry.kind === 'value') history.push(entry.value)
      expect(history).toContainEqual(
        expect.objectContaining({ type: 'session.updated', title: 'Fix the flaky build' }),
      )
    },
  )

  it('batches and compresses stream history while storing one current row per message', async () => {
    const store = createStore()
    await createTurn(store)
    for (let n = 0; n < 100; n++)
      await store.append(session.id, {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [{ type: 'text', text: 'A streamed word. ' }],
      })
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    await store.close()
    const db = new DatabaseSync(join(rootDir, 'conversations.sqlite'), { readOnly: true })
    try {
      expect(db.prepare('SELECT count(*) AS n FROM conversation_messages').get()?.n).toBe(2)
      expect(
        Number(db.prepare('SELECT count(*) AS n FROM conversation_history').get()?.n),
      ).toBeLessThan(15)
      expect(
        Number(
          db.prepare('SELECT sum(length(payload)) AS bytes FROM conversation_history').get()?.bytes,
        ),
      ).toBeLessThan(100 * 100)
    } finally {
      db.close()
    }
  })

  it('preserves a legacy torn tail and excludes records from another conversation during import', async () => {
    const legacy = createStore('jsonl')
    await createTurn(legacy)
    await legacy.closeJournal(session.id)
    const path = join(rootDir, session.id, 'journal.0000.jsonl')
    await appendFile(
      path,
      JSON.stringify({
        type: 'session.updated',
        sessionId: 'other',
        seq: 3,
        at: 3,
        permissionMode: 'full',
      }) + '\n{torn',
    )
    const original = await readFile(path, 'utf8')
    const store = createStore()
    expect((await store.load(session.id)).session?.permissionMode).toBe('ask')
    expect(store.replayDiagnostics(session.id).rejectedCount).toBe(2)
    expect(await readFile(path, 'utf8')).toBe(original)
  })

  it('refuses to migrate missing legacy segments rather than saving incomplete history', async () => {
    const legacy = createStore('jsonl')
    await createTurn(legacy)
    await legacy.closeJournal(session.id)
    await writeFile(join(rootDir, session.id, 'journal.0002.jsonl'), '')
    await expect(createStore().load(session.id)).rejects.toThrow('segment gap')
    expect(await readdir(rootDir)).not.toContain('conversations.sqlite')
  })

  it('retries a control transition whose database commit fails once before publishing it', async () => {
    const store = createStore()
    const saves = vi
      .spyOn(ConversationDatabase.prototype, 'save')
      .mockRejectedValueOnce(new Error('Disk unavailable'))
    // Published only once it is saved: the failed attempt and the retry.
    const savesWhenPublished: number[] = []
    store.subscribe(() => savesWhenPublished.push(saves.mock.calls.length))
    await store.append(session.id, { type: 'session.created', session })
    expect(savesWhenPublished).toEqual([2])
    await store.close()
    expect((await createStore().loadExisting(session.id))?.session?.title).toBe(session.title)
  })

  it('keeps a session working through failed saves and writes every lost batch later', async () => {
    const store = createStore()
    await createTurn(store)
    // Called below with the database instance as its receiver.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const save = ConversationDatabase.prototype.save
    let failing = true
    const saves = vi.spyOn(ConversationDatabase.prototype, 'save').mockImplementation(function (
      this: ConversationDatabase,
      commit,
    ) {
      return failing ? Promise.reject(new Error('Disk full')) : save.call(this, commit)
    })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'Kept ' }],
    })
    // A turn still settles while every save fails.
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    expect((await store.load(session.id)).activeTurnId).toBeNull()
    failing = false
    // The background retry writes the batch that failed, without another append.
    const calls = saves.mock.calls.length
    await expect.poll(() => saves.mock.calls.length, { timeout: 5000 }).toBeGreaterThan(calls)
    await store.flush(session.id)
    // And later events save normally: the failure is not sticky.
    await store.append(session.id, { type: 'session.updated', title: 'After the outage' })
    const expected = await store.load(session.id)
    await store.close()
    const reader = createStore()
    expect(await reader.load(session.id)).toEqual(expected)
    expect((await reader.load(session.id)).messages.at(-1)?.parts).toEqual([
      { type: 'text', text: 'Kept ' },
    ])
  })

  it('restarts the database worker after it crashes', async () => {
    const store = createStore()
    await createTurn(store)
    await store.close()
    const database = new ConversationDatabase(join(rootDir, 'conversations.sqlite'))
    try {
      // The first request reaches a worker that dies before answering.
      vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker) {
        void this.terminate()
      })
      await expect(database.list()).rejects.toThrow('worker exited')
      expect((await database.list()).map((row) => row.id)).toEqual([session.id])
    } finally {
      await database.close()
    }
  })

  it('lists every other conversation when one index row is unreadable', async () => {
    const store = createStore()
    await createTurn(store)
    await store.append('other', { type: 'session.created', session: { ...session, id: 'other' } })
    await store.close()
    const raw = new DatabaseSync(join(rootDir, 'conversations.sqlite'))
    raw.prepare('UPDATE conversations SET index_json=? WHERE id=?').run('null', 'other')
    raw.close()
    const reader = createStore()
    expect((await reader.listSessions()).map((row) => row.id)).toEqual([session.id])
    expect((await reader.usageSummary()).rows).toEqual([])
  })

  it('reads the stored index rows once, however often the sidebar and a turn list them', async () => {
    const writer = createStore()
    for (const id of ['first', 'second', 'third'])
      await writer.append(id, { type: 'session.created', session: { ...session, id } })
    await writer.close()
    const list = vi.spyOn(ConversationDatabase.prototype, 'list')
    const store = createStore()
    await Promise.all([store.listSessions(), store.listSessions(), store.usageSummary()])
    for (let n = 0; n < 5; n++) {
      await store.append('second', {
        type: 'assistant.parts.appended',
        messageId: `assistant${n}`,
        parts: [{ type: 'text', text: `Part ${n}` }],
      })
      const row = (await store.listSessions()).find((entry) => entry.id === 'second')
      expect(row).toMatchObject({ messageCount: n + 1, lastMessagePreview: `Part ${n}` })
    }
    await store.append('fourth', {
      type: 'session.created',
      session: { ...session, id: 'fourth', parentSessionId: 'second', rootSessionId: 'second' },
    })
    expect((await store.listSessions()).map((row) => row.id)).toContain('fourth')
    expect(list).toHaveBeenCalledTimes(1)
  })

  it('lists exactly what a new store reads after any order of changes and failed saves', async () => {
    const legacy = createStore('jsonl')
    const ids = ['legacy1', 'legacy2', 'legacy3']
    let now = 1
    for (const id of ids) {
      await legacy.append(id, {
        type: 'session.created',
        session: { ...session, id, updatedAt: ++now },
      })
      await legacy.closeJournal(id)
    }
    // Repeatable: a failure names a step that fails again on the next run.
    let seed = 7
    const random = (below: number): number => {
      seed = (Math.imul(seed, 1103515245) + 12345) >>> 0
      return (seed >>> 8) % below
    }
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const save = ConversationDatabase.prototype.save
    let failing = false
    vi.spyOn(ConversationDatabase.prototype, 'save').mockImplementation(function (
      this: ConversationDatabase,
      commit,
    ) {
      return failing && !commit.import
        ? Promise.reject(new Error('disk full'))
        : save.call(this, commit)
    })
    const store = createStore()
    for (let step = 0; step < 90; step++) {
      failing = step % 5 !== 4 && random(4) === 0
      const id = ids[random(ids.length)]
      const action = random(9)
      now++
      if (!id || action === 0) {
        const created = `new${step}`
        await store.append(created, {
          type: 'session.created',
          session: { ...session, id: created, createdAt: now, updatedAt: now },
        })
        ids.push(created)
      } else if (action === 1)
        await store.append(id, {
          type: 'user.message.added',
          at: now,
          message: {
            id: `user${step}`,
            sessionId: id,
            turnId: null,
            role: 'user',
            parts: [{ type: 'text', text: `Prompt ${step}` }],
            createdAt: now,
          },
        })
      else if (action === 2 || action === 3)
        await store.append(id, {
          type: 'assistant.parts.appended',
          at: now,
          messageId: `assistant${random(3)}`,
          parts: [{ type: 'text', text: `Reply ${step}` }],
        })
      else if (action === 4)
        await store.append(id, { type: 'session.updated', at: now, title: `Title ${step}` })
      else if (action === 5)
        await store.append(id, { type: 'session.updated', at: now, archived: random(2) === 0 })
      else if (action === 6)
        // Fails, and keeps the session loaded, while its changes cannot be saved.
        await store.closeJournal(id).catch(() => undefined)
      else if (action === 7) {
        const deleted = await store.destroyArchived(id).catch(() => false)
        if (deleted) ids.splice(ids.indexOf(id), 1)
      } else await store.load(id)

      const listed = await store.listSessions()
      if (step % 5 !== 4) continue
      for (const entry of ids) await store.flush(entry)
      const fresh = createStore()
      expect(listed, `step ${step}`).toEqual(await fresh.listSessions())
      expect(await store.usageSummary()).toEqual(await fresh.usageSummary())
      await fresh.close()
    }
    expect(ids.length).toBeGreaterThan(5)
  }, 30_000)

  it('does not bring back a row that was deleted or closed while the first listing was reading', async () => {
    const writer = createStore()
    for (const id of ['deleted', 'closed'])
      await writer.append(id, { type: 'session.created', session: { ...session, id } })
    await writer.close()
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const list = ConversationDatabase.prototype.list
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let read!: () => void
    const began = new Promise<void>((resolve) => {
      read = resolve
    })
    vi.spyOn(ConversationDatabase.prototype, 'list').mockImplementationOnce(async function (
      this: ConversationDatabase,
    ) {
      const rows = await list.call(this)
      read()
      await gate
      return rows
    })
    const store = createStore()
    const listing = store.listSessions()
    await began
    await store.destroy('deleted')
    await store.append('closed', { type: 'session.updated', title: 'Renamed' })
    await store.closeJournal('closed')
    release()
    const expected = [expect.objectContaining({ id: 'closed', title: 'Renamed' })]
    expect(await listing).toEqual(expected)
    expect(await store.listSessions()).toEqual(expected)
  })

  it('lists again after the first read of the index rows failed', async () => {
    const writer = createStore()
    await createTurn(writer)
    await writer.close()
    const store = createStore()
    vi.spyOn(ConversationDatabase.prototype, 'list').mockRejectedValueOnce(new Error('disk error'))
    await expect(store.listSessions()).rejects.toThrow('disk error')
    expect((await store.listSessions()).map((row) => row.id)).toEqual([session.id])
  })

  it('hands out rows a caller may sort or change', async () => {
    const store = createStore()
    await createTurn(store)
    await store.append('other', { type: 'session.created', session: { ...session, id: 'other' } })
    const expected = structuredClone(await store.listSessions())
    const rows = await store.listSessions()
    rows[0]!.title = 'Changed by a caller'
    rows.reverse().pop()
    expect(await store.listSessions()).toEqual(expected)
  })

  it('continues publishing live text while a background database save is stalled', async () => {
    const store = createStore()
    await createTurn(store)
    // Called below with the database instance as its receiver.
    // eslint-disable-next-line @typescript-eslint/unbound-method
    const save = ConversationDatabase.prototype.save
    let release!: () => void
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    let started!: () => void
    const began = new Promise<void>((resolve) => {
      started = resolve
    })
    vi.spyOn(ConversationDatabase.prototype, 'save').mockImplementation(async function (
      this: ConversationDatabase,
      commit,
    ) {
      started()
      await gate
      return save.call(this, commit)
    })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'First ' }],
    })
    await began
    const received: JournalEvent[] = []
    store.subscribe((event) => received.push(event))
    let timer: ReturnType<typeof setTimeout> | undefined
    try {
      await Promise.race([
        store.append(session.id, {
          type: 'assistant.parts.appended',
          messageId: 'assistant1',
          parts: [{ type: 'text', text: 'second' }],
        }),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('Live text waited for disk')), 1000)
        }),
      ])
      expect(received).toHaveLength(1)
    } finally {
      clearTimeout(timer)
      release()
    }
    await store.flush(session.id)
    await store.closeJournal(session.id)
    expect(
      (await store.load(session.id)).messages
        .at(-1)
        ?.parts.map((part) => ('text' in part ? part.text : ''))
        .join(''),
    ).toBe('First second')
  })

  it('retains a committed operation receipt and independent sequences across concurrent sessions', async () => {
    const store = createStore()
    await Promise.all(
      ['left', 'right'].map((id) =>
        store.append(id, { type: 'session.created', session: { ...session, id } }),
      ),
    )
    await store.append('left', {
      type: 'orchestration.operation.updated',
      operation: {
        operationId: 'spawn-once',
        method: 'session.spawn',
        fingerprint: 'same-request',
        status: 'completed',
        startedAt: 1,
        completedAt: 2,
        result: { childSessionId: 'right' },
        detail: null,
      },
    })
    await store.close()
    const reader = createStore()
    expect((await reader.load('left')).orchestration?.operations['spawn-once']?.result).toEqual({
      childSessionId: 'right',
    })
    expect((await reader.load('left')).lastSeq).toBe(1)
    expect((await reader.load('right')).lastSeq).toBe(0)
  })

  it('hydrates local prose in compact chunks without changing raw remote replay', async () => {
    const store = createStore()
    await createTurn(store)
    for (let n = 0; n < 100; n++)
      await store.append(session.id, {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [{ type: 'text', text: 'word ' }],
      })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'tool-call', callId: 'tool', name: 'read', argsJson: '{}' }],
    })
    for (let n = 0; n < 100; n++)
      await store.append(session.id, {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [{ type: 'text', text: 'after ' }],
      })
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    const compact: JournalEvent[] = []
    for await (const chunk of store.readConversationChunks(session.id)) compact.push(...chunk)
    const raw = (await (await store.openJournal(session.id)).readAll()).flatMap((entry) =>
      entry.kind === 'value' ? [entry.value] : [],
    )
    expect(compact.length).toBeLessThan(10)
    expect(raw.length).toBeGreaterThan(200)
    expect(compact.at(-1)?.seq).toBe(raw.at(-1)?.seq)
    const message = projectEvents(compact).messages.at(-1)
    expect(message?.parts[0]).toEqual({ type: 'text', text: 'word '.repeat(100) })
    expect(message?.parts[1]).toEqual({
      type: 'tool-call',
      callId: 'tool',
      name: 'read',
      argsJson: '{}',
    })
    expect(
      message?.parts
        .slice(2)
        .map((part) => ('text' in part ? part.text : ''))
        .join(''),
    ).toBe('after '.repeat(100))
  })

  it('hydrates a long run of control events in a few frames instead of one per saved row', async () => {
    const store = createStore()
    await createTurn(store)
    for (let n = 0; n < 500; n++)
      await store.append(session.id, {
        type: 'child.session.acknowledged',
        childSessionId: `child${n}`,
        turnId: `turn${n}`,
        via: 'delivered',
      })
    const chunks: JournalEvent[][] = []
    for await (const chunk of store.readConversationChunks(session.id)) chunks.push(chunk)
    expect(chunks.flat()).toHaveLength(503)
    expect(chunks.length).toBeLessThanOrEqual(2)
  })

  it('skips acknowledgments repeated by the old delivery loop when hydrating, but not in raw replay', async () => {
    const first = createStore()
    await createTurn(first)
    const ack = (turnId: string) =>
      first.append(session.id, {
        type: 'child.session.acknowledged',
        childSessionId: 'child',
        turnId,
        via: 'delivered',
      })
    for (const turnId of ['a', 'b', 'a', 'b', 'a', 'b']) await ack(turnId)
    await first.close()
    // A database written before the repair existed.
    const raw = new DatabaseSync(join(rootDir, 'conversations.sqlite'))
    raw.exec('DROP INDEX conversation_history_order')
    raw.exec('ALTER TABLE conversation_history DROP COLUMN redundant')
    raw.close()

    const store = createStore()
    const hydrated: JournalEvent[] = []
    for await (const chunk of store.readConversationChunks(session.id)) hydrated.push(...chunk)
    expect(hydrated.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4])
    const replay = (await (await store.openJournal(session.id)).readAll()).flatMap((entry) =>
      entry.kind === 'value' ? [entry.value.seq] : [],
    )
    expect(replay).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8])
    // New events keep flowing after the repair.
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
    const after: JournalEvent[] = []
    for await (const chunk of store.readConversationChunks(session.id)) after.push(...chunk)
    expect(after.at(-1)?.seq).toBe(9)
  })

  /** A turn that streams, spawns a child mid-reply, and acknowledges its report twice. */
  async function delegatingTurn(store: SessionStore): Promise<void> {
    await createTurn(store)
    for (const text of ['Let me ', 'delegate.'])
      await store.append(session.id, {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [{ type: 'text', text }],
      })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'tool-call', callId: 'spawn', name: 'ari', argsJson: '{}' }],
    })
    await store.append(session.id, {
      type: 'child.session.spawned',
      childSessionId: 'child',
      title: 'Child',
      driverKind: 'codex',
      modelId: null,
      workspaceKind: 'project',
      branch: null,
    })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'Waiting on it.' }],
    })
    for (let n = 0; n < 2; n++)
      await store.append(session.id, {
        type: 'child.session.acknowledged',
        childSessionId: 'child',
        turnId: 'childTurn',
        via: 'delivered',
      })
    await store.append(session.id, {
      type: 'turn.settled',
      turnId: 'turn1',
      stopReason: 'completed',
      errorMessage: null,
    })
  }
  const expectedControls = [
    { seq: 0, type: 'session.created', anchor: null },
    { seq: 1, type: 'turn.started', anchor: null },
    { seq: 6, type: 'child.session.spawned', anchor: { messageId: 'assistant1', parts: 3 } },
    { seq: 8, type: 'child.session.acknowledged', anchor: null },
    { seq: 10, type: 'turn.settled', anchor: null },
  ]
  const controlsOf = (snapshot: Awaited<ReturnType<SessionStore['readConversationSnapshot']>>) =>
    snapshot!.controls.map((row) => {
      const event = JSON.parse(row.json) as JournalEvent
      return {
        seq: event.seq,
        type: event.type,
        anchor: row.anchor === null ? null : (JSON.parse(row.anchor) as unknown),
      }
    })

  it('opens a transcript from saved messages and control events, without message deltas', async () => {
    const store = createStore()
    await delegatingTurn(store)
    const snapshot = await store.readConversationSnapshot(session.id)
    expect(snapshot?.lastSeq).toBe(10)
    expect(snapshot!.messages.map((json) => JSON.parse(json) as unknown)).toEqual(
      (await store.load(session.id)).messages,
    )
    // The repeated acknowledgment (seq 9) changes nothing and is left out.
    expect(controlsOf(snapshot)).toEqual(expectedControls)
  })

  it('includes text still waiting for its batched save', async () => {
    const store = createStore()
    await createTurn(store)
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'assistant1',
      parts: [{ type: 'text', text: 'Streaming now' }],
    })
    const snapshot = await store.readConversationSnapshot(session.id)
    expect(snapshot?.lastSeq).toBe(3)
    expect(snapshot!.messages.at(-1)).toContain('Streaming now')
  })

  it('rebuilds the event rows of a conversation saved before they existed, once', async () => {
    const first = createStore()
    await delegatingTurn(first)
    await first.close()
    const raw = new DatabaseSync(join(rootDir, 'conversations.sqlite'))
    raw.exec('DELETE FROM conversation_events')
    raw.exec('UPDATE conversations SET controls_seq=-2')
    raw.close()

    const store = createStore()
    const history = vi.spyOn(ConversationDatabase.prototype, 'history')
    expect(controlsOf(await store.readConversationSnapshot(session.id))).toEqual(expectedControls)
    expect(history).toHaveBeenCalled()
    history.mockClear()
    await store.append(session.id, { type: 'session.updated', title: 'Renamed' })
    const again = await store.readConversationSnapshot(session.id)
    expect(history).not.toHaveBeenCalled()
    expect(controlsOf(again).at(-1)).toMatchObject({ seq: 11, type: 'session.updated' })
  })

  it('opens a legacy conversation from a snapshot once it is imported', async () => {
    const legacy = createStore('jsonl')
    await delegatingTurn(legacy)
    await legacy.closeJournal(session.id)
    const store = createStore()
    expect(controlsOf(await store.readConversationSnapshot(session.id))).toEqual(expectedControls)
  })

  describe('while a reply grows', () => {
    const text = (value: string): MessagePart => ({ type: 'text', text: value })
    const reply = (store: SessionStore, messageId: string, ...parts: MessagePart[]) =>
      store.append(session.id, { type: 'assistant.parts.appended', messageId, parts })
    const settle = (store: SessionStore) =>
      store.append(session.id, {
        type: 'turn.settled',
        turnId: 'turn1',
        stopReason: 'completed',
        errorMessage: null,
      })
    /** One tool call; the usage after it is a control event, which is saved at once. */
    async function toolCall(store: SessionStore, messageId: string, callId: string, size = 2000) {
      await reply(store, messageId, { type: 'tool-call', callId, name: 'Read', argsJson: '{}' })
      const resultJson = JSON.stringify(callId.padEnd(size, '.'))
      await reply(store, messageId, { type: 'tool-result', callId, resultJson, isError: false })
      await store.append(session.id, {
        type: 'usage.recorded',
        inputTokens: 1,
        outputTokens: 1,
        costUsd: null,
      })
    }
    /** Two replies split by a steer, with a message queued behind the turn. */
    async function longTurn(store: SessionStore) {
      await createTurn(store)
      for (let n = 0; n < 4; n++) await toolCall(store, 'assistant1', `first${n}`)
      await store.append(session.id, {
        type: 'user.message.added',
        message: {
          id: 'steer',
          sessionId: session.id,
          turnId: 'turn1',
          role: 'user',
          parts: [text('Also this')],
          createdAt: 3,
        },
      })
      await store.append(session.id, { type: 'message.enqueued', text: 'Later', attachments: [] })
      for (let n = 0; n < 4; n++) await toolCall(store, 'assistant2', `second${n}`)
      await reply(store, 'assistant1', text('A result that came late'))
      await store.flush(session.id)
    }
    /** The files a killed app leaves behind, opened by a new store. */
    async function crash(dir = rootDir): Promise<{ store: SessionStore; path: string }> {
      const left = await mkdtemp(join(rootDir, 'crash-'))
      for (const name of ['conversations.sqlite', 'conversations.sqlite-wal'])
        await copyFile(join(dir, name), join(left, name))
      const store = new SessionStore({ rootDir: left })
      stores.push(store)
      return { store, path: join(left, 'conversations.sqlite') }
    }
    function stored(path = join(rootDir, 'conversations.sqlite')) {
      const db = new DatabaseSync(path, { readOnly: true })
      try {
        const behind = db.prepare('SELECT behind_json FROM conversations').get()?.behind_json
        const rows = db.prepare('SELECT payload_json FROM conversation_messages ORDER BY ordinal')
        return {
          behind: behind ? Object.keys(JSON.parse(String(behind)) as object) : [],
          messages: rows.all().map((row) => JSON.parse(String(row.payload_json)) as unknown),
        }
      } finally {
        db.close()
      }
    }
    const parsed = (snapshot: Awaited<ReturnType<SessionStore['readConversationSnapshot']>>) =>
      snapshot!.messages.map((json) => JSON.parse(json) as unknown)

    it('writes its text a bounded number of times, however many saves its turn takes', async () => {
      const store = createStore()
      await createTurn(store)
      const saves = vi.spyOn(ConversationDatabase.prototype, 'save')
      for (let n = 0; n < 100; n++) await toolCall(store, 'assistant1', `call${n}`)
      await settle(store)
      await store.close()
      const size = JSON.stringify((await createStore().load(session.id)).messages[1]).length
      const written = saves.mock.calls
        .flatMap(([commit]) => commit.messages)
        .reduce((total, message) => total + message.json.length, 0)
      expect(saves.mock.calls.length).toBeGreaterThan(100)
      expect(written).toBeGreaterThanOrEqual(size)
      // Twice its events and once at the end; rewriting it on every save took 50 times.
      expect(written).toBeLessThan(size * 5)
    })

    it('publishes the end of a turn before writing its reply whole', async () => {
      const store = createStore()
      await longTurn(store)
      const saves = vi.spyOn(ConversationDatabase.prototype, 'save')
      const rowsWhenPublished: number[] = []
      store.subscribe(() =>
        rowsWhenPublished.push(saves.mock.calls.flatMap(([commit]) => commit.messages).length),
      )
      await settle(store)
      expect(rowsWhenPublished).toEqual([0])
      expect(stored().behind).toEqual(['assistant1', 'assistant2'])
      // A read in between must not cancel the write.
      await store.flush(session.id)
      await expect.poll(() => stored().behind, { timeout: 5000 }).toEqual([])
      expect(stored().messages).toEqual((await store.load(session.id)).messages)
    })

    it.each(['mid-turn', 'between the end of the turn and its rows'])(
      'reopens whole after a crash %s',
      async (moment) => {
        const store = createStore()
        await longTurn(store)
        if (moment !== 'mid-turn') await settle(store)
        const expected = await store.load(session.id)
        expect(parsed(await store.readConversationSnapshot(session.id))).toEqual(expected.messages)

        const loaded = await crash()
        const opened = await crash()
        expect(stored(loaded.path).behind).toEqual(['assistant1', 'assistant2'])
        expect(await loaded.store.load(session.id)).toEqual(expected)
        // Opening the transcript must not depend on the session being loaded first.
        const snapshot = await opened.store.readConversationSnapshot(session.id)
        expect(parsed(snapshot)).toEqual(expected.messages)
        await expect.poll(() => stored(loaded.path).behind, { timeout: 5000 }).toEqual([])
        expect(stored(loaded.path).messages).toEqual(expected.messages)
      },
    )

    it.each(['at once', 'after its rows caught up'])(
      'survives a second crash in a reply it goes on with %s',
      async (when) => {
        const first = createStore()
        await longTurn(first)
        const second = await crash()
        await second.store.load(session.id)
        if (when !== 'at once')
          await expect.poll(() => stored(second.path).behind, { timeout: 5000 }).toEqual([])
        await toolCall(second.store, 'assistant1', 'again')
        await toolCall(second.store, 'assistant2', 'and again')
        const expected = await second.store.load(session.id)
        const third = await crash(join(second.path, '..'))
        expect(stored(third.path).behind).toEqual(['assistant1', 'assistant2'])
        expect(await third.store.load(session.id)).toEqual(expected)
      },
    )

    it('shows a running reply whole to the desktop snapshot and to remote replay', async () => {
      const store = createStore()
      await longTurn(store)
      await reply(store, 'assistant2', text('Not saved yet'))
      const { messages } = await store.load(session.id)
      const events: JournalEvent[] = []
      for await (const chunk of (await store.openJournal(session.id)).readByChunk())
        for (const entry of chunk) if (entry.kind === 'value') events.push(entry.value)
      expect(projectEvents(events).messages).toEqual(messages)
      expect(parsed(await store.readConversationSnapshot(session.id))).toEqual(messages)
      expect(stored().behind).toEqual(['assistant1', 'assistant2'])
    })

    it('does not rewrite a reply on every save when its turn is over and it still grows', async () => {
      const store = createStore()
      await longTurn(store)
      await settle(store)
      const saves = vi.spyOn(ConversationDatabase.prototype, 'save')
      for (let n = 0; n < 12; n++) {
        await reply(store, 'assistant2', text('late '))
        await new Promise((resolve) => setTimeout(resolve, 100))
      }
      const rowsOf = () =>
        saves.mock.calls.filter(([commit]) => commit.messages.some(({ id }) => id === 'assistant2'))
      expect(saves.mock.calls.length).toBeGreaterThan(2)
      expect(rowsOf().length).toBeLessThan(saves.mock.calls.length / 2)
      await expect.poll(() => stored().behind, { timeout: 5000 }).toEqual([])
      expect(stored().messages).toEqual((await store.load(session.id)).messages)
    })

    it('does not repeat what an older build added to a stale row', async () => {
      const store = createStore()
      await longTurn(store)
      const { path } = await crash()
      // Release 0.4.14 appends to the row it finds and does not know the marker.
      const raw = new DatabaseSync(path)
      const row = raw
        .prepare("SELECT payload_json FROM conversation_messages WHERE id='assistant1'")
        .get()
      const message = JSON.parse(String(row?.payload_json)) as { parts: MessagePart[] }
      message.parts.push(text('Added by an older build'))
      const seq = (await store.load(session.id)).lastSeq + 1
      const event = {
        type: 'assistant.parts.appended',
        messageId: 'assistant1',
        parts: [text('Added by an older build')],
        seq,
        at: 4,
        sessionId: session.id,
      }
      raw
        .prepare("UPDATE conversation_messages SET payload_json=? WHERE id='assistant1'")
        .run(JSON.stringify(message))
      raw
        .prepare(
          'INSERT INTO conversation_history(session_id,first_seq,last_seq,payload) VALUES (?,?,?,?)',
        )
        .run(session.id, seq, seq, gzipSync(JSON.stringify([event])))
      raw
        .prepare(
          "UPDATE conversations SET last_seq=?,controls_seq=?,state_json=json_set(state_json,'$.lastSeq',?)",
        )
        .run(seq, seq, seq)
      raw.close()

      const reopened = new SessionStore({ rootDir: join(path, '..') })
      stores.push(reopened)
      const [, first, ...rest] = (await store.load(session.id)).messages
      const messages = (await reopened.load(session.id)).messages
      expect(messages[1]?.parts).toEqual([...first!.parts, text('Added by an older build')])
      expect(messages.slice(2)).toEqual(rest)
    })

    it('still opens a conversation whose history cannot be read, as far as its rows go', async () => {
      const store = createStore()
      await longTurn(store)
      const { path } = await crash()
      const raw = new DatabaseSync(path)
      raw.exec("UPDATE conversation_history SET payload=x'00' WHERE last_seq=5")
      raw.close()
      const saved = stored(path).messages
      const reopened = new SessionStore({ rootDir: join(path, '..') })
      stores.push(reopened)
      expect((await reopened.load(session.id)).messages).toEqual(saved)
    })

    it('loses nothing when saves fail or the database worker dies while rows are behind', async () => {
      const store = createStore()
      await longTurn(store)
      // Both tries of the control event fail, so its batch waits for the next save.
      const saves = vi
        .spyOn(ConversationDatabase.prototype, 'save')
        .mockRejectedValueOnce(new Error('Disk full'))
        .mockRejectedValueOnce(new Error('Disk full'))
      await toolCall(store, 'assistant2', 'unsaved')
      vi.spyOn(Worker.prototype, 'postMessage').mockImplementationOnce(function (this: Worker) {
        void this.terminate()
      })
      await toolCall(store, 'assistant2', 'after the worker')
      const expected = await store.load(session.id)
      expect(await (await crash()).store.load(session.id)).toEqual(expected)
      await settle(store)
      // The write of the rows themselves fails, and is tried again.
      saves.mockRejectedValueOnce(new Error('Disk full'))
      await expect.poll(() => stored().behind, { timeout: 5000 }).toEqual([])
      expect(stored().messages).toEqual(expected.messages)
    })

    it('writes whole rows when the app closes mid-turn', async () => {
      const store = createStore()
      await longTurn(store)
      await reply(store, 'assistant2', text('Last words'))
      const expected = await store.load(session.id)
      await store.close()
      expect(stored()).toEqual({ behind: [], messages: expected.messages })
      expect(await createStore().load(session.id)).toEqual(expected)
    })

    it('deletes a session whose rows are behind without writing it back', async () => {
      const store = createStore()
      await longTurn(store)
      await settle(store)
      await store.destroy(session.id)
      const saves = vi.spyOn(ConversationDatabase.prototype, 'save')
      await new Promise((resolve) => setTimeout(resolve, 400))
      expect(saves).not.toHaveBeenCalled()
      expect(await store.exists(session.id)).toBe(false)
      expect(stored().messages).toEqual([])
    })
  })

  it('destroys SQLite state and legacy data without resurrecting a migrated session', async () => {
    const legacy = createStore('jsonl')
    await createTurn(legacy)
    await legacy.closeJournal(session.id)
    const store = createStore()
    await store.load(session.id)
    await store.destroy(session.id)
    expect(await store.exists(session.id)).toBe(false)
    expect(await store.listSessions()).toEqual([])
  })
})
