import type { SessionSummary } from '@ari/contracts/rpc'

export interface SessionTreeRow {
  session: SessionSummary
  depth: number
  childCount: number
  /** For each depth, whether that node is last among siblings. Last entry is this row. */
  lastAtDepth: boolean[]
}

/** Stable preorder, retaining orphans and malformed legacy cycles without dropping rows. */
export function sessionTree(
  sessions: SessionSummary[],
  collapsed: ReadonlySet<string> = new Set(),
): SessionTreeRow[] {
  const ids = new Set(sessions.map((session) => session.id))
  const visited = new Set<string>()
  const rows: SessionTreeRow[] = []
  const children = new Map<string, SessionSummary[]>()
  for (const session of sessions) {
    if (session.parentSessionId && ids.has(session.parentSessionId)) {
      const siblings = children.get(session.parentSessionId) ?? []
      siblings.push(session)
      children.set(session.parentSessionId, siblings)
    }
  }
  const visit = (
    session: SessionSummary,
    depth: number,
    lastAtDepth: boolean[],
    hidden = false,
  ): void => {
    if (visited.has(session.id)) return
    visited.add(session.id)
    const nested = children.get(session.id) ?? []
    if (!hidden) rows.push({ session, depth, childCount: nested.length, lastAtDepth })
    for (let i = 0; i < nested.length; i++) {
      const child = nested[i]
      if (!child) continue
      visit(
        child,
        depth + 1,
        [...lastAtDepth, i === nested.length - 1],
        hidden || collapsed.has(session.id),
      )
    }
  }
  for (const session of sessions)
    if (!session.parentSessionId || !ids.has(session.parentSessionId)) visit(session, 0, [])
  for (const session of sessions) if (!visited.has(session.id)) visit(session, 0, [])
  return rows
}

/**
 * Selected ids whose parent is not also selected. Bulk destroy should hit
 * these only: `session.destroy` already walks descendants, so a selected
 * child under a selected parent must not be destroyed twice.
 */
export function selectionRoots(
  sessions: readonly { id: string; parentSessionId?: string | null }[],
  selected: ReadonlySet<string>,
): string[] {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  return [...selected].filter((id) => {
    const parent = byId.get(id)?.parentSessionId
    return !parent || !selected.has(parent)
  })
}

/** `id` plus every descendant — archive has no cascade, so the UI expands it. */
export function archiveTargetIds(
  sessions: readonly { id: string; parentSessionId?: string | null }[],
  id: string,
): string[] {
  return [id, ...descendantIds(sessions, id)]
}

interface TreeNode {
  id: string
  parentSessionId?: string | null
  archived?: boolean
}

/** Who delegated to whom, read from a list once and then asked about each of its rows. */
export interface ChildIndex {
  /** Descendants, deepest first — same order a cascaded delete must use. */
  descendants: (id: string) => string[]
  /** Direct children that are not archived. */
  childCount: (id: string) => number
}

export function childIndex(sessions: readonly TreeNode[]): ChildIndex {
  const children = new Map<string, TreeNode[]>()
  for (const session of sessions) {
    const parent = session.parentSessionId
    if (!parent) continue
    const nested = children.get(parent)
    if (nested) nested.push(session)
    else children.set(parent, [session])
  }
  return {
    descendants: (rootId) => {
      const ids: string[] = []
      // Malformed legacy cycles end where they began instead of recursing.
      const seen = new Set([rootId])
      const visit = (id: string): void => {
        for (const child of children.get(id) ?? []) {
          if (seen.has(child.id)) continue
          seen.add(child.id)
          visit(child.id)
          ids.push(child.id)
        }
      }
      visit(rootId)
      return ids
    },
    childCount: (id) => (children.get(id) ?? []).filter((child) => !child.archived).length,
  }
}

/** One session's descendants. Asking about many rows of a list is what `childIndex` is for. */
export function descendantIds(sessions: readonly TreeNode[], rootId: string): string[] {
  return childIndex(sessions).descendants(rootId)
}

/** The session that delegated to `id`, while that parent is still listed. */
export function parentOf(
  sessions: readonly SessionSummary[],
  id: string,
): { id: string; title: string } | null {
  const parentId = sessions.find((session) => session.id === id)?.parentSessionId
  const parent = parentId ? sessions.find((session) => session.id === parentId) : undefined
  return parent ? { id: parent.id, title: parent.title } : null
}

/** Search keeps ancestor context, even when the match is archived or its parent is collapsed. */
export function searchSessionTree(sessions: SessionSummary[], query: string): SessionSummary[] {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const keep = new Set<string>()
  for (const match of sessions.filter((session) =>
    session.title.toLowerCase().includes(query.toLowerCase()),
  )) {
    let session: SessionSummary | undefined = match
    while (session && !keep.has(session.id)) {
      keep.add(session.id)
      session = session.parentSessionId ? byId.get(session.parentSessionId) : undefined
    }
  }
  return sessions.filter((session) => keep.has(session.id))
}
