import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'
import { X } from 'lucide-react'
import { Dialog } from '@ari/ui/dialog'
import {
  coworkRunFinished,
  coworkTaskLabel,
  type CoworkActivityDay,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { cx, iconButton, outlineButton, sectionLabel } from '../../lib/recipes'
import { ActivityChart, type ChartDay } from '../profile/ActivityChart'
import { editProfile } from '../profile/profile-store'
import { MemberAvatar, onlineIds } from './cowork-parts'
import { coworkOp, useCowork } from './cowork-store'

let open: { teamId: string; memberId: string } | null = null
const listeners = new Set<() => void>()
function set(next: typeof open): void {
  open = next
  for (const listener of listeners) listener()
}

/** Shows someone's card: who they are, their agents, what they are on, and their year in the team. */
export function openMemberCard(teamId: string, memberId: string): void {
  set({ teamId, memberId })
}

export function teamChartDays(days: readonly CoworkActivityDay[]): ChartDay[] {
  return days.map((day) => ({
    date: day.date,
    total: day.messages + day.agent + day.tasks,
    parts: [
      [day.messages === 1 ? 'message' : 'messages', day.messages],
      [day.agent === 1 ? 'agent answer' : 'agent answers', day.agent],
      [day.tasks === 1 ? 'task done' : 'tasks done', day.tasks],
    ],
  }))
}

/** Mounted once; renders the card that is open, if any. */
export function MemberCardHost() {
  const current = useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => open,
  )
  const { snapshots } = useCowork()
  const snapshot = current ? snapshots[current.teamId] : undefined
  if (!current || !snapshot) return null
  return (
    <MemberCard
      key={`${current.teamId}:${current.memberId}`}
      teamId={current.teamId}
      memberId={current.memberId}
      snapshot={snapshot}
    />
  )
}

function MemberCard({
  teamId,
  memberId,
  snapshot,
}: {
  teamId: string
  memberId: string
  snapshot: CoworkSnapshot
}) {
  const member = snapshot.members.find((entry) => entry.id === memberId)
  const [activity, setActivity] = useState<CoworkActivityDay[] | null>(null)
  useEffect(() => {
    let live = true
    void coworkOp(teamId, {
      op: 'member.activity',
      memberId,
      offset: -new Date().getTimezoneOffset(),
    })
      .then((days) => live && setActivity(days))
      .catch(() => live && setActivity([]))
    return () => {
      live = false
    }
  }, [teamId, memberId])

  const agents = useMemo(() => {
    const seen = new Map<string, string>()
    for (const run of snapshot.runs) {
      if (run.ownerId !== memberId || !run.agent) continue
      const label = [run.agent.name, run.agent.model].filter(Boolean).join(' · ')
      seen.set(label, run.agent.machine ? `on ${run.agent.machine}` : '')
    }
    return [...seen.entries()]
  }, [snapshot.runs, memberId])
  const working = snapshot.runs.filter((run) => run.ownerId === memberId && !coworkRunFinished(run))
  const tasks = snapshot.tasks.filter(
    (task) => task.assigneeId === memberId && task.status !== 'done',
  )

  if (!member) return null
  const self = member.id === snapshot.me
  const online = onlineIds(snapshot.presence).has(member.id)
  const close = () => set(null)

  return (
    <Dialog open onOpenChange={(next) => !next && close()}>
      <Dialog.Content className="!w-[min(680px,92vw)]">
        <div className="flex items-start gap-4">
          <MemberAvatar member={member} teamId={teamId} size={56} />
          <div className="min-w-0 flex-1 pt-1">
            <Dialog.Title className="truncate !text-[17px]">
              {member.name}
              {self ? <span className="font-normal text-fg-subtle"> (you)</span> : null}
            </Dialog.Title>
            <p className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-fg-subtle">
              <span
                className={cx('size-1.5 rounded-full', online ? 'bg-success' : 'bg-fg-subtle/60')}
              />
              {online ? 'Online' : 'Away'}
              {' · '}
              {member.role === 'owner' ? 'Owner' : 'Member'} since{' '}
              {new Date(member.joinedAt).toLocaleDateString(undefined, {
                month: 'short',
                year: 'numeric',
              })}
              {working.length > 0
                ? ` · ${working.length === 1 ? 'an agent' : `${String(working.length)} agents`} at work`
                : ''}
            </p>
          </div>
          {self ? (
            <button
              type="button"
              onClick={() => {
                close()
                editProfile()
              }}
              className={outlineButton}
            >
              Edit profile
            </button>
          ) : null}
          <Dialog.Close aria-label="Close" className={iconButton}>
            <X size={15} strokeWidth={1.7} aria-hidden />
          </Dialog.Close>
        </div>

        <div className="mt-5 grid gap-5 sm:grid-cols-2">
          <div className="min-w-0">
            <h2 className={cx(sectionLabel, 'mb-1.5')}>Agents</h2>
            {agents.length === 0 ? (
              <p className="text-[12.5px] text-fg-subtle">None have worked in this team yet.</p>
            ) : (
              agents.map(([label, where]) => (
                <p key={label} className="truncate py-0.5 text-[12.5px] text-fg">
                  {label} <span className="text-fg-subtle">{where}</span>
                </p>
              ))
            )}
          </div>
          <div className="min-w-0">
            <h2 className={cx(sectionLabel, 'mb-1.5')}>Working on</h2>
            {tasks.length === 0 ? (
              <p className="text-[12.5px] text-fg-subtle">No open tasks.</p>
            ) : (
              tasks.slice(0, 5).map((task) => {
                const project = snapshot.projects.find((entry) => entry.id === task.projectId)
                return (
                  <p key={task.id} className="truncate py-0.5 text-[12.5px] text-fg">
                    <span className="mr-1.5 font-mono text-[11.5px] text-fg-subtle">
                      {project ? coworkTaskLabel(project, task) : '#'}
                    </span>
                    {task.title}
                  </p>
                )
              })
            )}
            {tasks.length > 5 ? (
              <p className="text-[12px] text-fg-subtle">and {tasks.length - 5} more</p>
            ) : null}
          </div>
        </div>

        <section aria-label="Activity in this team" className="mt-5 border-t border-border pt-4">
          {activity === null ? (
            <div className="h-[132px]" />
          ) : (
            <ActivityChart
              days={teamChartDays(activity)}
              noun={['contribution', 'contributions']}
            />
          )}
        </section>
      </Dialog.Content>
    </Dialog>
  )
}
