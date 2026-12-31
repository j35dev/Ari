import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import type { Chief, ChiefBoard, ChiefsChangedFrame, ChiefView } from '@ari/contracts/chiefs'
import { rpc } from '../../lib/rpc'

/** The Chief page that has the stage; null while the stage shows something else. */
export type ChiefsPage = { kind: 'new'; projectId?: string } | { kind: 'edit'; chiefId: string }

interface ChiefsState {
  /** Null until the first answer. */
  chiefs: ChiefView[] | null
  page: ChiefsPage | null
  /** Whether a Chief's board opens beside its chat. The user's last choice stands. */
  boardOpen: boolean
}

const BOARD_KEY = 'ari.chiefs.board'
/** Work reports in bursts; one read answers all of a burst. */
const SETTLE_MS = 120

function savedBoardOpen(): boolean {
  try {
    return localStorage.getItem(BOARD_KEY) !== 'closed'
  } catch {
    return true
  }
}

let state: ChiefsState = { chiefs: null, page: null, boardOpen: savedBoardOpen() }
const listeners = new Set<() => void>()
let stop: (() => void) | null = null
let request = 0

function set(patch: Partial<ChiefsState>): void {
  state = { ...state, ...patch }
  for (const listener of listeners) listener()
}

/** Reads every Chief again. A failed read keeps what is already shown. */
export async function refreshChiefs(): Promise<void> {
  const mine = ++request
  try {
    const chiefs = await rpc.invoke('chiefs.list')
    if (mine === request) set({ chiefs })
  } catch {
    if (mine === request && state.chiefs === null) set({ chiefs: [] })
  }
}

/** Calls `read` once a burst of changes has settled; the returned function stops it. */
function onChange(read: () => void, chiefId?: string): () => void {
  let timer: ReturnType<typeof setTimeout> | null = null
  const unsubscribe = rpc.subscribe('chiefs.changed', {}, (payload) => {
    if (chiefId !== undefined && (payload as ChiefsChangedFrame).chiefId !== chiefId) return
    timer ??= setTimeout(() => {
      timer = null
      read()
    }, SETTLE_MS)
  })
  return () => {
    unsubscribe()
    if (timer !== null) clearTimeout(timer)
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  if (stop === null) {
    stop = onChange(() => void refreshChiefs())
    void refreshChiefs()
  }
  return () => {
    listeners.delete(listener)
    if (listeners.size === 0) {
      stop?.()
      stop = null
    }
  }
}

export function useChiefs(): ChiefsState {
  return useSyncExternalStore(subscribe, () => state)
}

type ChiefIdentity = Pick<Chief, 'name' | 'look'>

/**
 * Who each Chief's chat belongs to, by session. The same map stands until a
 * Chief, a name or a look changes, so the work under them redraws no chat.
 */
export function useChiefChats(chiefs: ChiefView[] | null): ReadonlyMap<string, ChiefIdentity> {
  const key = JSON.stringify(
    (chiefs ?? []).flatMap(({ chief: { sessionId, name, look } }) =>
      sessionId ? [[sessionId, { name, look }]] : [],
    ),
  )
  return useMemo(() => new Map(JSON.parse(key) as [string, ChiefIdentity][]), [key])
}

/** A Chief's work, read again whenever any of it moves. Null until the first answer. */
export function useChiefBoard(chiefId: string): ChiefBoard | null {
  const [board, setBoard] = useState<{ chiefId: string; board: ChiefBoard } | null>(null)
  useEffect(() => {
    let latest = 0
    const read = (): void => {
      const mine = ++latest
      rpc
        .invoke('chiefs.board', { chiefId })
        .then((next) => {
          if (mine === latest) setBoard({ chiefId, board: next })
        })
        // What was last read stays up; the next change reads it again.
        .catch(() => undefined)
    }
    read()
    const unwatch = onChange(read, chiefId)
    return () => {
      latest = -1
      unwatch()
    }
  }, [chiefId])
  return board?.chiefId === chiefId ? board.board : null
}

/** Puts a Chief page on the stage; the shell clears away what was there. */
export function openChiefsPage(page: ChiefsPage): void {
  set({ page })
}

export function closeChiefsPage(): void {
  if (state.page !== null) set({ page: null })
}

export function setChiefBoardOpen(boardOpen: boolean): void {
  if (boardOpen === state.boardOpen) return
  try {
    localStorage.setItem(BOARD_KEY, boardOpen ? 'open' : 'closed')
  } catch {
    // The choice then lasts until Ari closes.
  }
  set({ boardOpen })
}

/** Shows a changed Chief at once; the change frame confirms it. */
export function upsertChief(view: ChiefView): void {
  const chiefs = state.chiefs ?? []
  request++
  set({
    chiefs: chiefs.some((entry) => entry.chief.id === view.chief.id)
      ? chiefs.map((entry) => (entry.chief.id === view.chief.id ? view : entry))
      : [...chiefs, view],
  })
}

export function dropChief(chiefId: string): void {
  request++
  set({ chiefs: (state.chiefs ?? []).filter((entry) => entry.chief.id !== chiefId) })
}

/** Test seam: back to an unread store. */
export function resetChiefsStore(): void {
  stop?.()
  stop = null
  request++
  listeners.clear()
  state = { chiefs: null, page: null, boardOpen: savedBoardOpen() }
}
