import { useSyncExternalStore } from 'react'
import type { BotView, TeamView } from '@ari/contracts/bots'
import { rpc } from '../../lib/rpc'

/** What the Bots space shows on the stage. */
export type BotsRoute =
  | { kind: 'home' }
  | { kind: 'chat'; botId: string }
  | { kind: 'profile'; botId: string }
  | { kind: 'team'; teamId: string }
  /** `starter` names one of the ready-made bots to begin from. */
  | { kind: 'new'; starter?: string }

export interface BotsState {
  /** Null until the first answer; an empty list after a failed first read. */
  bots: BotView[] | null
  teams: TeamView[] | null
  /** Why the last read failed; null once one succeeds. */
  error: string | null
  route: BotsRoute
  /** The panel beside a bot's or team's chat. */
  panelOpen: boolean
}

/** There is no push channel for bots: the roster is re-read while something shows it. */
export const BOTS_POLL_MS = 4000

const PANEL_KEY = 'ari.bot-panel.open'

const HOME: BotsRoute = { kind: 'home' }

function initial(): BotsState {
  let panelOpen = true
  try {
    panelOpen = localStorage.getItem(PANEL_KEY) !== '0'
  } catch {
    // Without storage the panel starts open.
  }
  return { bots: null, teams: null, error: null, route: HOME, panelOpen }
}

let state: BotsState = initial()
const listeners = new Set<() => void>()
let timer: ReturnType<typeof setInterval> | null = null
let request = 0

function set(patch: Partial<BotsState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

export function errorText(reason: unknown): string {
  return reason instanceof Error && reason.message ? reason.message : 'Bots are unavailable.'
}

/** Reads the roster and the teams. Never rejects: a failure becomes `error`. */
export async function refreshBots(): Promise<void> {
  const mine = ++request
  const [bots, teams] = await Promise.allSettled([
    rpc.invoke('bots.list'),
    rpc.invoke('bots.teams.list'),
  ])
  if (mine !== request) return
  const failed = bots.status === 'rejected' ? bots : teams.status === 'rejected' ? teams : null
  set({
    bots: bots.status === 'fulfilled' ? bots.value : (state.bots ?? []),
    teams: teams.status === 'fulfilled' ? teams.value : (state.teams ?? []),
    error: failed === null ? null : errorText(failed.reason),
  })
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

/** Views that show the roster; the poll runs only while there is one. */
let pollers = 0

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  pollers++
  if (timer === null) {
    void refreshBots()
    timer = setInterval(() => {
      if (visible()) void refreshBots()
    }, BOTS_POLL_MS)
  }
  return () => {
    listeners.delete(listener)
    pollers--
    if (pollers === 0 && timer !== null) {
      clearInterval(timer)
      timer = null
    }
  }
}

function watch(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/**
 * The same state for chrome that only reflects it (the titlebar, the sidebar's
 * plus). It never starts the poll, so nothing is read while Bots is not showing.
 */
export function useBotsState(): BotsState {
  return useSyncExternalStore(watch, () => state)
}

/** The roster, teams and where the Bots space is. Polls while mounted. */
export function useBots(): BotsState {
  return useSyncExternalStore(subscribe, () => state)
}

export function botsState(): BotsState {
  return state
}

export function setBotsRoute(route: BotsRoute): void {
  set({ route })
}

/** The user opened or closed the panel; the choice outlives a restart, like the sidebar's. */
function choosePanel(panelOpen: boolean): void {
  try {
    localStorage.setItem(PANEL_KEY, panelOpen ? '1' : '0')
  } catch {
    // Remembering the choice is a convenience.
  }
  set({ panelOpen })
}

export function toggleBotsPanel(): void {
  choosePanel(!state.panelOpen)
}

export function closeBotsPanel(): void {
  choosePanel(false)
}

/** Shows the panel for a file the bot shared; the remembered choice stays as it was. */
export function openBotsPanel(): void {
  if (!state.panelOpen) set({ panelOpen: true })
}

/** Puts a changed bot into the roster at once; the next poll confirms it. */
export function upsertBot(view: BotView): void {
  const bots = state.bots ?? []
  set({
    bots: bots.some((entry) => entry.bot.id === view.bot.id)
      ? bots.map((entry) => (entry.bot.id === view.bot.id ? view : entry))
      : [...bots, view],
  })
}

/** Test seam: back to an unread store with no poll running. */
export function resetBotsStore(): void {
  if (timer !== null) clearInterval(timer)
  timer = null
  request++
  pollers = 0
  listeners.clear()
  state = initial()
}
