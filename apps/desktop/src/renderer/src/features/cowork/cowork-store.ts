import { useSyncExternalStore } from 'react'
import {
  applyCoworkEvent,
  type CoworkAgentSetup,
  type CoworkConnectionView,
  type CoworkFile,
  type CoworkMessage,
  type CoworkOp,
  type CoworkOpResults,
  type CoworkRun,
  type CoworkSessionLink,
  type CoworkSnapshot,
  type CoworkUpdate,
} from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'

/** What the team space shows on the stage. */
export type CoworkRoute =
  | { kind: 'home' }
  /** Every project's tasks, or one project's. */
  | { kind: 'board'; projectId: string | null }
  | { kind: 'thread'; threadId: string }
  | { kind: 'join' }
  | { kind: 'create' }

/** A team thread kept as a tab beside the session spaces. */
export interface CoworkTab {
  teamId: string
  threadId: string
}

/** Someone is waiting for the agent setup dialog to be answered. */
export interface SetupRequest {
  teamId: string
  projectId: string
  done: (setup: CoworkAgentSetup | null) => void
}

export interface ThreadMessages {
  items: CoworkMessage[]
  /** Older messages exist on the server. */
  more: boolean
  loading: boolean
  error: string | null
}

export interface CoworkState {
  /** Null until main answers. */
  connections: CoworkConnectionView[] | null
  activeTeamId: string | null
  snapshots: Record<string, CoworkSnapshot>
  /** Keyed by thread id; filled when a thread is opened, kept live by events. */
  messages: Record<string, ThreadMessages>
  route: CoworkRoute
  /** The panel beside a thread. */
  panelOpen: boolean
  /** The local sessions behind team threads. */
  links: CoworkSessionLink[]
  tabs: CoworkTab[]
  /** A team tab has the stage while the sidebar still lists sessions. */
  onStage: boolean
  setup: SetupRequest | null
}

const TABS_KEY = 'ari.cowork.tabs'
const TABS_MAX = 12
export const ACTIVE_TEAM_KEY = 'ari.cowork.team'
const PAGE = 50

function storedTeam(): string | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage.getItem(ACTIVE_TEAM_KEY)
  } catch {
    return null
  }
}

function storedTabs(): CoworkTab[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(TABS_KEY) ?? '[]')
    if (!Array.isArray(saved)) return []
    return saved
      .filter(
        (tab): tab is CoworkTab =>
          typeof (tab as CoworkTab | null)?.teamId === 'string' &&
          typeof (tab as CoworkTab).threadId === 'string',
      )
      .slice(0, TABS_MAX)
  } catch {
    return []
  }
}

function initialState(): CoworkState {
  return {
    connections: null,
    activeTeamId: storedTeam(),
    snapshots: {},
    messages: {},
    route: { kind: 'home' },
    panelOpen: true,
    links: [],
    tabs: storedTabs(),
    onStage: false,
    setup: null,
  }
}

let state: CoworkState = initialState()
const listeners = new Set<() => void>()
let unsubscribe: (() => void) | null = null

function set(patch: Partial<CoworkState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

export function errorText(
  reason: unknown,
  fallback = 'The team server could not do that.',
): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

/** The team to show: the one picked last if it is still joined, else the first. */
function resolveActive(connections: CoworkConnectionView[], wanted: string | null): string | null {
  if (wanted && connections.some((c) => c.teamId === wanted)) return wanted
  return connections[0]?.teamId ?? null
}

function receive(update: CoworkUpdate): void {
  switch (update.kind) {
    case 'links':
      set({ links: update.links })
      return
    case 'connections': {
      const activeTeamId = resolveActive(update.connections, state.activeTeamId)
      const switched = activeTeamId !== state.activeTeamId
      set({
        connections: update.connections,
        activeTeamId,
        ...(switched ? { route: activeTeamId ? { kind: 'home' } : state.route } : {}),
      })
      const connection = update.connections.find((entry) => entry.teamId === activeTeamId)
      if (activeTeamId && !state.snapshots[activeTeamId] && connection?.status === 'online') {
        void loadSnapshot(activeTeamId)
      }
      return
    }
    case 'snapshot':
      set({ snapshots: { ...state.snapshots, [update.teamId]: update.snapshot } })
      return
    case 'event': {
      const current = state.snapshots[update.teamId]
      const patch: Partial<CoworkState> = {}
      if (current) {
        patch.snapshots = {
          ...state.snapshots,
          [update.teamId]: applyCoworkEvent(current, update.event),
        }
      }
      if (update.event.kind === 'message') {
        const message = update.event.message
        const thread = state.messages[message.threadId]
        if (thread) {
          // Seen before means it changed: a plan someone put on the board.
          const known = thread.items.some((item) => item.id === message.id)
          patch.messages = {
            ...state.messages,
            [message.threadId]: {
              ...thread,
              items: known
                ? thread.items.map((item) => (item.id === message.id ? message : item))
                : [...thread.items, message],
            },
          }
        }
      }
      set(patch)
      return
    }
  }
}

async function loadSnapshot(teamId: string): Promise<void> {
  try {
    const snapshot = await rpc.invoke('cowork.snapshot', { teamId })
    if (snapshot) set({ snapshots: { ...state.snapshots, [teamId]: snapshot } })
  } catch {
    // The stream delivers it once the connection is up.
  }
}

function start(): void {
  if (unsubscribe) return
  unsubscribe = rpc.subscribe('cowork.updates', {}, (payload) => receive(payload as CoworkUpdate))
  void rpc
    .invoke('cowork.list')
    .then((connections) => receive({ kind: 'connections', connections }))
    .catch(() => set({ connections: state.connections ?? [] }))
  void rpc
    .invoke('cowork.links')
    .then((links) => {
      // The whole window reads these, so a team that answers nothing must not break it.
      if (links) receive({ kind: 'links', links })
    })
    .catch(() => undefined)
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  start()
  return () => {
    listeners.delete(listener)
  }
}

export function useCowork(): CoworkState {
  return useSyncExternalStore(subscribe, () => state)
}

export function coworkState(): CoworkState {
  return state
}

export function setCoworkRoute(route: CoworkRoute): void {
  set({ route })
}

export function toggleCoworkPanel(): void {
  set({ panelOpen: !state.panelOpen })
}

export function setActiveTeam(teamId: string): void {
  try {
    localStorage.setItem(ACTIVE_TEAM_KEY, teamId)
  } catch {
    // Remembering the pick is a convenience.
  }
  set({ activeTeamId: teamId, route: { kind: 'home' } })
  if (!state.snapshots[teamId]) void loadSnapshot(teamId)
}

// ── tabs beside the session spaces ──

function saveTabs(tabs: CoworkTab[]): void {
  try {
    localStorage.setItem(TABS_KEY, JSON.stringify(tabs))
  } catch {
    // They last until the window closes.
  }
  set({ tabs })
}

export function addCoworkTab(teamId: string, threadId: string): void {
  if (state.tabs.some((tab) => tab.threadId === threadId)) return
  saveTabs([...state.tabs, { teamId, threadId }].slice(-TABS_MAX))
}

/** Closes a tab; the thread itself stays in the team. */
export function closeCoworkTab(threadId: string): void {
  saveTabs(state.tabs.filter((tab) => tab.threadId !== threadId))
  if (state.onStage && state.route.kind === 'thread' && state.route.threadId === threadId)
    set({ onStage: false })
}

/** Shows a thread, in the Team view or, with `stage`, beside the session list. */
export function openCoworkThread(teamId: string, threadId: string, stage = false): void {
  if (state.activeTeamId !== teamId) setActiveTeam(teamId)
  set({ route: { kind: 'thread', threadId }, onStage: stage })
}

let showSession: (sessionId: string) => void = () => undefined
/** The app shell says how a session is opened; a thread only knows which one. */
export function onOpenCoworkSession(open: (sessionId: string) => void): void {
  showSession = open
}
export function openCoworkSession(sessionId: string): void {
  showSession(sessionId)
}

/** The team thread behind a local session, as `teamId/threadId`, for marking its row. */
export function useSessionThread(sessionId: string): { teamId: string; threadId: string } | null {
  return useSyncExternalStore(
    (listener) => {
      // The shell holds the connection open; a row only listens.
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => state.links.find((link) => link.sessionId === sessionId) ?? null,
  )
}

/** Sessions have the stage again. */
export function leaveCoworkStage(): void {
  if (state.onStage) set({ onStage: false })
}

// ── this person's agent ──

/**
 * The setup this machine's agent uses for a project, asking for one first when
 * there is none. Null when the person closed the dialog.
 */
export async function ensureAgentSetup(
  teamId: string,
  projectId: string,
): Promise<CoworkAgentSetup | null> {
  const { setup } = await rpc.invoke('cowork.agent.options', { teamId, projectId })
  return setup ?? askAgentSetup(teamId, projectId)
}

/** Opens the setup dialog and waits for its answer. */
export function askAgentSetup(teamId: string, projectId: string): Promise<CoworkAgentSetup | null> {
  state.setup?.done(null)
  return new Promise((resolve) => {
    set({
      setup: {
        teamId,
        projectId,
        done: (setup) => {
          set({ setup: null })
          resolve(setup)
        },
      },
    })
  })
}

/** The owner lets a request run on this machine, or turns it down. */
export async function answerRun(
  teamId: string,
  projectId: string,
  run: CoworkRun,
  allow: boolean,
  /** The files shown with it. */
  files: readonly CoworkFile[] = [],
): Promise<void> {
  if (allow && !(await ensureAgentSetup(teamId, projectId))) return
  await rpc.invoke('cowork.run.answer', {
    teamId,
    runId: run.id,
    allow,
    prompt: run.prompt,
    files: [...files],
  })
}

/** Sends one operation to a team and returns the server's answer. */
export async function coworkOp<O extends CoworkOp>(
  teamId: string,
  body: O,
): Promise<CoworkOpResults[O['op']]> {
  return (await rpc.invoke('cowork.op', { teamId, body })) as CoworkOpResults[O['op']]
}

/** Loads a thread's newest page, or the page before what is loaded when `older`. */
export async function loadMessages(teamId: string, threadId: string, older = false): Promise<void> {
  const current = state.messages[threadId]
  if (current?.loading) return
  if (older && (!current || !current.more)) return
  const before = older ? current?.items[0]?.at : undefined
  set({
    messages: {
      ...state.messages,
      [threadId]: {
        items: current?.items ?? [],
        more: current?.more ?? false,
        loading: true,
        error: null,
      },
    },
  })
  try {
    const page = await coworkOp(teamId, {
      op: 'messages.page',
      threadId,
      limit: PAGE,
      ...(before !== undefined ? { before } : {}),
    })
    const latest = state.messages[threadId]?.items ?? []
    // Live messages may have arrived while the page was loading; keep both, once each.
    const merged = older ? [...page.messages, ...latest] : [...page.messages]
    if (!older) {
      for (const live of latest) {
        if (!merged.some((item) => item.id === live.id)) merged.push(live)
      }
    }
    merged.sort((a, b) => a.at - b.at)
    set({
      messages: {
        ...state.messages,
        [threadId]: { items: merged, more: page.more, loading: false, error: null },
      },
    })
  } catch (error) {
    set({
      messages: {
        ...state.messages,
        [threadId]: {
          items: state.messages[threadId]?.items ?? [],
          more: state.messages[threadId]?.more ?? false,
          loading: false,
          error: errorText(error),
        },
      },
    })
  }
}

/** Test seam: drops all state and the stream subscription. */
export function resetCoworkStore(): void {
  unsubscribe?.()
  unsubscribe = null
  state = initialState()
}
