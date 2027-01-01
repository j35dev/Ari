import { runningBackgroundTasks } from '@ari/contracts/background-task'
import { MAX_AGENT_EVENTS_WAIT_MS, type RemoteAgentQueryResult } from '@ari/contracts/remote'
import { onMachine, type MachineSession } from '@ari/engine/control-machines'
import type { SessionReadModel, UnstampedEvent } from '@ari/engine/projection'
import type { SessionStore } from '@ari/engine/session-store'
import { createLogger } from '@ari/shared/logger'
import { copiedEntry, type CopiedEntry } from './machine-agent-events'

const log = createLogger('desktop:machine-agent-follow')
/**
 * How often an agent may turn to its parent, which wakes it, before this PC says
 * something to the agent again.
 */
const MAX_UNASKED = 25
/** The shortest time between two questions when the last one brought nothing. */
const PACE_MS = 1000
/** Before a machine that did not answer is asked again, for somebody who waits. */
const AGAIN_MS = 500

export interface FollowHost {
  store: Pick<SessionStore, 'loadExisting' | 'openJournal'>
  connected(machineId: string): boolean
  /** What its journal there holds after `after`; null when the agent is gone. */
  events(
    session: MachineSession,
    after: number,
    waitMs: number,
  ): Promise<RemoteAgentQueryResult<'agent.events'>>
  record(sessionId: string, event: UnstampedEvent): Promise<unknown>
  /** Whether somebody here asked for the stop that a turn just ended with. */
  stoppedHere(session: MachineSession): boolean
  /** Fetches the code of a turn that ended, before anybody hears that it did. */
  collect(session: MachineSession, turnId: string, signal: AbortSignal): Promise<void>
  /** Passes on what the agent says to whoever it works for. */
  tell(session: MachineSession, text: string, key: string): Promise<void>
  /** The agent is not there any more. */
  gone(session: MachineSession): Promise<void>
  /** A task for the agent was taken off its queue there. */
  dropped(session: MachineSession): Promise<void>
  /** What the machine answered is here. */
  heard(session: MachineSession): void
  /** There is work to follow, and the machine does not answer. */
  lost(session: MachineSession): void
}

/** Whether something is still to come from the agent, or still to go to it. */
export function hasOpenWork(
  model: Pick<SessionReadModel, 'activeTurnId' | 'queuedMessages' | 'backgroundTasks'>,
): boolean {
  return (
    model.activeTurnId !== null ||
    model.queuedMessages.length > 0 ||
    runningBackgroundTasks(model.backgroundTasks ?? []).length > 0
  )
}

/**
 * Copies the chats of agents on other machines into their sessions here, entry
 * by entry. Each entry keeps its number there, which says after a restart or a
 * lost connection where to go on, so none is missed and none is written twice.
 */
export class MachineAgentFollower {
  readonly #runs = new Map<string, { stop: AbortController; done: Promise<void> }>()
  readonly #again = new Set<string>()
  readonly #cursors = new Map<string, number>()
  /** Sessions whose copy is complete as far as their machine has told. */
  readonly #current = new Set<string>()
  /** Sessions that get entries at this moment, which `#current` does not tell. */
  readonly #copying = new Set<string>()
  readonly #waiting = new Map<string, Set<(complete: boolean) => void>>()
  /** How often each agent turned to its parent since this PC last wrote to it. */
  readonly #unasked = new Map<string, number>()
  #closed = false

  constructor(readonly host: FollowHost) {}

  /** Copies what is new, and goes on for as long as the agent has work. */
  follow(sessionId: string): void {
    if (this.#closed || this.#muted(sessionId)) return
    if (this.#runs.has(sessionId)) {
      this.#again.add(sessionId)
      return
    }
    const stop = new AbortController()
    const done = this.#run(sessionId, stop.signal)
      .catch(async (error: unknown) => {
        if (stop.signal.aborted) return
        log.warn('copy of a chat interrupted', { sessionId, error: String(error) })
        const model = await this.host.store.loadExisting(sessionId)
        if (model && onMachine(model.session) && hasOpenWork(model)) this.host.lost(model.session)
      })
      .catch(() => undefined)
      .then((over) => {
        this.#runs.delete(sessionId)
        this.#current.delete(sessionId)
        this.#copying.delete(sessionId)
        if (over || stop.signal.aborted) this.#release(sessionId, false)
        if (this.#again.delete(sessionId) && !stop.signal.aborted) this.follow(sessionId)
        else if (this.#waiting.has(sessionId))
          setTimeout(() => {
            if (this.#waiting.has(sessionId)) this.follow(sessionId)
          }, AGAIN_MS)
      })
    this.#runs.set(sessionId, { stop, done })
  }

  /** Somebody here turned to the agent, so its parent hears from it again. */
  listen(sessionId: string): void {
    this.#unasked.delete(sessionId)
  }

  #muted(sessionId: string): boolean {
    return (this.#unasked.get(sessionId) ?? 0) > MAX_UNASKED
  }

  /**
   * Waits until everything the machine has now is here; false if it is not after
   * `limitMs`. Until then a machine that does not answer is asked again, but never
   * connected. With `entries` that includes those the session gets at this moment,
   * such as the end of a turn, which waits for the code of it.
   */
  async catchUp(sessionId: string, limitMs: number, entries = false): Promise<boolean> {
    if (this.#current.has(sessionId) && !(entries && this.#copying.has(sessionId))) return true
    if (this.#muted(sessionId)) return false
    return new Promise<boolean>((resolve) => {
      const waiting = this.#waiting.get(sessionId) ?? new Set()
      const done = (complete: boolean): void => {
        clearTimeout(timer)
        waiting.delete(done)
        if (waiting.size === 0) this.#waiting.delete(sessionId)
        resolve(complete)
      }
      const timer = setTimeout(done, limitMs, false)
      this.#waiting.set(sessionId, waiting.add(done))
      this.follow(sessionId)
    })
  }

  /** Nothing more is written to the session once this resolves. */
  async stop(sessionId: string): Promise<void> {
    const run = this.#runs.get(sessionId)
    run?.stop.abort()
    await run?.done
    this.#release(sessionId, false)
    this.#cursors.delete(sessionId)
    this.#unasked.delete(sessionId)
  }

  /** The last entry of its journal there that is also here; -1 for none. */
  async cursor(sessionId: string): Promise<number> {
    const known = this.#cursors.get(sessionId)
    if (known !== undefined) return known
    let last = -1
    for await (const chunk of (await this.host.store.openJournal(sessionId)).readByChunk())
      for (const entry of chunk) {
        const seq = entry.kind === 'value' ? (entry.value as { remoteSeq?: unknown }).remoteSeq : null
        if (typeof seq === 'number') last = Math.max(last, seq)
      }
    this.#cursors.set(sessionId, last)
    return last
  }

  async close(): Promise<void> {
    this.#closed = true
    await Promise.all([...this.#runs.keys(), ...this.#waiting.keys()].map((id) => this.stop(id)))
  }

  #release(sessionId: string, complete: boolean): void {
    for (const done of [...(this.#waiting.get(sessionId) ?? [])]) done(complete)
  }

  /** True when asking again cannot bring more. */
  async #run(sessionId: string, signal: AbortSignal): Promise<boolean | undefined> {
    for (let caughtUp = false; ;) {
      const model = await this.host.store.loadExisting(sessionId)
      const session = model?.session
      if (signal.aborted || !model || !onMachine(session) || session.archived) return true
      const open = hasOpenWork(model)
      if (caughtUp && !open) return
      if (!this.host.connected(session.machine.id)) {
        if (open) this.host.lost(session)
        return
      }
      const after = await this.cursor(sessionId)
      const asked = Date.now()
      const answer = await abortable(
        this.host.events(session, after, caughtUp ? MAX_AGENT_EVENTS_WAIT_MS : 0),
        signal,
      ).catch((error: unknown) => {
        if (!signal.aborted)
          log.info('machine did not answer for its agent', { sessionId, error: String(error) })
        return undefined
      })
      if (signal.aborted) return
      if (answer === null) {
        await this.host.gone(session)
        return true
      }
      // An answer that says there is more and moves nowhere would be asked for without end.
      if (answer === undefined || answer.last < after || (answer.more && answer.last === after)) {
        if (open) this.host.lost(session)
        return
      }
      if (answer.events.length > 0) this.#copying.add(sessionId)
      for (const raw of answer.events)
        if (!(await this.#copy(session, raw, answer.last, signal))) return true
      this.#copying.delete(sessionId)
      this.host.heard(session)
      const brought = (await this.cursor(sessionId)) > after
      this.#cursors.set(sessionId, answer.last)
      // A machine that answers at once and brings nothing is not asked again at once.
      if (!brought && (answer.more || caughtUp))
        await abortable(pause(PACE_MS - (Date.now() - asked)), signal)
      if (answer.more) continue
      caughtUp = true
      this.#current.add(sessionId)
      this.#release(sessionId, true)
    }
  }

  /** False once the session is not to be written to any more. */
  async #copy(
    session: MachineSession,
    raw: unknown,
    last: number,
    signal: AbortSignal,
  ): Promise<boolean> {
    const model = await this.host.store.loadExisting(session.id)
    if (signal.aborted || !model) return false
    const entry = copiedEntry(raw, model)
    if (!entry || entry.remoteSeq <= (await this.cursor(session.id)) || entry.remoteSeq > last)
      return true
    if (turnsToParent(entry)) {
      const times = (this.#unasked.get(session.id) ?? 0) + 1
      this.#unasked.set(session.id, times)
      if (times > MAX_UNASKED) {
        await abortable(
          this.host.tell(session, MUTED, `muted-${session.id}-${entry.remoteSeq}`),
          signal,
        )
        return false
      }
    }
    // Passing something on waits its turn in the work of the parent, which may be
    // deleting this very session and waiting for the copy to end.
    if (entry.kind === 'message')
      await abortable(this.host.tell(session, entry.text, `remote-${entry.messageId}`), signal)
    else if (entry.kind === 'dropped') await this.host.dropped(session)
    else {
      let { event } = entry
      if (event.type === 'turn.settled') {
        await this.host.collect(session, event.turnId, signal)
        // A stop wakes nobody, as whoever asked for it knows. Of this one nobody here does.
        const expected = this.host.stoppedHere(session)
        if (event.stopReason === 'interrupted' && !expected)
          event = {
            ...event,
            stopReason: 'error',
            errorMessage: `The turn was stopped on ${session.machine.name}, by a person there or because Ari ended.`,
          }
      }
      if (signal.aborted) return false
      await this.host.record(session.id, event)
    }
    this.#cursors.set(session.id, entry.remoteSeq)
    return true
  }
}

const MUTED = `[Added by Ari: this agent turned to you ${MAX_UNASKED} times since you last wrote to it, so Ari stopped listening to it. What it does now waits on its machine. \`ari session message\` to it makes Ari listen again, and \`ari session destroy\` ends it.]`

function turnsToParent(entry: CopiedEntry): boolean {
  return (
    entry.kind === 'message' ||
    (entry.kind === 'event' &&
      ['turn.settled', 'input.requested', 'approval.requested'].includes(entry.event.type))
  )
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, Math.max(0, ms)))

/** Ends the wait for `work`, and not the work itself, when `signal` does. */
export function abortable<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const stop = (): void => reject(signal.reason as Error)
    if (signal.aborted) {
      work.catch(() => undefined)
      return stop()
    }
    signal.addEventListener('abort', stop, { once: true })
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop))
  })
}
