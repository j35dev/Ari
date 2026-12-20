import { createContext, useSyncExternalStore } from 'react'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'

export type ResolvedSharedFile = Extract<RpcResults['sharedFile.resolve'], { found: true }>

/** A file an agent shared in chat, as the preview panel shows it. */
export interface OpenedSharedFile extends Omit<ResolvedSharedFile, 'found'> {
  /** The agent's name for it, when it gave one. */
  title?: string
  /** The local session that shared it: relative actions resolve there. */
  sessionId?: string
}

let opened: OpenedSharedFile | null = null
const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** Shows the file in the side panel's Preview tab. */
export function openSharedFile(file: OpenedSharedFile): void {
  opened = file
  emit()
}

/**
 * Where a shared file card opens its file. Sessions use the workspace's side
 * panel; a surface with its own panel (a bot's chat) provides its own opener.
 */
export const SharedFileOpener = createContext<(file: OpenedSharedFile) => void>(openSharedFile)

export function closeSharedFile(): void {
  if (opened === null) return
  opened = null
  emit()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useOpenedSharedFile(): OpenedSharedFile | null {
  return useSyncExternalStore(subscribe, () => opened)
}

/** Opens the file in its own app, or shows it in its folder. */
export function openLocalFile(path: string, sessionId: string | null, reveal = false): void {
  void rpc
    .invoke('shell.openLocalFile', { path, ...(sessionId ? { sessionId } : {}), reveal })
    .catch(() => undefined)
}
