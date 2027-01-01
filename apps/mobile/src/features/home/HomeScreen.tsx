import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { Archive, ChevronRight, LoaderCircle, Search, Settings } from 'lucide-react'
import type { SessionSummary } from '@ari/contracts/rpc'
import { FoldMark } from '@ari/ui/fold-mark'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { Unreachable } from '../../components/Unreachable'
import { useApp } from '../../lib/app-state'
import { useAttentionSignals } from '../../lib/attention-signals'
import { computerName } from '../../lib/computers'
import { groupByDay } from '../../lib/days'
import { useFinished } from '../../lib/finished'
import { connectionLabel } from '../../lib/format'
import { placeOf } from '../../lib/places'
import { usePullToRefresh } from '../../lib/pull-to-refresh'
import { shelve, type Shelf, type ShelfRow } from '../../lib/shelves'
import { useAttention } from '../../lib/use-attention'
import { useReorder } from '../../lib/use-reorder'
import { useSteps } from '../../lib/use-steps'
import { ComputerButton } from '../computers/ComputerSwitcher'
import { archivedChats } from '../../lib/archive'
import { ChiefTiles } from '../chiefs/ChiefTiles'
import { UsagePill } from '../usage/UsagePill'
import { headline } from './headline'
import { NeedsYouDeck } from './NeedsYouDeck'
import { QuietRow, WorkingRow } from './SessionRow'
import { SessionActions } from './SessionActions'

const ChiefSheet = lazy(async () => {
  const module = await import('../chiefs/ChiefSheet')
  return { default: module.ChiefSheet }
})

/** Rows drawn before "Show older"; a long history costs nothing until it is asked for. */
const FIRST_ROWS = 30
const NO_ROWS: ShelfRow[] = []

/** The desk: what needs the user, what is going on, then everything else by day. */
export function HomeScreen({
  active = true,
  onOpen,
  onOpenChief,
  onNewSession,
  onSearch,
  onSettings,
  onArchived,
}: {
  /** False while another screen covers this one, which stays mounted beneath it. */
  active?: boolean
  onOpen: (sessionId: string) => void
  onOpenChief: (chiefId: string) => void
  onNewSession: () => void
  onSearch: () => void
  onSettings: () => void
  onArchived: () => void
}): ReactNode {
  const app = useApp()
  const attention = useAttention()
  const [acting, setActing] = useState<SessionSummary | null>(null)
  const [settingUp, setSettingUp] = useState(false)
  const [shown, setShown] = useState(FIRST_ROWS)
  const [scrolled, setScrolled] = useState(false)
  const scroll = useRef<HTMLDivElement>(null)
  const title = useRef<HTMLHeadingElement>(null)
  const rest = useRef<HTMLDivElement>(null)
  const { pull, ready, handlers } = usePullToRefresh(() => void app.refresh())
  // Coming back from a chat shows what changed while it was open, and the list
  // is kept fresher for as long as it is looked at.
  const { showingHome, projects } = app
  useEffect(() => {
    showingHome(active)
    return () => showingHome(false)
  }, [active, showingHome])
  const finished = useFinished(app.origin)
  // The state line leaves with the list; the header then says it instead.
  useEffect(() => {
    if (title.current === null || typeof IntersectionObserver === 'undefined') return
    const observer = new IntersectionObserver(
      ([entry]) => setScrolled(entry !== undefined && !entry.isIntersecting),
      { root: scroll.current, threshold: 0.2 },
    )
    observer.observe(title.current)
    return () => observer.disconnect()
  }, [])
  // With Chiefs turned off a chat of theirs is sent only while it asks something: that is a
  // card, and the agents under it keep the rows they have without it.
  const hidden = useMemo(
    () =>
      new Set(
        app.chiefsOff ? app.sessions.filter(({ chief }) => chief).map(({ id }) => id) : undefined,
      ),
    [app.sessions, app.chiefsOff],
  )
  const sessions = useMemo(
    () => (hidden.size === 0 ? app.sessions : app.sessions.filter(({ id }) => !hidden.has(id))),
    [app.sessions, hidden],
  )
  const everything = useMemo(
    () =>
      shelve(sessions, attention.items?.filter((item) => !hidden.has(item.sessionId)) ?? null, {
        projectId: null,
        query: '',
        projects,
        archived: false,
      }),
    [sessions, hidden, projects, attention.items],
  )
  // A Chief's chat has its tile, so it takes no row, though its work still counts as work.
  const shelves = useMemo(() => {
    const chats = new Set(app.chiefs.map((chief) => chief.sessionId))
    return everything.map((shelf) => ({
      ...shelf,
      // The list marks them itself, which a computer from before that leaves to `chiefs.list`.
      rows: shelf.rows.filter(
        ({ session }) => session.chief === undefined && !chats.has(session.id),
      ),
    }))
  }, [everything, app.chiefs])
  const rowsOf = (id: Shelf['id']): ShelfRow[] =>
    shelves.find((shelf) => shelf.id === id)?.rows ?? NO_ROWS
  const atWork = everything.find((shelf) => shelf.id === 'working')?.rows.length ?? 0
  const working = rowsOf('working')
  const pinned = rowsOf('pinned')
  const recent = rowsOf('recent')
  // A chat with a card keeps its row too, so the list is whole while something waits.
  // Aria and the bots have a card but no row here.
  const asking = useMemo(() => {
    const listed = new Set(sessions.map((session) => session.id))
    return (shelves.find((shelf) => shelf.id === 'needs-you')?.rows ?? NO_ROWS).filter(
      (row) => row.pending === undefined || listed.has(row.session.id),
    )
  }, [shelves, sessions])
  // An older desktop says which sessions wait but not what for: those are read in the chat.
  const unread = asking.filter((row) => row.pending === undefined)
  const steps = useSteps(
    working.map((row) => row.session.id),
    active,
  )
  const days = useMemo(
    () => groupByDay(recent.slice(0, shown), (row) => row.session.updatedAt),
    [recent, shown],
  )
  useReorder(
    rest,
    [asking, working, pinned, recent.slice(0, shown)]
      .map((rows) => rows.map((row) => row.session.id).join())
      .join('|'),
  )
  const archived = useMemo(() => archivedChats(app.sessions).length, [app.sessions])
  const connected = app.connection === 'connected'
  const host = computerLabel(app.activeComputer?.name ?? null, app.origin)
  const needsYou = attention.cards.length + unread.length
  const line = headline(
    { needsYou, working: atWork, sessions: app.sessions.length },
    app.connection,
    host,
  )
  const spoken = [line.loud, line.quiet].filter((part) => part !== null).join(', ')
  const canCreate = connected && app.session?.supports('session.create') === true
  const canAnswer = connected && app.session?.supports('approval.respond') === true
  const canSetUp = connected && app.session?.supports('chiefs.create') === true
  useAttentionSignals(attention.loading ? null : needsYou)
  const place = (row: ShelfRow) => placeOf(projects, row.session.projectId)
  const quiet = (row: ShelfRow): ReactNode => (
    <QuietRow
      key={row.session.id}
      row={row}
      place={place(row)}
      fresh={finished.includes(row.session.id)}
      onOpen={onOpen}
      onHold={setActing}
    />
  )
  const failure = attention.failure ?? app.error
  return (
    <div className="flex h-full flex-col">
      <header
        className={`home-header relative z-10 flex shrink-0 items-center pl-2.5 pr-1.5 pt-[max(0.25rem,env(safe-area-inset-top))] ${scrolled ? 'is-scrolled' : ''}`}
      >
        <div className="relative flex h-12 min-w-0 flex-1 items-center">
          <div className="home-header-place">
            <ComputerButton compact />
          </div>
          <button
            type="button"
            tabIndex={scrolled ? 0 : -1}
            aria-hidden={!scrolled}
            aria-label="Back to the top"
            className="home-header-line"
            onClick={() => scroll.current?.scrollTo({ top: 0, behavior: 'smooth' })}
          >
            <span className={needsYou > 0 ? 'text-warning' : ''}>{line.loud}</span>
            {line.quiet !== null && <span className="text-fg-subtle">, {line.quiet}</span>}
          </button>
        </div>
        <UsagePill active={active} />
        <button
          type="button"
          className="icon-button text-fg-muted"
          aria-label="Search"
          onClick={onSearch}
        >
          <Search size={20} strokeWidth={1.9} />
        </button>
        <button
          type="button"
          className="icon-button text-fg-muted"
          aria-label="Settings"
          onClick={onSettings}
        >
          <Settings size={20} strokeWidth={1.9} />
        </button>
      </header>
      {app.sessions.length > 0 && <ConnectionStrip detail="Your agents keep working" />}
      <div
        ref={scroll}
        data-testid="home-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(var(--dock-bottom)+6.5rem)]"
        {...handlers}
      >
        <div
          aria-hidden
          className="flex items-center justify-center overflow-hidden text-fg-subtle"
          style={{ height: pull }}
        >
          <LoaderCircle
            size={18}
            style={{ transform: `rotate(${pull * 4}deg)`, opacity: ready ? 1 : 0.5 }}
          />
        </div>
        <h1 ref={title} className="state-line px-4 pt-3" aria-label={spoken}>
          <span
            key={line.loud}
            className={`line-in block ${needsYou > 0 ? 'text-warning' : 'text-fg'}`}
          >
            {line.loud}
          </span>
          {line.quiet !== null && <span className="block text-fg-subtle">{line.quiet}</span>}
        </h1>
        <span
          role="status"
          aria-label={`${host}, ${connectionLabel(app.connection)}`}
          className="sr-only"
        >
          {spoken}
        </span>
        {failure !== null && (
          <p role="alert" className="error-banner mx-4 mt-4">
            {failure}
          </p>
        )}
        <NeedsYouDeck
          cards={attention.cards}
          disabled={!canAnswer}
          below={rest}
          onAnswer={attention.answer}
          onSettled={attention.settle}
          onOpen={onOpen}
        />
        <div ref={rest}>
          {app.chiefsOffered && (app.chiefs.length > 0 || app.lastSyncedAt !== null) && (
            <ChiefTiles
              chiefs={app.chiefs}
              canCreate={canSetUp}
              onOpen={onOpenChief}
              onNew={() => setSettingUp(true)}
            />
          )}
          {asking.length > 0 && (
            <section aria-label="Waiting">
              <ul className="pt-3">{asking.map(quiet)}</ul>
            </section>
          )}
          {working.length > 0 && (
            <section aria-label="Working" className={needsYou > 0 ? '' : 'pt-4'}>
              {needsYou > 0 && <h2 className="day-heading">Working</h2>}
              <ul>
                {working.map((row) => (
                  <WorkingRow
                    key={row.session.id}
                    row={row}
                    place={place(row)}
                    step={steps.get(row.session.id)}
                    stale={!connected}
                    onOpen={onOpen}
                    onHold={setActing}
                  />
                ))}
              </ul>
            </section>
          )}
          {pinned.length > 0 && (
            <section aria-label="Pinned">
              <h2 className="day-heading">Pinned</h2>
              <ul>{pinned.map(quiet)}</ul>
            </section>
          )}
          {days.map((day) => (
            <section key={day.label} aria-label={day.label}>
              <h2 className="day-heading">{day.label}</h2>
              <ul>{day.rows.map(quiet)}</ul>
            </section>
          ))}
          {recent.length > shown && (
            <button
              type="button"
              className="ml-2 mt-2 min-h-12 px-3 text-[14px] text-fg-muted"
              onClick={() => setShown((count) => count + 60)}
            >
              Show older
            </button>
          )}
          {archived > 0 && recent.length <= shown && (
            <button
              type="button"
              aria-label={`Archived chats, ${archived}`}
              className="row mt-3 min-h-[52px] text-[15px] text-fg-muted"
              onClick={onArchived}
            >
              <Archive
                size={18}
                strokeWidth={1.8}
                aria-hidden
                className="shrink-0 text-fg-subtle"
              />
              <span className="flex-1">Archived</span>
              <span className="text-[14px] tabular-nums text-fg-subtle">{archived}</span>
              <ChevronRight size={16} aria-hidden className="-ml-1 shrink-0 text-fg-subtle" />
            </button>
          )}
        </div>
        {app.sessions.length === 0 &&
          attention.cards.length === 0 &&
          (connected ? (
            <div className="px-4 pt-3">
              <p className="max-w-[19rem] text-[16px] leading-relaxed text-fg-muted">
                Say what you want done. It happens on {host}, and you can follow along from here.
              </p>
              <button
                type="button"
                className="answer-button answer-primary mt-6 px-6"
                onClick={onNewSession}
                disabled={!canCreate}
              >
                Start something
              </button>
            </div>
          ) : app.connection === 'connecting' || app.connection === 'reconnecting' ? (
            <div className="px-4 pt-8">
              <FoldMark width={44} />
            </div>
          ) : (
            <Unreachable className="px-4 pt-3" />
          ))}
      </div>
      {settingUp && !app.chiefsOff && (
        <Suspense fallback={null}>
          <ChiefSheet
            onClose={() => setSettingUp(false)}
            onSaved={(chief) => {
              setSettingUp(false)
              onOpenChief(chief.id)
            }}
            onOpenChief={(chiefId) => {
              setSettingUp(false)
              onOpenChief(chiefId)
            }}
          />
        </Suspense>
      )}
      {acting !== null && <SessionActions session={acting} onClose={() => setActing(null)} />}
    </div>
  )
}

/** The computer's name, in the middle of a sentence when it has none of its own yet. */
export function computerLabel(name: string | null, origin: string | null): string {
  if (origin === null) return name ?? 'your computer'
  const plain = computerName(origin)
  if (name !== null && name !== plain) return name
  return plain === 'This computer' || plain === 'Your computer' ? plain.toLowerCase() : plain
}
