import { cp, lstat, mkdir, readdir, readFile, realpath, rm, writeFile } from 'node:fs/promises'
import { basename, join, relative, sep } from 'node:path'
import { z } from 'zod'
import { botIdSchema, botSkillSchema, EXTENSION_SLUG, type BotSkill } from '@ari/contracts/bots'
import { parseSkillFrontmatter } from '@ari/providers/extensions'
import { readJson, Serial, writeAtomic } from './files'

/** Caps for a skill folder the user points at. A skill is instructions, not a project. */
export const SKILL_MD_MAX = 40_000
export const SKILL_FOLDER_MAX_FILES = 200
export const SKILL_FOLDER_MAX_BYTES = 2 * 1024 * 1024
export const SKILL_FILE_MAX_BYTES = 512 * 1024
const SKILL_FOLDER_MAX_DEPTH = 6
/** Folders that are never part of a skill and would only trip the caps. */
const SKIPPED_DIRS = new Set(['.git', 'node_modules'])
/** Where providers look for project skills: Claude and Qoder read the first, the rest the second. */
const SKILL_ROOTS = [
  ['.claude', 'skills'],
  ['.agents', 'skills'],
] as const

const indexSchema = z.array(botSkillSchema)

export interface SkillHeader {
  name: string
  description: string
}

/** The `name` and `description` a SKILL.md declares; throws when either is missing. */
export function readSkillHeader(skillMd: string): SkillHeader {
  if (skillMd.length > SKILL_MD_MAX) {
    throw new Error(`SKILL.md is longer than ${SKILL_MD_MAX.toLocaleString('en-US')} characters.`)
  }
  // An empty fallback name tells a declared name apart from the parser's default.
  const parsed = parseSkillFrontmatter(skillMd, '')
  if (parsed.problem !== undefined || parsed.name === '' || parsed.summary === undefined) {
    throw new Error('SKILL.md must start with a frontmatter block that has a name and a description.')
  }
  return { name: parsed.name.slice(0, 80), description: parsed.summary.slice(0, 400) }
}

/** A folder-safe slug from a skill's name: lowercase letters, digits and dashes. */
export function slugify(name: string): string {
  return name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 63)
}

interface FolderFile {
  /** Path inside the skill folder, with forward slashes. */
  path: string
  bytes: Buffer
}

/**
 * Reads a skill folder into memory, refusing anything a skill should not
 * carry. Links are refused outright rather than followed: a link is the one
 * way a folder can reach files outside itself. Binary files are refused
 * because a skill is read by a model, and a binary is more likely a mistake
 * (or a payload) than a reference.
 */
export async function readSkillFolder(path: string): Promise<{ header: SkillHeader; files: FolderFile[] }> {
  let root: string
  try {
    if ((await lstat(path)).isSymbolicLink()) throw new Error('link')
    root = await realpath(path)
    if (!(await lstat(root)).isDirectory()) throw new Error('not a folder')
  } catch {
    throw new Error('Choose a folder that contains a SKILL.md.')
  }
  const files: FolderFile[] = []
  let total = 0
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > SKILL_FOLDER_MAX_DEPTH) throw new Error('The skill folder is nested too deeply.')
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      const full = join(dir, entry.name)
      const inside = relative(root, full)
      if (entry.isSymbolicLink()) {
        throw new Error(`The skill folder contains a link (${inside}). Copy the real file in instead.`)
      }
      if (entry.isDirectory()) {
        if (!SKIPPED_DIRS.has(entry.name)) await walk(full, depth + 1)
        continue
      }
      if (!entry.isFile()) continue
      if (files.length >= SKILL_FOLDER_MAX_FILES) {
        throw new Error(`A skill can hold at most ${SKILL_FOLDER_MAX_FILES} files.`)
      }
      const bytes = await readFile(full)
      if (bytes.length > SKILL_FILE_MAX_BYTES) throw new Error(`${inside} is too large for a skill.`)
      total += bytes.length
      if (total > SKILL_FOLDER_MAX_BYTES) throw new Error('The skill folder is larger than 2 MB.')
      if (bytes.includes(0)) throw new Error(`${inside} is not a text file. Skills hold text only.`)
      files.push({ path: inside.split(sep).join('/'), bytes })
    }
  }
  await walk(root, 0)
  const skillMd = files.find((file) => file.path === 'SKILL.md')
  if (!skillMd) throw new Error('That folder has no SKILL.md at its top level.')
  return { header: readSkillHeader(skillMd.bytes.toString('utf8')), files }
}

/**
 * Skills installed into bots. A skill lives twice in the bot's home, under
 * `.claude/skills` and `.agents/skills`, so whichever provider the bot runs on
 * finds it as a project skill. A disabled skill is moved out of the home
 * altogether: no provider has a per-project switch, so absence is the switch.
 */
export class BotSkillStore {
  readonly #botsDir: string
  readonly #serial = new Serial()

  /** `botsDir` is `<userData>/bots`; each bot owns `<botsDir>/<botId>`. */
  constructor(botsDir: string) {
    this.#botsDir = botsDir
  }

  #paths(botId: string) {
    const root = join(this.#botsDir, botIdSchema.parse(botId))
    return {
      index: join(root, 'skills.json'),
      disabled: join(root, 'skills-disabled'),
      live: SKILL_ROOTS.map((parts) => join(root, 'home', ...parts)),
    }
  }

  /** Every bot folder on disk. The folder name is the bot's id. */
  async botIds(): Promise<string[]> {
    try {
      const entries = await readdir(this.#botsDir, { withFileTypes: true })
      return entries
        .filter((entry) => entry.isDirectory() && botIdSchema.safeParse(entry.name).success)
        .map((entry) => entry.name)
        .sort()
    } catch {
      return []
    }
  }

  async #readIndex(botId: string): Promise<BotSkill[]> {
    const result = indexSchema.safeParse(await readJson(this.#paths(botId).index))
    return result.success ? result.data : []
  }

  async list(botId: string): Promise<BotSkill[]> {
    return (await this.#readIndex(botId)).sort((a, b) => a.name.localeCompare(b.name))
  }

  async #place(botId: string, skill: BotSkill, files: FolderFile[]): Promise<BotSkill[]> {
    if (!EXTENSION_SLUG.test(skill.slug)) {
      throw new Error('A skill id uses lowercase letters, digits and dashes.')
    }
    const paths = this.#paths(botId)
    await rm(join(paths.disabled, skill.slug), { recursive: true, force: true })
    for (const liveRoot of paths.live) {
      const target = join(liveRoot, skill.slug)
      await rm(target, { recursive: true, force: true })
      for (const file of files) {
        const destination = join(target, ...file.path.split('/'))
        await mkdir(join(destination, '..'), { recursive: true })
        await writeFile(destination, file.bytes)
      }
    }
    const rest = (await this.#readIndex(botId)).filter((item) => item.slug !== skill.slug)
    const next = [...rest, skill]
    await writeAtomic(paths.index, JSON.stringify(next, null, 2))
    return this.list(botId)
  }

  /**
   * Saves a SKILL.md as a one-file skill; replaces a skill with the same id.
   * `displayName` is what the profile shows when the frontmatter name is an
   * id (catalog skills are named by their slug so providers can invoke them).
   */
  write(
    botId: string,
    slug: string,
    skillMd: string,
    source: BotSkill['source'] = 'written',
    displayName?: string,
  ): Promise<BotSkill[]> {
    return this.#serial.run(async () => {
      const read = readSkillHeader(skillMd)
      const header = displayName === undefined ? read : { ...read, name: displayName }
      return this.#place(botId, { slug, ...header, source, enabled: true }, [
        { path: 'SKILL.md', bytes: Buffer.from(skillMd, 'utf8') },
      ])
    })
  }

  /** Copies a folder the user chose. Its id comes from the skill's name, else the folder's. */
  installFolder(botId: string, path: string): Promise<BotSkill[]> {
    return this.#serial.run(async () => {
      const { header, files } = await readSkillFolder(path)
      const slug = [slugify(header.name), slugify(basename(path))].find((candidate) =>
        EXTENSION_SLUG.test(candidate),
      )
      if (slug === undefined) throw new Error('Give the skill a name with letters or digits in it.')
      return this.#place(botId, { slug, ...header, source: 'folder', enabled: true }, files)
    })
  }

  setEnabled(botId: string, slug: string, enabled: boolean): Promise<BotSkill[]> {
    return this.#serial.run(async () => {
      const paths = this.#paths(botId)
      const index = await this.#readIndex(botId)
      const skill = index.find((item) => item.slug === slug)
      if (!skill) throw new Error('That skill is not installed on this bot.')
      if (skill.enabled !== enabled) {
        const parked = join(paths.disabled, slug)
        if (enabled) {
          for (const liveRoot of paths.live) {
            await rm(join(liveRoot, slug), { recursive: true, force: true })
            await cp(parked, join(liveRoot, slug), { recursive: true })
          }
          await rm(parked, { recursive: true, force: true })
        } else {
          const [first, ...others] = paths.live.map((liveRoot) => join(liveRoot, slug))
          await rm(parked, { recursive: true, force: true })
          if (first !== undefined) {
            await cp(first, parked, { recursive: true })
            await rm(first, { recursive: true, force: true })
          }
          for (const other of others) await rm(other, { recursive: true, force: true })
        }
        await writeAtomic(
          paths.index,
          JSON.stringify(
            index.map((item) => (item.slug === slug ? { ...item, enabled } : item)),
            null,
            2,
          ),
        )
      }
      return this.list(botId)
    })
  }

  remove(botId: string, slug: string): Promise<BotSkill[]> {
    return this.#serial.run(async () => {
      if (!EXTENSION_SLUG.test(slug)) throw new Error('That is not a skill id.')
      const paths = this.#paths(botId)
      for (const dir of [...paths.live, paths.disabled]) {
        await rm(join(dir, slug), { recursive: true, force: true })
      }
      const index = await this.#readIndex(botId)
      if (index.some((item) => item.slug === slug)) {
        await writeAtomic(
          paths.index,
          JSON.stringify(
            index.filter((item) => item.slug !== slug),
            null,
            2,
          ),
        )
      }
      return this.list(botId)
    })
  }
}
