import type { JournalEvent } from '@ari/contracts/events'

export interface HostActivitySummary {
  /** Sessions with a turn running that is not waiting on a person. */
  working: number
  /** Sessions waiting on an approval or an answer. */
  waiting: number
  /** Grows whenever any session changes. */
  seq: number
}

interface SessionActivity {
  turns: Set<string>
  /** Open approvals, with the native sub-agent that asked when there is one. */
  approvals: Map<string, string | undefined>
  inputs: Set<string>
}

/**
 * What the sessions of a host are doing, kept from published events so that a
 * status probe never reads a journal. No turn survives a restart, so starting
 * empty is correct.
 */
export class HostActivity {
  readonly #sessions = new Map<string, SessionActivity>()
  readonly #now: () => number
  #seq = 0

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Continues from the newest stored update, so a restart alone changes nothing. */
  seed(updatedAt: number): void {
    this.#seq = Math.max(this.#seq, updatedAt)
  }

  observe(sessionId: string, event: JournalEvent): void {
    this.#seq = Math.max(this.#seq + 1, this.#now())
    const row = this.#sessions.get(sessionId) ?? {
      turns: new Set<string>(),
      approvals: new Map<string, string | undefined>(),
      inputs: new Set<string>(),
    }
    switch (event.type) {
      case 'turn.started':
        row.turns.add(event.turnId)
        break
      case 'turn.settled':
        row.turns.delete(event.turnId)
        // The parent's questions end with its turn; a background sub-agent's do not.
        row.inputs.clear()
        for (const [id, taskId] of row.approvals) if (taskId === undefined) row.approvals.delete(id)
        break
      case 'approval.requested':
        row.approvals.set(event.approvalId, event.taskId)
        break
      case 'approval.responded':
        row.approvals.delete(event.approvalId)
        break
      case 'input.requested':
        row.inputs.add(event.inputId)
        break
      case 'input.responded':
        row.inputs.delete(event.inputId)
        break
      case 'background.task.updated':
        if (event.status !== 'running')
          for (const [id, taskId] of row.approvals)
            if (
              taskId !== undefined &&
              [event.taskId, event.providerItemId, event.nativeTaskId].includes(taskId)
            )
              row.approvals.delete(id)
        break
      default:
        return
    }
    if (row.turns.size + row.approvals.size + row.inputs.size === 0)
      this.#sessions.delete(sessionId)
    else this.#sessions.set(sessionId, row)
  }

  summary(): HostActivitySummary {
    let working = 0
    let waiting = 0
    for (const row of this.#sessions.values())
      if (row.approvals.size + row.inputs.size > 0) waiting++
      else if (row.turns.size > 0) working++
    return { working, waiting, seq: this.#seq }
  }
}
