import { useState } from 'react'
import { ArrowLeft, Inbox, Plus, Search } from 'lucide-react'
import type { BotView, TeamView } from '@ari/contracts/bots'
import { cx, iconButton, sectionLabel } from '../../lib/recipes'
import { BotAvatar, TeamMark } from '@ari/ui/bot-avatar'
import { ago, botLine, moodOf, statusDot } from '@ari/contracts/bot-format'
import { setBotsRoute, useBots, type BotsRoute } from './bots-store'

const ROW =
  'ari-theme-row grid h-11 w-full grid-cols-[28px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-xl px-2.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'
const SELECTED = 'ari-theme-selected bg-fg/9'
const NAV_ITEM =
  'flex h-9 w-full items-center gap-2.5 rounded-xl px-2.5 text-left text-[13.5px] font-medium text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

function selects(route: BotsRoute, id: string): boolean {
  return (
    ((route.kind === 'chat' || route.kind === 'profile') && route.botId === id) ||
    (route.kind === 'team' && route.teamId === id)
  )
}

function BotRow({ view, selected, now }: { view: BotView; selected: boolean; now: number }) {
  const dot = statusDot(view)
  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      onClick={() => setBotsRoute({ kind: 'chat', botId: view.bot.id })}
      className={cx(ROW, selected && SELECTED)}
    >
      <BotAvatar look={view.bot.look} size={28} mood={moodOf(view)} />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate text-[13.5px] font-medium leading-tight text-fg">
          {view.bot.name}
        </span>
        <span
          className={cx(
            'truncate text-[12.5px] leading-tight',
            view.status === 'needs-you' ? 'text-accent' : 'text-fg-subtle',
          )}
        >
          {botLine(view, now)}
        </span>
      </span>
      {dot === 'attention' || dot === 'working' || dot === 'error' ? (
        <span
          className="ari-status"
          data-status={dot}
          role="img"
          aria-label={
            dot === 'attention'
              ? 'Needs you'
              : dot === 'working'
                ? 'Working'
                : 'Stopped with an error'
          }
        />
      ) : view.lineAt !== null ? (
        <span className={cx('text-xs', view.unread ? 'font-medium text-fg' : 'text-fg-subtle')}>
          {ago(view.lineAt, now)}
        </span>
      ) : (
        <span />
      )}
    </button>
  )
}

function TeamRow({
  view,
  bots,
  selected,
  now,
}: {
  view: TeamView
  bots: readonly BotView[]
  selected: boolean
  now: number
}) {
  const colours = view.team.botIds.flatMap((id) => {
    const member = bots.find((entry) => entry.bot.id === id)
    return member ? [member.bot.look.colour] : []
  })
  return (
    <button
      type="button"
      aria-current={selected ? 'page' : undefined}
      onClick={() => setBotsRoute({ kind: 'team', teamId: view.team.id })}
      className={cx(ROW, selected && SELECTED)}
    >
      <TeamMark colours={colours} size={30} />
      <span className="flex min-w-0 flex-col gap-px">
        <span className="truncate text-[13.5px] font-medium leading-tight text-fg">
          {view.team.name}
        </span>
        <span className="truncate text-[12.5px] leading-tight text-fg-subtle">
          {view.line ?? 'No messages yet'}
        </span>
      </span>
      {view.workingBotIds.length > 0 ? (
        <span className="ari-status" data-status="working" role="img" aria-label="Working" />
      ) : view.lineAt !== null ? (
        <span className={cx('text-xs', view.unread ? 'font-medium text-fg' : 'text-fg-subtle')}>
          {ago(view.lineAt, now)}
        </span>
      ) : (
        <span />
      )}
    </button>
  )
}

/**
 * Dedicated Bots sidebar: back to Ari sessions, quick Home/Inbox and New bot
 * navigation, inline bot search, your bots, and teams.
 */
export function BotRoster({ onExit }: { onExit?: () => void }) {
  const { bots, teams, error, route } = useBots()
  const [filter, setFilter] = useState('')
  const now = Date.now()
  const needle = filter.trim().toLowerCase()
  const filteredBots =
    bots === null
      ? null
      : needle === ''
        ? bots
        : bots.filter(
            (view) =>
              view.bot.name.toLowerCase().includes(needle) ||
              view.bot.role.toLowerCase().includes(needle),
          )
  const attentionCount =
    bots?.filter((view) => view.status === 'needs-you' || view.unread).length ?? 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {onExit ? (
        <div className="mb-2 flex shrink-0 items-center gap-1 px-1">
          <button
            type="button"
            aria-label="Back to workspace"
            title="Back to Projects & Sessions"
            onClick={onExit}
            className={cx(iconButton, 'size-7')}
          >
            <ArrowLeft size={15} strokeWidth={1.8} aria-hidden />
          </button>
          <span className="min-w-0 flex-1 truncate px-1 text-[14px] font-semibold tracking-tight text-fg">
            Bots
          </span>
          <button
            type="button"
            aria-label="New bot"
            title="New bot"
            onClick={() => setBotsRoute({ kind: 'new' })}
            className={cx(iconButton, 'size-7')}
          >
            <Plus size={15} strokeWidth={1.8} aria-hidden />
          </button>
        </div>
      ) : null}

      <div className="mb-2 flex shrink-0 flex-col gap-0.5">
        <button
          type="button"
          aria-current={route.kind === 'home' ? 'page' : undefined}
          onClick={() => setBotsRoute({ kind: 'home' })}
          className={cx(NAV_ITEM, route.kind === 'home' && 'bg-fg/9 text-fg')}
        >
          <Inbox size={15} strokeWidth={1.75} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">Home & Inbox</span>
          {attentionCount > 0 ? (
            <span className="rounded-full bg-accent/15 px-1.5 py-0.5 text-[11px] font-medium leading-none tabular-nums text-accent">
              {attentionCount}
            </span>
          ) : null}
        </button>
        <button
          type="button"
          aria-current={route.kind === 'new' ? 'page' : undefined}
          onClick={() => setBotsRoute({ kind: 'new' })}
          className={cx(NAV_ITEM, route.kind === 'new' && 'bg-fg/9 text-fg')}
        >
          <Plus size={15} strokeWidth={1.75} aria-hidden className="shrink-0" />
          <span className="min-w-0 flex-1 truncate">New bot</span>
        </button>
      </div>

      {bots !== null && bots.length > 0 ? (
        <label className="relative mb-2 block shrink-0">
          <Search
            size={13}
            strokeWidth={1.8}
            aria-hidden
            className="pointer-events-none absolute left-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
          />
          <input
            type="search"
            aria-label="Filter bots"
            value={filter}
            onChange={(event) => setFilter(event.target.value)}
            placeholder="Filter bots…"
            className="h-8 w-full rounded-lg border border-border/70 bg-fg/[0.03] pl-8 pr-2.5 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
          />
        </label>
      ) : null}

      <div className="ari-scroll min-h-0 flex-1 overflow-y-auto">
        {filteredBots === null ? (
          <p className="px-2.5 py-6 text-center text-xs text-fg-subtle">Loading bots…</p>
        ) : filteredBots.length === 0 ? (
          <p className="px-2.5 py-8 text-center text-xs leading-relaxed text-fg-subtle">
            {needle ? 'No matching bots.' : 'No bots yet. Click New bot above to make one.'}
          </p>
        ) : (
          <>
            <h3 className={`${sectionLabel} px-2.5 pb-1 pt-1 text-[11.5px] font-normal`}>
              Your bots
            </h3>
            <ul aria-label="Bots" className="flex flex-col gap-0.5">
              {filteredBots.map((view) => (
                <li key={view.bot.id}>
                  <BotRow view={view} selected={selects(route, view.bot.id)} now={now} />
                </li>
              ))}
            </ul>
          </>
        )}
        {teams !== null && teams.length > 0 ? (
          <>
            <h3 className={`${sectionLabel} px-2.5 pb-1 pt-3.5 text-[11.5px] font-normal`}>
              Teams
            </h3>
            <ul aria-label="Teams" className="flex flex-col gap-0.5">
              {teams.map((view) => (
                <li key={view.team.id}>
                  <TeamRow
                    view={view}
                    bots={bots ?? []}
                    selected={selects(route, view.team.id)}
                    now={now}
                  />
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {error ? (
          <p role="status" className="px-2.5 pt-3 text-xs text-fg-subtle">
            {error}
          </p>
        ) : null}
      </div>
    </div>
  )
}
