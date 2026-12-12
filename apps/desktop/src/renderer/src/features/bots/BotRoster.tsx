import type { BotView, TeamView } from '@ari/contracts/bots'
import { cx, sectionLabel } from '../../lib/recipes'
import { BotAvatar, TeamMark } from '@ari/ui/bot-avatar'
import { ago, botLine, moodOf, statusDot } from '@ari/contracts/bot-format'
import { setBotsRoute, useBots, type BotsRoute } from './bots-store'

const ROW =
  'ari-theme-row grid h-12 w-full grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-x-2.5 rounded-[10px] px-2.5 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'
const SELECTED = 'ari-theme-selected bg-fg/9'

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
      <BotAvatar look={view.bot.look} size={30} mood={moodOf(view)} />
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
 * The sidebar's Bots view: every bot, then the teams under their own caption.
 * Aria is not a bot and is never listed here; the roster is exactly what
 * `bots.list` returns.
 */
export function BotRoster() {
  const { bots, teams, error, route } = useBots()
  const now = Date.now()
  if (bots === null)
    return <p className="px-2.5 py-6 text-center text-xs text-fg-subtle">Loading bots…</p>
  return (
    <>
      {bots.length === 0 ? (
        <p className="px-2.5 py-8 text-center text-xs leading-relaxed text-fg-subtle">
          No bots yet.
          <br />
          Make one with the plus above.
        </p>
      ) : (
        <ul aria-label="Bots" className="flex flex-col gap-px">
          {bots.map((view) => (
            <li key={view.bot.id}>
              <BotRow view={view} selected={selects(route, view.bot.id)} now={now} />
            </li>
          ))}
        </ul>
      )}
      {teams !== null && teams.length > 0 ? (
        <>
          <h3 className={`${sectionLabel} px-2.5 pb-1 pt-3.5 text-[12.5px] font-normal`}>Teams</h3>
          <ul aria-label="Teams" className="flex flex-col gap-px">
            {teams.map((view) => (
              <li key={view.team.id}>
                <TeamRow
                  view={view}
                  bots={bots}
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
    </>
  )
}
