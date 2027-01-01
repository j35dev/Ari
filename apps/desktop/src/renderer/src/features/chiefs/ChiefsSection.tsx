import { useEffect, useRef } from 'react'
import { Plus } from 'lucide-react'
import type { ChiefMark, ChiefView } from '@ari/contracts/chiefs'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { cx, iconButton } from '../../lib/recipes'
import { chiefOf, chiefState, DOT_CLASS } from '@ari/ui/chief-status'
import { openChiefsPage, useChiefs, type UnreadChief } from './chiefs-store'
import './chiefs.css'

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

function ChiefTile({
  view,
  selected,
  onOpen,
}: {
  view: ChiefView | UnreadChief
  selected: boolean
  onOpen: () => void
}) {
  const { chief } = view
  // Until it is read it has a name and a face, and says nothing of how it is doing.
  const read = 'status' in view ? view : null
  const state = read && chiefState(read)
  const ref = useRef<HTMLButtonElement>(null)
  // One of many can be below the fold of the deck when its chat opens from elsewhere.
  useEffect(() => {
    if (selected) ref.current?.scrollIntoView?.({ block: 'nearest' })
  }, [selected])
  const name = `${chief.name}, ${chiefOf(read?.projectName ?? null)}${state ? `: ${state.label}` : ''}`
  return (
    <button
      ref={ref}
      type="button"
      title={name}
      aria-label={name}
      aria-current={selected ? 'page' : undefined}
      onClick={onOpen}
      className={cx(
        'chief-tile flex min-w-0 flex-col rounded-[9px] text-left transition-colors',
        FOCUS,
        selected ? 'ari-theme-selected bg-fg/11' : 'bg-fg/4 hover:bg-fg/7',
      )}
    >
      <span className="chief-tile-face flex h-[42px] items-end justify-center">
        <ChiefAvatar look={chief.look} size={34} mood={state?.mood ?? 'idle'} />
      </span>
      <span className="flex h-[27px] w-full items-center justify-center gap-[5px] px-1.5 text-[12px] font-medium text-fg">
        {state?.dot ? (
          <span
            aria-hidden
            data-dot={state.dot}
            className={cx('size-1.5 shrink-0 rounded-full', DOT_CLASS[state.dot])}
          />
        ) : null}
        <span className="truncate">{chief.name}</span>
      </span>
    </button>
  )
}

/**
 * The sidebar's Chiefs: a tile each, three to a row. Past two rows the deck
 * scrolls in its own space, so the project list below keeps its place. A
 * search narrows it to the Chiefs it finds, by name or project. The tiles are
 * there as soon as the chats are listed; how each Chief is doing follows.
 */
export function ChiefsSection({
  activeSessionId,
  query,
  chats,
  onOpen,
}: {
  /** The session on the stage; its Chief's tile is the selected one. */
  activeSessionId: string | null
  query: string
  /** Whose chat each Chief's session is, from the session list. */
  chats: ReadonlyMap<string, ChiefMark>
  onOpen: (view: ChiefView | UnreadChief) => void
}) {
  const { chiefs, page } = useChiefs()
  const needle = query.trim().toLowerCase()
  // No Chiefs while the list still has their chats means they could not be read.
  const all: readonly (ChiefView | UnreadChief)[] =
    chiefs !== null && chiefs.length > 0
      ? chiefs
      : [...chats].map(([sessionId, chief]) => ({ chief: { ...chief, sessionId } }))
  if (chiefs === null && all.length === 0) return null
  const shown =
    needle === ''
      ? all
      : all.filter(
          (view) =>
            view.chief.name.toLowerCase().includes(needle) ||
            ('projectName' in view && view.projectName?.toLowerCase().includes(needle)),
        )
  if (needle !== '' && shown.length === 0) return null
  return (
    <section aria-label="Chiefs" className="chief-deck shrink-0 px-2.5 pt-3.5">
      <div className="flex h-7 items-center justify-between pl-2.5">
        <h2 className="text-[12.5px] text-fg-subtle">Chiefs</h2>
        <button
          type="button"
          aria-label="New Chief"
          title="New Chief"
          onClick={() => openChiefsPage({ kind: 'new' })}
          className={iconButton}
        >
          <Plus size={14} strokeWidth={1.75} aria-hidden />
        </button>
      </div>
      {shown.length === 0 ? (
        <button
          type="button"
          onClick={() => openChiefsPage({ kind: 'new' })}
          className={cx(
            'flex h-[34px] w-full min-w-0 items-center gap-2.5 rounded-lg px-2.5 text-left text-[13px] text-fg-muted transition-colors hover:bg-fg/[0.045] hover:text-fg',
            FOCUS,
          )}
        >
          <ChiefAvatar look={{ shape: 'gem', colour: 6 }} size={18} className="-mx-px" />
          <span className="truncate">Put a Chief on a project</span>
        </button>
      ) : (
        <div className="chief-tiles ari-scroll -mx-0.5 grid max-h-[min(188px,32vh)] grid-cols-3 gap-1.5 overflow-y-auto p-0.5">
          {shown.map((view) => (
            <ChiefTile
              key={view.chief.id}
              view={view}
              selected={
                page === null &&
                view.chief.sessionId !== null &&
                view.chief.sessionId === activeSessionId
              }
              onOpen={() => onOpen(view)}
            />
          ))}
        </div>
      )}
    </section>
  )
}
