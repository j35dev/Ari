import {
  createContext,
  createElement,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from 'react'
import type { RemoteAttention } from '@ari/contracts/remote'
import { useApp } from './app-state'
import { deckCards, type DeckCard } from './requests'

interface Reading {
  /** Sessions waiting on the user; `null` when the desktop cannot list them. */
  items: RemoteAttention['items'] | null
  loading: boolean
  failure: string | null
}

export interface Attention extends Reading {
  /** Every pending request as a card, without the ones just answered here. */
  cards: readonly DeckCard[]
  /**
   * Sends the answer to one request: a permission's option id, or a
   * question's reply. The card stays listed until `settle`, so the screen
   * decides when it leaves.
   */
  answer: (card: DeckCard, value: string) => Promise<void>
  settle: (cardId: string) => void
}

const Shared = createContext<Attention | null>(null)

/** One reading for every screen, so the list and the bots never ask twice. */
export function AttentionProvider({ children }: { children: ReactNode }): ReactNode {
  return createElement(Shared.Provider, { value: useReading(true) }, children)
}

/** What is waiting on the user, and the way to answer it. */
export function useAttention(): Attention {
  const shared = useContext(Shared)
  const own = useReading(shared === null)
  return shared ?? own
}

/** Fetch every authorized page; a partial list must never claim nothing is blocked. */
function useReading(enabled: boolean): Attention {
  const app = useApp()
  const [state, setState] = useState<Reading>({ items: [], loading: true, failure: null })
  const [answered, setAnswered] = useState<ReadonlySet<string>>(() => new Set())
  // An answer can leave the session waiting on its next request, which no
  // status change would announce.
  const [asked, setAsked] = useState(0)
  // Asking the desktop costs it a read of every session, so ask again only
  // when a status changed, not whenever a running session's timestamp moved.
  // One that waits is different: answered elsewhere and waiting again, or
  // still waiting on something newer, its status reads the same.
  const { items } = state
  const statuses = useMemo(() => {
    const listed = new Set(items?.map((item) => item.sessionId))
    return app.sessions
      .map(({ id, status, updatedAt }) =>
        status === 'waiting-approval' || listed.has(id)
          ? `${id}:${status}:${updatedAt}`
          : `${id}:${status}`,
      )
      .join(',')
  }, [app.sessions, items])
  useEffect(() => {
    const session = app.session
    if (!enabled || session === null || !session.usable) return
    if (!session.supports('attention.list')) {
      setState({ items: null, loading: false, failure: null })
      return
    }
    let cancelled = false
    void (async () => {
      try {
        const collected: RemoteAttention['items'] = []
        const seen = new Set<string>()
        let cursor: string | null = null
        do {
          const page: RemoteAttention = await session.query<RemoteAttention>(
            'attention.list',
            cursor === null ? {} : { cursor },
          )
          if (cancelled) return
          collected.push(...page.items)
          cursor = page.nextCursor
          if (cursor !== null && seen.has(cursor))
            throw new Error('Your computer sent only part of the list of what needs you.')
          if (cursor !== null) seen.add(cursor)
        } while (cursor !== null)
        setState({
          items: collected.sort((a, b) => b.updatedAt - a.updatedAt),
          loading: false,
          failure: null,
        })
      } catch (error) {
        if (!cancelled)
          setState((current) => ({
            items: current.items,
            loading: false,
            failure: error instanceof Error ? error.message : 'Could not check what needs you.',
          }))
      }
    })()
    return () => {
      cancelled = true
    }
  }, [enabled, app.session, statuses, app.connection, app.wake, asked])
  const { session, refresh } = app
  const answer = useCallback(
    async (card: DeckCard, value: string): Promise<void> => {
      if (session === null) throw new Error('Reconnect to your computer first.')
      try {
        await session.send(
          card.request.kind === 'approval'
            ? {
                op: 'approval.respond',
                sessionId: card.sessionId,
                approvalId: card.id,
                optionId: value,
              }
            : { op: 'input.respond', sessionId: card.sessionId, inputId: card.id, value },
        )
      } catch (error) {
        // Often it was already answered on the computer: read again what still waits.
        setAsked((count) => count + 1)
        throw error
      } finally {
        void refresh().catch(() => undefined)
      }
    },
    [session, refresh],
  )
  const settle = useCallback((cardId: string): void => {
    setAnswered((held) => new Set(held).add(cardId))
    setAsked((count) => count + 1)
  }, [])
  const cards = useMemo(() => deckCards(state.items ?? [], answered), [state.items, answered])
  return useMemo(() => ({ ...state, cards, answer, settle }), [state, cards, answer, settle])
}
