import { useEffect } from 'react'
import { BotChat } from './chat/BotChat'
import { BotProfile } from './BotProfile'
import { BotsHome } from './BotsHome'
import { refreshBots, setBotsRoute, upsertBot, useBots, type BotsState } from './bots-store'
import { NewBot } from './NewBot'
import { TeamChat } from './teams/TeamChat'
import './bots.css'

/** The titlebar's place name for the Bots space: `Bots`, then what is open in it. */
export function botsCrumbs(state: Pick<BotsState, 'route' | 'bots' | 'teams'>): string[] {
  const { route } = state
  if (route.kind === 'new') return ['Bots', 'New bot']
  if (route.kind === 'chat' || route.kind === 'profile') {
    const name = state.bots?.find((view) => view.bot.id === route.botId)?.bot.name
    return name ? ['Bots', name] : ['Bots']
  }
  if (route.kind === 'team') {
    const name = state.teams?.find((view) => view.team.id === route.teamId)?.team.name
    return name ? ['Bots', name] : ['Bots']
  }
  return ['Bots']
}

/**
 * The Bots space, shown on the stage while the sidebar is on its Bots view:
 * home when nothing is picked, a bot's chat or profile, a team's chat, or the
 * new-bot page. It draws its own stage panes, so a chat can sit beside its panel.
 */
export function BotsSpace({
  projectNameOf,
  onOpenSession,
}: {
  projectNameOf: (projectId: string) => string | null
  /** Leaves the Bots space for a session a bot started in a project. */
  onOpenSession: (sessionId: string) => void
}) {
  const state = useBots()
  const { route, bots, teams, error, panelOpen } = state
  const view =
    route.kind === 'chat' || route.kind === 'profile'
      ? bots?.find((entry) => entry.bot.id === route.botId)
      : undefined
  const team =
    route.kind === 'team' ? teams?.find((entry) => entry.team.id === route.teamId) : undefined

  // A bot or team that is gone (deleted here or elsewhere) falls back to home.
  const missing =
    ((route.kind === 'chat' || route.kind === 'profile') && bots !== null && view === undefined) ||
    (route.kind === 'team' && teams !== null && team === undefined)
  useEffect(() => {
    if (missing) setBotsRoute({ kind: 'home' })
  }, [missing])

  return (
    <div
      data-ari-part="bots"
      className="ari-enter-rise ari-dock-row flex min-h-0 min-w-0 flex-1 gap-[var(--ari-frame-gap)]"
    >
      {route.kind === 'new' ? (
        <NewBot
          key={route.starter}
          initialStarter={route.starter}
          onCreated={(created) => {
            upsertBot(created)
            setBotsRoute({ kind: 'chat', botId: created.bot.id })
            void refreshBots()
          }}
        />
      ) : route.kind === 'chat' && view ? (
        <BotChat
          key={view.bot.id}
          view={view}
          bots={bots ?? []}
          panelOpen={panelOpen}
          projectNameOf={projectNameOf}
          onOpenSession={onOpenSession}
          onOpenProfile={() => setBotsRoute({ kind: 'profile', botId: view.bot.id })}
        />
      ) : route.kind === 'profile' && view ? (
        <BotProfile
          key={view.bot.id}
          view={view}
          onMessage={() => setBotsRoute({ kind: 'chat', botId: view.bot.id })}
          onDeleted={() => setBotsRoute({ kind: 'home' })}
        />
      ) : route.kind === 'team' && team ? (
        <TeamChat
          key={team.team.id}
          teamId={team.team.id}
          projectNameOf={projectNameOf}
          onOpenSession={onOpenSession}
        />
      ) : bots === null ? (
        <section aria-label="Bots" className="ari-stage flex min-w-0 flex-1">
          <p role="status" className="m-auto text-sm text-fg-subtle">
            Opening Bots…
          </p>
        </section>
      ) : (
        <BotsHome bots={bots} teams={teams ?? []} error={error} />
      )}
    </div>
  )
}
