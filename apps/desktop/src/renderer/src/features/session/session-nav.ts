import type { SessionSummary } from '@ari/contracts/rpc'
import { LOOSE_GROUP_NAME } from '@ari/contracts/loose'
import { isLooseGroup, LOOSE_GROUP_ID } from '../machines/loose-group'
import { sessionTree } from './session-tree'
import { collapsedSessions } from '../../shell/use-session-collapse'
import { visibleProjects, visibleSessions } from '../aria/visibility'
import { treeActivity, type SessionActivity, type SessionActivityPhase } from './session-activity'
import { applySessionOrder, readSessionOrder, sessionOrderSavedAt } from './session-order'

/**
 * The ad-hoc project id, doubling as the sidebar's Unfiled group: it collects
 * both sessions started with no project and any whose project is not open.
 */
export const UNFILED_GROUP_ID = 'adhoc'

/**
 * Selects the working directory for a local shell. A null result lets the
 * desktop host use its home directory, including for legacy Unfiled sessions.
 * A resolved workspace wins for a project session; its project folder is
 * available as a fallback while the workspace lookup is in flight.
 */
export function shellRootFor(
  session: { projectId: string } | undefined,
  // The active pane root — a session's resolved workspace, or the first
  // registered project when nothing is selected.
  resolvedPath: string | null,
  projects: readonly { id: string; path: string }[],
): string | null {
  if (session === undefined) return resolvedPath
  if (session.projectId === UNFILED_GROUP_ID) return null
  if (resolvedPath !== null) return resolvedPath
  return projects.find((p) => p.id === session.projectId)?.path ?? null
}

/** Minimal project shape the sidebar groups sessions under. */
export interface NavProject {
  id: string
  name: string
}

/** One rendered sidebar group: a project (or Unfiled) plus its sessions. */
export interface SidebarGroup {
  id: string
  name: string
  sessions: SessionSummary[]
}

/** Pinned float above recency — the rule inside every group. */
function byPinnedThenRecency(a: SessionSummary, b: SessionSummary): number {
  if ((a.pinned ?? false) !== (b.pinned ?? false)) return a.pinned ? -1 : 1
  return b.updatedAt - a.updatedAt
}

/** Newest first; the Sessions inbox has no date buckets. */
function byRecency(a: SessionSummary, b: SessionSummary): number {
  return b.updatedAt - a.updatedAt
}

/**
 * Sessions bucketed under the open projects, in the projects' own order, then
 * the chats that have no project, with an Unfiled group last for ad-hoc sessions (and sessions whose project is
 * closed, so closing a project never hides its work). Archived sessions are
 * excluded — they live in the global shelf.
 */
export function sidebarGroups(sessions: SessionSummary[], projects: NavProject[]): SidebarGroup[] {
  const groups: SidebarGroup[] = visibleProjects(projects).map((p) => ({
    id: p.id,
    name: p.name,
    sessions: [],
  }))
  const byId = new Map(groups.map((g) => [g.id, g]))
  const chats: SidebarGroup = { id: LOOSE_GROUP_ID, name: LOOSE_GROUP_NAME, sessions: [] }
  const unfiled: SidebarGroup = { id: UNFILED_GROUP_ID, name: 'Unfiled', sessions: [] }
  for (const session of visibleSessions(sessions)) {
    if (session.archived) continue
    const group = isLooseGroup(session.projectId) ? chats : byId.get(session.projectId)
    ;(group ?? unfiled).sessions.push(session)
  }
  for (const group of [...groups, chats, unfiled]) group.sessions.sort(byPinnedThenRecency)
  return [...groups, ...[chats, unfiled].filter((group) => group.sessions.length > 0)]
}

/** Sessions a project lists before the rest fold away. */
export const PROJECT_FOLD = 5
/** The same for sessions older than a week in the Sessions view. */
export const EARLIER_FOLD = 6

export interface FoldedSessions {
  shown: SessionSummary[]
  /** Root sessions left out; their children go with them. */
  hidden: number
}

/**
 * The first `limit` root sessions of a sorted list, with their children. A
 * session that `keep` names (open, pinned, or with something to say) is never
 * folded away, and neither is a single leftover: "Show 1 more" takes the row
 * it would have needed.
 */
export function foldSessions(
  sessions: SessionSummary[],
  limit: number,
  keep: (session: SessionSummary) => boolean,
): FoldedSessions {
  const byId = new Map(sessions.map((session) => [session.id, session]))
  const rootOf = (session: SessionSummary): string => {
    let at = session
    const seen = new Set([at.id])
    while (at.parentSessionId) {
      const parent = byId.get(at.parentSessionId)
      if (!parent || seen.has(parent.id)) break
      seen.add(parent.id)
      at = parent
    }
    return at.id
  }
  const roots = new Map<string, boolean>()
  for (const session of sessions) {
    const root = rootOf(session)
    roots.set(root, (roots.get(root) ?? false) || keep(session))
  }
  const ordered = sessions.filter((session) => roots.has(session.id))
  const shown = new Set(
    ordered.filter((root, i) => i < limit || roots.get(root.id)).map((root) => root.id),
  )
  const hidden = ordered.length - shown.size
  if (hidden <= 1) return { shown: sessions, hidden: 0 }
  return { shown: sessions.filter((session) => shown.has(rootOf(session))), hidden }
}

/** Search results drawn at first, and added by each "Show more". */
export const SEARCH_PAGE = 60

/**
 * The first `limit` search results, in list order. A child brings the parents
 * it was matched with, so none is listed without what it belongs to, and the
 * open session is always among them. A single leftover is drawn, as above.
 */
export function pageMatches(
  matches: SessionSummary[],
  limit: number,
  activeSessionId: string | null,
): FoldedSessions {
  if (matches.length <= limit + 1) return { shown: matches, hidden: 0 }
  const byId = new Map(matches.map((session) => [session.id, session]))
  const drawn = new Set<string>()
  const draw = (id: string | null | undefined): void => {
    for (let at = id ? byId.get(id) : undefined; at && !drawn.has(at.id);) {
      drawn.add(at.id)
      at = at.parentSessionId ? byId.get(at.parentSessionId) : undefined
    }
  }
  draw(activeSessionId)
  for (const match of matches) {
    if (drawn.size >= limit) break
    draw(match.id)
  }
  const hidden = matches.length - drawn.size
  if (hidden <= 1) return { shown: matches, hidden: 0 }
  return { shown: matches.filter((session) => drawn.has(session.id)), hidden }
}

/** The Sessions view's flat inbox: pinned roots, then every other root. */
export interface SessionInboxSplit {
  /** Pinned root threads, newest first. */
  pinned: SessionSummary[]
  /** Unpinned root threads, newest first. */
  active: SessionSummary[]
}

/**
 * Split the Sessions view into roots only: child agents stay inside their
 * parent's thread rather than appearing as separate sidebar rows. Archived
 * sessions never enter this split.
 */
export function inboxSplit(
  sessions: SessionSummary[],
  order: readonly string[] = readSessionOrder(),
  savedAt: number = sessionOrderSavedAt(),
): SessionInboxSplit {
  const pinned: SessionSummary[] = []
  const active: SessionSummary[] = []
  for (const session of visibleSessions(sessions)) {
    if (session.archived || session.parentSessionId) continue
    if (session.pinned) pinned.push(session)
    else active.push(session)
  }
  pinned.sort(byRecency)
  active.sort(byRecency)
  // Cards the user dragged keep their place until prompted again; new and
  // freshly prompted ones lead by recency.
  return {
    pinned: applySessionOrder(pinned, order, savedAt),
    active: applySessionOrder(active, order, savedAt),
  }
}

export type InboxSectionId =
  'needs-you' | 'working' | 'pinned' | 'today' | 'yesterday' | 'week' | 'earlier'

export interface InboxSection {
  id: InboxSectionId
  label: string
  sessions: SessionSummary[]
}

const SECTION_LABEL: Record<InboxSectionId, string> = {
  'needs-you': 'Needs you',
  working: 'Working',
  pinned: 'Pinned',
  today: 'Today',
  yesterday: 'Yesterday',
  week: 'Past week',
  earlier: 'Earlier',
}

/** What a root session's whole tree is doing right now, when it is doing something. */
export type PhaseOf = (sessionId: string) => SessionActivityPhase | undefined

/** Each session's phase with its delegated work counted in (see `treeActivity`). */
export function treePhaseOf(
  sessions: readonly SessionSummary[],
  activityOf: (sessionId: string) => SessionActivity | undefined,
): PhaseOf {
  const parentOf = new Map(sessions.map((session) => [session.id, session.parentSessionId]))
  const below = new Map<string, SessionActivity[]>()
  for (const { id } of sessions) {
    const activity = activityOf(id)
    if (!activity) continue
    const seen = new Set([id])
    for (let at = parentOf.get(id); at && !seen.has(at); at = parentOf.get(at)) {
      seen.add(at)
      const list = below.get(at)
      if (list) list.push(activity)
      else below.set(at, [activity])
    }
  }
  return (id) => treeActivity(activityOf(id), below.get(id) ?? [])?.phase
}

const NO_PHASE: PhaseOf = () => undefined

/**
 * The Sessions view, in the order a person looks for things: what waits on
 * them, what is running, what they pinned, then the rest by day. Empty
 * sections are left out.
 */
export function inboxSections(
  sessions: SessionSummary[],
  phaseOf: PhaseOf = NO_PHASE,
  now: number = Date.now(),
  order?: readonly string[],
): InboxSection[] {
  const { pinned, active } = inboxSplit(sessions, order)
  const midnight = new Date(now).setHours(0, 0, 0, 0)
  const day = 24 * 60 * 60 * 1000
  const buckets = new Map<InboxSectionId, SessionSummary[]>()
  const place = (session: SessionSummary, otherwise: InboxSectionId): void => {
    const phase = phaseOf(session.id)
    const id =
      phase === 'paused' || phase === 'error'
        ? 'needs-you'
        : phase === 'working' || phase === 'queued'
          ? 'working'
          : otherwise
    const bucket = buckets.get(id)
    if (bucket) bucket.push(session)
    else buckets.set(id, [session])
  }
  for (const session of pinned) place(session, 'pinned')
  for (const session of active) {
    const at = session.updatedAt
    place(
      session,
      at >= midnight
        ? 'today'
        : at >= midnight - day
          ? 'yesterday'
          : at >= midnight - 6 * day
            ? 'week'
            : 'earlier',
    )
  }
  return (Object.keys(SECTION_LABEL) as InboxSectionId[]).flatMap((id) => {
    const found = buckets.get(id)
    return found ? [{ id, label: SECTION_LABEL[id], sessions: found }] : []
  })
}

/** How the sidebar is showing its lists; shared by the rows and the keyboard. */
export interface SidebarLook {
  phaseOf: PhaseOf
  activeSessionId: string | null
  /** Lists shown whole, by project id or `earlier`. */
  full: ReadonlySet<string>
  /** When today began; the present day when left out. */
  today?: number
}

/** The rows of one list under a sidebar's current look. */
export function visibleRows(
  id: string,
  sessions: SessionSummary[],
  limit: number,
  look: SidebarLook,
): FoldedSessions {
  if (look.full.has(id)) return { shown: sessions, hidden: 0 }
  return foldSessions(
    sessions,
    limit,
    (session) =>
      session.pinned === true ||
      session.id === look.activeSessionId ||
      look.phaseOf(session.id) !== undefined,
  )
}

/**
 * The Sessions view's visible order, matching what `SessionsUnderProjects`
 * renders so keyboard traversal never jumps to a row the eye cannot place.
 */
export function sessionsViewOrder(
  sessions: SessionSummary[],
  look?: SidebarLook,
): SessionSummary[] {
  return inboxSections(sessions, look?.phaseOf, look?.today).flatMap((section) =>
    look && section.id === 'earlier'
      ? visibleRows('earlier', section.sessions, EARLIER_FOLD, look).shown
      : section.sessions,
  )
}

/**
 * Canonical visible-session order. Without projects it is pinned-first then
 * newest; with open projects it walks the rendered groups top to bottom so
 * Mod+1..9 / Ctrl+Tab never diverge from what the user sees. Archived
 * sessions are always excluded — they live in their own collapsed shelf.
 */
export function sidebarOrder(
  sessions: SessionSummary[],
  projects: NavProject[] = [],
  look?: SidebarLook,
): SessionSummary[] {
  if (projects.length === 0 && !sessions.some((s) => isLooseGroup(s.projectId))) {
    return sessionTree(
      visibleSessions(sessions)
        .filter((s) => !s.archived)
        .sort(byPinnedThenRecency),
      collapsedSessions(),
    ).map((row) => row.session)
  }
  return sidebarGroups(sessions, projects).flatMap((g) =>
    sessionTree(
      look ? visibleRows(g.id, g.sessions, PROJECT_FOLD, look).shown : g.sessions,
      collapsedSessions(),
    ).map((row) => row.session),
  )
}

/** One sidebar-reorder step: place `id` immediately before `beforeId` (null = last). */
export interface ProjectMove {
  id: string
  beforeId: string | null
}

/**
 * The move a drag produced: `draggedId` landed at a new spot in `to`, so it
 * slots ahead of whatever follows it there. Null when the gesture never
 * changed the order (a press, or a drop back onto the original slot).
 */
export function projectMoveFromOrder(
  from: string[],
  to: string[],
  draggedId: string,
): ProjectMove | null {
  const nextIndex = to.indexOf(draggedId)
  if (nextIndex === -1) return null
  const beforeId = to[nextIndex + 1] ?? null
  const previousIndex = from.indexOf(draggedId)
  if (previousIndex === -1 || (from[previousIndex + 1] ?? null) === beforeId) return null
  return { id: draggedId, beforeId }
}

/**
 * One live row box, in viewport px: where the drag's drop target is measured
 * against. Only the rows that stay in place matter — the dragged row's own
 * box is excluded (it carries the pointer's offset while it travels).
 */
export interface ProjectRowBox {
  top: number
  height: number
}

/**
 * The slot a drag resolves to: the first row (in list order, dragged row
 * excluded) whose midline the pointer has passed, else the tail. Rows do not
 * move until the drop commits, so this is a pure function of the pointer and
 * the live row boxes — no velocity, no stale layout, no feedback to chase.
 *
 * `targetIndex` is where `draggedId` lands in `ids` after the move; `beforeId`
 * is the row it slots ahead of (null = last). Null when the pointer resolves
 * to the row's own current slot (a drop in place).
 */
export interface ProjectDropSlot {
  targetIndex: number
  beforeId: string | null
}

export function projectDropTarget(
  ids: readonly string[],
  draggedId: string,
  pointerY: number,
  boxes: ReadonlyMap<string, ProjectRowBox>,
): ProjectDropSlot | null {
  const draggedIndex = ids.indexOf(draggedId)
  if (draggedIndex === -1) return null
  let beforeId: string | null = null
  for (const id of ids) {
    if (id === draggedId) continue
    const box = boxes.get(id)
    if (box === undefined) continue
    if (pointerY < box.top + box.height / 2) {
      beforeId = id
      break
    }
  }
  // "Slot before X" is defined on the list without the dragged row: inserting
  // before the row that already follows the dragged row is a no-op, so a drop
  // back in place reports null.
  const without = ids.filter((id) => id !== draggedId)
  const insertAt = beforeId === null ? without.length : without.indexOf(beforeId)
  const next = [...without.slice(0, insertAt), draggedId, ...without.slice(insertAt)]
  if (next.every((id, i) => id === (ids[i] as string))) return null
  return { targetIndex: insertAt, beforeId }
}

/**
 * The move for a one-slot nudge (the project menu's Move up / Move down, the
 * keyboard path). Null at the edges where there is no neighbour to swap with.
 */
export function projectMoveForDelta(
  openIds: string[],
  id: string,
  delta: -1 | 1,
): ProjectMove | null {
  const index = openIds.indexOf(id)
  const target = index + delta
  if (index === -1 || target < 0 || target >= openIds.length) return null
  return delta === -1
    ? { id, beforeId: openIds[target] as string }
    : { id, beforeId: openIds[target + 1] ?? null }
}

/**
 * New array with `id` slotted before `beforeId` (null = last) — the same
 * splice `ProjectStore.move` persists, applied locally so the drop tracks the
 * cursor instead of waiting for the round-trip. Returns the input untouched
 * for unknown ids.
 */
export function moveProjectInList<T extends { id: string }>(
  projects: T[],
  id: string,
  beforeId: string | null,
): T[] {
  const dragged = projects.find((p) => p.id === id)
  if (!dragged) return projects
  const without = projects.filter((p) => p.id !== id)
  const index = beforeId === null ? without.length : without.findIndex((p) => p.id === beforeId)
  if (index === -1) return projects
  return [...without.slice(0, index), dragged, ...without.slice(index)]
}
