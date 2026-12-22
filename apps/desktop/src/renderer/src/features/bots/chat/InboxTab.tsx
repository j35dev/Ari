import { useState } from 'react'
import { cx, tab, tabSelected } from '../../../lib/recipes'
import type { DatedCard } from './chat-items'
import { CardView } from './CardView'
import type { BotCards } from './use-bot-cards'

function dayLabel(at: number | null, now = Date.now()): string {
  if (at === null) return 'Earlier'
  const day = new Date(at)
  const today = new Date(now)
  const start = (date: Date): number =>
    new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  const diff = Math.round((start(today) - start(day)) / 86_400_000)
  if (diff === 0) return 'Today'
  if (diff === 1) return 'Yesterday'
  return day.toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })
}

/**
 * Everything the bot has handed the user — posts, emails, docs, checklists,
 * finds — as one queue: what still needs them first, by the day it arrived,
 * and what they finished or dismissed behind a second tab. It reads the
 * chat, so nothing is stored twice.
 */
export function InboxTab({
  handed,
  cards,
  botId,
}: {
  handed: readonly DatedCard[]
  cards: BotCards
  botId?: string
}) {
  const [view, setView] = useState<'open' | 'done'>('open')
  const open = handed.filter((entry) => !cards.get(entry.card.id)?.status)
  const done = handed.filter((entry) => cards.get(entry.card.id)?.status)
  const shown = view === 'open' ? open : done

  const days: { label: string; entries: DatedCard[] }[] = []
  for (const entry of shown) {
    const label = dayLabel(entry.at)
    const last = days.at(-1)
    if (last?.label === label) last.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex shrink-0 items-center gap-0.5 px-3 pt-2.5">
        <button
          type="button"
          onClick={() => setView('open')}
          className={cx(tab, view === 'open' && tabSelected)}
        >
          Open
          <span className="text-xs tabular-nums text-fg-subtle">{open.length}</span>
        </button>
        <button
          type="button"
          onClick={() => setView('done')}
          className={cx(tab, view === 'done' && tabSelected)}
        >
          Done
          <span className="text-xs tabular-nums text-fg-subtle">{done.length}</span>
        </button>
      </div>
      <div className="ari-scroll min-h-0 flex-1 overflow-y-auto px-3 pb-4">
        {shown.length === 0 ? (
          <p className="px-1 pt-4 text-[13px] text-fg-subtle">
            {view === 'open' ? 'All caught up.' : 'Nothing finished or dismissed yet.'}
          </p>
        ) : (
          days.map((day) => (
            <section key={day.label} aria-label={day.label}>
              <h3 className="px-1 pb-1.5 pt-3.5 text-xs text-fg-subtle">{day.label}</h3>
              <div className="grid grid-cols-[minmax(0,1fr)] gap-2">
                {day.entries.map((entry) => (
                  <CardView
                    key={entry.card.id}
                    card={entry.card}
                    cards={cards}
                    botId={botId}
                    compact
                  />
                ))}
              </div>
            </section>
          ))
        )}
      </div>
    </div>
  )
}
