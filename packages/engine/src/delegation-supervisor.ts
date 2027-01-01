import { createHash } from 'node:crypto'
import { isCoordinatorSession, isHelmSession } from '@ari/contracts/helm'
import { isBotSession } from '@ari/contracts/bots'
import type { OperationReceipt } from '@ari/contracts/orchestration'
import { createLogger } from '@ari/shared/logger'
import type { DelegationSettings } from '@ari/contracts/agent-control'
import type { Command } from '@ari/contracts/commands'
import type { JournalEvent } from '@ari/contracts/events'
import type { MessageOrigin } from '@ari/contracts/message'
import type { SessionListEntry, SessionStore } from './session-store'
import { initialReadModel, type SessionReadModel, type UnstampedEvent } from './projection'
import { budgetLine, type TreeSpend } from './tree-budget'
import {
  completionNotice,
  finalAssistantText,
  pendingCompletions,
  routineReport,
  type CompletionReport,
} from './delegation-state'
import { helmReportRecipient } from './helm'
import { RequestSupervisor, type RequestHost } from './request-supervisor'
import { asksOf, forEachOutline, type SessionState } from './session-outline'
import { SupervisorStore } from './supervisor-store'

const log = createLogger('engine:delegation')

/** Long enough for siblings finishing together to share one wake-up. */
const SETTLE_DELAY_MS = 1_200
/**
 * How long a finished child's report is held back while siblings are still
 * running. Children handed out together tend to finish together; without this
 * the parent is woken once per child and spends a turn each time saying it is
 * still waiting for the rest.
 */
const BATCH_WINDOW_MS = 20_000
const RETRY_DELAY_MS = 15_000
const REPORT_CHARS = 4_000
/** The most children one notice names; the message origin schema allows no more. */
const MAX_BATCH = 32
const MAX_ARIA_AUTOMATIC_TURNS = 8

function automaticTurns(model: SessionState): number {
  let count = 0
  for (const ask of [...asksOf(model)].reverse()) {
    if (!ask.origin || ask.origin.kind === 'human') break
    if (['completion', 'coordination'].includes(ask.origin.kind)) count++
  }
  return count
}

export interface SupervisorHost {
  /** The Aria experiment gates its wakes, never ordinary delegation. */
  ariaEnabled?(): boolean
  store: Pick<
    SessionStore,
    'load' | 'loadExisting' | 'loadOutline' | 'exists' | 'listSessions' | 'currentHelmSession'
  >
  policy(): DelegationSettings
  dispatch(
    command: Command,
    origin?: MessageOrigin,
  ): Promise<{ accepted: boolean; reason?: string }>
  /** Ends a turn that an earlier run of Ari left open, which is not a stop. */
  endCutOffTurn(id: string): Promise<{ accepted: boolean }>
  record(id: string, event: UnstampedEvent): Promise<JournalEvent>
  subscribe(listener: (event: JournalEvent) => void): () => void
  /**
   * Whether the engine holds a turn task for the session. Only consulted at
   * start-up, to tell a turn that is running from one a previous run left
   * open in the journal.
   */
  isRunning?(id: string): boolean
  /** True while `parentId` is blocked in `session wait` on `childId`. */
  isWaiting?(parentId: string, childId: string): boolean
  /** Spend across the parent's subtree, for the one budget line in a notice. */
  treeSpend?(rootId: string): Promise<TreeSpend>
  settleDelayMs?: number
  retryDelayMs?: number
  batchWindowMs?: number
  now?(): number
}

/** Every session below `rootId`, parents before their children. */
function subtree(rows: readonly SessionListEntry[], rootId: string): SessionListEntry[] {
  const out: SessionListEntry[] = []
  const seen = new Set<string>([rootId])
  for (let frontier = [rootId]; frontier.length > 0;) {
    const next: string[] = []
    for (const row of rows) {
      if (!row.parentSessionId || seen.has(row.id) || !frontier.includes(row.parentSessionId))
        continue
      seen.add(row.id)
      out.push(row)
      next.push(row.id)
    }
    frontier = next
  }
  return out
}

/**
 * Keeps a delegation tree moving without the parent polling it: finished
 * children wake an idle parent with their reports, and stopping a session
 * stops the work it delegated.
 *
 * A wake-up is only ever started on an idle parent whose last turn ended
 * cleanly and whose queue is empty. Nothing is parked in the parent's queue
 * ahead of time, so a result the parent reads for itself mid-turn simply
 * stops being pending — there is no queued notice to retract.
 *
 * Agents on other machines go on when Ari closes or crashes. A parent whose
 * turn that cut off hears of them too: nobody told it to stop.
 *
 * Whether a session is working is read from its journal, never from whether
 * its provider process is still alive: a provider can take seconds to shut
 * down after its turn has settled, and treating that as work would strand the
 * result it just produced.
 */
export class DelegationSupervisor {
  readonly #timers = new Map<string, ReturnType<typeof setTimeout>>()
  readonly #chains = new Map<string, Promise<void>>()
  /** Parents whose wake-up was refused; any settle may have freed the capacity they need. */
  readonly #refused = new Set<string>()
  readonly #requests: RequestSupervisor
  readonly #reads: SupervisorStore
  readonly #historical = new Set<string>()
  #recovering = false
  #closed = false
  #recovery: Promise<void> | null = null
  readonly #recoveryEvents: JournalEvent[] = []
  #unsubscribe: (() => void) | null = null
  constructor(readonly host: RequestHost) {
    this.#requests = new RequestSupervisor(host)
    this.#reads = new SupervisorStore(() => host.store)
  }

  start(): void {
    if (this.#unsubscribe !== null) return
    this.#closed = false
    this.#reads.start()
    this.#unsubscribe = this.host.subscribe((event) => this.#observe(event))
    this.#requests.start()
    const recovery = this.#recover().catch((error: unknown) => {
      log.warn('delegation recovery failed', { error: String(error) })
    })
    this.#recovery = recovery
    void recovery.finally(() => {
      if (this.#recovery === recovery) this.#recovery = null
    })
  }

  async close(): Promise<void> {
    this.#closed = true
    this.#reads.close()
    const closingRequests = this.#requests.close()
    this.#unsubscribe?.()
    this.#unsubscribe = null
    for (const timer of this.#timers.values()) clearTimeout(timer)
    this.#timers.clear()
    await this.#recovery
    await closingRequests
    await Promise.all([...this.#chains.values()])
  }

  /** Re-checks a parent after the batching delay; repeated calls coalesce. */
  schedule(parentId: string, delayMs = this.host.settleDelayMs ?? SETTLE_DELAY_MS): void {
    if (this.#closed) return
    const existing = this.#timers.get(parentId)
    if (existing) clearTimeout(existing)
    const timer = setTimeout(() => {
      this.#timers.delete(parentId)
      void this.evaluate(parentId)
    }, delayMs)
    timer.unref?.()
    this.#timers.set(parentId, timer)
  }

  /** Delivers whatever is deliverable to `parentId` right now. Never rejects. */
  evaluate(parentId: string): Promise<void> {
    return this.#serial(parentId, async () => {
      await this.#recovery
      await this.#requests.evaluate(parentId)
      await this.#deliver(parentId)
      await this.#bubble(parentId)
    })
  }

  #observe(event: JournalEvent): void {
    if (this.#recovering) {
      this.#recoveryEvents.push(event)
      return
    }
    if (
      event.type === 'user.message.added' &&
      (!event.message.origin || event.message.origin.kind === 'human')
    ) {
      if ([...this.#historical].some((key) => key.startsWith(`${event.sessionId}:`)))
        void this.#serial(event.sessionId, async () => {
          const model = await this.#reads.store.load(event.sessionId)
          const aria = isHelmSession(model.session)
          // A human return also releases reports held through a restart.
          for (const { childSessionId, turnId } of pendingCompletions(model))
            if (aria || (await this.#onMachine(childSessionId)))
              this.#historical.delete(`${event.sessionId}:${childSessionId}:${turnId}`)
        })
    } else if (
      event.type === 'child.session.settled' ||
      event.type === 'child.session.acknowledged'
    )
      this.schedule(event.sessionId)
    else if (event.type === 'turn.settled') {
      for (const parentId of this.#refused) this.schedule(parentId)
      if (event.stopReason === 'completed') this.schedule(event.sessionId)
      else if (event.stopReason === 'interrupted')
        void this.#serial(event.sessionId, async () => {
          await this.#stopped(event.sessionId, undefined, event.cutOff)
        })
    }
  }

  async #onMachine(sessionId: string): Promise<boolean> {
    return (await this.#reads.store.loadOutline(sessionId))?.session?.machine !== undefined
  }

  #serial(parentId: string, run: () => Promise<void>): Promise<void> {
    const next = (this.#chains.get(parentId) ?? Promise.resolve()).then(run).catch((error) => {
      log.error('delegation supervision failed', { parentId, error: String(error) })
    })
    this.#chains.set(parentId, next)
    void next.finally(() => {
      if (this.#chains.get(parentId) === next) this.#chains.delete(parentId)
    })
    return next
  }

  #acknowledge(
    parentId: string,
    childSessionId: string,
    turnId: string,
    via: 'delivered' | 'disposed',
  ): Promise<JournalEvent> {
    return this.host.record(parentId, {
      type: 'child.session.acknowledged',
      childSessionId,
      turnId,
      via,
    })
  }

  /**
   * No turn survives a restart, but its `turn.started` does. A child left that
   * way would read as working forever: its parent would wait on it, and be
   * told it is still running. Settling it as interrupted says what happened.
   */
  async #recover(): Promise<void> {
    const isRunning = this.host.isRunning?.bind(this.host)
    this.#recovering = true
    try {
      const rows = await this.#reads.store.listSessions()
      // Settlement and its cross-session mirror are separate appends. Recover the
      // missing mirror from the source journal before deciding what is historical.
      await forEachOutline(this.#reads.store, rows, async (child, row) => {
        // A turn that settled since start-up is being mirrored by its own settle.
        if (!child.lastTurn || this.#settledSinceStart(row.id, child.lastTurn.turnId)) return
        const aria = await helmReportRecipient(this.#reads.routing, child, child.lastTurn.turnId)
        const recipients = new Set([
          ...(child.session?.parentSessionId ? [child.session.parentSessionId] : []),
          ...(aria ? [aria] : []),
        ])
        for (const recipient of recipients) {
          if (!recipient || recipient === row.id) continue
          const parent = await this.#reads.store.loadOutline(recipient)
          const completion = parent?.childCompletions?.[row.id]
          if (
            !parent?.session ||
            completion?.turnId === child.lastTurn.turnId ||
            (completion?.settledAt ?? -1) > child.lastTurn.settledAt
          )
            continue
          await this.host.record(recipient, {
            type: 'child.session.settled',
            childSessionId: row.id,
            turnId: child.lastTurn.turnId,
            stopReason: child.lastTurn.stopReason,
            settledAt: child.lastTurn.settledAt,
          })
        }
      })
      const receivers = [
        ...rows.flatMap((row) => row.parentSessionId ?? []),
        ...rows.filter((row) => isCoordinatorSession(row)).map((row) => row.id),
      ]
      const parents = [...new Set(receivers)].map((id) => ({ id }))
      await forEachOutline(this.#reads.store, parents, async (parent, { id: parentId }) => {
        await this.#reconcileDeliveries(parentId)
        // Historical reports remain readable, without starting unattended provider turns.
        for (const pending of pendingCompletions(parent))
          if (!this.#settledSinceStart(pending.childSessionId, pending.turnId))
            this.#historical.add(`${parentId}:${pending.childSessionId}:${pending.turnId}`)
      })
      if (isRunning)
        await forEachOutline(
          this.#reads.store,
          rows.filter((row) => row.parentSessionId),
          async (child, row) => {
            // Asked after the read, so a turn that started meanwhile is left alone.
            // One on another machine has gone on working there.
            if (child.activeTurnId === null || isRunning(row.id) || child.session?.machine) return
            // Journal interruption, but never replay an unconfirmed provider submission.
            await this.host.endCutOffTurn(row.id)
          },
        )
    } finally {
      this.#recovering = false
      const events = this.#recoveryEvents.splice(0)
      if (this.#unsubscribe) for (const event of events) this.#observe(event)
    }
  }

  /** Whether this turn settled while recovery was reading, not in an earlier run. */
  #settledSinceStart(sessionId: string, turnId: string): boolean {
    return this.#recoveryEvents.some(
      (event) =>
        event.type === 'turn.settled' && event.sessionId === sessionId && event.turnId === turnId,
    )
  }

  /**
   * A stop is the user (or an ancestor) saying "enough". Everything below the
   * stopped session stops with it, at any depth: a child that already ended
   * its turn to wait for its own children has nothing to interrupt, but the
   * work it delegated does, and results waiting to wake any of them are
   * dropped so that nothing restarts afterwards. A turn that Ari itself cut
   * off says nothing about agents on other machines: they and their results stay.
   */
  async #stopped(
    sessionId: string,
    cascade = this.host.policy().cascadeStop,
    cutOff = false,
  ): Promise<number> {
    const model = await this.#reads.store.load(sessionId)
    if (!model.session) return 0
    if (isHelmSession(model.session) && this.host.ariaEnabled?.() === false) return 0
    const drop = async (parentId: string, parent: SessionReadModel): Promise<void> => {
      for (const { childSessionId, turnId } of pendingCompletions(parent))
        if (!cutOff || !(await this.#onMachine(childSessionId)))
          await this.#acknowledge(parentId, childSessionId, turnId, 'disposed')
    }
    await drop(sessionId, model)
    if (!cascade) return 0
    let interrupted = 0
    for (const row of subtree(await this.#reads.store.listSessions(), sessionId)) {
      const descendant = await this.#reads.store.load(row.id)
      if (descendant.activeTurnId === null) {
        await drop(row.id, descendant)
        continue
      }
      if (cutOff && descendant.session?.machine) continue
      // Acknowledged first: the settle this interrupt produces must not wake
      // the session above it.
      if (row.parentSessionId)
        await this.#acknowledge(row.parentSessionId, row.id, descendant.activeTurnId, 'disposed')
      const ended = cutOff
        ? await this.host.endCutOffTurn(row.id)
        : await this.host.dispatch({ type: 'turn.interrupt', sessionId: row.id })
      if (ended.accepted) interrupted++
    }
    return interrupted
  }

  /**
   * Stops everything below a session that has no turn of its own to stop, and
   * resolves with how many turns that interrupted. Results already waiting to
   * wake it are dropped first: stopping the children it has left must not be
   * answered by a turn about the ones that finished.
   */
  stopBelow(rootId: string): Promise<number> {
    let interrupted = 0
    return this.#serial(rootId, async () => {
      interrupted = await this.#stopped(rootId, true)
    }).then(() => interrupted)
  }

  /**
   * A session whose own outcome is being held by its parent (because work it
   * delegated was unfinished) has that parent look again once it goes quiet.
   */
  async #bubble(sessionId: string): Promise<void> {
    const model = await this.#reads.store.loadExisting(sessionId)
    if (!model) return
    const parentId =
      model.session?.parentSessionId ??
      (model.lastTurn
        ? await helmReportRecipient(this.#reads.store, model, model.lastTurn.turnId)
        : null)
    if (!parentId || model.activeTurnId !== null) return
    const parent = await this.#reads.store.loadExisting(parentId)
    if (parent && pendingCompletions(parent).some((entry) => entry.childSessionId === sessionId))
      this.schedule(parentId)
  }

  async #reconcileDeliveries(parentId: string): Promise<void> {
    const parent = await this.#reads.store.loadOutline(parentId)
    if (!parent) return
    for (const operation of Object.values(parent.orchestration?.operations ?? {})) {
      if (operation.method !== 'child.result.delivery') continue
      const accepted = parent.asks.some(
        ({ origin }) =>
          origin?.kind === 'completion' && origin.deliveryId === operation.operationId,
      )
      const result = operation.result as {
        accepted?: boolean
        deliveries?: { childSessionId: string; turnId: string }[]
      }
      if (accepted || (operation.status === 'completed' && result?.accepted)) {
        for (const entry of result?.deliveries ?? []) {
          const seen = (await this.#reads.store.loadOutline(parentId))?.childCompletions?.[
            entry.childSessionId
          ]
          // A delivery is made from the child's recorded turn. Once a later settle
          // replaces that record, the older turn is settled history: acknowledging
          // it again changes nothing and wakes this check again, forever.
          if (!seen || (seen.turnId === entry.turnId && !seen.acknowledged))
            await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'delivered')
        }
        if (operation.status !== 'completed')
          await this.host.record(parentId, {
            type: 'orchestration.operation.updated',
            operation: {
              ...operation,
              status: 'completed',
              completedAt: Date.now(),
              result: { ...result, accepted: true },
            },
          })
      } else if (operation.status === 'started') {
        await this.host.record(parentId, {
          type: 'orchestration.operation.updated',
          operation: {
            ...operation,
            status: 'uncertain',
            detail:
              'Result notice acceptance is uncertain. Inspect the parent transcript; delivery will not be repeated automatically.',
          },
        })
      }
      if (!accepted && operation.status !== 'completed')
        for (const entry of result?.deliveries ?? [])
          this.#historical.add(`${parentId}:${entry.childSessionId}:${entry.turnId}`)
    }
  }

  async #deliver(parentId: string): Promise<void> {
    if (
      this.host.ariaEnabled?.() === false &&
      isHelmSession((await this.#reads.store.loadExisting(parentId))?.session)
    )
      return
    await this.#reconcileDeliveries(parentId)
    const policy = this.host.policy()
    if (!policy.enabled || !policy.autoDeliverResults) return
    const parent = await this.#reads.store.loadExisting(parentId)
    if (!parent?.session || parent.session.archived) {
      this.#refused.delete(parentId)
      return
    }
    const pending = pendingCompletions(parent)
    if (pending.length === 0) {
      this.#refused.delete(parentId)
      return
    }
    // Held, not dropped: the next clean settle re-checks.
    if (parent.activeTurnId !== null) return
    const cutOff = parent.lastTurn?.cutOff === true
    if (!cutOff && parent.lastTurn?.stopReason !== 'completed') return
    if (parent.queuedMessages.length > 0) return

    const rows = await this.#reads.store.listSessions()
    const models = new Map<string, SessionReadModel>()
    const load = async (id: string): Promise<SessionReadModel> => {
      const known =
        models.get(id) ?? (await this.#reads.store.loadExisting(id)) ?? initialReadModel()
      models.set(id, known)
      return known
    }
    /** The sessions at or below `id` that are working or have work queued. */
    const liveWithin = async (id: string): Promise<SessionReadModel[]> => {
      const live: SessionReadModel[] = []
      for (const member of [id, ...subtree(rows, id).map((row) => row.id)]) {
        const model = await load(member)
        if (model.activeTurnId !== null || model.queuedMessages.length > 0) live.push(model)
      }
      return live
    }
    /** Whether `id` is yet to be woken with a result. One held for the user's return wakes nobody. */
    const owed = async (id: string, model: SessionReadModel): Promise<boolean> => {
      for (const own of pendingCompletions(model)) {
        if (own.stopReason === 'interrupted') continue
        const held = this.#historical.has(`${id}:${own.childSessionId}:${own.turnId}`)
        if (!held || !(await load(own.childSessionId)).session?.machine) return true
      }
      return false
    }

    const reports: CompletionReport[] = []
    const delivered: { childSessionId: string; turnId: string }[] = []
    let oldest = Number.POSITIVE_INFINITY
    for (const entry of pending) {
      if (this.#historical.has(`${parentId}:${entry.childSessionId}:${entry.turnId}`)) continue
      if (cutOff && !(await load(entry.childSessionId)).session?.machine) continue
      if (delivered.length >= MAX_BATCH) break
      if (this.host.isWaiting?.(parentId, entry.childSessionId)) continue
      // A stop never starts work. Whoever stopped this child, waking its
      // parent to react would answer "enough" with a new turn; the parent
      // sees the stop the next time it asks for status.
      if (entry.stopReason === 'interrupted') {
        await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'disposed')
        continue
      }
      const child = await load(entry.childSessionId)
      if (!child.session) {
        await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'disposed')
        continue
      }
      // A turn a person started in the child is their conversation. Its answer
      // went to them; reporting it to the parent would start a turn nobody
      // asked for, and could have the parent prompt the child back.
      const asked = child.messages.find(
        (message) => message.role === 'user' && message.turnId === entry.turnId,
      )
      const asker = asked?.origin?.kind === 'session' ? asked.origin.sessionId : null
      if (asked !== undefined && (asked.origin === undefined || asked.origin.kind === 'human')) {
        await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'disposed')
        continue
      }
      // Aria asked for this turn and hears about it itself; the parent did not.
      if (
        asker !== null &&
        asker !== parentId &&
        rows.some((row) => row.id === asker && isCoordinatorSession(row))
      ) {
        await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'disposed')
        continue
      }
      // Its turn ended cleanly, but it is working again or waiting on work it
      // delegated itself: "I have handed this out" is not the result. It will
      // settle again, or go quiet and bubble back here.
      if (
        entry.stopReason === 'completed' &&
        ((await liveWithin(entry.childSessionId)).length > 0 ||
          (await owed(entry.childSessionId, child)))
      )
        continue
      if (child.activeTurnId !== null) continue
      const errorMessage =
        child.lastTurn?.turnId === entry.turnId ? (child.lastTurn.errorMessage ?? null) : null
      // Inspect the whole report: a marker or question can be beyond the notice's excerpt.
      const report = finalAssistantText(child, entry.turnId, Number.POSITIVE_INFINITY, true)
      if (
        isHelmSession(parent.session) &&
        routineReport({ stopReason: entry.stopReason, errorMessage, text: report.text })
      ) {
        await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'disposed')
        continue
      }
      reports.push({
        sessionId: entry.childSessionId,
        title: child.session.title,
        stopReason: entry.stopReason,
        errorMessage,
        report: finalAssistantText(child, entry.turnId, REPORT_CHARS),
        ...(child.session.machine ? { machine: child.session.machine.name } : {}),
      })
      delivered.push({ childSessionId: entry.childSessionId, turnId: entry.turnId })
      oldest = Math.min(oldest, entry.settledAt)
    }
    if (reports.length === 0) return

    const working: { sessionId: string; title: string }[] = []
    let aboutToFinish = false
    for (const row of rows) {
      if (row.parentSessionId !== parentId || row.archived) continue
      if (delivered.some((entry) => entry.childSessionId === row.id)) continue
      const live = await liveWithin(row.id)
      if (live.length === 0) continue
      working.push({ sessionId: row.id, title: row.title })
      // One parked on an approval or a question is waiting on a person, not about to report.
      if (live.some((m) => m.pendingApprovals.length === 0 && m.pendingInputs.length === 0))
        aboutToFinish = true
    }
    const held = (this.host.now?.() ?? Date.now()) - oldest
    const window = this.host.batchWindowMs ?? BATCH_WINDOW_MS
    if (aboutToFinish && held < window) {
      // Each sibling that settles re-enters here; this timer is the ceiling.
      this.schedule(parentId, window - held)
      return
    }

    // Everything above took time. If the parent moved on in the meantime —
    // most of all if it was started and stopped — the wake-up no longer applies.
    const current = await this.#reads.store.loadExisting(parentId)
    if (
      this.#closed ||
      (isHelmSession(current?.session) && this.host.ariaEnabled?.() === false) ||
      !current ||
      current.activeTurnId !== null ||
      current.lastTurn?.turnId !== parent.lastTurn?.turnId ||
      current.queuedMessages.length > 0
    )
      return
    // Retain results until a human starts a fresh conversation turn.
    if (isCoordinatorSession(current.session) && automaticTurns(current) >= MAX_ARIA_AUTOMATIC_TURNS)
      return
    // `turn.start` rather than an enqueue: refused outright if a turn began
    // after that check, instead of parking a notice behind it.
    const spend = this.host.treeSpend ? await this.host.treeSpend(parentId) : null
    const operationId = `delivery_${createHash('sha256').update(JSON.stringify(delivered)).digest('hex').slice(0, 32)}`
    const previous = (await this.#reads.store.load(parentId)).orchestration?.operations[operationId]
    if (
      previous &&
      (previous.status !== 'completed' || (previous.result as { accepted?: boolean })?.accepted)
    )
      return
    const receipt: OperationReceipt = {
      operationId,
      method: 'child.result.delivery',
      fingerprint: JSON.stringify(delivered),
      status: 'started',
      startedAt: Date.now(),
      completedAt: null,
      detail: null,
      result: { accepted: false, deliveries: delivered },
    }
    await this.host.record(parentId, {
      type: 'orchestration.operation.updated',
      operation: receipt,
    })
    const outcome = await this.host.dispatch(
      {
        type: 'turn.start',
        sessionId: parentId,
        text: completionNotice(
          reports,
          working,
          spend === null ? null : budgetLine(spend, this.host.policy()),
          isHelmSession(parent.session) ? 'helm' : isBotSession(parent.session) ? 'bot' : 'parent',
        ),
        attachments: [],
      },
      {
        kind: 'completion',
        deliveryId: operationId,
        sessionIds: delivered.map((entry) => entry.childSessionId),
      },
    )
    if (!outcome.accepted) {
      await this.host.record(parentId, {
        type: 'orchestration.operation.updated',
        operation: { ...receipt, status: 'completed', completedAt: Date.now() },
      })
      // A nested parent is refused a turn while its root is at capacity. The
      // results stay pending; any settle may free a slot, and a slow timer
      // covers the case where nothing else moves.
      this.#refused.add(parentId)
      this.schedule(parentId, this.host.retryDelayMs ?? RETRY_DELAY_MS)
      return
    }
    this.#refused.delete(parentId)
    for (const entry of delivered)
      await this.#acknowledge(parentId, entry.childSessionId, entry.turnId, 'delivered')
    await this.host.record(parentId, {
      type: 'orchestration.operation.updated',
      operation: {
        ...receipt,
        status: 'completed',
        completedAt: Date.now(),
        result: { accepted: true, deliveries: delivered },
      },
    })
  }
}
