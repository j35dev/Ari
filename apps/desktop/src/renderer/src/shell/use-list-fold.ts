import { useSyncExternalStore } from 'react'

/** Lists the user asked to see in full, by list id. Forgotten when Ari closes. */
let full: ReadonlySet<string> = new Set()
const listeners = new Set<() => void>()

export function toggleListFull(id: string): void {
  const next = new Set(full)
  if (!next.delete(id)) next.add(id)
  full = next
  for (const listener of listeners) listener()
}

export function useFullLists(): ReadonlySet<string> {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => full,
  )
}
