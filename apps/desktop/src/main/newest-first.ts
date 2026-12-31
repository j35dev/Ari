import type { Message } from '@ari/contracts/message'
import type { SessionEventFrame } from '@ari/contracts/rpc'

/** Below this much text a chat arrives whole; splitting it would only add work. */
const WHOLE_CHARS = 1_000_000
/** At least this much goes first: more than a screenful, tool results included. */
const NEWEST_CHARS = 400_000
const NEWEST_MESSAGES = 30
/** Lets the window draw the newest messages before it unpacks the rest. */
const EARLIER_AFTER_MS = 120

/**
 * Cuts a long chat's saved messages where a turn begins, so its newest turns can
 * go ahead of the rest. A chat that is short, or has no such place, stays whole.
 */
export function splitNewest(messages: string[]): { earlier: string[]; newest: string[] } {
  let total = 0
  for (const message of messages) total += message.length
  if (total > WHOLE_CHARS) {
    let taken = 0
    for (let start = messages.length - 1; start > 0; start--) {
      const json = messages[start]!
      taken += json.length
      if (taken < NEWEST_CHARS || messages.length - start < NEWEST_MESSAGES) continue
      const { role, turnId } = JSON.parse(json) as Message
      // A message the user steered in belongs to the turn before it.
      if (
        role === 'user' &&
        (turnId === null || turnId !== (JSON.parse(messages[start - 1]!) as Message).turnId)
      )
        return { earlier: messages.slice(0, start), newest: messages.slice(start) }
    }
  }
  return { earlier: [], newest: messages }
}

/**
 * Wraps a subscription's `send` so a long chat's newest messages go ahead of the
 * end of its replay and the older ones follow it. Every other frame passes as it is.
 */
export function newestFirst(
  send: (frame: SessionEventFrame) => void,
): (frame: SessionEventFrame) => void {
  let earlier: string[] = []
  return (frame) => {
    if (frame.snapshot) {
      const split = splitNewest(frame.snapshot.messages)
      earlier = split.earlier
      send(
        earlier.length === 0
          ? frame
          : {
              ...frame,
              snapshot: { ...frame.snapshot, messages: split.newest },
              earlierFollows: true,
            },
      )
      return
    }
    send(frame)
    if (frame.replayDone !== true || earlier.length === 0) return
    const { sessionId } = frame
    const earlierSaved = earlier
    earlier = []
    setTimeout(() => send({ sessionId, earlierSaved, replay: true }), EARLIER_AFTER_MS)
  }
}
