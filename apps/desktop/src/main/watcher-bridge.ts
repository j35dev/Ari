import { existsSync } from 'node:fs'
import { pathKey, sameRoot, isWithinRoot } from '@ari/shared/paths'
import { WorkspaceWatcher } from '@ari/engine/watcher'
import { createLogger } from '@ari/shared/logger'
import { ProjectFileIndex } from './file-index'

const log = createLogger('desktop:watcher-bridge')

/** Minimal project shape needed to watch a workspace and index its files. */
export interface WatchedProject {
  id: string
  path: string
}

/**
 * One WorkspaceWatcher per project root, created lazily; keys are normalized
 * (lower-cased on win32, matching ProjectStore). Exposed via
 * {@link getWatcherRegistry} in ./store.
 */
export const watchers = new Map<string, WorkspaceWatcher>()

/** Per-project file index fed by the watchers; keyed by project id. */
const indexes = new Map<string, ProjectFileIndex>()

export { sameRoot }

function handleChange(paths: string[]): void {
  for (const index of indexes.values()) void index.applyBatch(paths)
}

/** Only marks: the next request walks again. Walking now would repeat through a long burst. */
function handleLost(root: string): void {
  for (const index of indexes.values()) if (sameRoot(index.rootDir, root)) index.markStale()
}

/** Brings an index up to date; a failed walk leaves the last list and is tried again next time. */
async function refresh(index: ProjectFileIndex): Promise<void> {
  await index.refresh().catch((error: unknown) => log.error('file index build failed', error))
}

export interface WatcherOptions {
  /** Override the change-batching window (tests). */
  debounceMs?: number
}

export function getWatcher(projectPath: string, options: WatcherOptions = {}): WorkspaceWatcher {
  const key = pathKey(projectPath)
  const existing = watchers.get(key)
  if (existing) return existing
  const watcher = new WorkspaceWatcher({
    events: { onChange: handleChange, onLost: handleLost },
    debounceMs: options.debounceMs,
  })
  watcher.watch(projectPath)
  watchers.set(key, watcher)
  log.info('workspace watcher started', { projectPath })
  return watcher
}

/**
 * Lazily starts the watcher + file index for a project. Idempotent per
 * project id and per path; never throws. The index is built from a full walk
 * before this resolves; change batches that land during the walk are applied
 * once it finishes. A list that missed changes is walked again here.
 */
export async function ensureProjectWatched(
  project: WatchedProject,
  options: WatcherOptions = {},
): Promise<void> {
  // Watch first so no change slips past the initial walk: batches landing
  // before the index finishes building are buffered inside the index.
  const watcher = getWatcher(project.path, options)
  let index = indexes.get(project.id)
  if (!index) {
    index = new ProjectFileIndex(project.path)
    indexes.set(project.id, index)
  }
  // Where the OS cannot watch, every request reads the folder afresh.
  if (!(await watcher.renew(project.path))) index.markStale()
  await refresh(index)
}

/** Indexed workspace-relative paths for a project, or null if none built. */
export function getIndexedFiles(projectId: string): string[] | null {
  return indexes.get(projectId)?.paths() ?? null
}

/**
 * Indexed paths of a project that is already being watched, once its walk is
 * done; none for a folder that is gone, null when nothing watches it. Never
 * starts a watcher for a project that had none.
 */
export async function watchedFiles(projectId: string): Promise<string[] | null> {
  const index = indexes.get(projectId)
  if (index === undefined) return null
  if (!(await watchers.get(pathKey(index.rootDir))?.renew(index.rootDir))) {
    index.markStale()
    return existsSync(index.rootDir) ? null : []
  }
  await refresh(index)
  return getIndexedFiles(projectId)
}

/**
 * Drops a removed project's file index and stops its watcher. Without this
 * the folder keeps being watched and indexed for the rest of the process.
 * Idempotent; safe when nothing was ever watching.
 */
export async function stopWatchingProject(projectPath: string, projectId?: string): Promise<void> {
  if (projectId) indexes.delete(projectId)
  const watcher = watchers.get(pathKey(projectPath))
  if (!watcher) return
  watchers.delete(pathKey(projectPath))
  await watcher.close()
  log.info('workspace watcher stopped', { projectPath })
}

/** Closes handles inside a workspace before its directory is removed. */
export async function stopWatchingUnder(root: string): Promise<void> {
  await Promise.all(
    [...watchers.keys()]
      .filter((path) => isWithinRoot(path, root))
      .map((path) => stopWatchingProject(path)),
  )
}

/** Shuts down every project watcher and clears all indexes. Idempotent. */
export async function closeAllWatchers(): Promise<void> {
  const all = [...watchers.values()]
  watchers.clear()
  indexes.clear()
  await Promise.all(all.map((watcher) => watcher.close()))
}
