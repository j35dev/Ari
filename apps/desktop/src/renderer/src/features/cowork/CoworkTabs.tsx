import { Users, X } from 'lucide-react'
import { cx } from '../../lib/recipes'
import { closeCoworkTab, openCoworkThread, useCowork } from './cowork-store'

/** Team threads kept beside the session spaces, after a hairline of their own. */
export function CoworkTabs({ shown }: { shown: boolean }) {
  const { tabs, route, snapshots, connections, activeTeamId } = useCowork()
  const open = tabs.filter((tab) => connections?.some((entry) => entry.teamId === tab.teamId))
  if (open.length === 0) return null
  return (
    <nav
      aria-label="Team threads"
      className="flex h-7 min-w-0 items-center gap-0.5 overflow-x-auto pl-1.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      <span aria-hidden className="mr-1 h-3.5 w-px shrink-0 bg-border-strong" />
      {open.map((tab) => {
        const title =
          snapshots[tab.teamId]?.threads.find((thread) => thread.id === tab.threadId)?.title ??
          'Team thread'
        const current =
          shown &&
          activeTeamId === tab.teamId &&
          route.kind === 'thread' &&
          route.threadId === tab.threadId
        return (
          <span
            key={tab.threadId}
            className={cx(
              'group relative flex h-7 max-w-48 shrink-0 items-center rounded-md text-[13px] transition-colors',
              current ? 'bg-fg/9 text-fg' : 'text-fg-subtle hover:bg-fg/5 hover:text-fg',
            )}
          >
            <button
              type="button"
              aria-current={current ? 'page' : undefined}
              title={title}
              onClick={() => openCoworkThread(tab.teamId, tab.threadId, true)}
              className="flex h-7 min-w-0 items-center gap-1.5 rounded-md pl-2.5 pr-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              <Users size={12} strokeWidth={1.8} aria-hidden className="shrink-0" />
              <span className="truncate">{title}</span>
            </button>
            <button
              type="button"
              aria-label={`Close ${title}`}
              title={`Close ${title}`}
              onClick={() => closeCoworkTab(tab.threadId)}
              className={cx(
                'mr-1.5 flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-subtle transition-opacity hover:bg-fg/9 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
                current ? 'opacity-100' : 'opacity-0 group-hover:opacity-100',
              )}
            >
              <X size={11} aria-hidden />
            </button>
          </span>
        )
      })}
    </nav>
  )
}
