import { journalEventSchema } from '@ari/contracts/events'
import { messageSchema, type Message } from '@ari/contracts/message'
import { remoteTranscriptPageSchema } from '@ari/contracts/remote'
import type { SessionEventFrame } from '@ari/contracts/rpc'

/** Asks a paired computer for one page of a chat's saved messages. */
export type ReadPage = (page: { before?: number; limit?: number }) => Promise<unknown>

type EarlierPages = NonNullable<SessionEventFrame['earlier']>

/** Enough to fill the screen a chat opens on. */
const NEWEST_MESSAGES = 40

export interface NewestMessages {
  snapshot: NonNullable<SessionEventFrame['snapshot']>
  ids: string[]
  /** How many messages are older than these. */
  from: number
}

function parseMessages(sessionId: string, texts: readonly string[]): Message[] {
  return texts.map((text) => {
    const message = messageSchema.parse(JSON.parse(text))
    if (message.sessionId !== sessionId) throw new Error('The host returned another session.')
    return message
  })
}

/** Where a chat's events end, or null when this computer cannot say. */
export async function readLastSeq(read: ReadPage): Promise<number | null> {
  const page = remoteTranscriptPageSchema.parse(await read({ limit: 0 }))
  return page && page.seq >= 0 ? page.seq : null
}

/** The newest messages and every other event, or null when this computer cannot send them. */
export async function readNewest(
  read: ReadPage,
  sessionId: string,
): Promise<NewestMessages | null> {
  const page = remoteTranscriptPageSchema.parse(await read({ limit: NEWEST_MESSAGES }))
  if (page === null || page.seq < 0) return null
  const ids = parseMessages(sessionId, page.messages).map((message) => message.id)
  for (const { json } of page.controls) {
    const event = journalEventSchema.parse(JSON.parse(json))
    if (event.sessionId !== sessionId || event.seq > page.seq)
      throw new Error('The host returned events that do not belong to this read.')
  }
  const { seq, from, messages, controls } = page
  return { snapshot: { seq, messages, controls }, ids, from }
}

/** Every message before `newest`, oldest page first. Throws unless they join up exactly. */
export async function readEarlier(
  read: ReadPage,
  sessionId: string,
  newest: NewestMessages,
): Promise<EarlierPages> {
  const pages: EarlierPages = []
  const seen = new Set(newest.ids)
  for (let before = newest.from; before > 0;) {
    const page = remoteTranscriptPageSchema.parse(await read({ before }))
    if (page === null || page.messages.length === 0 || page.from + page.messages.length !== before)
      throw new Error('The host returned a page that does not join the last one.')
    const messages = parseMessages(sessionId, page.messages)
    for (const { id } of messages) {
      if (seen.has(id)) throw new Error('The host returned a message twice.')
      seen.add(id)
    }
    pages.unshift({ seq: page.seq, messages })
    before = page.from
  }
  return pages
}
