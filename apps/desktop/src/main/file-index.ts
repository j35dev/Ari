import { existsSync } from 'node:fs'
import { readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve } from 'node:path'
import { DEFAULT_IGNORED_NAMES, WATCHER_MAX_DEPTH, isIgnoredSegments } from '@ari/engine/watcher'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('desktop:file-index')

/** Hard ceiling on indexed entries per project (mentions-feed budget). */
export const FILE_INDEX_CAP = 5000

/**
 * Deepest indexed workspace-relative path, in path segments: a file whose
 * relative path has more segments than this is not indexed. The watcher that
 * keeps the index fresh reaches exactly this far.
 */
export const FILE_INDEX_MAX_DEPTH = WATCHER_MAX_DEPTH + 1

export interface ProjectFileIndexOptions {
  /** Override {@link FILE_INDEX_CAP} (tests). */
  cap?: number
}

interface ListedEntry {
  name: string
  type: 'file' | 'dir'
}

async function listEntries(dir: string): Promise<ListedEntry[]> {
  const dirents = await readdir(dir, { withFileTypes: true })
  // Same filtering contract as the `fs.list` RPC: only regular files/dirs,
  // so symlinked trees cannot pull listings outside the workspace.
  const listed: ListedEntry[] = []
  for (const dirent of dirents) {
    if (dirent.isDirectory()) listed.push({ name: dirent.name, type: 'dir' })
    else if (dirent.isFile()) listed.push({ name: dirent.name, type: 'file' })
  }
  return listed.sort((a, b) =>
    a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1,
  )
}

function depthOf(relativePath: string): number {
  return relativePath.split(/[\\/]+/).filter(Boolean).length
}

function segmentNames(relativePath: string): string[] {
  return relativePath.split(/[\\/]+/).filter(Boolean)
}

const IGNORED_NAMES = new Set<string>(DEFAULT_IGNORED_NAMES)

/** The watcher's ignore predicate (see DEFAULT_IGNORED_NAMES). */
function isIgnoredRelative(relativePath: string, isDirectory?: boolean): boolean {
  return isIgnoredSegments(segmentNames(relativePath), IGNORED_NAMES, isDirectory)
}

/**
 * Walks the workspace collecting file paths relative to `rootDir`, depth- and
 * cap-limited, sorted. Skips node_modules/.git/dist-style entries and root
 * dotfiles; symlinks are never followed.
 */
export async function walkWorkspaceFiles(rootDir: string, cap: number): Promise<string[]> {
  const found: string[] = []

  async function visit(dir: string, prefix: string): Promise<void> {
    if (found.length >= cap) return
    for (const entry of await listEntries(dir)) {
      const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`
      if (isIgnoredRelative(rel, entry.type === 'dir')) continue
      if (entry.type === 'file') {
        found.push(rel)
        if (found.length >= cap) return
      } else if (depthOf(rel) < FILE_INDEX_MAX_DEPTH) {
        await visit(join(dir, entry.name), rel)
        if (found.length >= cap) return
      }
    }
  }

  await visit(rootDir, '')
  return found.sort((a, b) => a.localeCompare(b))
}

/** How long a walked listing of an unwatched root is reused. */
export const WALK_CACHE_TTL_MS = 30_000

/**
 * Recent walks of roots no watcher keeps fresh (managed worktrees, the ad-hoc
 * home folder), so switching between sessions does not re-walk the same tree
 * every time. Concurrent asks for one root share a walk; a failed walk is not
 * kept.
 */
export class WalkCache {
  readonly #entries = new Map<string, { at: number; paths: Promise<string[]> }>()
  readonly #ttlMs: number
  readonly #now: () => number

  constructor(ttlMs = WALK_CACHE_TTL_MS, now: () => number = Date.now) {
    this.#ttlMs = ttlMs
    this.#now = now
  }

  paths(rootDir: string): Promise<string[]> {
    const at = this.#now()
    for (const [key, entry] of this.#entries) {
      if (at - entry.at >= this.#ttlMs) this.#entries.delete(key)
    }
    const absolute = resolve(rootDir)
    const key = process.platform === 'win32' ? absolute.toLowerCase() : absolute
    const hit = this.#entries.get(key)
    if (hit !== undefined) return hit.paths
    const entry = { at, paths: walkWorkspaceFiles(rootDir, FILE_INDEX_CAP) }
    this.#entries.set(key, entry)
    void entry.paths.catch(() => {
      if (this.#entries.get(key) === entry) this.#entries.delete(key)
    })
    return entry.paths
  }
}

/**
 * In-memory per-project file listing fed by the workspace watcher: an initial
 * full walk on start, then incremental add/remove from debounced change
 * batches. Paths are stored workspace-relative and capped at
 * {@link FILE_INDEX_CAP}.
 *
 * Batches arriving before the initial walk completes are buffered and applied
 * afterwards, so no delta between watch start and walk end is lost.
 */
export class ProjectFileIndex {
  readonly #rootDir: string
  readonly #cap: number
  readonly #paths = new Set<string>()
  readonly #pendingBatches: string[][] = []
  #initialized = false
  #stale = false
  #walk: Promise<void> | null = null
  #walks = 0
  #applying: Promise<void> = Promise.resolve()

  constructor(rootDir: string, options: ProjectFileIndexOptions = {}) {
    this.#rootDir = rootDir
    this.#cap = Math.max(1, options.cap ?? FILE_INDEX_CAP)
  }

  get rootDir(): string {
    return this.#rootDir
  }

  /** Changes were missed: the next {@link refresh} lists the workspace again. */
  markStale(): void {
    this.#stale = true
  }

  /**
   * Makes the listing trustworthy: walks when it never was built or changes
   * were missed since. Concurrent callers share a walk, but not one that began
   * before the changes they need.
   */
  async refresh(): Promise<void> {
    await this.#walk?.catch(() => undefined)
    if (this.#initialized && !this.#stale) return
    this.#walk ??= this.init().finally(() => {
      this.#walk = null
    })
    await this.#walk
  }

  /** Number of indexed paths. */
  get size(): number {
    return this.#paths.size
  }

  /** Builds the initial full listing. Safe to call once; later calls re-walk. */
  async init(): Promise<void> {
    this.#stale = false
    this.#initialized = false
    this.#walks++
    const found = await walkWorkspaceFiles(this.#rootDir, this.#cap).catch((error: unknown) => {
      this.#stale = true
      if (!existsSync(this.#rootDir)) this.#paths.clear()
      throw error
    })
    this.#paths.clear()
    for (const path of found) this.#paths.add(this.#normalize(path))
    log.debug('file index built', { rootDir: this.#rootDir, entries: this.#paths.size })
    this.#initialized = true
    const pending = this.#pendingBatches.splice(0)
    for (const batch of pending) await this.applyBatch(batch)
  }

  /** Snapshot of the index, sorted. */
  paths(): string[] {
    return [...this.#paths].sort((a, b) => a.localeCompare(b))
  }

  /**
   * Applies a debounced batch of absolute changed paths. Entries inside the
   * workspace that still exist as files are added; missing ones and folders
   * are removed with everything under them, so a folder's current files must
   * be in the same batch. Never throws — stat failures are treated as removals.
   */
  applyBatch(absolutePaths: readonly string[]): Promise<void> {
    // A listing that will be walked again has no use for single changes.
    if (this.#stale) return Promise.resolve()
    if (!this.#initialized) {
      this.#pendingBatches.push([...absolutePaths])
      return Promise.resolve()
    }
    this.#applying = this.#applying.then(() => this.#apply(absolutePaths))
    return this.#applying
  }

  async #apply(absolutePaths: readonly string[]): Promise<void> {
    const walks = this.#walks
    const files: string[] = []
    const missing: string[] = []
    for (const absolute of absolutePaths) {
      const rel = relative(this.#rootDir, absolute)
      if (!this.#isIndexable(rel)) continue
      const exists = await stat(absolute).then(
        (info) => info.isFile(),
        () => false,
      )
      if (exists) files.push(rel)
      else missing.push(this.#normalize(rel))
    }
    // A walk begun meanwhile saw these changes, and maybe newer ones.
    if (walks !== this.#walks) return
    // What was no listed file may have been a folder.
    const gone = new Set(missing.filter((path) => !this.#paths.delete(path)))
    if (gone.size > 0) {
      for (const path of this.#paths) {
        for (let at = path.indexOf('/'); at !== -1; at = path.indexOf('/', at + 1)) {
          if (gone.has(path.slice(0, at))) this.#paths.delete(path)
        }
      }
    }
    for (const rel of files) this.#add(rel)
  }

  /**
   * Stored form of a relative path: forward slashes so walk- and
   * watcher-sourced entries share one representation.
   */
  #normalize(rel: string): string {
    return rel.replaceAll('\\', '/')
  }

  #isIndexable(rel: string): boolean {
    if (rel === '') return false
    const segments = segmentNames(rel)
    if (segments[0] === '..' || isAbsolute(rel)) return false
    if (segments.length > FILE_INDEX_MAX_DEPTH) return false
    return !isIgnoredRelative(rel)
  }

  #add(rel: string): void {
    const normalized = this.#normalize(rel)
    if (this.#paths.size >= this.#cap && !this.#paths.has(normalized)) {
      log.debug('file index cap reached; dropping', { rootDir: this.#rootDir, path: rel })
      return
    }
    this.#paths.add(normalized)
  }
}
