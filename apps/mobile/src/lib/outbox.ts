import type { QueuedMessage } from '@ari/contracts/attachments'
import type { Message } from '@ari/contracts/message'
import { askOutcome, leftOpen, outcomeOf } from './command-outcome'
import { readDraft, readPending, writeDraft, writePending, type PendingSubmission } from './draft'
import { RemoteError } from './gateway-client'
import type { MobileSession } from './session'

/**
 * Messages on their way to one chat. They live here rather than in the composer
 * because a message outlasts it: an approval takes its place, the user goes back
 * to Home, or the phone is locked, all while the answer is still coming.
 */
export interface OutboxEntry extends PendingSubmission {
  /**
   * `sending`: on its way, or its answer was lost and is being looked for.
   * `accepted`: the computer has it; the chat does not show it yet.
   * `unconfirmed`: nobody can say whether it arrived.
   * `refused`: it did not arrive, found out too late to put it back in the field.
   */
  state: 'sending' | 'accepted' | 'unconfirmed' | 'refused'
}

export interface Letter {
  text: string
  mode: PendingSubmission['mode']
  attachmentIds: string[]
}

/** What the chat held as the message left, to tell it from an older one with the same words. */
export interface Before {
  messages: readonly Message[]
  queued: readonly QueuedMessage[] | null
}

export type Sent =
  | { is: 'accepted' }
  /** Not answered; the outbox is finding out. */
  | { is: 'open' }
  /** Turned away at once: the words belong back in the field. */
  | { is: 'refused'; reason: string }
  | { is: 'unkept' }

type Sender = Pick<MobileSession, 'send' | 'query'> &
  Partial<Pick<MobileSession, 'usable' | 'watch'>>

/** An accepted message the chat never shows is let go after this long. */
const SHOWN_WITHIN_MS = 10_000

const OPS = { send: 'session.prompt', queue: 'session.queue', steer: 'session.steer' } as const

const wasAccepted = (result: unknown): boolean =>
  typeof result === 'object' && result !== null && 'accepted' in result && result.accepted === true

export class Outbox {
  readonly #scope: { origin: string | null; deviceId: string | null; sessionId: string }
  readonly #watchers = new Set<() => void>()
  /** Requests still in the air, and questions still being asked. */
  readonly #busy = new Set<string>()
  #entries: readonly OutboxEntry[]
  #travelling = false
  /** Told as a message leaves and again if it turns out not to have arrived. */
  onMoved: ((sessionId: string, left: boolean) => void) | null = null

  constructor(scope: { origin: string | null; deviceId: string | null; sessionId: string }) {
    this.#scope = scope
    this.#entries = readPending(scope.origin, scope.deviceId, scope.sessionId).map((pending) => ({
      ...pending,
      state: 'sending' as const,
    }))
  }

  /** The same array until something changes. */
  entries = (): readonly OutboxEntry[] => this.#entries
  /** Whether a request is in the air; the next message waits so the two cannot swap places. */
  travelling = (): boolean => this.#travelling

  watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  async send(session: Sender, letter: Letter, before: Before): Promise<Sent> {
    const { sessionId } = this.#scope
    const pending: PendingSubmission = {
      ...letter,
      key: crypto.randomUUID(),
      after: before.messages.at(-1)?.id ?? null,
      ...(before.queued === null ? {} : { twins: twinsOf(letter, before.queued) }),
    }
    // Written down before it leaves: a page that dies now still knows to look for it.
    if (!this.#keep([...this.#unsettled(), pending])) return { is: 'unkept' }
    this.#travelling = true
    this.#put([...this.#entries, { ...pending, state: 'sending' }])
    this.onMoved?.(sessionId, true)
    this.#busy.add(pending.key)
    try {
      await session.send(
        {
          op: OPS[pending.mode],
          sessionId,
          text: pending.text,
          ...(pending.attachmentIds.length === 0 ? {} : { attachmentIds: pending.attachmentIds }),
        },
        pending.key,
      )
      this.#accept(pending.key)
      return { is: 'accepted' }
    } catch (error) {
      if (!leftOpen(error)) return this.#turnedAway(pending.key, error)
      if (error instanceof RemoteError && error.code !== 'unreachable') {
        // The computer answers "conflict" both when it said no and when it
        // cannot say, so its own record decides, at once.
        const first = await askOutcome(session, pending.key, wasAccepted)
        if (first.is === 'done') {
          this.#accept(pending.key)
          return { is: 'accepted' }
        }
        if (first.is === 'refused') return this.#turnedAway(pending.key, error)
      }
      this.#busy.delete(pending.key)
      void this.#find(session, pending.key)
      return { is: 'open' }
    } finally {
      this.#busy.delete(pending.key)
      this.#travelling = false
      this.#tell()
    }
  }

  /** Looks for every message whose answer was lost: on opening, on reconnecting, on waking. */
  resume(session: Sender): void {
    for (const entry of this.#entries)
      if (entry.state === 'sending' || entry.state === 'unconfirmed')
        void this.#find(session, entry.key)
  }

  /** The chat itself is the best witness: what it shows, or holds in its queue, has arrived. */
  seen(messages: readonly Message[], queued: readonly QueuedMessage[] | null): void {
    const arrived = this.#entries.filter(
      (entry) => entry.state !== 'refused' && hasArrived(entry, messages, queued),
    )
    if (arrived.length === 0) return
    const keys = new Set(arrived.map((entry) => entry.key))
    this.#put(this.#entries.filter((entry) => !keys.has(entry.key)))
    this.#keep(this.#unsettled())
  }

  remove(key: string): void {
    this.#put(this.#entries.filter((entry) => entry.key !== key))
    this.#keep(this.#unsettled())
  }

  async #find(session: Sender, key: string): Promise<void> {
    if (this.#busy.has(key)) return
    this.#busy.add(key)
    try {
      const outcome = await outcomeOf(session, key, { valid: wasAccepted })
      if (!this.#entries.some((entry) => entry.key === key)) return
      if (outcome.is === 'done') this.#accept(key)
      else {
        this.#mark(key, outcome.is === 'refused' ? 'refused' : 'unconfirmed')
        this.onMoved?.(this.#scope.sessionId, false)
      }
    } finally {
      this.#busy.delete(key)
    }
  }

  #accept(key: string): void {
    this.#mark(key, 'accepted')
    this.#keep(this.#unsettled())
    const kept = this.#entries.find((entry) => entry.key === key)
    // An older computer does not say what is queued, so this row says it until the chat does.
    if (kept?.mode === 'queue' && kept.twins === undefined) return
    setTimeout(() => {
      const entry = this.#entries.find((held) => held.key === key)
      if (entry?.state === 'accepted') this.remove(key)
    }, SHOWN_WITHIN_MS)
  }

  #turnedAway(key: string, error: unknown): Sent {
    this.remove(key)
    this.onMoved?.(this.#scope.sessionId, false)
    return {
      is: 'refused',
      reason: error instanceof Error ? error.message : 'Your computer did not take this message.',
    }
  }

  #unsettled(): PendingSubmission[] {
    return this.#entries
      .filter((entry) => entry.state === 'sending' || entry.state === 'unconfirmed')
      .map(({ state: _state, ...pending }) => pending)
  }
  #keep(pending: readonly PendingSubmission[]): boolean {
    const { origin, deviceId, sessionId } = this.#scope
    return writePending(origin, deviceId, sessionId, pending)
  }
  #mark(key: string, state: OutboxEntry['state']): void {
    this.#put(this.#entries.map((entry) => (entry.key === key ? { ...entry, state } : entry)))
  }
  #put(entries: readonly OutboxEntry[]): void {
    this.#entries = entries
    this.#tell()
  }
  #tell(): void {
    for (const watcher of this.#watchers) watcher()
  }
}

const sameLetter = (letter: Letter, queued: QueuedMessage): boolean =>
  queued.text.trim() === letter.text.trim() &&
  queued.attachments.map((item) => item.id).join() === letter.attachmentIds.join()

function twinsOf(letter: Letter, queued: readonly QueuedMessage[] | null): number {
  return queued?.filter((entry) => sameLetter(letter, entry)).length ?? 0
}

function hasArrived(
  entry: OutboxEntry,
  messages: readonly Message[],
  queued: readonly QueuedMessage[] | null,
): boolean {
  if (twinsOf(entry, queued) > (entry.twins ?? Infinity)) return true
  if (entry.after === undefined) return false
  // A message this phone no longer holds is older than everything it does.
  const from = messages.findIndex((message) => message.id === entry.after) + 1
  return messages.slice(from).some((message) => {
    if (message.role !== 'user') return false
    const text = message.parts.map((part) => (part.type === 'text' ? part.text : '')).join('')
    const images = message.parts.flatMap((part) =>
      part.type === 'image' ? [part.attachmentId] : [],
    )
    return (
      text.trim() === entry.text.trim() && entry.attachmentIds.every((id) => images.includes(id))
    )
  })
}

const outboxes = new Map<string, Outbox>()

/** The one outbox of a chat on a computer, for as long as the app is open. */
export function outboxFor(
  origin: string | null,
  deviceId: string | null,
  sessionId: string,
): Outbox {
  const key = JSON.stringify([origin, deviceId, sessionId])
  let outbox = outboxes.get(key)
  if (outbox === undefined) {
    outbox = new Outbox({ origin, deviceId, sessionId })
    outboxes.set(key, outbox)
  }
  return outbox
}
/** Forgets what is held in memory; tests start from what is stored. */
export function resetOutboxes(): void {
  outboxes.clear()
}

/** Puts words that were turned away back where the chat's draft is kept. */
export function returnToDraft(
  origin: string | null,
  deviceId: string | null,
  sessionId: string,
  text: string,
): void {
  const typed = readDraft(origin, sessionId, deviceId)
  writeDraft(origin, sessionId, typed.trim() ? `${text}\n${typed}` : text, deviceId)
}
