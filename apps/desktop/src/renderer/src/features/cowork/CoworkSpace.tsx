import { useEffect } from 'react'
import { setCoworkRoute, useCowork, type CoworkState } from './cowork-store'
import { AgentSetup } from './AgentSetupDialog'
import { CoworkBoard } from './CoworkBoard'
import { CoworkHome } from './CoworkHome'
import { CreateTeam, CoworkWelcome, JoinTeam } from './CoworkSetup'
import { CoworkThreadView } from './CoworkThread'

/** The titlebar's place name for the team space: `Team`, the team, then the thread. */
export function coworkCrumbs(
  state: Pick<CoworkState, 'route' | 'connections' | 'activeTeamId' | 'snapshots'>,
): string[] {
  const { route } = state
  if (route.kind === 'join') return ['Team', 'Join a team']
  if (route.kind === 'create') return ['Team', 'Create a team']
  const connection = state.connections?.find((entry) => entry.teamId === state.activeTeamId)
  if (!connection) return ['Team']
  const crumbs = [connection.teamName]
  if (route.kind === 'board') {
    const project = state.snapshots[connection.teamId]?.projects.find(
      (entry) => entry.id === route.projectId,
    )
    crumbs.push(project ? `${project.name} board` : 'Board')
  }
  if (route.kind === 'thread') {
    const thread = state.snapshots[connection.teamId]?.threads.find(
      (entry) => entry.id === route.threadId,
    )
    if (thread) crumbs.push(thread.title)
  }
  return crumbs
}

/**
 * The team space on the stage while the sidebar is on its Team view: setup
 * when this Ari is in no team, otherwise the team's home or a thread.
 */
export function CoworkSpace() {
  const { connections, activeTeamId, snapshots, route, panelOpen } = useCowork()
  const connection = connections?.find((entry) => entry.teamId === activeTeamId)
  const snapshot = activeTeamId ? snapshots[activeTeamId] : undefined
  const thread =
    route.kind === 'thread'
      ? snapshot?.threads.find((entry) => entry.id === route.threadId)
      : undefined
  const hasTeams = (connections?.length ?? 0) > 0

  // A thread that disappeared (another team picked, or it was never ours) falls back home.
  const missing = route.kind === 'thread' && snapshot !== undefined && thread === undefined
  useEffect(() => {
    if (missing) setCoworkRoute({ kind: 'home' })
  }, [missing])

  return (
    <div
      data-ari-part="cowork"
      className="ari-enter-rise flex min-h-0 min-w-0 flex-1 gap-[var(--ari-frame-gap)]"
    >
      {connections === null ? (
        <section aria-label="Team" className="ari-stage flex min-w-0 flex-1">
          <p role="status" className="m-auto text-sm text-fg-subtle">
            Opening Team…
          </p>
        </section>
      ) : route.kind === 'create' ? (
        <CreateTeam hasTeams={hasTeams} />
      ) : route.kind === 'join' ? (
        <JoinTeam hasTeams={hasTeams} />
      ) : !connection ? (
        <CoworkWelcome />
      ) : route.kind === 'thread' && thread && snapshot ? (
        <CoworkThreadView
          key={thread.id}
          teamId={connection.teamId}
          snapshot={snapshot}
          thread={thread}
          panelOpen={panelOpen}
        />
      ) : route.kind === 'board' && snapshot ? (
        <CoworkBoard teamId={connection.teamId} snapshot={snapshot} projectId={route.projectId} />
      ) : (
        <CoworkHome connection={connection} snapshot={snapshot} />
      )}
      <AgentSetup />
    </div>
  )
}
