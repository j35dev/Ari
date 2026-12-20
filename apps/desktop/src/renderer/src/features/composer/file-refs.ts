import { useCallback, useMemo, useState, useSyncExternalStore } from 'react'

/** Files from this PC attached to a draft, by absolute path; sent as quoted paths in the prompt. */
export const MAX_FILE_REFS = 20

const bySession = new Map<string, readonly string[]>()
const listeners = new Set<() => void>()
const none: readonly string[] = []

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

function update(sessionId: string, next: (paths: readonly string[]) => readonly string[]): void {
  const paths = next(bySession.get(sessionId) ?? none)
  if (paths.length === 0) bySession.delete(sessionId)
  else bySession.set(sessionId, paths)
  for (const listener of listeners) listener()
}

export function addPaths(paths: readonly string[], incoming: readonly string[]): readonly string[] {
  const next = [...paths]
  for (const path of incoming)
    if (!next.includes(path) && next.length < MAX_FILE_REFS) next.push(path)
  return next.length === paths.length ? paths : next
}

export interface FileRefs {
  paths: readonly string[]
  add: (paths: readonly string[]) => void
  removeAt: (index: number) => void
  clear: () => void
}

/**
 * The draft's attached files. A session's survive switching panes, like its
 * images; a composer without a session keeps them in its own state.
 */
export function useFileRefs(sessionId?: string): FileRefs {
  const stored = useSyncExternalStore(
    subscribe,
    () => (sessionId ? (bySession.get(sessionId) ?? none) : none),
    () => none,
  )
  const [local, setLocal] = useState<readonly string[]>(none)
  const paths = sessionId ? stored : local
  const change = useCallback(
    (next: (paths: readonly string[]) => readonly string[]) => {
      if (sessionId) update(sessionId, next)
      else setLocal(next)
    },
    [sessionId],
  )
  return useMemo(
    () => ({
      paths,
      add: (incoming) => change((current) => addPaths(current, incoming)),
      removeAt: (index) => change((current) => current.filter((_, at) => at !== index)),
      clear: () => change(() => none),
    }),
    [paths, change],
  )
}
