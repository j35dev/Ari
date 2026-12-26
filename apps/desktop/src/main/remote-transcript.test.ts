import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import type { Message } from '@ari/contracts/message'
import { REMOTE_TRANSCRIPT_PAGE_CHARS, type RemoteTranscriptPage } from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import { SessionStore } from '@ari/engine/session-store'
import { readTranscriptPage } from './remote-transcript'

const session: Session = {
  id: 'chat',
  projectId: 'project',
  title: 'Long chat',
  driverKind: 'codex',
  modelId: 'model',
  permissionMode: 'ask',
  status: 'idle',
  createdAt: 1,
  updatedAt: 1,
}
const asIs = (event: JournalEvent) => event
let rootDir: string
let store: SessionStore

beforeEach(async () => {
  rootDir = await mkdtemp(join(tmpdir(), 'ari-remote-transcript-'))
  store = new SessionStore({ rootDir })
  await store.append(session.id, { type: 'session.created', session })
})
afterEach(async () => {
  vi.restoreAllMocks()
  await store.close()
  await rm(rootDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
})

const reply = (messageId: string, text: string) =>
  store.append(session.id, {
    type: 'assistant.parts.appended',
    messageId,
    parts: [{ type: 'text', text }],
  })

/** Every page, newest first, as a paired computer asks for them. */
async function readAll(): Promise<NonNullable<RemoteTranscriptPage>[]> {
  const pages: NonNullable<RemoteTranscriptPage>[] = []
  for (let before: number | undefined; before !== 0;) {
    const params = before === undefined ? {} : { before }
    const page: RemoteTranscriptPage = await readTranscriptPage(store, session.id, params, asIs)
    if (page === null) throw new Error('This chat has no saved messages.')
    pages.push(page)
    before = page.from
  }
  return pages
}
const joined = (pages: NonNullable<RemoteTranscriptPage>[]) =>
  pages.toReversed().flatMap((page) => page.messages.map((json) => JSON.parse(json) as Message))

describe('a chat read page by page', () => {
  it('joins up to the whole chat, with no page larger than its bound', async () => {
    const sizes = [1200, 20, 20, 900, 600, 300, 300, 20]
    for (const [index, kilobytes] of sizes.entries())
      await reply(`message_${index}`, 'x'.repeat(kilobytes * 1024))

    const pages = await readAll()
    expect(joined(pages)).toEqual((await store.load(session.id)).messages)
    // A message longer than a page travels alone; the rest are packed together.
    expect(pages.map((page) => page.messages.length)).toEqual([2, 2, 3, 1])
    for (const [index, { messages }] of pages.entries())
      if (messages.length > 1)
        expect(messages.join('').length).toBeLessThanOrEqual(
          index === 0 ? REMOTE_TRANSCRIPT_PAGE_CHARS.newest : REMOTE_TRANSCRIPT_PAGE_CHARS.older,
        )
    // The events that are not message text travel once.
    expect(pages.map((page) => page.controls.length)).toEqual([1, 0, 0, 0])
  })

  it('says how far each page is read while a reply is being written', async () => {
    await reply('old', 'x'.repeat(REMOTE_TRANSCRIPT_PAGE_CHARS.newest))
    await reply('new', 'Working')
    const newest = await readTranscriptPage(store, session.id, {}, asIs)
    expect(newest).toMatchObject({ seq: 2, from: 1 })

    await reply('old', ' and more')
    const older = await readTranscriptPage(store, session.id, { before: 1 }, asIs)
    expect(older).toMatchObject({ seq: 3, from: 0 })
    expect(older?.messages[0]).toContain(' and more')
  })

  it('opens an empty chat, and asks for a replay where nothing is saved as messages', async () => {
    const empty = await readTranscriptPage(store, session.id, {}, asIs)
    expect(empty).toMatchObject({ seq: 0, from: 0, messages: [] })
    expect(empty?.controls).toHaveLength(1)
    expect(await readTranscriptPage(store, session.id, { before: 5 }, asIs)).toBeNull()

    const legacy = new SessionStore({ rootDir: join(rootDir, 'legacy'), storage: 'jsonl' })
    await legacy.append(session.id, { type: 'session.created', session })
    expect(await readTranscriptPage(legacy, session.id, {}, asIs)).toBeNull()
    await legacy.close()
  })

  it('says where a chat ends without reading its messages', async () => {
    await reply('message', 'Done.')
    const saved = vi.spyOn(store, 'readConversationSnapshot')
    expect(await readTranscriptPage(store, session.id, { limit: 0 }, asIs)).toEqual({
      seq: 1,
      from: 1,
      messages: [],
      controls: [],
    })
    expect(saved).not.toHaveBeenCalled()
  })

  it('shares events the way the live stream does', async () => {
    const page = await readTranscriptPage(store, session.id, {}, (event) =>
      event.type === 'session.created'
        ? { ...event, session: { ...event.session, title: 'Hidden' } }
        : event,
    )
    expect(page?.controls[0]?.json).toContain('Hidden')
    expect(page?.controls[0]?.json).not.toContain('Long chat')
  })
})
