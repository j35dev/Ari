import { useMemo, type ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { useApp } from '../../lib/app-state'
import { ariaDesk, type AriaDesk as Desk } from '../../lib/aria'
import { relativeTime } from '../../lib/format'
import { useAttention } from '../../lib/use-attention'

const GROUPS: { key: keyof Desk; label: string }[] = [
  { key: 'needsYou', label: 'Needs you' },
  { key: 'working', label: 'Working' },
  { key: 'recent', label: 'Recent' },
]


/**
 * Aria's desk: everything she is leading in one list, so what needs the user
 * is visible without opening each session.
 */
export function AriaDesk({ onOpen }: { onOpen: (sessionId: string) => void }): ReactNode {
  const app = useApp()
  const attention = useAttention()
  const desk = useMemo(
    () => ariaDesk(app.sessions, attention.items),
    [app.sessions, attention.items],
  )
  if (GROUPS.every((group) => desk[group.key].length === 0))
    return (
      <div className="flex flex-col items-center px-6 py-14 text-center">
        <h2 className="text-base font-medium tracking-tight">Nothing running</h2>
        <p className="mt-2 max-w-64 text-sm leading-relaxed text-fg-muted">
          Sessions Aria starts for you show up here, with the ones that need you first.
        </p>
      </div>
    )
  return (
    <div className="-mx-4 -mt-4">
      {GROUPS.map((group) => {
        const items = desk[group.key]
        if (items.length === 0) return null
        return (
          <section key={group.key} aria-label={group.label}>
            <h2 className="shelf-heading">
              <span className={group.key === 'needsYou' ? 'text-warning' : ''}>{group.label}</span>
              <span aria-hidden className="-ml-1 tabular-nums">
                {items.length}
              </span>
            </h2>
            <ul className="flat-list">
              {items.map((item) => {
                const project =
                  app.projects.find((entry) => entry.id === item.session.projectId)?.name ?? null
                return (
                  <li key={item.session.id}>
                    <button
                      type="button"
                      aria-label={`Open ${item.session.title || 'New session'}: ${item.detail}`}
                      onClick={() => onOpen(item.session.id)}
                      className="flex w-full items-center gap-3 px-5 py-2.5 text-left"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium leading-[21px] tracking-tight">
                          {item.session.title || 'New session'}
                        </span>
                        <span
                          className={`mt-0.5 block truncate text-[13px] leading-[18px] ${
                            item.state === 'needs-you'
                              ? 'text-warning'
                              : item.state === 'failed'
                                ? 'text-danger'
                                : 'text-fg-muted'
                          }`}
                        >
                          {[
                            project,
                            item.session.parentSessionId ? 'Agent' : null,
                            item.state === 'idle'
                              ? relativeTime(item.session.updatedAt)
                              : item.detail,
                          ]
                            .filter((part) => part !== null)
                            .join(' · ')}
                        </span>
                      </span>
                      <ChevronRight size={15} aria-hidden className="shrink-0 text-fg-subtle" />
                    </button>
                  </li>
                )
              })}
            </ul>
          </section>
        )
      })}
    </div>
  )
}
