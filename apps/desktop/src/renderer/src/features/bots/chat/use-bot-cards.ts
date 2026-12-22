import { useEffect, useSyncExternalStore } from 'react'
import type { BotCardState } from '@ari/contracts/bots'
import { rpc } from '../../../lib/rpc'

/**
 * What the user did with each card a bot handed them, shared by the cards in
 * its chat and its Inbox so finishing one shows everywhere at once.
 */
const states = new Map<string, ReadonlyMap<string, BotCardState>>()
const loading = new Set<string>()
const listeners = new Set<() => void>()
const EMPTY: ReadonlyMap<string, BotCardState> = new Map()

function publish(botId: string, list: readonly BotCardState[]): void {
  states.set(botId, new Map(list.map((state) => [state.id, state])))
  for (const listener of listeners) listener()
}

function load(botId: string): void {
  if (loading.has(botId)) return
  loading.add(botId)
  void rpc
    .invoke('bots.cards.list', { botId })
    .then((list) => publish(botId, list))
    .catch(() => undefined)
    .finally(() => loading.delete(botId))
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export type CardChange = Partial<Pick<BotCardState, 'status' | 'text' | 'checked' | 'choice'>>

export interface BotCards {
  get(id: string): BotCardState | undefined
  /** Saves a change at once on screen and then on disk. */
  set(id: string, change: CardChange): void
}

export function useBotCards(botId: string): BotCards {
  const map = useSyncExternalStore(subscribe, () => states.get(botId) ?? EMPTY)
  useEffect(() => {
    if (botId && !states.has(botId)) load(botId)
  }, [botId])
  return {
    get: (id) => map.get(id),
    set: (id, change) => {
      const before = map.get(id)
      const next: BotCardState = {
        id,
        status: change.status === undefined ? (before?.status ?? null) : change.status,
        text: change.text === undefined ? (before?.text ?? null) : change.text,
        checked: change.checked ?? before?.checked ?? [],
        choice: change.choice === undefined ? (before?.choice ?? null) : change.choice,
        at: Date.now(),
      }
      publish(botId, [...[...map.values()].filter((state) => state.id !== id), next])
      void rpc
        .invoke('bots.cards.set', { botId, id, ...change })
        .then((list) => publish(botId, list))
        .catch(() => load(botId))
    },
  }
}
