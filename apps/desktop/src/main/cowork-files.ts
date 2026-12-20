import { createHash, randomUUID } from 'node:crypto'
import { mkdir, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { MAX_ATTACHMENTS, MAX_ATTACHMENT_BYTES } from '@ari/contracts/attachments'
import { COWORK_FILE_MAX, coworkFileName, type CoworkFile } from '@ari/contracts/cowork'
import { createLogger } from '@ari/shared/logger'
import { matchesImage, type StagedFileInput } from './attachments'

const log = createLogger('desktop:cowork-files')

/** Downloads not looked at for this long are dropped; the team still has them. */
const KEEP_MS = 30 * 24 * 60 * 60 * 1000
/** Where an agent finds a team's files, inside the folder it works in. */
const AGENT_DIR = ['.ari', 'team'] as const

export interface CoworkFilesDeps {
  /** Downloads are kept here, each under its own hash. */
  dir: string
  upload(teamId: string, name: string, bytes: Buffer): Promise<CoworkFile>
  download(teamId: string, fileId: string): Promise<Buffer>
  stage(files: StagedFileInput[]): Promise<AttachmentRef[]>
}

export interface HandedFile {
  file: CoworkFile
  /** Relative to the agent's folder, or absolute when it has none. */
  path: string
}

function hashOf(bytes: Buffer): string {
  return createHash('sha256').update(bytes).digest('hex')
}

/** Windows opens what carries this mark as it would a download: warned, and Office in read-only. */
async function markDownloaded(path: string): Promise<void> {
  if (process.platform !== 'win32') return
  await writeFile(`${path}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(
    () => undefined,
  )
}

/**
 * Files shared in team threads, as this machine holds them. Everything read
 * from a team is checked against the hash it was shared with, so the server
 * cannot swap a file between a person looking at it and their agent using it.
 */
export class CoworkFiles {
  readonly #deps: CoworkFilesDeps
  /** Uploaded from this window, by id: the only files this person's own ask can carry. */
  readonly #mine = new Map<string, CoworkFile>()
  readonly #loading = new Map<string, Promise<string>>()

  constructor(deps: CoworkFilesDeps) {
    this.#deps = deps
  }

  async add(teamId: string, name: string, bytes: Buffer): Promise<CoworkFile> {
    if (bytes.length === 0) throw new Error(`${name} is empty.`)
    if (bytes.length > COWORK_FILE_MAX) throw new Error(`${name} is larger than 20 MB.`)
    const file = await this.#deps.upload(teamId, coworkFileName(name), bytes)
    if (file.sha256 !== hashOf(bytes))
      throw new Error(`${name} was damaged on the way to the team server. Try again.`)
    await this.#keep(file, bytes)
    this.#mine.set(`${teamId}:${file.id}`, file)
    return file
  }

  /** The files behind ids this window just sent, or an error when one is not from here. */
  mine(teamId: string, ids: readonly string[]): CoworkFile[] {
    return ids.map((id) => {
      const file = this.#mine.get(`${teamId}:${id}`)
      if (!file) throw new Error('A file was not uploaded from here.')
      return file
    })
  }

  #folder(file: CoworkFile): string {
    return join(this.#deps.dir, file.sha256)
  }

  async #keep(file: CoworkFile, bytes: Buffer): Promise<string> {
    const folder = this.#folder(file)
    // Cleaned again here: the name came from a server.
    const path = join(folder, coworkFileName(file.name))
    await mkdir(folder, { recursive: true })
    const tmp = join(folder, `${randomUUID()}.tmp`)
    await writeFile(tmp, bytes, { mode: 0o600 })
    await rename(tmp, path)
    await markDownloaded(path)
    return path
  }

  /** The file on this disk, downloaded and checked if it is not here yet. */
  path(teamId: string, file: CoworkFile): Promise<string> {
    const path = join(this.#folder(file), coworkFileName(file.name))
    const loading = this.#loading.get(path)
    if (loading) return loading
    const next = (async () => {
      const kept = await readFile(path).catch(() => null)
      if (kept && hashOf(kept) === file.sha256) return path
      const bytes = await this.#deps.download(teamId, file.id)
      if (bytes.length !== file.size || hashOf(bytes) !== file.sha256)
        throw new Error(`${file.name} is not the file that was shared. It was not kept.`)
      return this.#keep(file, bytes)
    })().finally(() => this.#loading.delete(path))
    this.#loading.set(path, next)
    return next
  }

  /** The picture to draw for a file, or null when its bytes are not one. */
  async image(
    teamId: string,
    file: CoworkFile,
  ): Promise<{ mimeType: string; dataBase64: string } | null> {
    if (!file.image) return null
    const bytes = await readFile(await this.path(teamId, file))
    return matchesImage(bytes, file.image)
      ? { mimeType: file.image, dataBase64: bytes.toString('base64') }
      : null
  }

  /**
   * Puts files where an agent can read them: under `.ari/team` in the folder it
   * works in, which Git is told to ignore. Without a folder it gets our own copy.
   */
  async hand(
    teamId: string,
    files: readonly CoworkFile[],
    folder: string | null,
  ): Promise<HandedFile[]> {
    if (files.length === 0) return []
    const root = folder ? await this.#agentDir(folder) : null
    const handed: HandedFile[] = []
    for (const file of files) {
      const kept = await this.path(teamId, file)
      if (!root) {
        handed.push({ file, path: kept })
        continue
      }
      const name = coworkFileName(file.name)
      const slot = file.sha256.slice(0, 8)
      const dir = join(root, slot)
      await mkdir(dir, { recursive: true })
      // A committed link at the slot or the file would carry the write outside.
      if ((await realpath(dir)) !== dir) throw new Error('The folder for team files is a link.')
      const target = join(dir, name)
      await rm(target, { force: true })
      await writeFile(target, await readFile(kept), { flag: 'wx' })
      handed.push({ file, path: [...AGENT_DIR, slot, name].join('/') })
    }
    return handed
  }

  async #agentDir(folder: string): Promise<string> {
    const base = await realpath(folder)
    const dir = join(base, ...AGENT_DIR)
    await mkdir(dir, { recursive: true })
    // A repository can hold a link that leads elsewhere; teammates' files do not follow it.
    if ((await realpath(dir)) !== dir) throw new Error('The folder for team files is a link.')
    await writeFile(join(dir, '.gitignore'), '*\n')
    return dir
  }

  /** The pictures among these files, as attachments the agent sees directly. */
  async attachments(teamId: string, files: readonly CoworkFile[]): Promise<AttachmentRef[]> {
    const staged: StagedFileInput[] = []
    for (const file of files) {
      if (staged.length >= MAX_ATTACHMENTS || file.size > MAX_ATTACHMENT_BYTES) continue
      const image = await this.image(teamId, file)
      if (image) staged.push({ name: file.name, ...image })
    }
    return staged.length > 0 ? this.#deps.stage(staged) : []
  }

  /** Drops downloads nobody has needed for a while. */
  async prune(now = Date.now()): Promise<void> {
    for (const entry of await readdir(this.#deps.dir).catch(() => [])) {
      const path = join(this.#deps.dir, entry)
      const info = await stat(path).catch(() => null)
      if (!info || now - info.mtimeMs < KEEP_MS) continue
      await rm(path, { recursive: true, force: true }).catch((error: unknown) => {
        log.warn('old team file not removed', { error: String(error) })
      })
    }
  }
}
