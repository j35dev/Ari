import { randomBytes, randomUUID } from 'node:crypto'
import { existsSync, readFileSync } from 'node:fs'
import { mkdir, readdir, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import type { z } from 'zod'
import {
  BOT_HUES,
  BOT_ID_PREFIX,
  BOT_MAX,
  BOT_SHAPES,
  BOT_STYLES,
  botIdSchema,
  botLookSchema,
  botSchema,
  type Bot,
  type BotCreate,
  type BotLook,
  type BotPatch,
} from '@ari/contracts/bots'

/**
 * Replaces `path` atomically (temp file plus rename), so a crash mid-write can
 * never leave a torn file that makes a bot disappear. Windows AV and indexers
 * can hold the target briefly, so the rename retries like projects.ts.
 */
export async function writeAtomic(path: string, data: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true })
  const tmp = `${path}.${randomUUID()}.tmp`
  await writeFile(tmp, data, 'utf8')
  for (let attempt = 0; attempt < 5; attempt++) {
    try {
      await rename(tmp, path)
      return
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 25 * (attempt + 1)))
    }
  }
  await writeFile(path, data, 'utf8')
  await rm(tmp, { force: true }).catch(() => undefined)
}

/**
 * One JSON file holding a list. Reads keep the entries that still parse, so one
 * bad record never hides the rest; changes run one at a time, so two callers
 * (the user and the bot's own CLI) cannot overwrite each other.
 */
export class JsonListFile<T> {
  #tail: Promise<unknown> = Promise.resolve()

  constructor(
    readonly path: string,
    readonly schema: z.ZodType<T>,
  ) {}

  async read(): Promise<T[]> {
    let parsed: unknown
    try {
      parsed = JSON.parse(await readFile(this.path, 'utf8'))
    } catch {
      return []
    }
    if (!Array.isArray(parsed)) return []
    return parsed.flatMap((value) => {
      const result = this.schema.safeParse(value)
      return result.success ? [result.data] : []
    })
  }

  /** Reads, applies `change`, and writes the result back; returns what `change` returned. */
  mutate<R>(
    change: (items: T[]) => { items: T[]; result: R } | Promise<{ items: T[]; result: R }>,
  ): Promise<R> {
    const run = this.#tail
      .catch(() => undefined)
      .then(async () => {
        const next = await change(await this.read())
        await writeAtomic(this.path, JSON.stringify(next.items, null, 2))
        return next.result
      })
    this.#tail = run
    return run
  }
}

/** A short lowercase id that fits the contract's `shortId` and bot id patterns. */
export function shortId(bytes = 6): string {
  return randomBytes(bytes).toString('hex')
}

/** A pleasant look for a bot made without one. */
export function randomBotLook(random: () => number = Math.random): BotLook {
  const pick = <T>(list: readonly T[]): T =>
    list[Math.floor(random() * list.length) % list.length] as T
  return botLookSchema.parse({
    shape: pick(BOT_SHAPES),
    // Dither is Ari's house style, so new bots lean towards it.
    style: random() < 0.5 ? 'dither' : pick(BOT_STYLES),
    colour: Math.floor(random() * BOT_HUES.length) % BOT_HUES.length,
  })
}

const recordSchema = botSchema.omit({ instructions: true })

/** Where one bot keeps its files. `home` is its project folder and session cwd. */
export function botPaths(dir: string, botId: string) {
  const root = join(dir, botId)
  return {
    root,
    record: join(root, 'bot.json'),
    instructions: join(root, 'instructions.md'),
    memory: join(root, 'memory.json'),
    routines: join(root, 'routines.json'),
    runs: join(root, 'runs.json'),
    cards: join(root, 'cards.json'),
    state: join(root, 'state.json'),
    home: join(root, 'home'),
    knowledge: join(root, 'home', 'knowledge'),
  }
}

/**
 * Resolves a bot id to its hidden project: the folder is the bot's home and
 * the name is the bot's. Synchronous and read straight from disk, so the
 * project store can answer for a bot with no start-up ordering to get wrong.
 */
export function botProjectResolver(
  dir: string,
): (projectId: string) => { path: string; name: string } | null {
  return (projectId) => {
    if (!botIdSchema.safeParse(projectId).success) return null
    const paths = botPaths(dir, projectId)
    if (!existsSync(paths.record)) return null
    let name = 'Bot'
    try {
      const record = JSON.parse(readFileSync(paths.record, 'utf8')) as { name?: unknown }
      if (typeof record.name === 'string' && record.name.trim()) name = record.name.trim()
    } catch {
      // A torn record still has a home; the session can run under a plain name.
    }
    return { path: paths.home, name }
  }
}

export interface BotStoreOptions {
  /** Directory holding one folder per bot (typically <userData>/bots). */
  dir: string
  now?: () => number
}

/**
 * Bots on disk. Each bot is a folder holding `bot.json` (the record without
 * its instructions), `instructions.md` and a `home` folder; the JSON file's
 * presence is what makes the bot exist. Records are cached after the first
 * read, since the roster is drawn often and only this store writes them.
 */
export class BotStore {
  readonly dir: string
  readonly #now: () => number
  #cache: Map<string, Bot> | null = null
  #loading: Promise<Map<string, Bot>> | null = null
  #tail: Promise<unknown> = Promise.resolve()

  constructor(options: BotStoreOptions) {
    this.dir = options.dir
    this.#now = options.now ?? Date.now
  }

  paths(botId: string) {
    return botPaths(this.dir, botId)
  }

  async #all(): Promise<Map<string, Bot>> {
    if (this.#cache) return this.#cache
    this.#loading ??= (async () => {
      let entries: string[] = []
      try {
        entries = await readdir(this.dir)
      } catch {
        // No folder yet means no bots.
      }
      const bots = new Map<string, Bot>()
      for (const entry of entries) {
        // The same directory holds `teams/`; only bot ids are bots.
        if (!botIdSchema.safeParse(entry).success) continue
        const bot = await this.#read(entry)
        if (bot) bots.set(bot.id, bot)
      }
      this.#cache = bots
      return bots
    })().finally(() => {
      this.#loading = null
    })
    return this.#loading
  }

  async #read(id: string): Promise<Bot | null> {
    const paths = this.paths(id)
    let record: unknown
    try {
      record = JSON.parse(await readFile(paths.record, 'utf8'))
    } catch {
      return null
    }
    let instructions = ''
    try {
      instructions = await readFile(paths.instructions, 'utf8')
    } catch {
      // Missing instructions leave the bot without any, not missing.
    }
    const parsed = botSchema.safeParse({ ...(record as object), instructions })
    return parsed.success && parsed.data.id === id ? parsed.data : null
  }

  async #write(bot: Bot): Promise<void> {
    const paths = this.paths(bot.id)
    await mkdir(paths.home, { recursive: true })
    const { instructions, ...record } = bot
    await writeAtomic(paths.instructions, instructions)
    await writeAtomic(paths.record, JSON.stringify(recordSchema.parse(record), null, 2))
  }

  #serial<R>(work: () => Promise<R>): Promise<R> {
    const run = this.#tail.catch(() => undefined).then(work)
    this.#tail = run
    return run
  }

  /** Every bot, oldest first, so the roster keeps the order they were made in. */
  async list(): Promise<Bot[]> {
    return [...(await this.#all()).values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )
  }

  async get(id: string): Promise<Bot | null> {
    return (await this.#all()).get(id) ?? null
  }

  /**
   * Finds a bot by the name a person or another bot would type after an `@`:
   * case-insensitive, with spaces optional ("@release bot" and "@releasebot").
   */
  async findByName(name: string): Promise<Bot | null> {
    const wanted = mentionKey(name)
    if (!wanted) return null
    return (await this.list()).find((bot) => mentionKey(bot.name) === wanted) ?? null
  }

  /** Creates the record and its home folder. The permanent session is attached afterwards. */
  create(input: BotCreate): Promise<Bot> {
    return this.#serial(async () => {
      const bots = await this.#all()
      if (bots.size >= BOT_MAX) throw new Error(`Ari keeps at most ${String(BOT_MAX)} bots.`)
      let id = `${BOT_ID_PREFIX}${shortId()}`
      while (bots.has(id)) id = `${BOT_ID_PREFIX}${shortId()}`
      const at = this.#now()
      const bot = botSchema.parse({
        id,
        name: input.name,
        role: input.role,
        look: input.look ?? randomBotLook(),
        instructions: input.instructions,
        driverKind: input.driverKind,
        modelId: input.modelId,
        effort: input.effort ?? null,
        // Bots act on their own between messages, so they start with full access.
        permissionMode: input.permissionMode ?? 'full',
        accountId: input.accountId ?? null,
        sessionId: null,
        createdAt: at,
        updatedAt: at,
      })
      await this.#write(bot)
      bots.set(bot.id, bot)
      return bot
    })
  }

  update(id: string, patch: BotPatch & { sessionId?: string | null }): Promise<Bot> {
    return this.#serial(async () => {
      const bots = await this.#all()
      const current = bots.get(id)
      if (!current) throw new Error('That bot no longer exists.')
      const defined = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      )
      const bot = botSchema.parse({ ...current, ...defined, id, updatedAt: this.#now() })
      await this.#write(bot)
      bots.set(id, bot)
      return bot
    })
  }

  /** Removes the bot and everything under its folder, home included. */
  delete(id: string): Promise<boolean> {
    return this.#serial(async () => {
      const bots = await this.#all()
      if (!bots.has(id) || !botIdSchema.safeParse(id).success) return false
      bots.delete(id)
      // The record goes first: without it the bot is gone even if a busy file
      // keeps part of the folder around until the next attempt.
      await rm(this.paths(id).record, { force: true })
      await rm(this.paths(id).root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 })
      return true
    })
  }
}

/** The form a name is compared in for `@name` lookups. */
export function mentionKey(name: string): string {
  return name.replace(/^@/, '').replace(/\s+/g, '').toLowerCase()
}
