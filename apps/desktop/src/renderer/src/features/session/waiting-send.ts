import { useSyncExternalStore } from 'react'
import { rpc } from '../../lib/rpc'
import type { DraftImage } from '../composer/draft-recovery-store'
import type { SessionClient } from './session-client'

/**
 * A message that waits for its machine, for each chat. It lives outside the
 * chat's view, because the user may look at other chats meanwhile.
 */
export interface WaitingSend {
  /** The saved message it stands for. */
  id: string
  text: string
  images: readonly DraftImage[]
  /** False while the machine still seems to be there: most messages wait for nothing. */
  shown: boolean
  /** The machine has it. Its bubble stays until the transcript shows it. */
  sent: boolean
  /** Whether Try again can send it, when its machine could not be reached. */
  again: boolean
  cancel: () => void
}

/** A machine that is there has answered by then. */
const SHOWN_AFTER_MS = 400

const waiting = new Map<string, WaitingSend>()
/** Chats whose message came back because its machine could not be reached. */
const returned = new Set<string>()
const listeners = new Set<() => void>()
const emit = (): void => {
  for (const listener of listeners) listener()
}
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
function change(viewKey: string, id: string, next: Partial<WaitingSend>): void {
  const entry = waiting.get(viewKey)
  if (entry?.id !== id) return
  waiting.set(viewKey, { ...entry, ...next })
  emit()
}

/** Resolves once the machine is there. False when the user cancelled or it could not be reached. */
export async function waitForMachine(
  client: SessionClient,
  message: Pick<WaitingSend, 'id' | 'text' | 'images'> & { fromComposer: boolean },
): Promise<boolean> {
  const key = client.viewKey
  const { id, text, images } = message
  const stop = new AbortController()
  returned.delete(key)
  const shown = client.availability !== 'available'
  let there = false
  const cancel = (): void => {
    change(key, id, { again: false })
    stop.abort()
    // It can still be lost before the message leaves, and is then connected once more.
    if (there && client.scope.kind === 'remote')
      void rpc
        .invoke('machines.stopConnecting', { machineId: client.scope.machineId })
        .catch(() => undefined)
  }
  waiting.set(key, { id, text, images, shown, sent: false, again: message.fromComposer, cancel })
  emit()
  setTimeout(() => change(key, id, { shown: true }), SHOWN_AFTER_MS)
  try {
    await client.reconnect(stop.signal)
    there = true
    return true
  } catch {
    machineNotReached(key)
    return false
  }
}

/** The message of this chat comes back, because its machine could not be reached. */
export function machineNotReached(viewKey: string): void {
  if (waiting.get(viewKey)?.again === true) returned.add(viewKey)
}

/** After `sent`, only a bubble that was on screen has to make way for the real one. */
export function endWaitingSend(viewKey: string, id: string, sent: boolean): void {
  const entry = waiting.get(viewKey)
  if (entry?.id !== id) return
  if (sent && entry.shown) return change(viewKey, id, { sent: true })
  waiting.delete(viewKey)
  emit()
}

export const useWaitingSend = (viewKey: string): WaitingSend | null =>
  useSyncExternalStore(subscribe, () => waiting.get(viewKey) ?? null)
export const useSendReturned = (viewKey: string): boolean =>
  useSyncExternalStore(subscribe, () => returned.has(viewKey))
