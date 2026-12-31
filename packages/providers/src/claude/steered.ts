import type { AgentEvent } from '@ari/contracts/agent-event'
import type { NativeLine } from './mapper'

/** How long a reply stays open for a message Claude accepted but did not start on. */
export const LATE_READ_MS = 10_000

/**
 * Messages written to a running Claude turn, until Claude reads them. It reads
 * them between tool calls, and repeats each one on its output as it does. One
 * that misses the reply starts another reply by itself, right after the result,
 * so a turn is over only once nothing here is unread.
 */
export class SteeredMessages {
  readonly #unread = new Map<string, string | undefined>()
  #reported = false

  get unread(): readonly string[] {
    return [...this.#unread.keys()]
  }

  add(uuid: string, messageId?: string): void {
    this.#unread.set(uuid, messageId)
  }

  uuidOf(messageId: string): string | undefined {
    return [...this.#unread].find(([, id]) => id === messageId)?.[0]
  }

  /** Notes what one line of output says was read. */
  observe(line: NativeLine): AgentEvent[] {
    const read = [
      ...(line.type === 'user' && line.isReplay && line.uuid ? [line.uuid] : []),
      ...(line.type === 'result' ? (line.user_message_uuids ?? []) : []),
    ]
    if (read.length > 0) this.#reported = true
    // A Claude too old to say what it read gets the benefit of the doubt.
    const seen = line.type === 'result' && !this.#reported ? this.unread : read
    return this.#take(seen, (messageId) => ({ type: 'message-read', messageId }))
  }

  /** The agent will never read these. */
  unsent(uuids: readonly string[]): AgentEvent[] {
    return this.#take(uuids, (messageId) => ({
      type: 'message-dropped',
      messageId,
      outcome: 'unsent',
    }))
  }

  #take(uuids: readonly string[], event: (messageId: string) => AgentEvent): AgentEvent[] {
    return uuids.flatMap((uuid) => {
      if (!this.#unread.has(uuid)) return []
      const messageId = this.#unread.get(uuid)
      this.#unread.delete(uuid)
      return messageId === undefined ? [] : [event(messageId)]
    })
  }
}
