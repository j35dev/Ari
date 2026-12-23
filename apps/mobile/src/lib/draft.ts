import { remoteCommandEnvelopeSchema } from '@ari/contracts/remote'

export interface PendingSubmission {
  key: string
  text: string
  mode: 'send' | 'queue' | 'steer'
  attachmentIds: string[]
  /** The chat's newest message as this one left; `null` when it had none. */
  after?: string | null
  /** Queued messages with the same words as this one left. */
  twins?: number
}

/** Drafts are local to this tab and computer. They are restored, never automatically sent. */
export function readDraft(
  origin: string | null,
  sessionId: string,
  deviceId: string | null = null,
): string {
  try {
    return sessionStorage.getItem(draftKey(origin, sessionId, deviceId)) ?? ''
  } catch (error) {
    console.warn('Could not restore the mobile draft', error)
    return ''
  }
}

/** Persist draft text without attachment bytes or authentication credentials. */
export function writeDraft(
  origin: string | null,
  sessionId: string,
  text: string,
  deviceId: string | null = null,
): void {
  try {
    const key = draftKey(origin, sessionId, deviceId)
    if (text.length === 0) sessionStorage.removeItem(key)
    else sessionStorage.setItem(key, text)
  } catch (error) {
    console.warn('Could not save the mobile draft', error)
  }
}
function draftKey(origin: string | null, sessionId: string, deviceId: string | null): string {
  return `ari.draft:${origin ?? ''}:${deviceId ?? ''}:${sessionId}`
}

/**
 * Messages whose arrival was never confirmed, oldest first. They are kept so a
 * reload can look for them under the same key; none is ever sent again by itself.
 */
export function readPending(
  origin: string | null,
  deviceId: string | null,
  sessionId: string,
): PendingSubmission[] {
  try {
    const stored = sessionStorage.getItem(pendingKey(origin, deviceId, sessionId))
    if (stored === null) return []
    const value = JSON.parse(stored) as unknown
    // One command by itself is what earlier versions kept.
    return (Array.isArray(value) ? value : [{ command: value }]).flatMap((entry: unknown) => {
      const found = pendingFrom(entry, sessionId)
      return found === null ? [] : [found]
    })
  } catch (error) {
    console.warn('Could not restore the unconfirmed messages', error)
    return []
  }
}

function pendingFrom(entry: unknown, sessionId: string): PendingSubmission | null {
  if (typeof entry !== 'object' || entry === null || !('command' in entry)) return null
  const parsed = remoteCommandEnvelopeSchema.safeParse(entry.command)
  if (!parsed.success) return null
  const command = parsed.data
  if (
    (command.op !== 'session.prompt' &&
      command.op !== 'session.queue' &&
      command.op !== 'session.steer') ||
    command.sessionId !== sessionId
  )
    return null
  const { after, twins } = entry as { after?: unknown; twins?: unknown }
  return {
    key: command.idempotencyKey,
    text: command.text,
    mode:
      command.op === 'session.queue' ? 'queue' : command.op === 'session.steer' ? 'steer' : 'send',
    attachmentIds: 'attachmentIds' in command ? (command.attachmentIds ?? []) : [],
    ...(typeof after === 'string' || after === null ? { after } : {}),
    ...(typeof twins === 'number' ? { twins } : {}),
  }
}

/** Keeps exactly what was sent, under the key it was sent with. */
export function writePending(
  origin: string | null,
  deviceId: string | null,
  sessionId: string,
  pending: readonly PendingSubmission[],
): boolean {
  try {
    const key = pendingKey(origin, deviceId, sessionId)
    if (pending.length === 0) sessionStorage.removeItem(key)
    else
      sessionStorage.setItem(
        key,
        JSON.stringify(
          pending.map((entry) => ({
            command: {
              op:
                entry.mode === 'queue'
                  ? 'session.queue'
                  : entry.mode === 'steer'
                    ? 'session.steer'
                    : 'session.prompt',
              sessionId,
              text: entry.text,
              ...(entry.mode === 'steer' ? {} : { attachmentIds: entry.attachmentIds }),
              clientCommandId: entry.key,
              idempotencyKey: entry.key,
            },
            ...(entry.after === undefined ? {} : { after: entry.after }),
            ...(entry.twins === undefined ? {} : { twins: entry.twins }),
          })),
        ),
      )
    return true
  } catch (error) {
    console.warn('Could not keep the unconfirmed messages', error)
    return false
  }
}
function pendingKey(origin: string | null, deviceId: string | null, sessionId: string): string {
  return `ari.pending:${origin ?? ''}:${deviceId ?? ''}:${sessionId}`
}
