import { useCallback, useEffect, useMemo, useState } from 'react'
import type { BotCardState, GlobalInboxItem } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { cx, tab, tabSelected } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import { BOTS_POLL_MS, setBotsRoute } from './bots-store'
import { CardView } from './chat/CardView'
import type { BotCards, CardChange } from './chat/use-bot-cards'

const CHIP =
  'inline-flex h-6 items-center gap-1.5 rounded-md px-2 text-[12.5px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-fg/9 aria-pressed:text-fg'

/**
 * Cross-bot Inbox ("Morning Desk") on Bots home: collects every card handed
 * over by any bot into one calm triage queue, filterable by bot or status.
 */
export function GlobalInbox() {
  const [view, setView] = useState<'open' | 'done'>('open')
  const [botFilter, setBotFilter] = useState<string | null>(null)
  const [items, setItems] = useState<GlobalInboxItem[]>([])
  const [loaded, setLoaded] = useState(false)

  const load = useCallback(async (): Promise<void> => {
    try {
      const next = await rpc.invoke('bots.inbox.list', { includeDone: true, limit: 100 })
      setItems(next)
      setLoaded(true)
    } catch {
      // Keep last known items on transient poll failure.
    }
  }, [])

  useEffect(() => {
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load()
    }, BOTS_POLL_MS * 2)
    return () => clearInterval(timer)
  }, [load])

  const openItems = useMemo(() => items.filter((item) => !item.state?.status), [items])
  const doneItems = useMemo(() => items.filter((item) => Boolean(item.state?.status)), [items])
  const tabItems = view === 'open' ? openItems : doneItems

  const senders = useMemo(() => {
    const map = new Map<
      string,
      { id: string; name: string; look: GlobalInboxItem['botLook']; count: number }
    >()
    for (const item of tabItems) {
      const existing = map.get(item.botId)
      if (existing) existing.count++
      else map.set(item.botId, { id: item.botId, name: item.botName, look: item.botLook, count: 1 })
    }
    return [...map.values()]
  }, [tabItems])

  const visible = useMemo(
    () => (botFilter ? tabItems.filter((item) => item.botId === botFilter) : tabItems),
    [tabItems, botFilter],
  )

  const cardsFor = useCallback(
    (botId: string): BotCards => ({
      get: (id) =>
        items.find((item) => item.botId === botId && item.card.id === id)?.state ?? undefined,
      set: (id: string, change: CardChange) => {
        setItems((current) =>
          current.map((item) => {
            if (item.botId !== botId || item.card.id !== id) return item
            const before = item.state
            const next: BotCardState = {
              id,
              status: change.status === undefined ? (before?.status ?? null) : change.status,
              text: change.text === undefined ? (before?.text ?? null) : change.text,
              checked: change.checked ?? before?.checked ?? [],
              choice: change.choice === undefined ? (before?.choice ?? null) : change.choice,
              at: Date.now(),
            }
            return { ...item, state: next }
          }),
        )
        void rpc
          .invoke('bots.cards.set', { botId, id, ...change })
          .then(() => void load())
          .catch(() => void load())
      },
    }),
    [items, load],
  )

  // Until it is read there is nothing to say; the space is kept beside the schedule.
  if (!loaded) return <div />

  return (
    <section aria-labelledby="bots-inbox" className="min-w-0">
      <div className="mb-2 flex min-h-7 flex-wrap items-center gap-2">
        <h2 id="bots-inbox" className="text-[13px] font-medium text-fg-subtle">
          Inbox
        </h2>
        {items.length === 0 ? null : (
          <div className="flex items-center gap-0.5">
            <button
              type="button"
              onClick={() => {
                setView('open')
                setBotFilter(null)
              }}
              className={cx(tab, 'h-7 px-2', view === 'open' && tabSelected)}
            >
              Open
              <span className="text-xs tabular-nums text-fg-subtle">{openItems.length}</span>
            </button>
            <button
              type="button"
              onClick={() => {
                setView('done')
                setBotFilter(null)
              }}
              className={cx(tab, 'h-7 px-2', view === 'done' && tabSelected)}
            >
              Done
              <span className="text-xs tabular-nums text-fg-subtle">{doneItems.length}</span>
            </button>
          </div>
        )}
        {senders.length > 1 ? (
          <div
            className="ml-auto flex flex-wrap items-center gap-1"
            role="group"
            aria-label="Filter by bot"
          >
            <button
              type="button"
              aria-pressed={botFilter === null}
              onClick={() => setBotFilter(null)}
              className={CHIP}
            >
              All
            </button>
            {senders.map((sender) => (
              <button
                key={sender.id}
                type="button"
                aria-pressed={botFilter === sender.id}
                aria-label={`${sender.name}, ${String(sender.count)}`}
                title={`Only ${sender.name}`}
                onClick={() => setBotFilter(botFilter === sender.id ? null : sender.id)}
                className={CHIP}
              >
                <BotAvatar look={sender.look} size={17} />
                <span className="tabular-nums text-fg-subtle">{sender.count}</span>
              </button>
            ))}
          </div>
        ) : null}
      </div>

      {visible.length === 0 ? (
        <p className="border-t border-border py-2.5 text-[13px] leading-5 text-fg-subtle">
          {view === 'done'
            ? 'Nothing finished or dismissed yet.'
            : items.length === 0
              ? 'Drafts, lists and finds your bots make for you land here.'
              : 'All caught up.'}
        </p>
      ) : (
        <div className="grid grid-cols-[minmax(0,1fr)] gap-3">
          {visible.slice(0, 12).map((item) => (
            <CardView
              key={`${item.botId}:${item.card.id}`}
              card={item.card}
              cards={cardsFor(item.botId)}
              botId={item.botId}
              botBadge={{
                name: item.botName,
                look: item.botLook,
                team: item.team?.name,
                onOpen: () =>
                  setBotsRoute(
                    item.team
                      ? { kind: 'team', teamId: item.team.id }
                      : { kind: 'chat', botId: item.botId },
                  ),
              }}
              compact
            />
          ))}
        </div>
      )}
    </section>
  )
}
