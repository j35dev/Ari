import { useEffect, useState } from 'react'
import { Clock } from 'lucide-react'
import type { BotRoutine, BotRun, BotView, TeamView } from '@ari/contracts/bots'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton } from '../../lib/recipes'
import { BotAvatar, TeamMark } from '@ari/ui/bot-avatar'
import { ModelBadge } from './BotBrain'
import {
  botLine,
  clock,
  homeStatus,
  isSameDay,
  moodOf,
  plural,
  runDetail,
  statusDot,
} from '@ari/contracts/bot-format'
import { applyBotOrder, useBotOrder } from './bot-order'
import { BOTS_POLL_MS, errorText, refreshBots, setBotsRoute } from './bots-store'
import { BotWash } from './BotWash'
import { GlobalInbox } from './GlobalInbox'
import { BOT_STARTERS } from './NewBot'
import { MarketplaceDialog } from './extensions/MarketplaceDialog'
import { NewTeamDialog } from './teams/NewTeamDialog'

const CAPTION = 'mb-2.5 text-[15px] font-semibold text-fg'
const LINE = 'flex h-[38px] items-center gap-3 border-t border-border text-sm'

export interface TimelineRow {
  key: string
  at: number
  botId: string
  name: string
  detail: string
  /** Not run yet: a routine's next fire. */
  upcoming: boolean
}

/** Today's runs, oldest first, then the routines still due today. */
export function todayTimeline(
  runs: readonly BotRun[],
  routines: readonly BotRoutine[],
  now: number,
): TimelineRow[] {
  const ran: TimelineRow[] = runs
    .filter((run) => isSameDay(run.startedAt, now))
    .map((run) => ({
      key: `run:${run.id}`,
      at: run.startedAt,
      botId: run.botId,
      name: run.name,
      detail: runDetail(run, now),
      upcoming: false,
    }))
  const due: TimelineRow[] = routines
    .filter(
      (routine) =>
        routine.enabled &&
        routine.nextAt !== null &&
        routine.nextAt >= now &&
        isSameDay(routine.nextAt, now),
    )
    .map((routine) => ({
      key: `next:${routine.id}`,
      at: routine.nextAt ?? now,
      botId: routine.botId,
      name: routine.name,
      detail: 'Scheduled',
      upcoming: true,
    }))
  return [...ran, ...due].sort((a, b) => a.at - b.at)
}

function BotCard({ view, now }: { view: BotView; now: number }) {
  const { bot } = view
  const dot = statusDot(view)
  return (
    <button
      type="button"
      onClick={() => setBotsRoute({ kind: 'chat', botId: bot.id })}
      className="ari-theme-panel group flex min-w-0 flex-col rounded-2xl border border-border bg-surface-0/70 p-4 text-left transition-all hover:border-border-strong hover:bg-surface-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      <div className="flex w-full items-start gap-3">
        <BotAvatar look={bot.look} size={46} mood={moodOf(view)} className="shrink-0" />
        <div className="min-w-0 flex-1">
          <div className="flex items-center gap-2">
            <span className="truncate text-[16px] font-semibold leading-tight tracking-tight text-fg">
              {bot.name}
            </span>
            {dot !== null ? (
              <span className="ari-status ml-auto shrink-0" data-status={dot} aria-hidden />
            ) : null}
          </div>
          <span className="mt-1 line-clamp-2 block text-[13px] leading-[1.4] text-fg-subtle">
            {bot.role || 'No role yet'}
          </span>
        </div>
      </div>
      <span
        className={cx(
          'mt-3.5 flex w-full items-center gap-1.5 text-[12.5px]',
          view.status === 'needs-you' ? 'text-warning' : 'text-fg-muted',
        )}
      >
        {view.line === null && view.nextRunAt !== null ? (
          <Clock size={12} strokeWidth={1.7} aria-hidden className="shrink-0 text-fg-subtle" />
        ) : null}
        <span className="truncate">{botLine(view, now, 'Nothing scheduled')}</span>
      </span>
      <span className="mt-3 flex w-full items-center gap-2 border-t border-border/70 pt-2.5 text-[12px] text-fg-subtle">
        <ModelBadge driverKind={bot.driverKind} modelId={bot.modelId} />
        <span className="flex-1" />
        <span className="shrink-0">{plural(view.routineCount, 'routine')}</span>
      </span>
    </button>
  )
}

/**
 * Bots home: who is working and who needs you in one sentence, a card per
 * bot, what ran today and what is still due, and the teams.
 */
export function BotsHome({
  bots,
  teams,
  error,
}: {
  bots: readonly BotView[]
  teams: readonly TeamView[]
  error: string | null
}) {
  const [runs, setRuns] = useState<BotRun[]>([])
  const [routines, setRoutines] = useState<BotRoutine[]>([])
  const [timelineError, setTimelineError] = useState<string | null>(null)
  const [dialog, setDialog] = useState<'team' | 'marketplace' | null>(null)
  // The cards follow the order the sidebar's bots were dragged into.
  const botOrder = useBotOrder()
  const now = Date.now()

  useEffect(() => {
    let alive = true
    const load = (): void => {
      void Promise.allSettled([
        rpc.invoke('bots.runs.list', { limit: 50 }),
        rpc.invoke('bots.routines.list', {}),
      ]).then(([nextRuns, nextRoutines]) => {
        if (!alive) return
        if (nextRuns.status === 'fulfilled') setRuns(nextRuns.value)
        if (nextRoutines.status === 'fulfilled') setRoutines(nextRoutines.value)
        const failed =
          nextRuns.status === 'rejected'
            ? nextRuns
            : nextRoutines.status === 'rejected'
              ? nextRoutines
              : null
        setTimelineError(failed === null ? null : errorText(failed.reason))
      })
    }
    load()
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') load()
    }, BOTS_POLL_MS * 2)
    return () => {
      alive = false
      clearInterval(timer)
    }
  }, [])

  const status = homeStatus(bots, now)
  const timeline = todayTimeline(runs, routines, now)
  const lookOf = (botId: string) => bots.find((view) => view.bot.id === botId)?.bot.look

  return (
    <section aria-label="Bots" className="ari-stage flex min-w-0 flex-1 flex-col">
      <BotWash colour={bots[0]?.bot.look.colour ?? 0} tall />
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-[88px]">
        <header className="mb-[30px] flex flex-wrap items-end gap-x-4 gap-y-3">
          <h1 className="ari-pixel text-[40px] leading-[0.95] text-fg">Bots</h1>
          <p className="mb-[3px] text-sm text-fg-muted">
            {bots.length === 0 ? (
              'Bots work on their own and message you when they have something.'
            ) : (
              <>
                {status.working === 0 ? 'All quiet' : `${status.working} working`}
                {status.needsYou > 0 ? (
                  <span className="text-warning">
                    {status.needsYou === 1 ? ', 1 needs you' : `, ${status.needsYou} need you`}
                  </span>
                ) : null}
                {status.nextRun ? `, next run at ${status.nextRun}` : ''}.
              </>
            )}
          </p>
          <span className="flex-1" />
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => setDialog('marketplace')}
              className={cx(outlineButton, 'h-[30px] px-3')}
            >
              Marketplace
            </button>
            {bots.length > 0 ? (
              <button
                type="button"
                onClick={() => setDialog('team')}
                className={cx(outlineButton, 'h-[30px] px-3')}
              >
                New team
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setBotsRoute({ kind: 'new' })}
              className={cx(primaryButton, 'h-[30px] px-3')}
            >
              New bot
            </button>
          </div>
        </header>

        {error ? (
          <p role="status" className="mb-4 text-[13px] text-fg-subtle">
            {error}
          </p>
        ) : null}

        {bots.length === 0 ? (
          <section aria-labelledby="bots-starters">
            <h2 id="bots-starters" className={CAPTION}>
              Start with one of these
            </h2>
            <ul className="grid border-t border-border sm:grid-cols-2 sm:gap-x-10">
              {BOT_STARTERS.map((starter) => (
                <li key={starter.name} className="border-b border-border">
                  <button
                    type="button"
                    onClick={() => setBotsRoute({ kind: 'new', starter: starter.name })}
                    className="group -mx-2.5 flex w-[calc(100%+20px)] items-center gap-4 rounded-lg px-2.5 py-3.5 text-left transition-colors hover:bg-fg/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                  >
                    <BotAvatar look={starter.look} size={44} className="shrink-0" />
                    <span className="min-w-0">
                      <span className="block text-[15px] font-medium text-fg">{starter.name}</span>
                      <span className="mt-0.5 block text-[13px] text-fg-subtle">
                        {starter.role}
                      </span>
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        ) : (
          <div className="grid grid-cols-[repeat(auto-fill,minmax(220px,1fr))] gap-3">
            {applyBotOrder(bots, botOrder, (view) => view.bot.id).map((view) => (
              <BotCard key={view.bot.id} view={view} now={now} />
            ))}
          </div>
        )}

        <GlobalInbox />

        {/* With no bots there is no day and no team to report on. */}
        {bots.length === 0 && timelineError === null ? null : (
          <div className="mt-[34px] grid gap-12 lg:grid-cols-[1.6fr_1fr]">
            <section aria-labelledby="bots-today">
              <h2 id="bots-today" className={CAPTION}>
                Today
              </h2>
              {timeline.length === 0 ? (
                <p className="border-t border-border py-3 text-[13px] text-fg-subtle">
                  {timelineError ?? 'Nothing has run today, and nothing is scheduled.'}
                </p>
              ) : (
                <ul>
                  {timeline.map((row) => {
                    const look = lookOf(row.botId)
                    return (
                      <li key={row.key} className={LINE}>
                        <span className="w-11 shrink-0 font-mono text-[12.5px] text-fg-subtle">
                          {clock(row.at)}
                        </span>
                        {look ? <BotAvatar look={look} size={20} /> : <span className="size-5" />}
                        <span
                          className={cx(
                            'min-w-0 truncate font-medium',
                            row.upcoming ? 'text-fg-muted' : 'text-fg',
                          )}
                        >
                          {row.name}
                        </span>
                        <span className="ml-auto max-w-[50%] shrink-0 truncate text-[13px] text-fg-subtle">
                          {row.detail}
                        </span>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
            <section aria-labelledby="bots-teams">
              <h2 id="bots-teams" className={CAPTION}>
                Teams
              </h2>
              {teams.length === 0 ? (
                <p className="border-t border-border py-3 text-[13px] text-fg-subtle">
                  No teams yet. A team is a shared chat for a few bots.
                </p>
              ) : (
                <ul>
                  {teams.map((view) => {
                    const members = view.team.botIds.flatMap((id) => {
                      const member = bots.find((entry) => entry.bot.id === id)
                      return member ? [member.bot] : []
                    })
                    return (
                      <li key={view.team.id}>
                        <button
                          type="button"
                          onClick={() => setBotsRoute({ kind: 'team', teamId: view.team.id })}
                          className={cx(
                            LINE,
                            'w-full text-left transition-colors hover:bg-fg/5 focus-visible:bg-fg/5 focus-visible:outline-none',
                          )}
                        >
                          <TeamMark colours={members.map((bot) => bot.look.colour)} size={22} />
                          <span className="min-w-0 truncate font-medium text-fg">
                            {view.team.name}
                          </span>
                          <span className="ml-auto max-w-[60%] shrink-0 truncate text-[13px] text-fg-subtle">
                            {members.map((bot) => bot.name).join(', ')}
                          </span>
                        </button>
                      </li>
                    )
                  })}
                </ul>
              )}
            </section>
          </div>
        )}
      </div>
      <NewTeamDialog
        open={dialog === 'team'}
        onClose={() => setDialog(null)}
        onCreated={(teamId) => {
          setDialog(null)
          void refreshBots()
          setBotsRoute({ kind: 'team', teamId })
        }}
      />
      <MarketplaceDialog open={dialog === 'marketplace'} onClose={() => setDialog(null)} />
    </section>
  )
}
