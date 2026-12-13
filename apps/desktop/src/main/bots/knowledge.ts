import { copyFile, mkdir, readdir, readFile, rm, stat } from 'node:fs/promises'
import { basename, extname, join, resolve } from 'node:path'
import {
  BOT_KNOWLEDGE_MAX_BYTES,
  BOT_KNOWLEDGE_MAX_FILES,
  type BotKnowledgeFile,
} from '@ari/contracts/bots'
import { writeAtomic } from '@ari/engine/bots'

const TEXT_EXTENSIONS = new Set(['.md', '.txt', '.json', '.csv', '.yaml', '.yml', '.xml', '.html'])

/** Sanitizes a filename so it stays a single flat file inside `knowledge/`. */
export function safeKnowledgeName(raw: string): string {
  const base = basename(raw.trim())
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\p{Cc}/gu, '-')
  const cleaned = base.replace(/^\.+/, '').trim()
  if (!cleaned) throw new Error('Enter a valid file name.')
  return cleaned.slice(0, 140)
}

function makeExcerpt(raw: string): string | null {
  const flat = raw.replace(/\s+/g, ' ').trim()
  if (!flat) return null
  return flat.length > 200 ? `${flat.slice(0, 199)}…` : flat
}

/**
 * Per-bot reference files stored in `<botsDir>/<botId>/home/knowledge/`.
 * Because they live inside the bot's workspace, the bot can read any of them
 * directly (PDFs, resumes, brand guides, SOPs, CSVs, notes) while keeping
 * `memory.json` lean for short preferences.
 */
export class BotKnowledgeStore {
  constructor(readonly dir: string) {}

  #resolve(name: string): string {
    const safe = safeKnowledgeName(name)
    const full = resolve(this.dir, safe)
    const root = resolve(this.dir)
    if (!full.startsWith(root)) throw new Error('Invalid knowledge file name.')
    return full
  }

  async list(): Promise<BotKnowledgeFile[]> {
    let entries: string[]
    try {
      entries = await readdir(this.dir)
    } catch {
      return []
    }
    const files: BotKnowledgeFile[] = []
    for (const name of entries) {
      if (name.startsWith('.')) continue
      const full = join(this.dir, name)
      try {
        const info = await stat(full)
        if (!info.isFile()) continue
        let excerpt: string | null = null
        if (TEXT_EXTENSIONS.has(extname(name).toLowerCase()) && info.size <= 256 * 1024) {
          const content = await readFile(full, 'utf8').catch(() => '')
          excerpt = makeExcerpt(content)
        }
        files.push({
          name,
          size: info.size,
          addedAt: Math.round(info.mtimeMs),
          excerpt,
        })
      } catch {
        // Ignore files that disappeared mid-scan.
      }
    }
    return files.sort((a, b) => b.addedAt - a.addedAt)
  }

  async addFile(sourcePath: string): Promise<BotKnowledgeFile[]> {
    const info = await stat(sourcePath)
    if (!info.isFile()) throw new Error('Pick a file, not a folder.')
    if (info.size > BOT_KNOWLEDGE_MAX_BYTES) {
      throw new Error(
        `Files in Knowledge must be under ${Math.round(BOT_KNOWLEDGE_MAX_BYTES / (1024 * 1024))} MB.`,
      )
    }
    const existing = await this.list()
    const name = safeKnowledgeName(basename(sourcePath))
    const replacing = existing.some((file) => file.name === name)
    if (!replacing && existing.length >= BOT_KNOWLEDGE_MAX_FILES) {
      throw new Error(`A bot keeps at most ${String(BOT_KNOWLEDGE_MAX_FILES)} knowledge files.`)
    }
    await mkdir(this.dir, { recursive: true })
    await copyFile(sourcePath, this.#resolve(name))
    return this.list()
  }

  async addNote(rawName: string, content: string): Promise<BotKnowledgeFile[]> {
    const base = safeKnowledgeName(rawName)
    const name = extname(base) ? base : `${base}.md`
    const bytes = Buffer.byteLength(content, 'utf8')
    if (bytes > BOT_KNOWLEDGE_MAX_BYTES) {
      throw new Error('That note is too large.')
    }
    const existing = await this.list()
    const replacing = existing.some((file) => file.name === name)
    if (!replacing && existing.length >= BOT_KNOWLEDGE_MAX_FILES) {
      throw new Error(`A bot keeps at most ${String(BOT_KNOWLEDGE_MAX_FILES)} knowledge files.`)
    }
    await writeAtomic(this.#resolve(name), content)
    return this.list()
  }

  async remove(name: string): Promise<BotKnowledgeFile[]> {
    await rm(this.#resolve(name), { force: true })
    return this.list()
  }
}
