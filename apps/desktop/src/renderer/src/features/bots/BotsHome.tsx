import { useEffect, useState } from 'react'
import type { BotLook, BotRoutine, BotRun, BotView, TeamView } from '@ari/contracts/bots'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton } from '../../lib/recipes'
import { BotAvatar, TeamMark } from '@ari/ui/bot-avatar'
import {
  botLine,
  dayClock,
  homeStatus,
  moodOf,
  runDetail,
  statusDot,
} from '@ari/contracts/bot-format'
import { applyBotOrder, useBotOrder } from './bot-order'
import { BOTS_POLL_MS, errorText, refreshBots, setBotsRoute } from './bots-store'
import { BotWash } from './BotWash'
import { GlobalInbox } from './GlobalInbox'
import { BOT_STARTERS } from './starters'
import { MarketplaceDialog } from './extensions/MarketplaceDialog'
import { NewTeamDialog } from './teams/NewTeamDialog'

const CAPTION = 'mb-2 flex min-h-7 items-center text-[13px] font-medium text-fg-subtle'
const LINE =
  'flex min-h-10 w-full items-center gap-2.5 border-t border-border py-1.5 text-left text-[13px] transition-colors hover:bg-fg/[0.04] focus-visible:bg-fg/[0.04] focus-visible:outline-none'

export interface ScheduleRow {
  key: string
  at: number
  botId: string
  name: string
  detail: string | null
}

/** What runs next, soonest first. */
export function comingUp(routines: readonly BotRoutine[], now: number, limit = 5): ScheduleRow[] {
  return routines
    .flatMap((routine) =>
      routine.enabled && routine.nextAt !== null && routine.nextAt >= now
        ? [
            {
              key: routine.id,
              at: routine.nextAt,
              botId: routine.botId,
              name: routine.name,
              detail: null,
            },
          ]
        : [],
    )
    .sort((a, b) => a.at - b.at)
    .slice(0, limit)
}

/** What ran, newest first. */
export function recentRuns(runs: readonly BotRun[], now: number, limit = 5): ScheduleRow[] {
  return [...runs]
    .sort((a, b) => b.startedAt - a.startedAt)
    .slice(0, limit)
    .map((run) => ({
      key: run.id,
      at: run.startedAt,
      botId: run.botId,
      name: run.name,
      detail: runDetail(run, now),
    }))
}

function Schedule({
  rows,
  now,
  lookOf,
}: {
  rows: readonly ScheduleRow[]
  now: number
  lookOf: (botId: string) => BotLook | undefined
}) {
  return (
    <ul>
      {rows.map((row) => {
        const look = lookOf(row.botId)
        return (
          <li key={row.key}>
            <button
              type="button"
              onClick={() => setBotsRoute({ kind: 'chat', botId: row.botId })}
              className={LINE}
            >
              {look ? <BotAvatar look={look} size={20} /> : <span className="size-5 shrink-0" />}
              <span className="min-w-0 flex-1">
                <span className="block truncate font-medium text-fg">{row.name}</span>
                {row.detail ? (
                  <span className="block truncate text-xs text-fg-subtle">{row.detail}</span>
                ) : null}
              </span>
              <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
                {dayClock(row.at, now).replace(/^today /, '')}
              </span>
            </button>
          </li>
        )
      })}
    </ul>
  )
}

/** One bot at a glance: its face, its name and what it is up to. */
function BotTile({ view, now }: { view: BotView; now: number }) {
  const { bot } = view
  const dot = statusDot(view)
  return (
    <button
      type="button"
      title={bot.role || undefined}
      onClick={() => setBotsRoute({ kind: 'chat', botId: bot.id })}
      className="flex min-w-0 items-center gap-3 rounded-xl px-2.5 py-2 text-left transition-colors hover:bg-fg/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      <BotAvatar look={bot.look} size={42} mood={moodOf(view)} className="shrink-0" />
      <span className="min-w-0">
        <span className="flex items-center gap-2">
          <span className="truncate text-[14.5px] font-semibold leading-5 text-fg">{bot.name}</span>
          {dot !== null ? (
            <span className="ari-status shrink-0" data-status={dot} aria-hidden />
          ) : null}
        </span>
        <span
          className={cx(
            'block truncate text-[12.5px] leading-[1.4]',
            view.status === 'needs-you' ? 'text-warning' : 'text-fg-subtle',
          )}
        >
          {botLine(view, now)}
        </span>
      </span>
    </button>
  )
}

/**
 * Bots home: who is working and who needs you in one sentence, the bots
 * themselves, what they left for you, and beside it what runs next, what ran
 * and the teams.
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
  const next = comingUp(routines, now)
  const ran = recentRuns(runs, now)
  const lookOf = (botId: string) => bots.find((view) => view.bot.id === botId)?.bot.look

  return (
    <section aria-label="Bots" className="ari-stage flex min-w-0 flex-1 flex-col">
      <BotWash colour={bots[0]?.bot.look.colour ?? 0} tall />
      <div className="ari-scroll relative min-h-0 flex-1 @container overflow-y-auto px-12 pb-10 pt-[76px]">
        <div className="mx-auto w-full max-w-[1000px]">
          <header className="mb-6 flex flex-wrap items-baseline gap-x-4 gap-y-3">
            <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-fg">Bots</h1>
            <p className="text-sm text-fg-muted">
              {bots.length === 0 ? (
                'Bots work on their own and message you when they have something.'
              ) : (
                <>
                  {status.needsYou > 0 ? (
                    <span className="text-warning">
                      {status.needsYou === 1 ? '1 needs you' : `${status.needsYou} need you`}
                    </span>
                  ) : null}
                  {status.working > 0
                    ? `${status.needsYou > 0 ? ', ' : ''}${status.working} working`
                    : status.needsYou > 0
                      ? ''
                      : 'All quiet'}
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
                        <span className="block text-[15px] font-medium text-fg">
                          {starter.name}
                        </span>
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
            <>
              <div
                role="group"
                aria-label="Your bots"
                className="-mx-2.5 grid grid-cols-[repeat(auto-fill,minmax(210px,1fr))] gap-1"
              >
                {applyBotOrder(bots, botOrder, (view) => view.bot.id).map((view) => (
                  <BotTile key={view.bot.id} view={view} now={now} />
                ))}
              </div>

              <div className="mt-8 grid gap-x-12 gap-y-8 @3xl:grid-cols-[minmax(0,1fr)_272px]">
                <GlobalInbox />
                <div className="flex flex-col gap-7">
                  <section aria-labelledby="bots-next">
                    <h2 id="bots-next" className={CAPTION}>
                      Coming up
                    </h2>
                    {next.length === 0 ? (
                      <p className="border-t border-border py-2.5 text-[13px] leading-5 text-fg-subtle">
                        {timelineError ??
                          'Nothing scheduled. Give a bot a routine and it works without being asked.'}
                      </p>
                    ) : (
                      <Schedule rows={next} now={now} lookOf={lookOf} />
                    )}
                  </section>
                  {ran.length > 0 ? (
                    <section aria-labelledby="bots-ran">
                      <h2 id="bots-ran" className={CAPTION}>
                        Ran lately
                      </h2>
                      <Schedule rows={ran} now={now} lookOf={lookOf} />
                    </section>
                  ) : null}
                  {bots.length > 1 ? (
                    <section aria-labelledby="bots-teams">
                      <h2 id="bots-teams" className={CAPTION}>
                        Teams
                      </h2>
                      {teams.length === 0 ? (
                        <p className="border-t border-border py-2.5 text-[13px] leading-5 text-fg-subtle">
                          Put two or more bots in one chat and they hand work to each other.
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
                                  onClick={() =>
                                    setBotsRoute({ kind: 'team', teamId: view.team.id })
                                  }
                                  className={LINE}
                                >
                                  <TeamMark
                                    colours={members.map((bot) => bot.look.colour)}
                                    size={20}
                                  />
                                  <span className="min-w-0 flex-1">
                                    <span className="block truncate font-medium text-fg">
                                      {view.team.name}
                                    </span>
                                    <span className="block truncate text-xs text-fg-subtle">
                                      {members.map((bot) => bot.name).join(', ')}
                                    </span>
                                  </span>
                                </button>
                              </li>
                            )
                          })}
                        </ul>
                      )}
                    </section>
                  ) : null}
                </div>
              </div>
            </>
          )}
        </div>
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
