import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { FsScope, RpcResults } from '@ari/contracts/rpc'
import { ChevronRight, FileText, Folder, FolderOpen, RotateCw } from 'lucide-react'
import { iconButton } from '../../lib/recipes'
import { SessionClientProvider } from '../session/session-client'
import { toolWireScope, useToolSessionClient } from '../terminal/tool-session-client'
import { setDragFilePath } from '../composer/drag-file'
import { FileEditor } from './FileEditor'

/** One listing row as returned by the `fs.list` RPC. */
type FsEntry = RpcResults['fs.list'][number]

/** Cached listings keyed by absolute directory path. */
type EntriesByDir = Record<string, FsEntry[]>

function joinPath(dir: string, name: string): string {
  const endsWithSep = dir.endsWith('/') || dir.endsWith('\\')
  if (endsWithSep) return `${dir}${name}`
  const sep = dir.includes('\\') ? '\\' : '/'
  return `${dir}${sep}${name}`
}

/** Strips the workspace root prefix so dragged paths match @mention paths. */
export function relativeToRoot(root: string, path: string): string {
  const trimmedRoot = root.replace(/[\\/]+$/, '')
  if (path.startsWith(trimmedRoot)) {
    const rest = path.slice(trimmedRoot.length).replace(/^[\\/]+/, '')
    if (rest.length > 0) return rest
  }
  return path
}

function formatSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} B`
  const kb = bytes / 1024
  if (kb < 1024) return `${kb.toFixed(1)} KB`
  return `${(kb / 1024).toFixed(1)} MB`
}

interface ExplorerRowProps {
  entry: FsEntry
  path: string
  depth: number
  expanded: ReadonlySet<string>
  entries: EntriesByDir
  selected: string | null
  onToggleDir: (path: string) => void
  onSelectFile: (path: string) => void
  /** Stamps file rows as draggable mention sources (files only). */
  onDragStartFile: (event: React.DragEvent<HTMLButtonElement>, path: string) => void
}

function ExplorerRow({
  entry,
  path,
  depth,
  expanded,
  entries,
  selected,
  onToggleDir,
  onSelectFile,
  onDragStartFile,
}: ExplorerRowProps) {
  const isDir = entry.type === 'dir'
  const isExpanded = isDir && expanded.has(path)
  const children = isExpanded ? entries[path] : undefined
  const isSelected = !isDir && selected === path

  return (
    <li
      role="treeitem"
      aria-expanded={isDir ? isExpanded : undefined}
      aria-selected={!isDir ? isSelected : undefined}
    >
      <button
        type="button"
        draggable={!isDir}
        onDragStart={isDir ? undefined : (event) => onDragStartFile(event, path)}
        title={isDir ? undefined : 'Drag into the prompt to reference this file'}
        onClick={() => (isDir ? onToggleDir(path) : onSelectFile(path))}
        className={`flex h-7 w-full items-center gap-1.5 rounded-md pr-2 text-left text-[13px] transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring ${
          isSelected ? 'bg-fg/9 text-fg' : 'text-fg-muted hover:bg-fg/5 hover:text-fg'
        }`}
        style={{ paddingLeft: 8 + depth * 14 }}
      >
        {isDir ? (
          <ChevronRight
            aria-hidden="true"
            className={`size-3.5 shrink-0 text-fg-subtle transition-transform duration-150 ${
              isExpanded ? 'rotate-90' : ''
            }`}
          />
        ) : (
          <span aria-hidden="true" className="size-3.5 shrink-0" />
        )}
        {isDir ? (
          isExpanded ? (
            <FolderOpen aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle" />
          ) : (
            <Folder aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle" />
          )
        ) : (
          <FileText aria-hidden="true" className="size-3.5 shrink-0 text-fg-subtle" />
        )}
        <span className="min-w-0 truncate">{entry.name}</span>
        {!isDir && (
          <span className="ml-auto shrink-0 pl-2 text-xs tabular-nums text-fg-subtle">
            {formatSize(entry.size)}
          </span>
        )}
      </button>
      {isExpanded && (
        <ul role="group">
          {children == null ? (
            <li
              aria-hidden="true"
              className="flex h-7 items-center text-[13px] text-fg-subtle"
              style={{ paddingLeft: 8 + (depth + 1) * 14 }}
            >
              …
            </li>
          ) : (
            children.map((child) => (
              <ExplorerRow
                key={child.name}
                entry={child}
                path={joinPath(path, child.name)}
                depth={depth + 1}
                expanded={expanded}
                entries={entries}
                selected={selected}
                onToggleDir={onToggleDir}
                onSelectFile={onSelectFile}
                onDragStartFile={onDragStartFile}
              />
            ))
          )}
        </ul>
      )}
    </li>
  )
}

/**
 * Capability scope for every `fs.*` call this tree makes: exactly one of a
 * registered project or a session. The renderer only ever sends this scope
 * plus workspace-relative paths — absolute paths never cross IPC.
 */
export type FsTreeScope = Omit<FsScope, 'path'>

/**
 * Lazy-loading workspace file tree for the inspector pane. Only the root is
 * listed on mount; directories are listed via the `fs.list` RPC the first
 * time they expand and cached until refresh. Opening a file swaps the tree
 * for the editor; closing it brings the tree back as it was.
 */
export function FileExplorer({
  root,
  scope: scopeProp,
  title = root,
  emptyText = 'This folder is empty.',
  readOnlyReason,
  request = null,
}: {
  root: string
  /** What the folder is called; its path when absent. */
  title?: string
  emptyText?: string
  scope: FsTreeScope
  /** Why the open file cannot be saved here; it still previews. */
  readOnlyReason?: string | null
  /** A file to open, workspace-relative; a new object opens it again. */
  request?: { path: string } | null
}) {
  // Keyed on its ids: a caller handing over an equal but new object (one per
  // render) must not reset the tree and close the open file.
  const { projectId, sessionId } = scopeProp
  const scope = useMemo<FsTreeScope>(
    () => (projectId !== undefined ? { projectId } : { sessionId }),
    [projectId, sessionId],
  )
  const rpc = useToolSessionClient(scope.sessionId)
  const wireScope = useMemo(() => toolWireScope(rpc, scope), [rpc, scope])
  const generation = useRef(0)
  const [entries, setEntries] = useState<EntriesByDir>({})
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set())
  const [selected, setSelected] = useState<string | null>(null)
  const [editingPath, setEditingPath] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)

  /** Workspace-relative RPC path for an absolute tree path (`.` at the root). */
  const scopedDir = useCallback(
    (dir: string): string => (dir === root ? '.' : relativeToRoot(root, dir)),
    [root],
  )

  useEffect(() => {
    const epoch = ++generation.current
    let cancelled = false
    setEntries({})
    setExpanded(new Set())
    setSelected(null)
    setEditingPath(null)
    setError(null)
    void rpc
      .invoke('fs.list', { ...wireScope, path: '.' })
      .then((result) => {
        // Git's own store is never what someone came to open.
        const entries = result.filter((entry) => entry.name !== '.git')
        if (!cancelled) setEntries((prev) => ({ ...prev, [root]: entries }))
      })
      .catch((cause: unknown) => {
        if (cancelled) return
        setEntries({})
        setError(cause instanceof Error ? cause.message : String(cause))
      })
    return () => {
      cancelled = true
      if (generation.current === epoch) generation.current += 1
    }
  }, [root, wireScope, rpc, rpc.authorizationEpoch, rpc.availability])

  /** Lists a directory and caches it; surfaces failures in `error`. */
  const listDir = useCallback(
    (dir: string): void => {
      const epoch = generation.current
      void rpc
        .invoke('fs.list', { ...wireScope, path: scopedDir(dir) })
        .then((result) => {
          if (generation.current !== epoch) return
          setEntries((prev) => ({ ...prev, [dir]: result }))
          setError(null)
        })
        .catch((cause: unknown) => {
          if (generation.current !== epoch) return
          setError(cause instanceof Error ? cause.message : String(cause))
        })
    },
    [wireScope, scopedDir, rpc],
  )

  const toggleDir = useCallback(
    (dir: string): void => {
      setExpanded((prev) => {
        const next = new Set(prev)
        if (next.has(dir)) next.delete(dir)
        else next.add(dir)
        return next
      })
      // Fetch only when the directory has not been listed yet; re-expanding a
      // collapsed one serves from cache until refresh.
      if (entries[dir] == null) listDir(dir)
    },
    [entries, listDir],
  )

  const refresh = useCallback((): void => {
    // Re-list every currently visible directory level: the root plus all
    // expanded dirs (collapsed-but-cached ones stay stale by design).
    listDir(root)
    for (const dir of expanded) listDir(dir)
  }, [expanded, listDir, root])

  /** Selecting a file highlights it and opens it in the editor. */
  const openFile = useCallback((path: string): void => {
    setSelected(path)
    setEditingPath(path)
  }, [])

  // After the reset above, so a file asked for as the panel mounts survives it.
  useEffect(() => {
    if (request) openFile(`${root}/${request.path}`)
  }, [request, root, openFile])

  /** File rows drag as mention sources carrying the workspace-relative path. */
  const dragFile = useCallback(
    (event: React.DragEvent<HTMLButtonElement>, path: string): void => {
      setDragFilePath(event, relativeToRoot(root, path), rpc.viewKey)
    },
    [root, rpc.viewKey],
  )

  const rootEntries = entries[root]

  if (editingPath !== null) {
    // The editor takes the explorer's place; the tree keeps its state behind it.
    return (
      <SessionClientProvider client={rpc}>
        <FileEditor
          scope={wireScope}
          path={editingPath === root ? '.' : relativeToRoot(root, editingPath)}
          onClose={() => setEditingPath(null)}
          onSaved={refresh}
          readOnlyReason={readOnlyReason}
        />
      </SessionClientProvider>
    )
  }

  return (
    <section aria-label="File explorer" className="flex h-full min-h-0 flex-col bg-bg">
      <header className="flex h-9 shrink-0 items-center justify-between gap-2 border-b border-border pl-4 pr-2">
        <h2 className="min-w-0 truncate text-[12.5px] text-fg-subtle" title={title}>
          {title}
        </h2>
        <button
          type="button"
          aria-label="Refresh file explorer"
          onClick={refresh}
          className={iconButton}
        >
          <RotateCw size={14} aria-hidden />
        </button>
      </header>
      <div className="ari-scroll min-h-0 flex-1 overflow-y-auto p-2">
        {error != null && (
          <p role="alert" className="px-2 py-1 text-[13px] text-danger">
            {error}
          </p>
        )}
        {rootEntries == null ? (
          error == null && (
            <p aria-hidden="true" className="px-2 py-1 text-[13px] text-fg-subtle">
              …
            </p>
          )
        ) : rootEntries.length === 0 ? (
          <p className="px-2 py-1 text-[13px] text-fg-subtle">{emptyText}</p>
        ) : (
          <ul role="tree" aria-label="Workspace files">
            {rootEntries.map((entry) => (
              <ExplorerRow
                key={entry.name}
                entry={entry}
                path={joinPath(root, entry.name)}
                depth={0}
                expanded={expanded}
                entries={entries}
                selected={selected}
                onToggleDir={toggleDir}
                onSelectFile={openFile}
                onDragStartFile={dragFile}
              />
            ))}
          </ul>
        )}
      </div>
    </section>
  )
}
