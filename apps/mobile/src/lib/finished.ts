import { useEffect, useSyncExternalStore } from 'react'
import type { RemoteSessionSummary } from '@ari/contracts/remote'
import { isRunning } from './shelves'

/**
 * Chats that finished since this phone last opened them, as the desktop's
 * sidebar marks them: a chat has to be seen working first, so work done at the
 * computer long ago never shows up as news. Kept on the phone, by computer.
 */
interface Held {
  running: readonly string[]
  fresh: readonly string[]
}
type Row = Pick<RemoteSessionSummary, 'id' | 'status' | 'live' | 'archived'>

const NOTHING: Held = { running: [], fresh: [] }
const PREFIX = 'ari.finished:'
/** Enough for any phone; the oldest news falls off. */
const LIMIT = 100

/** What a newly read list changes; `held` itself when nothing did. */
export function afterList(held: Held, listed: readonly Row[], open: string | null): Held {
  const running = listed.filter((row) => row.archived !== true && isRunning(row)).map((r) => r.id)
  const kept = new Set(listed.filter((row) => row.archived !== true).map((row) => row.id))
  // Waiting on an answer is a pause, not an end: such a chat is still being watched.
  const paused = listed
    .filter((row) => row.status === 'waiting-approval' && held.running.includes(row.id))
    .map((row) => row.id)
  const watched = [...running, ...paused]
  const ended = held.running.filter((id) => kept.has(id) && !watched.includes(id) && id !== open)
  const fresh = [
    ...held.fresh.filter((id) => kept.has(id) && !watched.includes(id) && !ended.includes(id)),
    ...ended,
  ].slice(-LIMIT)
  const same = (a: readonly string[], b: readonly string[]): boolean => a.join() === b.join()
  return same(watched, held.running) && same(fresh, held.fresh) ? held : { running: watched, fresh }
}

const stores = new Map<string, Held>()
const watchers = new Set<() => void>()
/** The chat on screen, whose end the user sees happen. */
let open: { origin: string | null; id: string } | null = null

function read(origin: string | null): Held {
  const key = origin ?? ''
  const held = stores.get(key)
  if (held !== undefined) return held
  let next = NOTHING
  try {
    const value = JSON.parse(localStorage.getItem(PREFIX + key) ?? 'null') as Partial<Held> | null
    const ids = (list: unknown): string[] =>
      Array.isArray(list) ? list.filter((id): id is string => typeof id === 'string') : []
    if (value !== null) next = { running: ids(value.running), fresh: ids(value.fresh) }
  } catch {
    /* A damaged entry reads as no news. */
  }
  stores.set(key, next)
  return next
}

function write(origin: string | null, next: Held): void {
  if (next === read(origin)) return
  stores.set(origin ?? '', next)
  try {
    localStorage.setItem(PREFIX + (origin ?? ''), JSON.stringify(next))
  } catch {
    /* Out of space only costs the marks after a reload. */
  }
  for (const watcher of watchers) watcher()
}

export function noteList(origin: string | null, listed: readonly Row[]): void {
  write(origin, afterList(read(origin), listed, open?.origin === origin ? open.id : null))
}

/** Drops what is held for a computer that was forgotten. */
export function forgetFinished(origin: string): void {
  stores.delete(origin)
  localStorage.removeItem(PREFIX + origin)
}

function watch(watcher: () => void): () => void {
  watchers.add(watcher)
  return () => watchers.delete(watcher)
}

/** The chats that finished unseen on this computer. */
export function useFinished(origin: string | null): readonly string[] {
  const now = (): readonly string[] => read(origin).fresh
  return useSyncExternalStore(watch, now, now)
}

/** Marks a chat as seen, for as long as its screen is up. */
export function useSeen(origin: string | null, id: string): void {
  useEffect(() => {
    const mine = { origin, id }
    open = mine
    const held = read(origin)
    if (held.fresh.includes(id))
      write(origin, { ...held, fresh: held.fresh.filter((e) => e !== id) })
    return () => {
      if (open === mine) open = null
    }
  }, [origin, id])
}
