import { useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, MoreHorizontal } from 'lucide-react'
import type { RemoteEmptyArchiveResult } from '@ari/contracts/remote'
import type { SessionSummary } from '@ari/contracts/rpc'
import { PlaceTag } from '../../components/PlaceTag'
import { useApp } from '../../lib/app-state'
import { archivedChats } from '../../lib/archive'
import { shortAge } from '../../lib/days'
import { placeOf } from '../../lib/places'
import { SessionActions } from '../home/SessionActions'
import { useHold } from '../home/SessionRow'
import { DeleteSheet } from './DeleteChat'

const PAGE = 60
/** Sessions deleted per request, so a long archive never outlasts one. */
const BATCH = 50

/** Chats put away: read one, bring it back, or delete it for good. */
export function ArchivedScreen({
  onBack,
  onOpen,
}: {
  onBack: () => void
  onOpen: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const chats = useMemo(() => archivedChats(app.sessions), [app.sessions])
  const [shown, setShown] = useState(PAGE)
  const [acting, setActing] = useState<SessionSummary | null>(null)
  const [emptying, setEmptying] = useState(false)
  const [kept, setKept] = useState(0)
  const connected = app.connection === 'connected'
  const can = (op: string): boolean => app.session?.supports(op) === true

  async function empty(): Promise<void> {
    const { session } = app
    if (session === null) throw new Error('Reconnect before deleting.')
    // Agents first: a chat goes only once everything under it has gone.
    const ids = agentsFirst(app.sessions.filter((entry) => entry.archived === true))
    let deleted = 0
    try {
      for (let from = 0; from < ids.length; from += BATCH) {
        const reply = (await session.send({
          op: 'session.emptyArchive',
          sessionIds: ids.slice(from, from + BATCH),
        })) as RemoteEmptyArchiveResult
        deleted += reply.deletedIds.length
      }
    } finally {
      await app.refresh()
    }
    setKept(ids.length - deleted)
    setEmptying(false)
  }

  return (
    <div className="mobile-shell">
      <header className="flex shrink-0 items-center pl-1.5 pr-2 pt-[max(0.25rem,env(safe-area-inset-top))]">
        <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
          <ChevronLeft size={24} strokeWidth={1.9} />
        </button>
        <h1 className="flex-1 text-[16px] font-semibold tracking-[-0.02em]">Archived</h1>
        {chats.length > 0 && can('session.emptyArchive') && (
          <button
            type="button"
            className="min-h-11 px-2.5 text-[15px] text-fg-muted disabled:opacity-40"
            disabled={!connected}
            onClick={() => setEmptying(true)}
          >
            Delete all
          </button>
        )}
      </header>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[max(2rem,env(safe-area-inset-bottom))] pt-2">
        {kept > 0 && (
          <p role="status" className="px-4 pb-3 text-[14px] leading-relaxed text-warning">
            {kept === 1 ? 'One chat was' : `${kept} chats were`} kept, because an agent under{' '}
            {kept === 1 ? 'it' : 'them'} is not archived or your computer could not delete{' '}
            {kept === 1 ? 'it' : 'them'}.
          </p>
        )}
        {chats.length === 0 ? (
          <p className="max-w-[21rem] px-4 pt-2 text-[16px] leading-relaxed text-fg-muted">
            Nothing here. Press and hold a chat on Home to archive it.
          </p>
        ) : (
          <ul aria-label="Archived chats">
            {chats.slice(0, shown).map((session) => (
              <ArchivedRow
                key={session.id}
                session={session}
                place={placeOf(app.projects, session.projectId)}
                disabled={!connected}
                onOpen={onOpen}
                onMore={setActing}
              />
            ))}
          </ul>
        )}
        {chats.length > shown && (
          <button
            type="button"
            className="ml-2 mt-2 min-h-12 px-3 text-[14px] text-fg-muted"
            onClick={() => setShown((count) => count + PAGE)}
          >
            Show older
          </button>
        )}
        {chats.length > 0 && connected && !can('session.restore') && (
          <p className="px-4 pt-4 text-[14px] leading-relaxed text-fg-subtle">
            Update Ari on your computer to restore and delete chats from here.
          </p>
        )}
      </div>
      {acting !== null && <SessionActions session={acting} onClose={() => setActing(null)} />}
      {emptying && (
        <DeleteSheet
          title={chats.length === 1 ? 'Delete the archived chat?' : `Delete ${chats.length} chats?`}
          onClose={() => setEmptying(false)}
          onDelete={empty}
        >
          Everything in Archived will be deleted from your computer for good.
        </DeleteSheet>
      )}
    </div>
  )
}

function ArchivedRow({
  session,
  place,
  disabled,
  onOpen,
  onMore,
}: {
  session: SessionSummary
  place: ReturnType<typeof placeOf>
  disabled: boolean
  onOpen: (sessionId: string) => void
  onMore: (session: SessionSummary) => void
}): ReactNode {
  const title = session.title || 'Untitled session'
  const hold = useHold(
    () => onOpen(session.id),
    () => {
      if (!disabled) onMore(session)
    },
  )
  return (
    <li className="flex items-center pr-1.5 [contain-intrinsic-size:auto_58px] [content-visibility:auto]">
      <button
        type="button"
        aria-label={`Open ${title}`}
        className="row min-h-[58px] min-w-0 flex-1 py-2 pr-1"
        {...hold}
      >
        <span className="min-w-0 flex-1">
          <span className="row-title block font-normal">{title}</span>
          <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[13px] leading-[18px] text-fg-subtle">
            {place !== null && <PlaceTag place={place} />}
            <span className="shrink-0 tabular-nums">{shortAge(session.updatedAt)}</span>
          </span>
        </span>
      </button>
      <button
        type="button"
        className="icon-button shrink-0 text-fg-muted disabled:opacity-40"
        aria-label={`Options for ${title}`}
        aria-haspopup="dialog"
        disabled={disabled}
        onClick={() => onMore(session)}
      >
        <MoreHorizontal size={20} strokeWidth={1.9} />
      </button>
    </li>
  )
}

/** Every session after the ones below it, so batches never split a chat the wrong way. */
export function agentsFirst(sessions: readonly SessionSummary[]): string[] {
  const parents = new Map(sessions.map((entry) => [entry.id, entry.parentSessionId ?? null]))
  const depth = (id: string): number => {
    const seen = new Set<string>()
    for (let at: string | null = id; at !== null && !seen.has(at); at = parents.get(at) ?? null)
      seen.add(at)
    return seen.size
  }
  return sessions
    .map((entry) => ({ id: entry.id, depth: depth(entry.id) }))
    .sort((a, b) => b.depth - a.depth)
    .map((entry) => entry.id)
}
