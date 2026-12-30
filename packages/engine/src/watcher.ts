import { watch } from 'chokidar'
import type { FSWatcher } from 'chokidar'
import { statSync, watch as watchTree } from 'node:fs'
import type { BigIntStats, FSWatcher as TreeWatcher } from 'node:fs'
import { lstat, readdir, stat } from 'node:fs/promises'
import { isAbsolute, join, resolve } from 'node:path'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('engine:watcher')

/** How long fs events are batched before onChange fires. */
export const WATCHER_DEBOUNCE_MS = 300

/**
 * Windows and macOS report a whole tree through one OS handle. Linux needs a
 * handle per folder, which chokidar manages. On Windows chokidar opened one per
 * file and folder: a large project froze the app, and a handle on a folder keeps
 * Windows from renaming the ones above it.
 */
const RECURSIVE_WATCH = process.platform === 'win32' || process.platform === 'darwin'

/** Past this many names in one batch, listing the root again is cheaper than checking each. */
export const WATCHER_MAX_BATCH = 1000

/**
 * More ignored changes than this within {@link NOISE_WINDOW_MS} (an install, a
 * build) end a recursive watch until it is renewed: it cannot leave folders
 * out, and Node looks up the full path of each change on the calling thread.
 */
export const WATCHER_MAX_NOISE = 200
const NOISE_WINDOW_MS = 10_000

/**
 * Deepest folder level watched below a root: five nested folders, so files
 * with up to six path segments, the reach of the @-mention file index (its
 * only consumer). A huge repository must not stall the main process.
 */
export const WATCHER_MAX_DEPTH = 5

/**
 * Directory names ignored at any depth. Dot-entries (`.env`, `.vscode/`) are
 * additionally ignored at depth 1, and dot-directories at any depth (caches
 * such as `.cache/` or `.pnpm-store/`); nested dotfiles stay watchable.
 */
export const DEFAULT_IGNORED_NAMES: readonly string[] = [
  'node_modules',
  '.git',
  'dist',
  'out',
  'build',
  'coverage',
  // Toolchain output and dependency trees: Rust/Maven, Python, Go/PHP, Next, Turbo.
  'target',
  '.venv',
  'venv',
  '__pycache__',
  'vendor',
  '.next',
  '.turbo',
  // .NET, Unity, CocoaPods, Gradle and Dart/Flutter output and caches.
  // `bin` stays visible: many projects keep source scripts there.
  'obj',
  'Library',
  'Pods',
  '.gradle',
  '.dart_tool',
]

/**
 * The ignore rule shared by the watcher and the file index, for a path's
 * segments below its root. `isDirectory` is unknown when the caller has no
 * stats; everything inside an ignored folder is ignored either way.
 */
export function isIgnoredSegments(
  segments: readonly string[],
  ignoredNames: ReadonlySet<string>,
  isDirectory?: boolean,
): boolean {
  const name = segments[segments.length - 1] ?? ''
  if (segments.some((segment) => ignoredNames.has(segment))) return true
  if (name.startsWith('.') && (segments.length === 1 || isDirectory === true)) return true
  return segments.slice(0, -1).some((segment) => segment.startsWith('.'))
}

export interface WorkspaceWatcherEvents {
  /**
   * Debounced batch of changed paths (added / modified / removed), deduplicated
   * and sorted. Fires at most once per {@link WATCHER_DEBOUNCE_MS} of quiet.
   * A folder that was moved or removed can be named itself: what was under it
   * is gone, and files under it now are named in the same batch. A name need not
   * exist: macOS names a change to the root itself like a child of the same name.
   */
  onChange: (paths: string[]) => void
  /**
   * Changes under `root` were missed: {@link WorkspaceWatcher.renew} the watch
   * and list the root again before trusting what is known about it.
   */
  onLost?: (root: string) => void
}

export interface WorkspaceWatcherOptions {
  events: WorkspaceWatcherEvents
  /** Override the batching window; defaults to {@link WATCHER_DEBOUNCE_MS}. */
  debounceMs?: number
  /** One recursive OS watch per root instead of chokidar; defaults to what the platform supports. */
  recursive?: boolean
}

export interface WatchRootOptions {
  /** Extra entry names ignored at any depth, merged with the defaults. */
  ignored?: string[]
}

/** A root under one recursive OS watch. */
interface Tree {
  root: string
  /** Which folder the handle is on; it keeps following that folder when it is moved away. */
  id: string
  handle: TreeWatcher
  /** Changed names below the root, and how often each appeared, moved or vanished. */
  names: Map<string, number>
  /** Ignored changes since `noiseSince`. */
  noise: number
  noiseSince: number
}

const folderId = (stats: BigIntStats): string => `${stats.dev}:${stats.ino}`

/**
 * Watches one or more workspace roots and delivers fs changes as debounced
 * batches, so bursts (branch switches, builds) cost one callback.
 * Re-adding an existing root is a no-op; {@link close} discards pending events
 * and is idempotent.
 */
export class WorkspaceWatcher {
  readonly #events: WorkspaceWatcherEvents
  readonly #debounceMs: number
  /** Normalized root keys (lower-cased on win32, matching ProjectStore). */
  readonly #roots = new Set<string>()
  readonly #rootDirs = new Map<string, string>()
  readonly #ignoredNames = new Set<string>(DEFAULT_IGNORED_NAMES)
  readonly #recursive: boolean
  readonly #trees = new Map<string, Tree>()
  /** Batches are resolved one after another, so an older listing never lands last. */
  #resolving: Promise<void> = Promise.resolve()
  #fsWatcher: FSWatcher | null = null
  #failed = false
  readonly #pending = new Set<string>()
  #timer: ReturnType<typeof setTimeout> | null = null
  #closed = false

  constructor(options: WorkspaceWatcherOptions) {
    this.#events = options.events
    this.#debounceMs = options.debounceMs ?? WATCHER_DEBOUNCE_MS
    this.#recursive = options.recursive ?? RECURSIVE_WATCH
  }

  /** Number of distinct roots currently being watched. */
  get rootCount(): number {
    return this.#roots.size
  }

  watch(rootPath: string, options: WatchRootOptions = {}): void {
    if (this.#closed) throw new Error('WorkspaceWatcher is closed')
    const root = resolve(rootPath)
    const key = this.#keyFor(root)
    if (this.#roots.has(key)) return
    for (const name of options.ignored ?? []) this.#ignoredNames.add(name)
    if (this.#recursive && !this.#watchTree(key, root)) return
    this.#roots.add(key)
    this.#rootDirs.set(key, root)
    if (this.#recursive) {
      log.info('watching workspace root', { root })
      return
    }
    if (this.#fsWatcher) {
      this.#fsWatcher.add(root)
    } else {
      this.#fsWatcher = watch(root, {
        ignoreInitial: true,
        persistent: true,
        depth: WATCHER_MAX_DEPTH,
        ignored: (candidate, stats) => this.#isIgnored(candidate, stats?.isDirectory()),
      })
      for (const event of ['add', 'change', 'unlink'] as const) {
        this.#fsWatcher.on(event, (path) => this.#schedule(path))
      }
      // Out of watches or an unreadable folder: unheard, this event ends the process.
      this.#fsWatcher.on('error', (error) => {
        if (!this.#failed) log.warn('workspace watch is incomplete', { root, error: String(error) })
        this.#failed = true
      })
    }
    log.info('watching workspace root', { root })
  }

  /**
   * Whether every change under `rootPath` is being reported. Starts the watch
   * again where it could not run or ended in a storm of changes, or where the
   * folder was swapped for another one, which the OS does not tell us. What
   * happened until then counts as {@link WorkspaceWatcherEvents.onLost}.
   */
  async renew(rootPath: string): Promise<boolean> {
    const root = resolve(rootPath)
    const key = this.#keyFor(root)
    if (!this.#recursive) return this.#roots.has(key) && !this.#failed
    const id = await stat(root, { bigint: true }).then(folderId, () => null)
    if (this.#closed) return false
    const tree = this.#trees.get(key)
    if (tree && tree.id === id) return true
    if (tree) this.#endTree(key, tree)
    if (id !== null) this.watch(root)
    if (!this.#trees.has(key)) return false
    if (!tree) this.#events.onLost?.(root)
    return true
  }

  /**
   * Stops watching and discards any pending (not yet delivered) batch.
   * Safe to call more than once.
   */
  async close(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    if (this.#timer !== null) {
      clearTimeout(this.#timer)
      this.#timer = null
    }
    this.#pending.clear()
    const fsWatcher = this.#fsWatcher
    this.#fsWatcher = null
    for (const tree of this.#trees.values()) tree.handle.close()
    this.#trees.clear()
    this.#roots.clear()
    this.#rootDirs.clear()
    await fsWatcher?.close()
    log.debug('workspace watcher closed')
  }

  #keyFor(absolute: string): string {
    return process.platform === 'win32' ? absolute.toLowerCase() : absolute
  }

  /**
   * Ignore predicate shared with chokidar. Paths are matched against every
   * watched root; the roots themselves are never ignored. Chokidar hands the
   * predicate forward-slashed paths regardless of platform, so both sides are
   * normalized before comparing.
   */
  #isIgnored(candidate: string, isDirectory?: boolean): boolean {
    const normalized = candidate.replaceAll('\\', '/')
    for (const root of this.#rootDirs.values()) {
      const rootFwd = root.replaceAll('\\', '/')
      if (normalized === rootFwd) return false
      if (!normalized.startsWith(rootFwd + '/')) continue
      const segments = normalized.slice(rootFwd.length + 1).split('/')
      if (isIgnoredSegments(segments, this.#ignoredNames, isDirectory)) return true
    }
    return false
  }

  #schedule(path: string): void {
    if (this.#closed) return
    this.#pending.add(path)
    this.#arm()
  }

  #arm(): void {
    if (this.#timer !== null) return
    this.#timer = setTimeout(() => {
      this.#timer = null
      if (!this.#recursive) return this.#deliver([...this.#pending])
      const batches = [...this.#trees.values()]
        .filter((tree) => tree.names.size > 0)
        .map((tree) => {
          const names = tree.names
          tree.names = new Map()
          return { tree, names }
        })
      this.#resolving = this.#resolving.then(() => this.#resolveTrees(batches))
    }, this.#debounceMs)
  }

  #deliver(paths: string[]): void {
    this.#pending.clear()
    if (paths.length === 0) return
    try {
      this.#events.onChange(paths.sort())
    } catch (error) {
      log.error('onChange callback failed', error)
    }
  }

  /** Starts the one OS watch for a root; false when the OS refuses (folder gone, some network drives). */
  #watchTree(key: string, root: string): boolean {
    try {
      const id = folderId(statSync(root, { bigint: true }))
      const handle = watchTree(root, { recursive: true }, (event, name) => {
        ;((globalThis as any).__raw ??= []).push([Date.now(), event, name, root.slice(-20)])
        const tree = this.#trees.get(key)
        if (tree?.handle !== handle) return
        // No name: more changes than the OS buffer holds. Windows names the root
        // itself, in full, once it is deleted; the handle is dead after that.
        if (name === null || isAbsolute(name)) return this.#endTree(key, tree)
        const segments = name.split(/[\\/]/)
        if (
          segments.length > WATCHER_MAX_DEPTH + 1 ||
          isIgnoredSegments(segments, this.#ignoredNames)
        ) {
          const now = Date.now()
          if (now - tree.noiseSince > NOISE_WINDOW_MS) {
            tree.noise = 0
            tree.noiseSince = now
          }
          if (++tree.noise > WATCHER_MAX_NOISE) this.#endTree(key, tree)
          return
        }
        tree.names.set(name, (tree.names.get(name) ?? 0) + (event === 'rename' ? 1 : 0))
        if (tree.names.size > WATCHER_MAX_BATCH) this.#endTree(key, tree)
        else this.#arm()
      })
      this.#trees.set(key, { root, id, handle, names: new Map(), noise: 0, noiseSince: 0 })
      handle.on('error', (error) => {
        log.warn('workspace watch ended', { root, error: String(error) })
        const tree = this.#trees.get(key)
        if (tree?.handle === handle) this.#endTree(key, tree)
      })
      return true
    } catch (error) {
      log.warn('workspace root cannot be watched', { root, error: String(error) })
      return false
    }
  }

  /** Nobody learns more from this watch: what it missed takes a new listing, and {@link renew}. */
  #endTree(key: string, tree: Tree): void {
    this.#trees.delete(key)
    this.#roots.delete(key)
    this.#rootDirs.delete(key)
    tree.handle.close()
    this.#events.onLost?.(tree.root)
  }

  async #resolveTrees(batches: { tree: Tree; names: Map<string, number> }[]): Promise<void> {
    const paths = new Set<string>()
    for (const { tree, names } of batches) {
      const changed = await this.#changedFiles(tree.root, names)
      // A watch that ended meanwhile, or closed, has its root listed again as a whole.
      if (this.#trees.get(this.#keyFor(tree.root)) !== tree) continue
      if (changed === null) this.#events.onLost?.(tree.root)
      else for (const path of changed) paths.add(path)
    }
    this.#deliver([...paths])
  }

  /**
   * The files behind raw OS names, which also cover folders: one written into
   * is no change of its own, and one moved in arrives without its files. Null
   * when a new listing is the only sure or the cheaper answer.
   */
  async #changedFiles(root: string, names: Map<string, number>): Promise<string[] | null> {
    const changed: string[] = []
    const spellings = new Set<string>()
    for (const [name, moved] of names) {
      // Two spellings of one name are a case-only rename; the disk answers to both.
      const spelling = name.toLowerCase()
      if (spellings.has(spelling)) return null
      spellings.add(spelling)
      const path = join(root, name)
      const info = await lstat(path).catch(() => null)
      if (!info?.isDirectory()) changed.push(path)
      else if (moved > 0) {
        const before = changed.length
        await this.#addFilesUnder(path, name.split(/[\\/]/), changed)
        // Twice: another folder may have left this name first, with files we know.
        if (changed.length > before || moved > 1) changed.push(path)
      }
      if (changed.length > WATCHER_MAX_BATCH) return null
    }
    return changed
  }

  /** Links are not followed, as in the file index's own walk. */
  async #addFilesUnder(dir: string, segments: string[], found: string[]): Promise<void> {
    if (segments.length > WATCHER_MAX_DEPTH) return
    if (isIgnoredSegments(segments, this.#ignoredNames, true)) return
    for (const entry of await readdir(dir, { withFileTypes: true }).catch(() => [])) {
      if (found.length > WATCHER_MAX_BATCH) return
      const below = [...segments, entry.name]
      const path = join(dir, entry.name)
      if (entry.isDirectory()) await this.#addFilesUnder(path, below, found)
      else if (entry.isFile() && !isIgnoredSegments(below, this.#ignoredNames)) found.push(path)
    }
  }
}
