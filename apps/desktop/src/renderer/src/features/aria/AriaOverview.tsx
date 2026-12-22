import { isHelmSession } from '@ari/contracts/helm'
import type { Session } from '@ari/contracts/session'
import type { SessionSummary } from '@ari/contracts/rpc'
import type { SessionActivity } from '../session/session-activity'
import { descendantIds } from '../session/session-tree'
import { sectionLabel } from '../../lib/recipes'
import { formatRelativeTime } from '../../shell/relative-time'
import { startedByAria } from './aria-activity'

type OverviewSession = SessionSummary & Pick<Session, 'createdBy'>

export type OverviewState = 'attention' | 'working' | 'queued' | 'done' | 'error' | 'idle'

export interface OverviewItem {
  session: OverviewSession
  state: OverviewState
  /** What the row says under the title. */
  detail: string
}

export interface OverviewGroups {
  needsYou: OverviewItem[]
  working: OverviewItem[]
  finished: OverviewItem[]
  recent: OverviewItem[]
}

/** How many quiet, idle sessions the overview keeps in view. */
const RECENT_LIMIT = 5

function describe(
  activity: SessionActivity | undefined,
  attention: number,
): Pick<OverviewItem, 'state' | 'detail'> {
  if (attention > 0 || activity?.phase === 'paused') {
    return {
      state: 'attention',
      detail:
        activity?.pauseReason === 'approval'
          ? 'Waiting for your approval'
          : activity?.pauseReason === 'input'
            ? 'Waiting for your answer'
            : attention > 1
              ? `${String(attention)} things need you`
              : 'Needs you',
    }
  }
  switch (activity?.phase) {
    case 'working':
      return { state: 'working', detail: 'Working' }
    case 'queued':
      return { state: 'queued', detail: 'Queued' }
    case 'done':
      return { state: 'done', detail: 'Finished' }
    case 'error':
      return { state: 'error', detail: 'Stopped with an error' }
    default:
      return { state: 'idle', detail: 'Idle' }
  }
}

/**
 * The sessions Aria is leading, sorted by what the user should look at first:
 * the ones waiting on them, then the ones running, then results, then the
 * rest. Covers every session Aria started and everything delegated below them.
 * What waits on the user is listed whoever started it: her badge counts it, so
 * her list has to show it.
 */
export function ariaOverview(
  sessions: readonly OverviewSession[],
  activityOf: (id: string) => SessionActivity | undefined,
  attentionCountOf: (id: string) => number = () => 0,
): OverviewGroups {
  const live = sessions.filter((session) => !session.archived && !isHelmSession(session))
  const led = new Set<string>()
  for (const session of live) {
    if (!startedByAria(session)) continue
    led.add(session.id)
    for (const id of descendantIds(live, session.id)) led.add(id)
  }
  const groups: OverviewGroups = { needsYou: [], working: [], finished: [], recent: [] }
  const newestFirst = [...live].sort((a, b) => b.updatedAt - a.updatedAt)
  for (const session of newestFirst) {
    const item = { session, ...describe(activityOf(session.id), attentionCountOf(session.id)) }
    if (item.state !== 'attention' && !led.has(session.id)) continue
    if (item.state === 'attention') groups.needsYou.push(item)
    else if (item.state === 'working' || item.state === 'queued') groups.working.push(item)
    else if (item.state === 'done' || item.state === 'error') groups.finished.push(item)
    else if (groups.recent.length < RECENT_LIMIT) groups.recent.push(item)
  }
  return groups
}

const GROUPS: { key: keyof OverviewGroups; label: string }[] = [
  { key: 'needsYou', label: 'Needs you' },
  { key: 'working', label: 'Working' },
  { key: 'finished', label: 'Finished' },
  { key: 'recent', label: 'Recent' },
]

type OverviewProps = {
  sessions: readonly OverviewSession[]
  activityOf: (id: string) => SessionActivity | undefined
  attentionCountOf?: (id: string) => number
  projectNameOf: (projectId: string) => string | null
  onOpen: (sessionId: string) => void
}

function OverviewRow({
  item,
  project,
  onOpen,
}: {
  item: OverviewItem
  project: string | null
  onOpen: () => void
}) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className="flex h-9 w-full min-w-0 items-center gap-3 rounded-lg px-2 text-left text-[13.5px] transition-colors hover:bg-fg/[0.045] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      <span
        className="ari-status"
        data-status={item.state === 'idle' ? undefined : item.state}
        aria-hidden
      />
      <span className="min-w-0 flex-1 truncate text-fg">{item.session.title || 'New session'}</span>
      {project !== null ? (
        <span className="ari-desk-project max-w-32 shrink-0 truncate text-xs text-fg-subtle">
          {project}
        </span>
      ) : null}
      <span
        className={`shrink-0 text-xs ${
          item.state === 'attention' ? 'font-medium text-warning' : 'text-fg-subtle'
        }`}
      >
        {item.state === 'idle' ? formatRelativeTime(item.session.updatedAt) : item.detail}
      </span>
    </button>
  )
}

/** Everything on her desk as one list, what needs the user first. */
export function ariaDeskItems(...args: Parameters<typeof ariaOverview>): readonly OverviewItem[] {
  const groups = ariaOverview(...args)
  return GROUPS.flatMap((group) => groups[group.key])
}

/** How many sessions her empty page lists before it points to the panel. */
const DESK_LIMIT = 5

/** The work on Aria's desk, under the composer of her empty page. */
export function AriaDesk({
  items,
  projectNameOf,
  onOpen,
  onShowAll,
}: Pick<OverviewProps, 'projectNameOf' | 'onOpen'> & {
  items: readonly OverviewItem[]
  onShowAll: () => void
}) {
  return (
    <section aria-label="On Aria's desk" className="-mx-2">
      {items.slice(0, DESK_LIMIT).map((item) => (
        <OverviewRow
          key={item.session.id}
          item={item}
          project={projectNameOf(item.session.projectId)}
          onOpen={() => onOpen(item.session.id)}
        />
      ))}
      {items.length > DESK_LIMIT ? (
        <button
          type="button"
          onClick={onShowAll}
          className="mt-0.5 h-8 rounded-lg px-2 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
        >
          Show all {items.length}
        </button>
      ) : null}
    </section>
  )
}

/** Everything she is leading, grouped, in the panel beside her chat. */
export function AriaOverview({
  sessions,
  activityOf,
  attentionCountOf,
  projectNameOf,
  onOpen,
}: OverviewProps) {
  const groups = ariaOverview(sessions, activityOf, attentionCountOf)

  if (GROUPS.every((group) => groups[group.key].length === 0)) {
    return (
      <div className="flex h-full flex-col items-center justify-center gap-1 p-8 text-center">
        <p className="text-sm font-medium text-fg">Nothing running</p>
        <p className="max-w-60 text-[13px] text-fg-subtle">
          Sessions Aria starts for you show up here, with the ones that need you first.
        </p>
      </div>
    )
  }

  return (
    <div className="ari-scroll h-full overflow-y-auto px-2 pb-3">
      {GROUPS.map((group) => {
        const items = groups[group.key]
        if (items.length === 0) return null
        return (
          <section key={group.key} aria-label={group.label}>
            <h3 className={`${sectionLabel} px-2 pb-1 pt-4 font-normal`}>{group.label}</h3>
            {items.map((item) => (
              <OverviewRow
                key={item.session.id}
                item={item}
                project={projectNameOf(item.session.projectId)}
                onOpen={() => onOpen(item.session.id)}
              />
            ))}
          </section>
        )
      })}
    </div>
  )
}
