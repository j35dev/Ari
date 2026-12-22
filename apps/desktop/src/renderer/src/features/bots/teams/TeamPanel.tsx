import { useState } from 'react'
import type { BotMood, BotView, Team } from '@ari/contracts/bots'
import { cx, sectionLabel, tab, tabSelected } from '../../../lib/recipes'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { botLine, moodOf, statusDot } from '@ari/contracts/bot-format'

type PanelTab = 'team' | 'work'

const GROUP = `${sectionLabel} px-4 pb-1 pt-4 font-normal`
const HOVER = 'transition-colors hover:bg-fg/5 focus-visible:bg-fg/5 focus-visible:outline-none'

/**
 * The panel beside a team's chat. Team answers "who is here and what is each
 * doing"; Work lists the sessions the members have running in projects.
 */
export function TeamPanel({
  team,
  members,
  workingBotIds,
  projectNameOf,
  onOpenBot,
  onOpenSession,
}: {
  team: Team
  members: readonly BotView[]
  /** Members answering in this team right now. */
  workingBotIds: readonly string[]
  projectNameOf: (projectId: string) => string | null
  onOpenBot: (botId: string) => void
  onOpenSession: (sessionId: string) => void
}) {
  const [active, setActive] = useState<PanelTab>('team')
  const work = members.flatMap((view) => view.working.map((session) => ({ view, session })))
  const tabs: { id: PanelTab; label: string; count?: number }[] = [
    { id: 'team', label: 'Team' },
    { id: 'work', label: 'Work', count: work.length },
  ]
  const now = Date.now()

  return (
    <aside
      data-ari-part="panel"
      aria-label={`${team.name} details`}
      className="ari-stage flex w-[380px] min-w-[300px] max-w-[34vw] shrink-0 flex-col"
    >
      <div
        role="tablist"
        aria-label="Team panel"
        className="flex h-11 shrink-0 items-center gap-0.5 border-b border-border px-2"
        onKeyDown={(event) => {
          if (event.key !== 'ArrowRight' && event.key !== 'ArrowLeft') return
          event.preventDefault()
          setActive((current) => (current === 'team' ? 'work' : 'team'))
        }}
      >
        {tabs.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            aria-selected={entry.id === active}
            tabIndex={entry.id === active ? 0 : -1}
            onClick={() => setActive(entry.id)}
            className={cx(tab, 'shrink-0', entry.id === active && tabSelected)}
          >
            {entry.label}
            {entry.count ? (
              <span className="text-xs tabular-nums text-fg-subtle">{entry.count}</span>
            ) : null}
          </button>
        ))}
      </div>

      {active === 'team' ? (
        <div
          role="tabpanel"
          aria-label="Team"
          className="ari-scroll min-h-0 flex-1 overflow-y-auto pb-3"
        >
          <h3 className={GROUP}>Members</h3>
          <ul>
            {members.map((view) => {
              const answering = workingBotIds.includes(view.bot.id)
              const mood: BotMood = answering ? 'work' : moodOf(view)
              const dot = answering ? 'working' : statusDot(view)
              return (
                <li key={view.bot.id}>
                  <button
                    type="button"
                    title={`Open ${view.bot.name}`}
                    onClick={() => onOpenBot(view.bot.id)}
                    className={cx(
                      'grid w-full grid-cols-[28px_minmax(0,1fr)_14px] items-center gap-x-3 gap-y-0.5 px-4 py-2 text-left',
                      HOVER,
                    )}
                  >
                    <BotAvatar look={view.bot.look} size={28} mood={mood} className="row-span-2" />
                    <span className="flex min-w-0 items-baseline gap-2">
                      <span className="truncate text-sm font-medium text-fg">{view.bot.name}</span>
                      {team.leadBotId === view.bot.id ? (
                        <span className="text-xs text-fg-subtle">Lead</span>
                      ) : null}
                    </span>
                    {dot ? <span className="ari-status" data-status={dot} aria-hidden /> : <span />}
                    <span className="col-span-2 col-start-2 truncate text-[13px] text-fg-subtle">
                      {answering ? 'Answering here' : botLine(view, now)}
                    </span>
                  </button>
                </li>
              )
            })}
          </ul>
        </div>
      ) : (
        <div
          role="tabpanel"
          aria-label="Work"
          className="ari-scroll min-h-0 flex-1 overflow-y-auto pb-3"
        >
          <h3 className={GROUP}>Open work</h3>
          {work.length === 0 ? (
            <p className="px-4 py-2 text-[13px] text-fg-subtle">
              No sessions running. Work the members start in projects shows here.
            </p>
          ) : (
            <ul>
              {work.map(({ view, session }) => (
                <li key={session.sessionId}>
                  <button
                    type="button"
                    onClick={() => onOpenSession(session.sessionId)}
                    className={cx(
                      'grid w-full grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-3 gap-y-0.5 px-4 py-2 text-left',
                      HOVER,
                    )}
                  >
                    <span className="ari-status" data-status="working" aria-hidden />
                    <span className="truncate text-sm font-medium text-fg">
                      {session.title || 'New session'}
                    </span>
                    <span className="max-w-28 truncate text-xs text-fg-subtle">
                      {view.bot.name}
                    </span>
                    <span className="col-span-2 col-start-2 truncate text-[13px] text-fg-subtle">
                      {projectNameOf(session.projectId) ?? 'Working'}
                    </span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </div>
      )}
    </aside>
  )
}
