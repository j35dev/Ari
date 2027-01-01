import { readFile, rename } from 'node:fs/promises'
import { createLogger } from '@ari/shared/logger'
import {
  CHIEF_AGENTS_DEFAULT,
  CHIEF_ID_PREFIX,
  CHIEFS_PER_PROJECT,
  chiefSchema,
  type Chief,
  type ChiefCreate,
  type ChiefLook,
} from '@ari/contracts/chiefs'
import { randomBotLook, shortId, writeAtomic } from './bots'

const log = createLogger('engine:chiefs')

/** What the store may change; `id`, `projectId` and `createdAt` never do. */
export type ChiefRecordPatch = Partial<Omit<Chief, 'id' | 'projectId' | 'createdAt' | 'updatedAt'>>

/** A look for a Chief made without one. */
export function randomChiefLook(): ChiefLook {
  const { shape, colour } = randomBotLook()
  return { shape, colour }
}

export interface ChiefStoreOptions {
  /** One JSON list, typically `<userData>/chiefs.json`. */
  path: string
  now?: () => number
}

interface State {
  chiefs: Map<string, Chief>
  /** Entries this version cannot read, kept as they are so nothing is lost. */
  unread: unknown[]
}

/**
 * Chiefs on disk. Read once and then kept in memory, since every turn asks
 * whether its session is a Chief's and only this store writes the file.
 */
export class ChiefStore {
  readonly #path: string
  readonly #now: () => number
  #state: Promise<State> | null = null
  #tail: Promise<unknown> = Promise.resolve()

  constructor(options: ChiefStoreOptions) {
    this.#path = options.path
    this.#now = options.now ?? Date.now
  }

  #load(): Promise<State> {
    this.#state ??= this.#read().catch((error: unknown) => {
      // Asked again next time: an unreadable file must not pass for "no Chiefs",
      // which would lift a Chief's limits and let the next save erase it.
      this.#state = null
      throw error
    })
    return this.#state
  }

  async #read(): Promise<State> {
    const state: State = { chiefs: new Map(), unread: [] }
    let text: string
    try {
      text = await readFile(this.#path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return state
      throw error
    }
    let list: unknown
    try {
      list = JSON.parse(text)
    } catch {
      list = null
    }
    if (!Array.isArray(list)) {
      // Set aside rather than overwritten, so it can still be repaired by hand.
      const kept = `${this.#path}.${String(this.#now())}.broken`
      await rename(this.#path, kept)
      log.error('the Chiefs file is damaged, so their chats are ordinary leads until it is repaired', {
        kept,
      })
      return state
    }
    for (const entry of list) {
      const parsed = chiefSchema.safeParse(entry)
      if (parsed.success) state.chiefs.set(parsed.data.id, parsed.data)
      else state.unread.push(entry)
    }
    return state
  }

  #mutate<R>(change: (chiefs: Map<string, Chief>) => R): Promise<R> {
    const run = this.#tail
      .catch(() => undefined)
      .then(async () => {
        const state = await this.#load()
        const chiefs = new Map(state.chiefs)
        const result = change(chiefs)
        // Ari 0.6.0 cannot read a Chief without `agents`, so going back to it would lose them all.
        const saved = [...chiefs.values()].map((chief) => ({ ...chief, agents: null }))
        await writeAtomic(this.#path, JSON.stringify([...saved, ...state.unread], null, 2))
        this.#state = Promise.resolve({ ...state, chiefs })
        return result
      })
    this.#tail = run
    return run
  }

  /** Every Chief, oldest first. */
  async list(): Promise<Chief[]> {
    return [...(await this.#load()).chiefs.values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )
  }

  async get(chiefId: string): Promise<Chief | null> {
    return (await this.#load()).chiefs.get(chiefId) ?? null
  }

  /** The Chief work for a project goes to: its first, if it ever has several. */
  async forProject(projectId: string): Promise<Chief | null> {
    return (await this.list()).find((chief) => chief.projectId === projectId) ?? null
  }

  async forSession(sessionId: string): Promise<Chief | null> {
    return (await this.list()).find((chief) => chief.sessionId === sessionId) ?? null
  }

  create(input: ChiefCreate, sessionId: string | null = null): Promise<Chief> {
    return this.#mutate((chiefs) => {
      const here = [...chiefs.values()].filter((chief) => chief.projectId === input.projectId)
      if (here.length >= CHIEFS_PER_PROJECT)
        throw new Error(`This project already has a Chief, ${here[0]?.name ?? ''}.`)
      const now = this.#now()
      const chief = chiefSchema.parse({
        id: `${CHIEF_ID_PREFIX}${shortId()}`,
        projectId: input.projectId,
        name: input.name,
        look: input.look ?? randomChiefLook(),
        driverKind: input.driverKind,
        modelId: input.modelId,
        effort: input.effort ?? null,
        permissionMode: input.permissionMode ?? 'full',
        instructions: input.instructions ?? '',
        maxAgents: input.maxAgents ?? CHIEF_AGENTS_DEFAULT,
        sessionId,
        createdAt: now,
        updatedAt: now,
      })
      chiefs.set(chief.id, chief)
      return chief
    })
  }

  update(chiefId: string, patch: ChiefRecordPatch): Promise<Chief> {
    return this.#mutate((chiefs) => {
      const before = chiefs.get(chiefId)
      if (!before) throw new Error('That Chief no longer exists.')
      const chief = chiefSchema.parse({ ...before, ...patch, updatedAt: this.#now() })
      chiefs.set(chiefId, chief)
      return chief
    })
  }

  remove(chiefId: string): Promise<Chief> {
    return this.#mutate((chiefs) => {
      const chief = chiefs.get(chiefId)
      if (!chief) throw new Error('That Chief no longer exists.')
      chiefs.delete(chiefId)
      return chief
    })
  }
}
