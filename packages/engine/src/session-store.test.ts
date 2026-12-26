import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import * as fs from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from './session-store'
import { Journal } from './journal'

vi.mock('node:fs/promises', async (importOriginal) => ({
  ...(await importOriginal<typeof fs>()),
}))

const actualFs = await vi.importActual<typeof fs>('node:fs/promises')

let rootDir: string
let store: SessionStore

const session: Session = {
  id: 'sess_test1',
  projectId: 'proj_1',
  title: 'Test session',
  driverKind: 'claude',
  modelId: null,
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1000,
  updatedAt: 1000,
}

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ari-store-'))
  store = new SessionStore({ rootDir, storage: 'jsonl' })
})

afterEach(async () => {
  vi.restoreAllMocks()
  await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

describe('SessionStore', () => {
  it('does not treat an unreadable session root as a new installation', async () => {
    const path = join(rootDir, 'not-a-directory')
    await writeFile(path, 'preserve')
    const broken = new SessionStore({ storage: 'jsonl', rootDir: path })
    await expect(broken.listSessions()).rejects.toThrow()
    await rm(path)
    expect(await broken.listSessions()).toEqual([])
  })

  it('ignores entries that are not session directories and still lists the rest', async () => {
    await writeFile(join(rootDir, 'broken-entry'), 'not a session directory')
    await mkdir(join(rootDir, 'not a session'))
    expect(await store.listSessions()).toEqual([])
    await store.append(session.id, { type: 'session.created', session })
    expect((await store.listSessions()).map((entry) => entry.id)).toEqual([session.id])
  })

  it.each(['empty', 'usage-only'] as const)(
    'keeps %s journals out of repeated listings and usage summaries',
    async (kind) => {
      await store.append(session.id, { type: 'session.created', session })
      const missingId = 'sess_missing'
      // Looking up a stale session id opens an empty journal. Other events
      // can also exist without a session.created event.
      await store.load(missingId)
      if (kind === 'usage-only') {
        await store.append(missingId, {
          type: 'usage.recorded',
          inputTokens: 7,
          outputTokens: 3,
          costUsd: 0.02,
        })
      }

      const cold = new SessionStore({ storage: 'jsonl', rootDir })
      try {
        // Exercise both replay-built and disk-read negative indexes, then
        // their cached paths. A missing session must never become a blank
        // sidebar row with updatedAt: 0 just because the index is warm.
        for (const reader of [store, cold]) {
          const replay = vi.spyOn(await reader.openJournal(missingId), 'readAll')
          for (let pass = 0; pass < 2; pass++) {
            const ids = (await reader.listSessions()).map((entry) => entry.id)
            expect(ids).toEqual([session.id])
            expect(await reader.usageSummary()).toEqual({
              rows: [],
              totals: { inputTokens: 0, outputTokens: 0, costUsd: null },
            })
            if (pass === 0) replay.mockClear()
          }
          expect(replay).not.toHaveBeenCalled()
        }

        // A negative cache entry must not hide a subsequently created session.
        await store.append(missingId, {
          type: 'session.created',
          session: { ...session, id: missingId },
        })
        for (const reader of [store, cold]) {
          expect(
            (await reader.listSessions()).find((entry) => entry.id === missingId),
          ).toMatchObject({
            projectId: session.projectId,
            title: session.title,
            updatedAt: session.updatedAt,
            messageCount: 0,
          })
        }
      } finally {
        for (const reader of [store, cold]) {
          await reader.closeJournal(missingId)
          await reader.closeJournal(session.id)
        }
      }
    },
  )

  it('serves listSessions from the index and replays only stale journals', async () => {
    const s2: Session = { ...session, id: 'sess_test2', title: 'Second', updatedAt: 2000 }
    await store.append(session.id, { type: 'session.created', session })
    await store.append(s2.id, { type: 'session.created', session: s2 })
    await store.append(s2.id, {
      type: 'user.message.added',
      message: {
        id: 'm1',
        sessionId: s2.id,
        turnId: 'turn_1',
        role: 'user',
        parts: [{ type: 'text', text: 'hi' }],
        createdAt: 2001,
      },
    })

    // Warm-up listing builds the sidecar indexes (may replay).
    const warm = await store.listSessions()
    expect(warm.find((s) => s.id === s2.id)?.messageCount).toBe(1)

    const spies = []
    for (const id of [session.id, s2.id]) {
      const j = await store.openJournal(id)
      spies.push(vi.spyOn(j, 'readAll'))
    }

    // Simulate a crash between journal append and index write: the journal
    // grows behind the sidecar's back.
    const j2 = await store.openJournal(s2.id)
    await j2.append({
      type: 'session.updated',
      title: 'Renamed',
      seq: 2,
      at: 2500,
      sessionId: s2.id,
    })

    const list = await store.listSessions()
    expect(list.map((s) => s.title)).toEqual(['Renamed', 'Test session'])
    // Exactly one replay: the stale journal. The fresh one was never read.
    expect(spies.map((s) => s.mock.calls.length)).toEqual([0, 1])

    // Once repaired, listing is replay-free for every session.
    spies.forEach((s) => s.mockClear())
    const again = await store.listSessions()
    expect(spies.every((s) => s.mock.calls.length === 0)).toBe(true)
    expect(again.map((s) => s.title)).toEqual(['Renamed', 'Test session'])
  })

  describe('streamed parts', () => {
  })

  describe('index preview', () => {
    it('skips leading whitespace before the preview window, across parts', async () => {
      const body = 'b'.repeat(200)
      await store.append(session.id, { type: 'session.created', session })
      await store.append(session.id, {
        type: 'user.message.added',
        message: {
          id: 'm_indent',
          sessionId: session.id,
          turnId: 'turn_1',
          role: 'user',
          parts: [
            { type: 'text', text: ' \n'.repeat(400) },
            { type: 'text', text: `\t\t${body}` },
          ],
          createdAt: 1003,
        },
      })
      const preview = (await store.listSessions())[0]?.lastMessagePreview
      expect(preview).toBe(body.slice(0, 160))
    })
  })

  it('serves usage.summary from sidecar indexes without replaying journals', async () => {
    const s2: Session = {
      ...session,
      id: 'sess_test2',
      title: 'Second',
      driverKind: 'codex',
      updatedAt: 3000,
    }
    await store.append(session.id, { type: 'session.created', session })
    await store.append(session.id, {
      type: 'usage.recorded',
      inputTokens: 100,
      outputTokens: 40,
      costUsd: 0.02,
    })
    await store.append(s2.id, { type: 'session.created', session: s2 })
    await store.append(s2.id, {
      type: 'usage.recorded',
      inputTokens: 50,
      outputTokens: 10,
      costUsd: null,
    })

    // Warm-up listing builds the sidecar indexes (may replay).
    expect(await store.listSessions()).toHaveLength(2)

    const spies = []
    for (const id of [session.id, s2.id]) {
      const j = await store.openJournal(id)
      spies.push(vi.spyOn(j, 'readAll'))
    }

    const summary = await store.usageSummary()
    // Warm path reads only the sidecars — zero journal replays.
    expect(spies.every((s) => s.mock.calls.length === 0)).toBe(true)
    expect(summary.totals).toEqual({ inputTokens: 150, outputTokens: 50, costUsd: 0.02 })
    expect(summary.rows.map((r) => r.sessionId)).toEqual(['sess_test2', 'sess_test1'])
    expect(summary.rows[1]).toEqual({
      sessionId: session.id,
      title: 'Test session',
      driverKind: 'claude',
      updatedAt: 1000,
      inputTokens: 100,
      outputTokens: 40,
      costUsd: 0.02,
    })
  })

  it('migrates pre-M18.5 sidecar indexes via replay and rewrites them', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.append(session.id, {
      type: 'usage.recorded',
      inputTokens: 7,
      outputTokens: 3,
      costUsd: null,
    })
    expect(await store.listSessions()).toHaveLength(1)

    // Hand-rollback to the v1 shape (correct bytes, no usage fields).
    const { readFile, writeFile } = await import('node:fs/promises')
    const indexPath = join(rootDir, session.id, 'index.json')
    const legacy = JSON.parse(await readFile(indexPath, 'utf8')) as Record<string, unknown>
    delete legacy['driverKind']
    delete legacy['inputTokens']
    delete legacy['outputTokens']
    delete legacy['costUsd']
    legacy['version'] = 1
    await writeFile(indexPath, JSON.stringify(legacy), 'utf8')

    // Cold reader rejects the old version, replays once, and still answers.
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const summary = await fresh.usageSummary()
    expect(summary.totals.inputTokens).toBe(7)
    expect(summary.totals.outputTokens).toBe(3)

    // The repair persisted as a current index carrying the token pair.
    const migrated = JSON.parse(await readFile(indexPath, 'utf8')) as Record<string, unknown>
    expect(migrated['version']).toBe(5)
    expect(migrated['inputTokens']).toBe(7)
    expect(migrated['outputTokens']).toBe(3)
  })

  it('fills v5 lead identity without replay and leaves other fields until journal growth', async () => {
    const lead = {
      ...session,
      lead: true as const,
      effort: 'high',
      permissionMode: 'full' as const,
      createdBy: { kind: 'session' as const, sessionId: 'old-aria' },
    }
    await store.append(lead.id, { type: 'session.created', session: lead })
    await store.listSessions()
    const { readFile, writeFile } = await import('node:fs/promises')
    const path = join(rootDir, lead.id, 'index.json')
    const old = JSON.parse(await readFile(path, 'utf8')) as {
      version: number
      hierarchy: Record<string, unknown>
    }
    old.version = 5
    for (const key of ['createdAt', 'permissionMode', 'effort', 'lead', 'createdBy'])
      delete old.hierarchy[key]
    await writeFile(path, JSON.stringify(old))
    await store.closeJournal(lead.id)
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const replay = vi.spyOn(Journal.prototype, 'readAll')
    const opening = vi.spyOn(fresh, 'openJournal')
    try {
      const [row] = await fresh.listSessions()
      expect(row).toMatchObject({ lead: true, createdBy: lead.createdBy })
      expect(row).not.toHaveProperty('permissionMode')
      expect(replay).not.toHaveBeenCalled()
      expect(JSON.parse(await readFile(path, 'utf8'))).toEqual({
        ...old,
        leadIdentityRead: true,
        hierarchy: { ...old.hierarchy, lead: true, createdBy: lead.createdBy },
      })
      const head = vi.spyOn(fs, 'open')
      expect(
        (await new SessionStore({ storage: 'jsonl', rootDir }).listSessions())[0],
      ).toMatchObject({
        lead: true,
        createdBy: lead.createdBy,
      })
      expect(head).not.toHaveBeenCalled()
      head.mockRestore()
      const { appendFile } = await import('node:fs/promises')
      await appendFile(
        join(rootDir, lead.id, 'journal.0000.jsonl'),
        JSON.stringify({
          type: 'session.updated',
          title: 'Changed',
          sessionId: lead.id,
          seq: 1,
          at: 2000,
        }) + '\n',
      )
      expect((await fresh.listSessions())[0]).toMatchObject({
        createdAt: lead.createdAt,
        permissionMode: 'full',
        effort: 'high',
        lead: true,
        createdBy: { kind: 'session', sessionId: 'old-aria' },
      })
      expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ version: 5 })
      expect(replay).toHaveBeenCalledOnce()
      expect(opening).not.toHaveBeenCalled()
      // Rebuilds did not cache the transcript: an explicit load still replays it.
      await fresh.load(lead.id)
      expect(replay).toHaveBeenCalledTimes(2)
    } finally {
      await fresh.closeJournal(lead.id)
      replay.mockRestore()
      opening.mockRestore()
    }
  })

  it('shares concurrent index repairs without retaining journals or full models', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    await writeFile(join(rootDir, session.id, 'index.json'), '{bad')
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const replay = vi.spyOn(Journal.prototype, 'readAll')
    const opening = vi.spyOn(fresh, 'openJournal')
    try {
      await Promise.all([fresh.listSessions(), fresh.usageSummary(), fresh.listSessions()])
      expect(replay).toHaveBeenCalledOnce()
      expect(opening).not.toHaveBeenCalled()
      await fresh.load(session.id)
      expect(replay).toHaveBeenCalledTimes(2)
    } finally {
      await fresh.closeJournal(session.id)
      replay.mockRestore()
      opening.mockRestore()
    }
  })

  it('checks listed sessions without reading their journal heads', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    await fresh.listSessions()
    const open = vi.spyOn(fs, 'open')
    try {
      expect(await fresh.exists(session.id)).toBe(true)
      expect(await fresh.exists(session.id)).toBe(true)
      expect(open).not.toHaveBeenCalled()
    } finally {
      open.mockRestore()
      await fresh.closeJournal(session.id)
    }
  })

  it('shares and caches positive head reads until the session is destroyed', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const open = vi.spyOn(fs, 'open')
    expect(
      await Promise.all([
        fresh.exists(session.id),
        fresh.exists(session.id),
        fresh.exists(session.id),
      ]),
    ).toEqual([true, true, true])
    expect(await fresh.exists(session.id)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
    await fresh.destroy(session.id)
    expect(await fresh.exists(session.id)).toBe(false)
    const replacement = new SessionStore({ storage: 'jsonl', rootDir })
    await replacement.append(session.id, { type: 'session.created', session })
    await replacement.closeJournal(session.id)
    open.mockClear()
    expect(await fresh.exists(session.id)).toBe(true)
    expect(open).toHaveBeenCalledTimes(1)
  })

  it('does not restore a destroyed session to the existence cache when an earlier index read finishes', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    const path = join(rootDir, session.id, 'index.json')
    const readFile = actualFs.readFile.bind(actualFs)
    let finish!: () => void
    let started!: () => void
    const gate = new Promise<void>((resolve) => {
      finish = resolve
    })
    const reading = new Promise<void>((resolve) => {
      started = resolve
    })
    vi.spyOn(fs, 'readFile').mockImplementation(async (name, options) => {
      const text = await readFile(name, options)
      if (name === path) {
        started()
        await gate
      }
      return text
    })
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const listing = fresh.listSessions()
    try {
      await reading
      await fresh.destroy(session.id)
      finish()
      await listing
      expect(await fresh.exists(session.id)).toBe(false)
      expect(await fresh.loadExisting(session.id)).toBeNull()
      expect(await fs.readdir(rootDir)).toEqual([])
    } finally {
      finish()
      await listing
    }
  })

  it.each(['invalid-head', 'EBUSY', 'EPERM', 'EMFILE'])(
    'keeps an indexed session with unknown lead identity after %s',
    async (failure) => {
      await store.append(session.id, { type: 'session.created', session })
      await store.closeJournal(session.id)
      const path = join(rootDir, session.id, 'index.json')
      const index = JSON.parse(await fs.readFile(path, 'utf8')) as {
        hierarchy: Record<string, unknown>
        journalBytes: number
      }
      delete index.hierarchy.lead
      delete index.hierarchy.createdBy
      if (failure === 'invalid-head') {
        const journal = join(rootDir, session.id, 'journal.0000.jsonl')
        const text = '{broken}\n' + (await fs.readFile(journal, 'utf8'))
        await writeFile(journal, text)
        index.journalBytes = Buffer.byteLength(text)
      }
      await writeFile(path, JSON.stringify(index))
      const open = vi.spyOn(fs, 'open')
      if (failure !== 'invalid-head')
        open.mockRejectedValueOnce(Object.assign(new Error('Busy head'), { code: failure }))
      const fresh = new SessionStore({ storage: 'jsonl', rootDir })
      const [row] = await fresh.listSessions()
      expect(row).toMatchObject({ id: session.id, title: session.title })
      expect(row).not.toHaveProperty('lead')
      expect(row).not.toHaveProperty('createdBy')
      expect(await fresh.exists(session.id)).toBe(true)
      expect(open).toHaveBeenCalledTimes(1)
      let finalRow = row
      if (failure !== 'invalid-head') {
        expect(JSON.parse(await fs.readFile(path, 'utf8'))).toEqual(index)
        finalRow = (await fresh.listSessions())[0]
        expect(finalRow).toMatchObject({ lead: false, createdBy: { kind: 'human' } })
        expect(open).toHaveBeenCalledTimes(2)
      }
      expect(JSON.parse(await fs.readFile(path, 'utf8'))).toMatchObject({
        version: 5,
        leadIdentityRead: true,
      })
      open.mockClear()
      expect(await new SessionStore({ storage: 'jsonl', rootDir }).listSessions()).toEqual([
        finalRow,
      ])
      expect(open).not.toHaveBeenCalled()
    },
  )

  it('skips uncreated journal heads across repeated listings without replay or quarantine', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    const journal = join(rootDir, session.id, 'journal.0000.jsonl')
    await writeFile(journal, '{broken}\n' + (await fs.readFile(journal, 'utf8')))
    await writeFile(join(rootDir, session.id, 'index.json'), '{bad')
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    const open = vi.spyOn(fresh, 'openJournal')
    const replay = vi.spyOn(Journal.prototype, 'readAll')
    expect(await fresh.listSessions()).toEqual([])
    expect(await fresh.listSessions()).toEqual([])
    expect(await fresh.exists(session.id)).toBe(false)
    expect(open).not.toHaveBeenCalled()
    expect(replay).not.toHaveBeenCalled()
    expect(await fs.readdir(join(rootDir, session.id))).not.toContain('journal.rejected.jsonl')
  })

  it('reports transient session-directory read errors instead of silently dropping the row', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    const directory = join(rootDir, session.id)
    const readdir = actualFs.readdir.bind(actualFs)
    vi.spyOn(fs, 'readdir').mockImplementation((path, options) => {
      if (path === directory)
        return Promise.reject(Object.assign(new Error('Busy directory'), { code: 'EACCES' }))
      return readdir(path, options)
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    await expect(new SessionStore({ storage: 'jsonl', rootDir }).listSessions()).rejects.toThrow(
      'Saved sessions could not be read.',
    )
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('session could not be listed'),
      expect.objectContaining({ sessionId: session.id }),
    )
  })

  it.each(['directory', 'empty-journal', 'uncreated-journal', 'sidecar-only'])(
    'treats a leftover %s as nonexistent without changing any files',
    async (kind) => {
      const { readdir, readFile } = await import('node:fs/promises')
      const path = join(rootDir, session.id)
      await mkdir(path)
      if (kind === 'empty-journal') await writeFile(join(path, 'journal.0000.jsonl'), '')
      if (kind === 'uncreated-journal')
        await writeFile(
          join(path, 'journal.0000.jsonl'),
          JSON.stringify({
            type: 'session.updated',
            sessionId: session.id,
            seq: 0,
            at: 1,
            title: 'Ghost',
          }) + '\n',
        )
      if (kind === 'sidecar-only') await writeFile(join(path, 'index.json'), '{}')
      const before = await Promise.all(
        (await readdir(path)).map(async (name) => [name, await readFile(join(path, name), 'utf8')]),
      )
      const opening = vi.spyOn(store, 'openJournal')
      expect(await store.exists(session.id)).toBe(false)
      expect(await store.loadExisting(session.id)).toBeNull()
      expect(await store.listSessions()).toEqual([])
      expect(opening).not.toHaveBeenCalled()
      expect(
        await Promise.all(
          (await readdir(path)).map(async (name) => [
            name,
            await readFile(join(path, name), 'utf8'),
          ]),
        ),
      ).toEqual(before)
      opening.mockRestore()
    },
  )

  it('keeps the pre-replay byte count when a writer appends during index repair', async () => {
    const { appendFile, readFile, stat } = await import('node:fs/promises')
    await store.append(session.id, { type: 'session.created', session })
    await store.closeJournal(session.id)
    await writeFile(join(rootDir, session.id, 'index.json'), '{bad')
    const path = join(rootDir, session.id, 'journal.0000.jsonl')
    const before = (await stat(path)).size
    const journal = new Journal({ dir: join(rootDir, session.id), name: 'journal' })
    const readAll = journal.readAll.bind(journal)
    const replay = vi.spyOn(Journal.prototype, 'readAll').mockImplementationOnce(async () => {
      const events = await readAll()
      await appendFile(
        path,
        JSON.stringify({
          type: 'session.updated',
          sessionId: session.id,
          seq: 1,
          at: 2000,
          title: 'Concurrent title',
        }) + '\n',
      )
      return events
    })
    const fresh = new SessionStore({ storage: 'jsonl', rootDir })
    try {
      expect((await fresh.listSessions())[0]?.title).toBe(session.title)
      expect(
        JSON.parse(await readFile(join(rootDir, session.id, 'index.json'), 'utf8')),
      ).toMatchObject({ journalBytes: before })
      expect((await fresh.listSessions())[0]?.title).toBe('Concurrent title')
      expect(replay).toHaveBeenCalledTimes(2)
    } finally {
      replay.mockRestore()
    }
  })

  it('indexes what a session last said as its one-line roster preview', async () => {
    await store.append(session.id, { type: 'session.created', session })
    // Nothing said yet: the roster has no line to show.
    expect((await store.listSessions())[0]?.lastMessagePreview).toBeNull()

    await store.append(session.id, { type: 'turn.started', turnId: 'turn_1' })
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'msg_1',
      parts: [
        { type: 'thinking', text: 'weighing options' },
        { type: 'text', text: 'Read  the   file' },
        { type: 'text', text: '\nand fixed it.' },
      ],
    })
    expect((await store.listSessions())[0]?.lastMessagePreview).toBe('Read the file and fixed it.')

    // A turn that adds only reasoning is not something the session "said".
    await store.append(session.id, {
      type: 'assistant.parts.appended',
      messageId: 'msg_2',
      parts: [{ type: 'thinking', text: 'considering the failure' }],
    })
    expect((await store.listSessions())[0]?.lastMessagePreview).toBe('Read the file and fixed it.')

    // Cold reader: the preview lives in the index, so it survives a restart
    // without replaying the journal behind it.
    const cold = new SessionStore({ storage: 'jsonl', rootDir })
    expect((await cold.listSessions())[0]?.lastMessagePreview).toBe('Read the file and fixed it.')
  })

  it('persists pin/archive flags through index and replay; archived sessions still list', async () => {
    await store.append(session.id, { type: 'session.created', session })
    await store.append(session.id, {
      type: 'session.updated',
      pinned: true,
      archived: true,
    })

    const listed = await store.listSessions()
    expect(listed).toHaveLength(1) // archived sessions stay listed, flagged
    expect(listed[0]?.archived).toBe(true)
    expect(listed[0]?.pinned).toBe(true)

    // Cold reader: flags survive via replay and land in a fresh sidecar.
    const cold = new SessionStore({ storage: 'jsonl', rootDir })
    const again = await cold.listSessions()
    expect(again[0]?.archived).toBe(true)
    expect(again[0]?.pinned).toBe(true)

    // Unpin + unarchive round-trip.
    await store.append(session.id, {
      type: 'session.updated',
      pinned: false,
      archived: false,
    })
    const cleared = await store.listSessions()
    expect(cleared[0]?.archived).toBe(false)
    expect(cleared[0]?.pinned).toBe(false)
    const model = await store.load(session.id)
    expect(model.session?.archived).toBe(false)
    expect(model.session?.pinned).toBe(false)
  })

  it.each(['jsonl', 'sqlite'] as const)(
    'checks the latest archive state before deletion (%s)',
    async (storage) => {
      const target = new SessionStore({ rootDir, storage })
      try {
        await target.append(session.id, {
          type: 'session.created',
          session: { ...session, archived: true },
        })
        const restore = target.append(session.id, { type: 'session.updated', archived: false })
        const deletion = target.destroyArchived(session.id)
        await restore
        expect(await deletion).toBe(false)
        expect(await target.exists(session.id)).toBe(true)
        await target.append(session.id, { type: 'session.updated', archived: true })
        expect(await target.destroyArchived(session.id)).toBe(true)
        expect(await target.exists(session.id)).toBe(false)
      } finally {
        await target.close()
      }
    },
  )
})
