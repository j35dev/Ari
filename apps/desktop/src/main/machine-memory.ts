import { createHash } from 'node:crypto'
import { mkdir, readdir, readFile, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { setTimeout as pause } from 'node:timers/promises'
import { remoteTranscriptPageSchema, type RemoteQuery } from '@ari/contracts/remote'

/** The reads that show a computer's projects, chats and models. */
const LISTS: ReadonlySet<string> = new Set([
  'project.catalog',
  'project.list',
  'session.list',
  'models.list',
  'host.permissions',
  'host.version',
])
const MAX_SESSIONS = 200
const MAX_CHATS = 50
const MAX_MESSAGE_CHARS = 1024 * 1024
const MAX_CONTROL_CHARS = 512 * 1024
/** No answer that is kept comes near it, so a larger file is not one of them. */
const MAX_FILE_BYTES = 16 * 1024 * 1024

const PAGE = '.page.json'
const DETAILS = '.details.json'

const nameOf = (id: string): string => createHash('sha256').update(id).digest('hex').slice(0, 32)

/** The file the answer to a query is kept in, or null when it is not kept. */
function fileOf(query: RemoteQuery): string | null {
  if (LISTS.has(query.op)) return `${query.op}.json`
  if (query.op === 'session.desktop.get') return `${nameOf(query.sessionId)}${DETAILS}`
  if (query.op === 'session.desktop.snapshot' && query.before === undefined && query.limit !== 0)
    return `${nameOf(query.sessionId)}${PAGE}`
  return null
}

/** Windows refuses to replace a file while something reads it, which is soon over. */
async function replace(from: string, to: string): Promise<void> {
  for (let tries = 1; ; tries++)
    try {
      return await rename(from, to)
    } catch (error) {
      if (tries === 10 || (error as NodeJS.ErrnoException).code === 'ENOENT') throw error
      await pause(tries * 10)
    }
}

/** The last rows whose text fits in `room`. */
function lastRows<T>(rows: readonly T[], textOf: (row: T) => string, room: number): T[] {
  let start = rows.length
  for (let size = 0; start > 0; start--) {
    size += textOf(rows[start - 1]!).length
    if (size > room) break
  }
  return rows.slice(start)
}

/** What of an answer is worth keeping, or undefined for one that says nothing. */
function kept(query: RemoteQuery, result: unknown): unknown {
  if (query.op === 'session.list' && Array.isArray(result) && result.length > MAX_SESSIONS) {
    const at = (row: unknown): number =>
      Number((row as { updatedAt?: unknown } | null)?.updatedAt) || 0
    const newest = new Set(
      [...(result as unknown[])].sort((a, b) => at(b) - at(a)).slice(0, MAX_SESSIONS),
    )
    return result.filter((row) => newest.has(row))
  }
  if (query.op === 'session.desktop.snapshot') {
    const page = remoteTranscriptPageSchema.safeParse(result).data
    if (!page) return undefined
    const messages = lastRows(page.messages, (text) => text, MAX_MESSAGE_CHARS)
    const controls = lastRows(page.controls, (row) => row.json, MAX_CONTROL_CHARS)
    const from = page.from + page.messages.length - messages.length
    return { ...page, from, messages, controls }
  }
  return result ?? undefined
}

/**
 * What other computers last answered about their projects and about the chats
 * opened here, so that both can be read while the computer sleeps. It holds only
 * what this desktop read from them anyway, and any of its files may be missing.
 */
export class MachineMemory {
  readonly #dir: string
  /** One after the other, so that a computer is forgotten after what was being written. */
  #work: Promise<unknown> = Promise.resolve()
  /** By path: what still has to be written, of which only the newest counts. */
  readonly #unwritten = new Map<string, string>()
  /** By path: what the file holds, as a hash. */
  readonly #written = new Map<string, string>()

  constructor(dir: string) {
    this.#dir = dir
  }

  /** Keeps the answer to a query that was asked at `askedAt`. */
  note(
    machineId: string,
    host: string,
    query: RemoteQuery,
    result: unknown,
    askedAt: number,
  ): void {
    const file = fileOf(query)
    const value = file === null ? undefined : kept(query, result)
    if (file === null || value === undefined) return
    const path = join(this.#folder(machineId), file)
    const text = JSON.stringify({ host, value })
    const waiting = this.#unwritten.has(path)
    if (waiting || this.#written.get(path) !== nameOf(text)) {
      this.#unwritten.set(path, text)
      if (!waiting) void this.#then(() => this.#flush(machineId, path))
    }
    if (query.op === 'session.list' && Array.isArray(result)) {
      const listed = new Set(result.map((row) => nameOf(String((row as { id?: unknown }).id))))
      void this.#then(() => this.#dropChats(machineId, listed, askedAt))
    }
  }

  /** The last answer of this very host to a query, or null. */
  async recall(machineId: string, host: string, query: RemoteQuery): Promise<unknown> {
    const file = fileOf(query)
    if (file === null) return null
    const path = join(this.#folder(machineId), file)
    try {
      if (!this.#unwritten.has(path) && (await stat(path)).size > MAX_FILE_BYTES) return null
      const text = this.#unwritten.get(path) ?? (await readFile(path, 'utf8'))
      const saved = JSON.parse(text) as { host?: unknown; value?: unknown }
      return saved.host === host ? (saved.value ?? null) : null
    } catch {
      // Missing or damaged: the next answer of the computer writes it again.
      return null
    }
  }

  /** Nothing of this computer stays: it was removed, or it took the access away. */
  forget(machineId: string): Promise<void> {
    const folder = this.#folder(machineId)
    for (const files of [this.#unwritten, this.#written])
      for (const path of files.keys()) if (path.startsWith(folder)) files.delete(path)
    return this.#then(() => rm(folder, { recursive: true, force: true }))
  }

  /** Forgets computers that are not saved any more, should Ari have stopped before it could. */
  keepOnly(machineIds: readonly string[]): Promise<void> {
    const known = new Set(machineIds.map(nameOf))
    return this.#then(async () => {
      for (const name of await readdir(this.#dir))
        if (!known.has(name)) await rm(join(this.#dir, name), { recursive: true, force: true })
    })
  }

  #folder(machineId: string): string {
    return join(this.#dir, nameOf(machineId))
  }
  /** It is only a memory, so a disk that refuses costs nothing but the memory. */
  #then(step: () => Promise<unknown>): Promise<void> {
    const done = this.#work.then(step).then(
      () => undefined,
      () => undefined,
    )
    this.#work = done
    return done
  }

  async #flush(machineId: string, path: string): Promise<void> {
    const text = this.#unwritten.get(path)
    if (text === undefined) return
    const isNew = !this.#written.has(path)
    try {
      await mkdir(this.#folder(machineId), { recursive: true, mode: 0o700 })
      await writeFile(`${path}.tmp`, text, { mode: 0o600 })
      // Forgotten while it was being written.
      if (!this.#unwritten.has(path)) return
      await replace(`${path}.tmp`, path)
      this.#written.set(path, nameOf(text))
    } finally {
      // A newer answer may have come meanwhile.
      if (this.#unwritten.get(path) === text) this.#unwritten.delete(path)
      else if (this.#unwritten.has(path)) void this.#then(() => this.#flush(machineId, path))
    }
    if (isNew && path.endsWith(PAGE)) await this.#dropOldest(machineId)
  }

  /** Chats that are gone there are gone here, unless they came after the list was asked for. */
  async #dropChats(machineId: string, listed: Set<string>, askedAt: number): Promise<void> {
    for (const { chat, at } of await this.#chats(machineId))
      if (!listed.has(chat) && at < askedAt) await this.#dropChat(machineId, chat)
  }
  async #dropOldest(machineId: string): Promise<void> {
    const chats = (await this.#chats(machineId)).sort((a, b) => b.at - a.at)
    for (const { chat } of chats.slice(MAX_CHATS)) await this.#dropChat(machineId, chat)
  }
  /** Each chat kept for a computer, with when it was last written. */
  async #chats(machineId: string): Promise<{ chat: string; at: number }[]> {
    const folder = this.#folder(machineId)
    const chats = new Map<string, number>()
    for (const name of await readdir(folder)) {
      const ending = [PAGE, DETAILS].find((end) => name.endsWith(end))
      if (ending === undefined) continue
      const chat = name.slice(0, -ending.length)
      const { mtimeMs } = await stat(join(folder, name))
      chats.set(chat, Math.max(chats.get(chat) ?? 0, mtimeMs))
    }
    return [...chats].map(([chat, at]) => ({ chat, at }))
  }
  async #dropChat(machineId: string, chat: string): Promise<void> {
    for (const ending of [PAGE, DETAILS]) {
      const path = join(this.#folder(machineId), `${chat}${ending}`)
      this.#written.delete(path)
      await rm(path, { force: true })
    }
  }
}
