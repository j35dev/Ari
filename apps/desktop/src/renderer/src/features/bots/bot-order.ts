import { useSyncExternalStore } from 'react'

/**
 * The order the user dragged the Bots sidebar into. Bots not in it yet (new
 * ones) follow the arranged ones in the order the roster lists them. A
 * preference for this machine, like the Sessions view's card order, so
 * localStorage, cheap to lose.
 */
const KEY = 'ari.bots.order.v1'
/** Far more than any real roster; older entries fall off the end. */
const LIMIT = 500

/** Parsed once per stored string, so a snapshot keeps its identity until it changes. */
let cached: { raw: string | null; order: readonly string[] } = { raw: null, order: [] }
const listeners = new Set<() => void>()

function stored(): string | null {
  try {
    return localStorage.getItem(KEY)
  } catch {
    return null
  }
}

export function readBotOrder(): readonly string[] {
  const raw = stored()
  if (raw === cached.raw) return cached.order
  let order: string[] = []
  try {
    const value: unknown = JSON.parse(raw ?? '[]')
    if (Array.isArray(value)) order = value.filter((id): id is string => typeof id === 'string')
  } catch {
    /* A damaged entry reads as no arrangement. */
  }
  cached = { raw, order }
  return order
}

function writeBotOrder(order: readonly string[]): void {
  const next = order.slice(0, LIMIT)
  try {
    localStorage.setItem(KEY, JSON.stringify(next))
  } catch {
    /* Quota or privacy failures only cost the arrangement. */
  }
  cached = { raw: stored(), order: next }
  for (const listener of listeners) listener()
}

/** Puts `bots` in the saved order: arranged ones first as arranged, then the rest as listed. */
export function applyBotOrder<T>(
  bots: readonly T[],
  order: readonly string[],
  idOf: (bot: T) => string,
): T[] {
  if (order.length === 0) return [...bots]
  const rank = new Map(order.map((id, index) => [id, index]))
  const placed = bots
    .filter((bot) => rank.has(idOf(bot)))
    .sort((a, b) => rank.get(idOf(a))! - rank.get(idOf(b))!)
  return [...placed, ...bots.filter((bot) => !rank.has(idOf(bot)))]
}

/**
 * Moves `id` in front of `beforeId` (null: to the end) within `visible`, the
 * roster as it shows now. The whole roster is saved, so every bot keeps the
 * place it has on screen.
 */
export function moveBot(visible: readonly string[], id: string, beforeId: string | null): void {
  if (id === beforeId || !visible.includes(id)) return
  if (beforeId !== null && !visible.includes(beforeId)) return
  const rest = visible.filter((entry) => entry !== id)
  const at = beforeId === null ? rest.length : rest.indexOf(beforeId)
  const arranged = [...rest.slice(0, at), id, ...rest.slice(at)]
  const others = readBotOrder().filter((entry) => !arranged.includes(entry))
  writeBotOrder([...arranged, ...others])
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

/** The saved order, re-read by every view when a drag changes it. */
export function useBotOrder(): readonly string[] {
  return useSyncExternalStore(subscribe, readBotOrder, readBotOrder)
}
