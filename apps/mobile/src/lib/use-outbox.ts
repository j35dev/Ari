import { useEffect, useLayoutEffect, useMemo, useSyncExternalStore } from 'react'
import { useApp } from './app-state'
import { outboxFor, type Outbox, type OutboxEntry } from './outbox'
import type { Transcript } from './transcript'

/** The messages on their way to a chat, looked after for as long as it is open. */
export function useOutbox(
  sessionId: string,
  transcript: Transcript | null,
): { outbox: Outbox; entries: readonly OutboxEntry[] } {
  const { origin, session, connection, wake, noteSent } = useApp()
  const deviceId = session?.deviceId ?? null
  const outbox = useMemo(
    () => outboxFor(origin, deviceId, sessionId),
    [origin, deviceId, sessionId],
  )
  const entries = useSyncExternalStore(outbox.watch, outbox.entries)
  useEffect(() => {
    outbox.onMoved = noteSent
  }, [outbox, noteSent])
  useEffect(() => {
    if (session !== null && connection === 'connected') outbox.resume(session)
  }, [outbox, session, connection, wake])
  const messages = transcript?.messages
  const queued = transcript?.queued ?? null
  // Before the next paint, so a message is never drawn both ways at once.
  useLayoutEffect(() => {
    if (messages !== undefined) outbox.seen(messages, queued)
  }, [outbox, entries, messages, queued])
  return { outbox, entries }
}
