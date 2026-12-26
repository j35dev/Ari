import { createLogger } from '@ari/shared/logger'
import type { Message } from '@ari/contracts/message'
import type { SessionReadModel } from './projection'
import type { SessionStore } from './session-store'

const log = createLogger('engine:outline')

/** Who asked for a turn: a user message without its content. */
export type SessionAsk = Pick<Message, 'turnId' | 'origin'>

/**
 * A session without its transcript: every other field exactly as a full load
 * gives it, and who asked for each turn. It has no `messages`, so it cannot be
 * passed to anything that reads what was said.
 */
export type SessionOutline = Omit<SessionReadModel, 'messages'> & { asks: readonly SessionAsk[] }

/** For readers that need no transcript and take either form. */
export type SessionState = SessionReadModel | SessionOutline

export function asksOf(state: SessionState): readonly SessionAsk[] {
  return 'asks' in state ? state.asks : state.messages.filter((message) => message.role === 'user')
}

export function outlineOf(model: SessionReadModel): SessionOutline {
  const { messages, ...state } = model
  return {
    ...state,
    asks: messages.flatMap(({ role, turnId, origin }) =>
      role === 'user' ? [{ turnId, ...(origin ? { origin } : {}) }] : [],
    ),
  }
}

/**
 * Walks an account by outline. A session that cannot be read, or whose work
 * fails, is logged and skipped: it must not keep the others from recovering.
 */
export async function forEachOutline<Row extends { id: string }>(
  store: Pick<SessionStore, 'loadOutline'>,
  rows: readonly Row[],
  work: (outline: SessionOutline, row: Row) => Promise<void> | void,
  stopped: () => boolean = () => false,
): Promise<void> {
  for (const row of rows) {
    if (stopped()) return
    try {
      const outline = await store.loadOutline(row.id)
      if (stopped()) return
      if (outline) await work(outline, row)
    } catch (error) {
      log.warn('session skipped', { sessionId: row.id, error: String(error) })
    }
  }
}
