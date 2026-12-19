import { useState } from 'react'
import {
  ArrowLeft,
  ChevronDown,
  Home,
  LogIn,
  MoreHorizontal,
  Server,
  Plus,
  SquareKanban,
  UserPlus,
  Users,
} from 'lucide-react'
import { Popover } from '@ari/ui/popover'
import {
  coworkRunFinished,
  type CoworkConnectionView,
  type CoworkMember,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import {
  countBadge,
  cx,
  iconButton,
  menuItem,
  row,
  rowAction,
  rowSelected,
  sectionLabel,
} from '../../lib/recipes'
import {
  coworkOp,
  setActiveTeam,
  setCoworkRoute,
  useCowork,
  type CoworkRoute,
} from './cowork-store'
import { AvatarStack, MemberAvatar, TeamTile, onlineIds } from './cowork-parts'
import { openMemberCard } from './MemberCard'
import { editProfile } from '../profile/profile-store'
import {
  InviteDialog,
  LeaveTeamDialog,
  NameDialog,
  NewProjectDialog,
  RemoveMemberDialog,
} from './CoworkDialogs'
import { MoveServerDialog } from './MoveServerDialog'

const STATUS_WORDS: Record<CoworkConnectionView['status'], string> = {
  connecting: 'Connecting…',
  online: 'Online',
  offline: 'Offline, retrying',
  removed: 'Removed from team',
  unauthorized: 'Pass refused',
}

function TeamSwitcher({
  connections,
  active,
  snapshot,
  onDialog,
}: {
  connections: CoworkConnectionView[]
  active: CoworkConnectionView
  snapshot: CoworkSnapshot | undefined
  onDialog: (dialog: 'invite' | 'leave' | 'team-name' | 'move') => void
}) {
  const [open, setOpen] = useState(false)
  const online = snapshot ? onlineIds(snapshot.presence) : new Set<string>()
  const owner = snapshot?.members.find((member) => member.id === snapshot.me)?.role === 'owner'
  const here = snapshot?.members.filter((member) => online.has(member.id)) ?? []
  const pick = (action: () => void) => () => {
    setOpen(false)
    action()
  }
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Popover.Trigger
        aria-label={`Team: ${active.teamName}`}
        className="ari-theme-panel mb-2 flex h-[38px] w-full items-center gap-2.5 rounded-[10px] border border-border bg-surface-1 px-2.5 text-left transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        <TeamTile name={active.teamName} />
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-semibold text-fg">
          {active.teamName}
        </span>
        {active.status === 'online' ? (
          <span className="flex shrink-0 items-center gap-1.5 text-[12px] text-fg-subtle">
            <span aria-hidden className="size-1.5 rounded-full bg-success" />
            {here.length} online
          </span>
        ) : (
          <span className="text-[12px] text-fg-subtle">{STATUS_WORDS[active.status]}</span>
        )}
        <ChevronDown size={14} aria-hidden className="shrink-0 text-fg-subtle" />
      </Popover.Trigger>
      <Popover.Content side="bottom" align="start" role="menu" className="w-64">
        {connections.map((connection) => (
          <button
            key={connection.teamId}
            type="button"
            role="menuitemradio"
            aria-checked={connection.teamId === active.teamId}
            onClick={pick(() => setActiveTeam(connection.teamId))}
            className={cx(menuItem, connection.teamId === active.teamId && 'text-fg')}
          >
            <TeamTile name={connection.teamName} size={18} />
            <span className="min-w-0 flex-1 truncate">{connection.teamName}</span>
            {connection.status !== 'online' ? (
              <span className="text-[11.5px] text-fg-subtle">
                {STATUS_WORDS[connection.status]}
              </span>
            ) : null}
          </button>
        ))}
        <div className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          disabled={active.status !== 'online'}
          onClick={pick(() => onDialog('invite'))}
          className={menuItem}
        >
          <UserPlus size={15} aria-hidden /> Invite people
        </button>
        {owner ? (
          <button
            type="button"
            role="menuitem"
            disabled={active.status !== 'online'}
            onClick={pick(() => onDialog('team-name'))}
            className={menuItem}
          >
            <Users size={15} aria-hidden /> Rename the team
          </button>
        ) : null}
        <button
          type="button"
          role="menuitem"
          onClick={pick(() => onDialog('move'))}
          className={menuItem}
        >
          <Server size={15} aria-hidden /> Change server address
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={pick(() => setCoworkRoute({ kind: 'join' }))}
          className={menuItem}
        >
          <LogIn size={15} aria-hidden /> Join another team
        </button>
        <button
          type="button"
          role="menuitem"
          onClick={pick(() => setCoworkRoute({ kind: 'create' }))}
          className={menuItem}
        >
          <Plus size={15} aria-hidden /> Create a team
        </button>
        <div className="my-1 h-px bg-border" />
        <button
          type="button"
          role="menuitem"
          onClick={pick(() => onDialog('leave'))}
          className={cx(menuItem, 'text-danger hover:text-danger')}
        >
          Leave {active.teamName}
        </button>
      </Popover.Content>
    </Popover>
  )
}

/** One person, with what you may do about them: your own name, or an owner's controls. */
function Person({
  teamId,
  member,
  snapshot,
  online,
}: {
  teamId: string
  member: CoworkMember
  snapshot: CoworkSnapshot
  online: boolean
}) {
  const [open, setOpen] = useState(false)
  const [dialog, setDialog] = useState<'remove' | null>(null)
  const self = member.id === snapshot.me
  const owner = snapshot.members.find((entry) => entry.id === snapshot.me)?.role === 'owner'
  const owners = snapshot.members.filter((entry) => entry.role === 'owner').length
  const role = member.role === 'owner' ? 'member' : 'owner'
  return (
    <div className={cx(row, 'group/person cursor-default pr-1.5 hover:bg-transparent')}>
      <button
        type="button"
        onClick={() => openMemberCard(teamId, member.id)}
        className="flex min-w-0 flex-1 items-center gap-2 rounded text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        <MemberAvatar member={member} teamId={teamId} size={18} online={online} />
        <span className="min-w-0 flex-1 truncate">
          {member.name}
          {self ? <span className="text-fg-subtle"> (you)</span> : null}
        </span>
      </button>
      <span className="text-[12px] text-fg-subtle">
        {member.role === 'owner' ? 'owner' : online ? '' : 'away'}
      </span>
      {self || owner ? (
        <Popover open={open} onOpenChange={setOpen}>
          <Popover.Trigger
            aria-label={`Options for ${member.name}`}
            className={cx(
              rowAction,
              !open && 'opacity-0 focus-visible:opacity-100 group-hover/person:opacity-100',
            )}
          >
            <MoreHorizontal size={14} aria-hidden />
          </Popover.Trigger>
          <Popover.Content side="bottom" align="end" role="menu" className="w-48">
            {self ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  editProfile()
                }}
                className={menuItem}
              >
                Edit your profile
              </button>
            ) : null}
            {/* A team always keeps one owner. */}
            {owner && !(member.role === 'owner' && owners === 1) ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  void coworkOp(teamId, { op: 'member.role', memberId: member.id, role }).catch(
                    () => undefined,
                  )
                }}
                className={menuItem}
              >
                {role === 'owner' ? 'Make an owner' : 'Make a member'}
              </button>
            ) : null}
            {owner && !self ? (
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setOpen(false)
                  setDialog('remove')
                }}
                className={cx(menuItem, 'text-danger hover:text-danger')}
              >
                Remove from team
              </button>
            ) : null}
          </Popover.Content>
        </Popover>
      ) : null}
      {dialog === 'remove' ? (
        <RemoveMemberDialog teamId={teamId} member={member} onClose={() => setDialog(null)} />
      ) : null}
    </div>
  )
}

/** What a thread's row says at its end: an agent needs you, an agent is working, or who is there. */
function ThreadSignal({ snapshot, threadId }: { snapshot: CoworkSnapshot; threadId: string }) {
  const runs = snapshot.runs.filter((run) => run.threadId === threadId && !coworkRunFinished(run))
  if (
    runs.some(
      (run) => run.ownerId === snapshot.me && (run.status === 'asked' || run.status === 'waiting'),
    )
  )
    return (
      <span title="Needs you" className="size-2 shrink-0 rounded-full bg-warning">
        <span className="sr-only">Needs you</span>
      </span>
    )
  if (runs.some((run) => run.status === 'running'))
    return (
      <span
        title="An agent is working"
        className="ari-working-pulse size-2 shrink-0 rounded-full bg-accent"
      >
        <span className="sr-only">An agent is working</span>
      </span>
    )
  const viewers = snapshot.presence
    .filter((entry) => entry.threadId === threadId && entry.memberId !== snapshot.me)
    .flatMap((entry) => snapshot.members.filter((m) => m.id === entry.memberId))
  return viewers.length > 0 ? <AvatarStack members={viewers} size={16} limit={2} /> : null
}

function selects(route: CoworkRoute, threadId: string): boolean {
  return route.kind === 'thread' && route.threadId === threadId
}

/**
 * The Team sidebar: the team switcher, home and a new thread, each project
 * with its threads, and the people in the team with who is online.
 */
export function CoworkSidebar({ onExit }: { onExit: () => void }) {
  const { connections, activeTeamId, snapshots, route } = useCowork()
  const [dialog, setDialog] = useState<
    'invite' | 'leave' | 'project' | 'team-name' | 'move' | null
  >(null)
  const active = connections?.find((connection) => connection.teamId === activeTeamId)
  const snapshot = activeTeamId ? snapshots[activeTeamId] : undefined
  const online = snapshot ? onlineIds(snapshot.presence) : new Set<string>()
  const me = snapshot?.members.find((member) => member.id === snapshot.me)
  const needsMe =
    snapshot?.runs.filter(
      (run) => run.ownerId === snapshot.me && (run.status === 'asked' || run.status === 'waiting'),
    ).length ?? 0

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="mb-2 flex shrink-0 items-center gap-1 px-1">
        <button
          type="button"
          onClick={onExit}
          aria-label="Back to sessions"
          title="Back to sessions"
          className={iconButton}
        >
          <ArrowLeft size={15} strokeWidth={1.75} aria-hidden />
        </button>
        <span className="text-[13px] font-medium text-fg-muted">Team</span>
      </div>

      {!connections || !active ? (
        <div className="flex flex-col gap-px">
          <button
            type="button"
            onClick={() => setCoworkRoute({ kind: 'create' })}
            className={cx(row, route.kind === 'create' && rowSelected)}
          >
            <Plus size={15} aria-hidden /> Create a team
          </button>
          <button
            type="button"
            onClick={() => setCoworkRoute({ kind: 'join' })}
            className={cx(row, route.kind === 'join' && rowSelected)}
          >
            <LogIn size={15} aria-hidden /> Join a team
          </button>
        </div>
      ) : (
        <>
          <TeamSwitcher
            connections={connections}
            active={active}
            snapshot={snapshot}
            onDialog={setDialog}
          />
          <div className="flex shrink-0 flex-col gap-px">
            <button
              type="button"
              onClick={() => setCoworkRoute({ kind: 'home' })}
              aria-current={route.kind === 'home' ? 'page' : undefined}
              className={cx(row, route.kind === 'home' && rowSelected)}
            >
              <Home size={15} strokeWidth={1.75} aria-hidden />
              <span className="flex-1">Home</span>
              {needsMe > 0 ? (
                <span className={countBadge} aria-label={`${String(needsMe)} need you`}>
                  {needsMe}
                </span>
              ) : null}
            </button>
            <button
              type="button"
              disabled={!snapshot || snapshot.projects.length === 0}
              onClick={() => setCoworkRoute({ kind: 'board', projectId: null })}
              aria-current={route.kind === 'board' ? 'page' : undefined}
              className={cx(row, 'disabled:opacity-50', route.kind === 'board' && rowSelected)}
            >
              <SquareKanban size={15} strokeWidth={1.75} aria-hidden /> Board
            </button>
          </div>

          <nav
            aria-label="Team projects"
            className="ari-scroll -mx-1 min-h-0 flex-1 overflow-y-auto px-1"
          >
            <div className="flex items-center px-2.5 pb-1 pt-4">
              <span className={sectionLabel}>Projects</span>
              <span className="flex-1" />
              <button
                type="button"
                aria-label="New team project"
                title="New team project"
                disabled={active.status !== 'online'}
                onClick={() => setDialog('project')}
                className={cx(iconButton, 'size-6')}
              >
                <Plus size={14} aria-hidden />
              </button>
            </div>
            {snapshot && snapshot.projects.length === 0 ? (
              <p className="px-2.5 py-1 text-[12.5px] text-fg-subtle">
                No projects yet. Add one to start talking.
              </p>
            ) : null}
            {snapshot?.projects.map((project) => {
              const threads = snapshot.threads
                .filter((thread) => thread.projectId === project.id && !thread.archived)
                .sort((a, b) => b.updatedAt - a.updatedAt)
              return (
                <div key={project.id} className="mb-1">
                  <div className="flex h-8 items-center gap-2.5 px-2.5 text-[13px] font-semibold text-fg">
                    <span className="inline-grid size-[18px] place-items-center rounded-[5px] bg-fg/[0.08] text-[10px] font-semibold text-fg-muted">
                      {project.key.slice(0, 1)}
                    </span>
                    <span className="min-w-0 flex-1 truncate">{project.name}</span>
                  </div>
                  {threads.map((thread) => {
                    return (
                      <button
                        key={thread.id}
                        type="button"
                        aria-current={selects(route, thread.id) ? 'page' : undefined}
                        onClick={() => setCoworkRoute({ kind: 'thread', threadId: thread.id })}
                        className={cx(row, 'pl-[38px]', selects(route, thread.id) && rowSelected)}
                      >
                        <span className="min-w-0 flex-1 truncate">{thread.title}</span>
                        <ThreadSignal snapshot={snapshot} threadId={thread.id} />
                      </button>
                    )
                  })}
                </div>
              )
            })}

            {snapshot ? (
              <>
                <div className="flex items-center px-2.5 pb-1 pt-4">
                  <span className={sectionLabel}>People</span>
                  <span className="flex-1" />
                  <button
                    type="button"
                    aria-label="Invite people"
                    title="Invite people"
                    disabled={active.status !== 'online'}
                    onClick={() => setDialog('invite')}
                    className={cx(iconButton, 'size-6')}
                  >
                    <UserPlus size={13} aria-hidden />
                  </button>
                </div>
                {snapshot.members.map((member) => (
                  <Person
                    key={member.id}
                    teamId={active.teamId}
                    member={member}
                    snapshot={snapshot}
                    online={online.has(member.id)}
                  />
                ))}
              </>
            ) : (
              <p className="flex items-center gap-2 px-2.5 py-3 text-[12.5px] text-fg-subtle">
                <Users size={14} aria-hidden /> {STATUS_WORDS[active.status]}
              </p>
            )}
          </nav>
          {dialog === 'project' && activeTeamId ? (
            <NewProjectDialog teamId={activeTeamId} onClose={() => setDialog(null)} />
          ) : null}
          {dialog === 'invite' ? (
            <InviteDialog connection={active} onClose={() => setDialog(null)} />
          ) : null}
          {dialog === 'team-name' ? (
            <NameDialog
              title="Rename the team"
              label="Team name"
              value={active.teamName}
              onSave={(name) => coworkOp(active.teamId, { op: 'team.rename', name })}
              onClose={() => setDialog(null)}
            />
          ) : null}
          {dialog === 'move' ? (
            <MoveServerDialog connection={active} onClose={() => setDialog(null)} />
          ) : null}
          {dialog === 'leave' ? (
            <LeaveTeamDialog
              connection={active}
              owner={me?.role === 'owner'}
              alone={snapshot?.members.length === 1}
              onClose={() => setDialog(null)}
            />
          ) : null}
        </>
      )}
    </div>
  )
}
