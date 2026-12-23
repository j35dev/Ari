import { useMemo, type ReactNode } from 'react'
import { PlaceTag } from '../../components/PlaceTag'
import { useApp } from '../../lib/app-state'
import { ariaDesk, type AriaDesk as Desk } from '../../lib/aria'
import { shortAge } from '../../lib/days'
import { placeOf } from '../../lib/places'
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
      <div className="pt-6">
        <h2 className="text-[24px] font-semibold tracking-[-0.04em] [word-spacing:0.07em]">
          Nothing running
        </h2>
        <p className="mt-1.5 text-[16px] text-fg-muted">What Aria starts for you shows up here.</p>
      </div>
    )
  return (
    <div className="-mx-4 -mt-4">
      {GROUPS.map((group) => {
        const items = desk[group.key]
        if (items.length === 0) return null
        return (
          <section key={group.key} aria-label={group.label}>
            <h2 className="day-heading">
              <span className={group.key === 'needsYou' ? 'text-warning' : ''}>{group.label}</span>
            </h2>
            <ul>
              {items.map((item) => {
                const place = placeOf(app.projects, item.session.projectId)
                return (
                  <li key={item.session.id}>
                    <button
                      type="button"
                      aria-label={`Open ${item.session.title || 'New session'}: ${item.detail}`}
                      onClick={() => onOpen(item.session.id)}
                      className="row min-h-[58px] py-2"
                    >
                      <span className="min-w-0 flex-1">
                        <span className="flex items-baseline gap-3">
                          <span className="row-title font-normal">
                            {item.session.title || 'New session'}
                          </span>
                          <span className="shrink-0 text-[13px] tabular-nums text-fg-subtle">
                            {shortAge(item.session.updatedAt)}
                          </span>
                        </span>
                        <span className="mt-0.5 flex min-w-0 gap-2 text-[13px] leading-[18px] text-fg-subtle">
                          {place !== null && <PlaceTag place={place} />}
                          {item.state !== 'idle' && (
                            <span
                              className={`truncate ${
                                item.state === 'needs-you'
                                  ? 'text-warning'
                                  : item.state === 'failed'
                                    ? 'text-danger'
                                    : ''
                              }`}
                            >
                              {item.detail}
                            </span>
                          )}
                        </span>
                      </span>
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
