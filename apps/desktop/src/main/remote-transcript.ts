import type { JournalEvent } from '@ari/contracts/events'
import { REMOTE_TRANSCRIPT_PAGE_CHARS, type RemoteTranscriptPage } from '@ari/contracts/remote'
import type { SessionStore } from '@ari/engine/session-store'

/** The last messages of `messages`: as much text as fits in `room`, and at least one of them. */
function lastPage<T>(
  messages: readonly T[],
  textOf: (message: T) => string,
  limit: number,
  room: number,
): string[] {
  const page: string[] = []
  let size = 0
  for (let index = messages.length - 1; index >= 0 && page.length < limit; index--) {
    const text = textOf(messages[index]!)
    size += text.length
    if (page.length > 0 && size > room) break
    page.push(text)
  }
  return page.reverse()
}

/**
 * One page of a chat for a paired computer. The newest page comes from the same
 * saved read a local open uses, with the events that are not message text. Older
 * pages come from the messages in memory, which are at least as new.
 */
export async function readTranscriptPage(
  store: Pick<SessionStore, 'load' | 'readConversationSnapshot'>,
  sessionId: string,
  { before, limit = Infinity }: { before?: number; limit?: number },
  share: (event: JournalEvent) => JournalEvent,
): Promise<RemoteTranscriptPage> {
  if (before === undefined && limit > 0) {
    const saved = await store.readConversationSnapshot(sessionId)
    if (saved === null) return null
    const { newest } = REMOTE_TRANSCRIPT_PAGE_CHARS
    const messages = lastPage(saved.messages, (text) => text, limit, newest)
    const controls = saved.controls.map((row) => {
      const event = JSON.parse(row.json) as JournalEvent
      const shared = share(event)
      return shared === event ? row : { ...row, json: JSON.stringify(shared) }
    })
    const from = saved.messages.length - messages.length
    return { seq: saved.lastSeq, from, messages, controls }
  }
  const { messages, lastSeq } = await store.load(sessionId)
  const end = before ?? messages.length
  if (end > messages.length) return null
  const { older } = REMOTE_TRANSCRIPT_PAGE_CHARS
  const page = lastPage(messages.slice(0, end), (message) => JSON.stringify(message), limit, older)
  return { seq: lastSeq, from: end - page.length, messages: page, controls: [] }
}
