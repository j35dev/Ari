import { useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, MessageCircle, Search, X } from 'lucide-react'
import { isLooseSession, LOOSE_GROUP_NAME } from '@ari/contracts/loose'
import { projectLabel } from '@ari/contracts/project'
import type { SessionSummary } from '@ari/contracts/rpc'
import { useApp } from '../../lib/app-state'
import { useAttention } from '../../lib/use-attention'
import { LOOSE_PLACE, placeOf, type Place } from '../../lib/places'
import { shelve, type ShelfRow } from '../../lib/shelves'
import { QuietRow, WorkingRow } from '../home/SessionRow'
import { SessionActions } from '../home/SessionActions'

/** Rows drawn at once; typing one more letter narrows further than scrolling would. */
const MOST_ROWS = 60
const ARCHIVED_PLACE = 'archived'

interface Shelfmark extends Place {
  id: string
  count: number
}

/** Find a session: type its name, or open the project it lives in. */
export function SearchScreen({
  onBack,
  onOpen,
}: {
  onBack: () => void
  onOpen: (sessionId: string) => void
}): ReactNode {
  const { sessions, projects } = useApp()
  const { items } = useAttention()
  const [query, setQuery] = useState('')
  const [placeId, setPlaceId] = useState<string | null>(null)
  const [acting, setActing] = useState<SessionSummary | null>(null)
  const field = useRef<HTMLInputElement>(null)
  const typed = useDeferredValue(query)
  useEffect(() => field.current?.focus({ preventScroll: true }), [])

  const places = useMemo((): Shelfmark[] => {
    const counts = new Map<string, number>()
    for (const session of sessions) {
      const id =
        session.archived === true
          ? ARCHIVED_PLACE
          : isLooseSession(session)
            ? LOOSE_PLACE
            : session.projectId
      counts.set(id, (counts.get(id) ?? 0) + 1)
    }
    const listed = projects.map((project) => ({
      id: project.id,
      ...projectLabel(project.name),
      count: counts.get(project.id) ?? 0,
    }))
    const extra: Shelfmark[] = []
    const loose = counts.get(LOOSE_PLACE) ?? 0
    const archived = counts.get(ARCHIVED_PLACE) ?? 0
    if (loose > 0)
      extra.push({ id: LOOSE_PLACE, emoji: null, label: LOOSE_GROUP_NAME, count: loose })
    if (archived > 0)
      extra.push({ id: ARCHIVED_PLACE, emoji: null, label: 'Archived', count: archived })
    return [...listed, ...extra]
  }, [sessions, projects])
  const place = places.find((entry) => entry.id === placeId)

  const rows = useMemo((): ShelfRow[] => {
    if (placeId === null && typed.trim() === '') return []
    const within = sessions.filter((session) =>
      placeId === ARCHIVED_PLACE
        ? session.archived === true
        : placeId === LOOSE_PLACE
          ? isLooseSession(session)
          : placeId === null || session.projectId === placeId,
    )
    return shelve(within, items, {
      projectId: null,
      query: typed,
      projects,
      // A name typed out finds a session wherever it was put away.
      archived: placeId === ARCHIVED_PLACE || (placeId === null && typed.trim() !== ''),
    }).flatMap((shelf) => shelf.rows)
  }, [sessions, items, projects, placeId, typed])
  const asked = placeId !== null || query.trim() !== ''

  return (
    <div className="mobile-shell">
      <h1 className="sr-only">Search</h1>
      <div className="rise-late min-h-0 flex-1 overflow-y-auto overscroll-contain pb-6 pt-[max(1rem,calc(env(safe-area-inset-top)+0.5rem))]">
        {!asked ? (
          <ul aria-label="Projects">
            {places.map((entry) => (
              <li key={entry.id}>
                <button
                  type="button"
                  className="row min-h-[52px] text-[16px] font-medium tracking-[-0.015em]"
                  onClick={() => {
                    setPlaceId(entry.id)
                    field.current?.focus({ preventScroll: true })
                  }}
                >
                  <span
                    aria-hidden
                    className="flex w-6 shrink-0 justify-center text-[18px] text-fg-subtle"
                  >
                    <PlaceIcon place={entry} />
                  </span>
                  <span className="min-w-0 flex-1 truncate">{entry.label}</span>
                  <span className="text-[14px] font-normal tabular-nums text-fg-subtle">
                    {entry.count > 0 ? entry.count : ''}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : rows.length > 0 ? (
          <ul aria-label="Results">
            {rows
              .slice(0, MOST_ROWS)
              .map((row) =>
                row.state === 'running' ? (
                  <WorkingRow
                    key={row.session.id}
                    row={row}
                    place={placeOf(projects, row.session.projectId)}
                    step={undefined}
                    stale={false}
                    onOpen={onOpen}
                    onHold={setActing}
                  />
                ) : (
                  <QuietRow
                    key={row.session.id}
                    row={row}
                    place={placeOf(projects, row.session.projectId)}
                    onOpen={onOpen}
                    onHold={setActing}
                  />
                ),
              )}
          </ul>
        ) : (
          <p role="status" className="px-4 pt-2 text-[16px] text-fg-muted">
            {query.trim() === ''
              ? `Nothing in ${place?.label ?? 'here'} yet.`
              : `Nothing called “${query.trim()}”${place === undefined ? '' : ` in ${place.label}`}.`}
          </p>
        )}
      </div>
      <div className="mobile-composer relative z-10 shrink-0 px-3 pt-2">
        <div className="dock-card dock-grow">
          <div className="flex h-14 items-center gap-2 pl-4 pr-1.5">
            {place === undefined ? (
              <Search size={19} strokeWidth={1.9} aria-hidden className="shrink-0 text-fg-subtle" />
            ) : (
              <button
                type="button"
                aria-label={`Search everywhere, not only ${place.label}`}
                onClick={() => {
                  setPlaceId(null)
                  field.current?.focus({ preventScroll: true })
                }}
                className="-ml-2 flex h-11 min-w-0 max-w-[45%] shrink-0 items-center"
              >
                <span className="flex h-8 min-w-0 items-center gap-1.5 rounded-[10px] bg-surface-2 pl-2.5 pr-2 text-[14px] font-medium">
                  {place.emoji !== null && <span aria-hidden>{place.emoji}</span>}
                  <span className="truncate">{place.label}</span>
                  <X size={14} aria-hidden className="shrink-0 text-fg-subtle" />
                </span>
              </button>
            )}
            <input
              ref={field}
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              onKeyDown={(event) => {
                if (event.key === 'Backspace' && query === '') setPlaceId(null)
              }}
              type="text"
              inputMode="search"
              enterKeyHint="search"
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              aria-label="Search sessions"
              placeholder={place === undefined ? 'Search' : ''}
              className="h-full min-w-0 flex-1 bg-transparent text-[17px] tracking-[-0.015em] outline-none placeholder:text-fg-subtle"
            />
            <button
              type="button"
              className="icon-button text-fg-muted"
              aria-label={query === '' ? 'Close search' : 'Clear'}
              onClick={() => {
                if (query === '') return onBack()
                setQuery('')
                field.current?.focus({ preventScroll: true })
              }}
            >
              <X size={20} strokeWidth={1.9} />
            </button>
          </div>
        </div>
      </div>
      {acting !== null && <SessionActions session={acting} onClose={() => setActing(null)} />}
    </div>
  )
}

function PlaceIcon({ place }: { place: Shelfmark }): ReactNode {
  if (place.emoji !== null) return place.emoji
  if (place.id === ARCHIVED_PLACE) return <Archive size={18} strokeWidth={1.8} />
  if (place.id === LOOSE_PLACE) return <MessageCircle size={18} strokeWidth={1.8} />
  return <span className="size-2 rounded-full bg-current opacity-60" />
}
