import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { z } from 'zod'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('desktop:machine-agents')
const id = z.string().min(1).max(200)
const removalSchema = z.object({
  machineId: id,
  sessionId: id,
  /** The result that was integrated here, which the machine need not keep. */
  integrated: id.optional(),
})
const fileSchema = z.object({
  version: z.literal(1),
  allowed: z.array(id).max(1000),
  removals: z.array(removalSchema).max(10_000),
})
export type AgentRemoval = z.infer<typeof removalSchema>

/**
 * Which machines agents may work on, and what is still to be deleted there. Kept
 * beside the list of machines rather than in it, which an older Ari reads with a
 * closed schema. A file that cannot be read allows nothing.
 */
export class MachineAgentsStore {
  #data: z.infer<typeof fileSchema> = { version: 1, allowed: [], removals: [] }

  constructor(readonly path: string) {
    try {
      this.#data = fileSchema.parse(JSON.parse(readFileSync(path, 'utf8')))
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT')
        log.warn('agent settings of machines unreadable', { error: String(error) })
    }
  }

  allows(machineId: string): boolean {
    return this.#data.allowed.includes(machineId)
  }
  setAllowed(machineId: string, allowed: boolean): void {
    if (this.allows(machineId) === allowed) return
    const others = this.#data.allowed.filter((entry) => entry !== machineId)
    this.#save({ ...this.#data, allowed: allowed ? [...others, machineId] : others })
  }

  removals(): AgentRemoval[] {
    return [...this.#data.removals]
  }
  isLeaving(machineId: string, sessionId: string): boolean {
    return this.#data.removals.some(
      (entry) => entry.sessionId === sessionId && entry.machineId === machineId,
    )
  }
  addRemoval(removal: AgentRemoval): void {
    if (this.#data.removals.some((entry) => entry.sessionId === removal.sessionId)) return
    this.#save({ ...this.#data, removals: [...this.#data.removals, removal] })
  }
  dropRemoval(sessionId: string): void {
    const removals = this.#data.removals.filter((entry) => entry.sessionId !== sessionId)
    if (removals.length !== this.#data.removals.length) this.#save({ ...this.#data, removals })
  }

  #save(next: z.infer<typeof fileSchema>): void {
    mkdirSync(dirname(this.path), { recursive: true })
    const temporary = `${this.path}.tmp`
    writeFileSync(temporary, JSON.stringify(next), { mode: 0o600 })
    renameSync(temporary, this.path)
    this.#data = next
  }
}
