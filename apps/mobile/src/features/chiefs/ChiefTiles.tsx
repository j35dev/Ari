import { useState, type ReactNode } from 'react'
import { Plus } from 'lucide-react'
import type { RemoteChief } from '@ari/contracts/remote'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { chiefOf, chiefState, DOT_CLASS } from '@ari/ui/chief-status'

/** Two rows of three; more wait behind a button, so the chats below stay in reach. */
const FIRST_TILES = 6

/** Every Chief on this computer, three to a row, above the chats. */
export function ChiefTiles({
  chiefs,
  canCreate,
  onOpen,
  onNew,
}: {
  chiefs: readonly RemoteChief[]
  canCreate: boolean
  onOpen: (chiefId: string) => void
  onNew: () => void
}): ReactNode {
  const [all, setAll] = useState(false)
  const shown = all ? chiefs : chiefs.slice(0, FIRST_TILES)
  const hidden = chiefs.slice(shown.length)
  const waiting = hidden.filter((chief) => chief.status === 'needs-you').length
  return (
    <section aria-label="Chiefs" className="pt-2">
      <div className="flex items-end justify-between pr-1.5">
        <h2 className="day-heading !pt-4">Chiefs</h2>
        {chiefs.length > 0 && (
          <button
            type="button"
            className="icon-button -mb-2 text-fg-muted"
            aria-label="New Chief"
            disabled={!canCreate}
            onClick={onNew}
          >
            <Plus size={19} strokeWidth={1.9} />
          </button>
        )}
      </div>
      {chiefs.length === 0 ? (
        <button
          type="button"
          className="row min-h-[56px] text-fg-muted disabled:opacity-40"
          disabled={!canCreate}
          onClick={onNew}
        >
          <ChiefAvatar look={{ shape: 'gem', colour: 6 }} size={30} className="shrink-0" />
          <span className="text-[16px]">Put a Chief on a project</span>
        </button>
      ) : (
        <ul className="grid grid-cols-3 gap-2 px-4 pt-1">
          {shown.map((chief) => (
            <li key={chief.id} className="min-w-0">
              <Tile chief={chief} onOpen={() => onOpen(chief.id)} />
            </li>
          ))}
        </ul>
      )}
      {chiefs.length > FIRST_TILES && (
        <button
          type="button"
          aria-expanded={all}
          className="ml-1 min-h-11 px-3 text-[14px] text-fg-muted"
          onClick={() => setAll((open) => !open)}
        >
          {all ? 'Show fewer' : `${hidden.length} more`}
          {waiting > 0 && (
            <span className="text-warning">{`, ${waiting} need${waiting === 1 ? 's' : ''} you`}</span>
          )}
        </button>
      )}
    </section>
  )
}

function Tile({ chief, onOpen }: { chief: RemoteChief; onOpen: () => void }): ReactNode {
  const { label, mood, dot } = chiefState(chief)
  return (
    <button
      type="button"
      aria-label={`${chief.name}, ${chiefOf(chief.projectName)}: ${label}`}
      onClick={onOpen}
      className="flex w-full select-none flex-col items-center rounded-[16px] bg-surface-1 px-2 pb-2.5 pt-3 [-webkit-touch-callout:none]"
    >
      <ChiefAvatar look={chief.look} size={48} mood={mood} />
      <span className="mt-1.5 flex w-full min-w-0 items-center justify-center gap-1.5 text-[14px] font-medium leading-5">
        {dot !== null && (
          <span
            aria-hidden
            data-dot={dot}
            className={`size-[7px] shrink-0 rounded-full ${DOT_CLASS[dot]}`}
          />
        )}
        <span className="truncate">{chief.name}</span>
      </span>
    </button>
  )
}
