import type { RemoteAttention, RemoteProject, RemoteSessionSummary } from '@ari/contracts/remote'

type AttentionItem = RemoteAttention['items'][number]
type SessionSummary = RemoteSessionSummary

/**
 * What a row should say about its session, decided once here so the list
 * cannot show a dead turn as work in progress.
 *
 * `stalled` is a session the journal still calls running while nothing runs
 * on the computer (a provider that died mid-turn). `failed` ended with an
 * error: it is finished, not waiting on anyone, so it sits with the recent
 * sessions instead of claiming the user's attention forever.
 */
export type RowState = 'needs-you' | 'running' | 'stalled' | 'failed' | 'idle'

/** Running as far as the computer can tell. Older desktops do not report `live`. */
export function isRunning(session: Pick<SessionSummary, 'status' | 'live'>): boolean {
  return session.status === 'running' && session.live !== false
}

export interface ShelfRow {
  session: SessionSummary
  state: RowState
  /** What the session is waiting on, for a row on the "Needs you" shelf. */
  ask: string | null
  /** The request itself, so a single approval can be answered from the list. */
  pending?: AttentionItem
  /** The agents this session delegated to, which it stands in for on the list. */
  agents?: { total: number; working: number }
  /** For a delegated agent shown on its own because it needs the user: whose it is. */
  parentTitle?: string
}
export interface Shelf {
  id: 'needs-you' | 'working' | 'pinned' | 'recent' | 'archived'
  title: string
  rows: ShelfRow[]
}
export interface ShelfFilter {
  projectId: string | null
  query: string
  projects: readonly Pick<RemoteProject, 'id' | 'name'>[]
  /** Whether the archived shelf is shown at all. */
  archived: boolean
}

/** Only a pending approval or question needs the user; an old failure does not. */
function askOf(item: AttentionItem): string | null {
  const [approval] = item.pendingApprovals
  if (approval !== undefined) {
    const more = item.pendingApprovals.length - 1
    return `Wants to use ${approval.toolName}${more > 0 ? `, and ${more} more` : ''}`
  }
  return item.pendingInputs[0]?.prompt ?? null
}

/**
 * The home list: every session on exactly one shelf, the most urgent first.
 * `attention` is the desktop's list of blocked sessions, or `null` when it
 * cannot provide one and session status has to stand in.
 */
export function shelve(
  sessions: readonly SessionSummary[],
  attention: readonly AttentionItem[] | null,
  filter: ShelfFilter,
): Shelf[] {
  const needle = filter.query.trim().toLowerCase()
  const asks = new Map<string, string>()
  const pendings = new Map<string, AttentionItem>()
  const known = new Set(sessions.map((session) => session.id))
  const all = [...sessions]
  for (const item of attention ?? []) {
    const ask = askOf(item)
    if (ask === null) continue
    asks.set(item.sessionId, ask)
    pendings.set(item.sessionId, item)
    // The blocked list can be fresher than the session list it is drawn beside.
    if (!known.has(item.sessionId))
      all.push({
        id: item.sessionId,
        projectId: item.projectId,
        title: item.title,
        status: item.status,
        updatedAt: item.updatedAt,
        messageCount: 0,
      })
  }
  const shelves: Record<Shelf['id'], ShelfRow[]> = {
    'needs-you': [],
    working: [],
    pinned: [],
    recent: [],
    archived: [],
  }
  // Delegated agents are part of the session that started them. Listing each
  // as its own row would bury the list under one orchestration, so a parent
  // stands in for its agents; an agent appears by itself only when it is the
  // thing that needs the user.
  const byId = new Map(all.map((session) => [session.id, session]))
  const agentsOf = new Map<string, SessionSummary[]>()
  for (const session of all) {
    const parentId = session.parentSessionId
    if (!parentId || !byId.has(parentId) || session.archived === true) continue
    agentsOf.set(parentId, [...(agentsOf.get(parentId) ?? []), session])
  }
  /** Every agent below a session, at any depth. */
  const below = (id: string): SessionSummary[] =>
    (agentsOf.get(id) ?? []).flatMap((agent) => [agent, ...below(agent.id)])
  for (const session of all.sort((a, b) => b.updatedAt - a.updatedAt)) {
    if (filter.projectId !== null && session.projectId !== filter.projectId) continue
    const parent = session.parentSessionId ? byId.get(session.parentSessionId) : undefined
    const project = filter.projects.find((entry) => entry.id === session.projectId)?.name ?? ''
    if (needle && !`${session.title} ${project}`.toLowerCase().includes(needle)) continue
    const ask =
      asks.get(session.id) ??
      (attention === null && session.status === 'waiting-approval'
        ? 'Waiting for your approval'
        : null)
    // A search is asking for a session by name, so it finds agents too.
    if (parent !== undefined && session.archived !== true && ask === null && !needle) continue
    const agents = below(session.id)
    const working = agents.filter(isRunning).length
    const state: RowState =
      ask !== null
        ? 'needs-you'
        : isRunning(session) || working > 0
          ? 'running'
          : session.status === 'running'
            ? 'stalled'
            : session.status === 'error'
              ? 'failed'
              : 'idle'
    const shelf: Shelf['id'] =
      session.archived === true
        ? 'archived'
        : state === 'needs-you'
          ? 'needs-you'
          : state === 'running'
            ? 'working'
            : session.pinned === true
              ? 'pinned'
              : 'recent'
    shelves[shelf].push({
      session,
      // Archived work is finished as far as the list is concerned.
      state: shelf === 'archived' ? 'idle' : state,
      ask: shelf === 'needs-you' ? ask : null,
      ...(shelf === 'needs-you' && pendings.has(session.id)
        ? { pending: pendings.get(session.id)! }
        : {}),
      ...(agents.length > 0 ? { agents: { total: agents.length, working } } : {}),
      ...(parent !== undefined ? { parentTitle: parent.title } : {}),
    })
  }
  const titles: [Shelf['id'], string][] = [
    ['needs-you', 'Needs you'],
    ['working', 'Running'],
    ['pinned', 'Pinned'],
    ['recent', 'Recent'],
    ['archived', 'Archived'],
  ]
  return titles.flatMap(([id, title]) =>
    shelves[id].length === 0 || (id === 'archived' && !filter.archived)
      ? []
      : [{ id, title, rows: shelves[id] }],
  )
}
