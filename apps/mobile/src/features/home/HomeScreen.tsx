import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { ChevronRight, Gauge, LoaderCircle, Search, Settings, SquarePen } from 'lucide-react'
import { isHelmSession } from '@ari/contracts/helm'
import type { SessionSummary } from '@ari/contracts/rpc'
import type { RemoteApproval } from '@ari/contracts/remote'
import { AriaMark } from '@ari/ui/aria-mark'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { moodOf } from '@ari/contracts/bot-format'
import { parseToolArgs, stringArg } from '@ari/ui/tool-labels'
import { AriWordmark } from '../../components/AriMark'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { EmptyState } from '../../components/EmptyState'
import { useApp } from '../../lib/app-state'
import { ariaLine, ariaStatus } from '../../lib/aria'
import { botsLine, sortBots } from '../../lib/bots'
import { tapFeedback, useAttentionSignals } from '../../lib/attention-signals'
import { connectionLabel, relativeTime } from '../../lib/format'
import { usePullToRefresh } from '../../lib/pull-to-refresh'
import { isRunning, shelve, type ShelfRow } from '../../lib/shelves'
import { useAttention } from '../../lib/use-attention'
import { UsageSheet } from '../usage/UsageSheet'
import { SessionActions } from './SessionActions'
import { ComputerButton } from '../computers/ComputerSwitcher'

const HOLD_MS = 480
const SUBJECT_KEYS = ['command', 'cmd', 'script', 'file_path', 'filePath', 'target_file', 'path']

/** Every session on the paired computer, the ones waiting on the user first. */
export function HomeScreen({
  onOpen,
  onNewSession,
  onSettings,
  onAria,
  onBots,
}: {
  onOpen: (sessionId: string) => void
  onNewSession: () => void
  onSettings: () => void
  /** Opens Aria's chat. Her row is absent when this computer does not offer her. */
  onAria?: () => void
  /** Opens the user's bots, when this computer lets this phone reach them. */
  onBots?: () => void
}): ReactNode {
  const app = useApp()
  const attention = useAttention()
  const [projectId, setProjectId] = useState<string | null>(null)
  const [query, setQuery] = useState('')
  const [archived, setArchived] = useState(false)
  const [acting, setActing] = useState<SessionSummary | null>(null)
  const [usage, setUsage] = useState(false)
  const [answerFailure, setAnswerFailure] = useState<string | null>(null)
  const { pull, ready, handlers } = usePullToRefresh(() => void app.refresh())
  // Coming back from a session shows what changed while it was open, not the
  // list as it was up to fifteen seconds ago.
  const { refresh } = app
  useEffect(() => {
    void refresh()
  }, [refresh])
  // Aria's own questions belong to her row, not to a shelf of project sessions.
  const projectAttention = useMemo(
    () => attention.items?.filter((item) => !isHelmSession(item)) ?? null,
    [attention.items],
  )
  const shelves = useMemo(
    () =>
      shelve(app.sessions, projectAttention, {
        projectId,
        query,
        projects: app.projects,
        archived,
      }),
    [app.sessions, app.projects, projectAttention, projectId, query, archived],
  )
  // Most recently active first, so the project in hand is the nearest chip.
  const projects = useMemo(() => {
    const latest = (id: string): number =>
      Math.max(0, ...app.sessions.filter((s) => s.projectId === id).map((s) => s.updatedAt))
    return [...app.projects].sort((a, b) => latest(b.id) - latest(a.id))
  }, [app.projects, app.sessions])
  const connected = app.connection === 'connected'
  const hostname = app.origin === null ? null : new URL(app.origin).hostname
  const host =
    app.activeComputer?.name ??
    (hostname === null
      ? 'No computer'
      : ['localhost', '127.0.0.1', '[::1]'].includes(hostname)
        ? 'This computer'
        : (hostname.split('.')[0] ?? hostname))
  const canCreate = connected && app.session?.supports('session.create') === true
  const canAnswer = connected && app.session?.supports('approval.respond') === true
  const hasArchived = app.sessions.some((session) => session.archived === true)
  const filtered = projectId !== null || query.trim() !== ''
  const ariaOffered = onAria !== undefined && app.session?.supports('aria.open') === true
  const botsOffered = onBots !== undefined && app.botsOffered
  const faces = sortBots(app.bots).slice(0, 3)
  const botsAttention = app.bots.some((bot) => bot.status === 'needs-you')
  const aria = useMemo(
    () => ariaStatus(app.aria ?? null, app.sessions, attention.items),
    [app.aria, app.sessions, attention.items],
  )
  useAttentionSignals(attention.loading ? null : (attention.items?.length ?? 0))
  /** One tap on the list answers a lone approval with the provider's own option. */
  async function answer(sessionId: string, approvalId: string, optionId: string): Promise<void> {
    setAnswerFailure(null)
    try {
      await app.session?.send({ op: 'approval.respond', sessionId, approvalId, optionId })
      tapFeedback()
      await app.refresh()
    } catch (error) {
      setAnswerFailure(error instanceof Error ? error.message : 'The computer refused that.')
    }
  }
  return (
    <div className="relative flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-2 pl-5 pr-2 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <AriWordmark />
        <div className="ml-auto flex min-w-0 items-center">
          <ComputerButton compact />
          {connected && app.session?.supports('usage.allowance') === true && (
            <button
              type="button"
              className="icon-button -mr-2 text-fg-muted"
              aria-label="Usage"
              onClick={() => setUsage(true)}
            >
              <Gauge size={18} />
            </button>
          )}
          <button
            type="button"
            className="icon-button text-fg-muted"
            aria-label="Settings"
            onClick={onSettings}
          >
            <Settings size={18} />
          </button>
        </div>
      </header>
      <ConnectionStrip detail="Agents keep working on the computer" />
      <div
        data-testid="home-scroll"
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(6rem+env(safe-area-inset-bottom))]"
        {...handlers}
      >
        <div
          aria-hidden
          className="flex items-center justify-center overflow-hidden text-fg-subtle"
          style={{ height: app.refreshing ? 36 : pull }}
        >
          <LoaderCircle
            size={18}
            className={app.refreshing ? 'animate-spin' : ''}
            style={{
              transform: `rotate(${pull * 4}deg)`,
              opacity: ready || app.refreshing ? 1 : 0.5,
            }}
          />
        </div>
        <span
          role="status"
          aria-label={`${host}, ${connectionLabel(app.connection)}`}
          className="sr-only"
        >
          {summaryLine(shelves) ?? connectionLabel(app.connection)}
        </span>
        <div className="flex items-center gap-2 px-4 pt-2">
          <label className="flex min-w-0 flex-1 items-center gap-2 rounded-[10px] bg-surface-1 px-3">
            <Search size={15} className="shrink-0 text-fg-subtle" />
            <input
              type="search"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              placeholder="Search sessions"
              aria-label="Search sessions"
              className="h-9 min-w-0 flex-1 bg-transparent placeholder:text-fg-subtle"
            />
          </label>
        </div>
        {projects.length > 1 && (
          <div
            role="group"
            aria-label="Project"
            className="no-scrollbar mt-2.5 flex gap-1.5 overflow-x-auto px-4"
          >
            {[{ id: null, name: 'All' }, ...projects].map((project) => (
              <button
                key={project.id ?? 'all'}
                type="button"
                aria-pressed={projectId === project.id}
                onClick={() => setProjectId(project.id)}
                className="control-chip shrink-0 aria-pressed:bg-fg aria-pressed:text-bg"
              >
                {project.name}
              </button>
            ))}
          </div>
        )}
        {ariaOffered && (
          <button
            type="button"
            aria-label={`Open Aria: ${ariaLine(aria)}`}
            onClick={onAria}
            className="mt-3 flex min-h-14 w-full items-center gap-3 border-y border-border px-5 py-2.5 text-left"
          >
            <AriaMark size={24} state={aria.state} className="shrink-0" />
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium leading-5 tracking-tight">Aria</span>
              <span
                className={`mt-0.5 block truncate text-[13px] leading-[18px] ${aria.attention > 0 ? 'text-warning' : 'text-fg-muted'}`}
              >
                {ariaLine(aria)}
              </span>
            </span>
            <ChevronRight size={15} aria-hidden className="shrink-0 text-fg-subtle" />
          </button>
        )}
        {botsOffered && (
          <button
            type="button"
            aria-label={`Open Bots: ${botsLine(app.bots)}`}
            onClick={onBots}
            className={`flex min-h-14 w-full items-center gap-3 border-b border-border px-5 py-2.5 text-left ${ariaOffered ? '' : 'mt-3 border-t'}`}
          >
            <span aria-hidden className="flex w-6 shrink-0 justify-center">
              {faces.length === 0 ? (
                <span className="size-5 rounded-md border border-dashed border-fg-subtle" />
              ) : (
                <span className="flex -space-x-2.5">
                  {faces.map((bot) => (
                    <BotAvatar
                      key={bot.id}
                      look={bot.look}
                      size={faces.length > 1 ? 18 : 24}
                      mood={moodOf(bot)}
                    />
                  ))}
                </span>
              )}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block text-[15px] font-medium leading-5 tracking-tight">Bots</span>
              <span
                className={`mt-0.5 block truncate text-[13px] leading-[18px] ${botsAttention ? 'text-warning' : 'text-fg-muted'}`}
              >
                {botsLine(app.bots)}
              </span>
            </span>
            <ChevronRight size={15} aria-hidden className="shrink-0 text-fg-subtle" />
          </button>
        )}
        {(attention.failure ?? answerFailure ?? app.error) !== null && (
          <p role="alert" className="error-banner mx-4">
            {attention.failure ?? answerFailure ?? app.error}
          </p>
        )}
        {shelves.length === 0 && (
          <EmptyState
            title={
              filtered ? 'Nothing matches' : !connected ? 'Computer unavailable' : 'No sessions yet'
            }
            detail={
              filtered
                ? 'Try another project or a different search.'
                : !connected
                  ? 'Reconnect to load sessions. Your agents and workspace stay on this computer.'
                  : 'Start one here. The agent works on your computer while you keep an eye on it from your phone.'
            }
            action={
              !filtered && (
                <button
                  type="button"
                  className="primary-button"
                  onClick={onNewSession}
                  disabled={!canCreate}
                >
                  Start a session
                </button>
              )
            }
          />
        )}
        {shelves.map((shelf) => (
          <section key={shelf.id} aria-labelledby={`shelf-${shelf.id}`}>
            <h2 id={`shelf-${shelf.id}`} className="shelf-heading">
              <span className={shelf.id === 'needs-you' ? 'text-warning' : ''}>{shelf.title}</span>
              <span aria-hidden className="-ml-1 tabular-nums">
                {shelf.rows.length}
              </span>
            </h2>
            <ul className="flat-list">
              {shelf.rows.map((row) => (
                <Row
                  key={row.session.id}
                  row={row}
                  stale={!connected}
                  project={
                    projectId === null
                      ? (app.projects.find((entry) => entry.id === row.session.projectId)?.name ??
                        null)
                      : null
                  }
                  onOpen={onOpen}
                  onHold={setActing}
                  {...(canAnswer ? { onAnswer: answer } : {})}
                />
              ))}
            </ul>
          </section>
        ))}
        {hasArchived && (
          <button
            type="button"
            className="mt-4 min-h-11 px-5 text-xs text-fg-subtle"
            onClick={() => setArchived((shown) => !shown)}
          >
            {archived ? 'Hide archived' : 'Show archived'}
          </button>
        )}
      </div>
      <button
        type="button"
        aria-label="New chat"
        onClick={onNewSession}
        disabled={!canCreate}
        className="absolute bottom-[max(1.25rem,env(safe-area-inset-bottom))] right-4 flex size-13 items-center justify-center rounded-full bg-accent text-fg-on-accent shadow-[var(--ari-shadow-2)] disabled:opacity-40"
      >
        <SquarePen size={20} />
      </button>
      {acting !== null && <SessionActions session={acting} onClose={() => setActing(null)} />}
      {usage && <UsageSheet onClose={() => setUsage(false)} />}
    </div>
  )
}

/** "2 need you · 3 running", or nothing when the list is quiet. */
function summaryLine(shelves: ReturnType<typeof shelve>): string | null {
  const count = (id: string): number => shelves.find((shelf) => shelf.id === id)?.rows.length ?? 0
  const waiting = count('needs-you')
  const running = count('working')
  const parts = [
    waiting > 0 ? `${waiting} need${waiting === 1 ? 's' : ''} you` : null,
    running > 0 ? `${running} running` : null,
  ].filter((part) => part !== null)
  return parts.length > 0 ? parts.join(' · ') : null
}

/** What a lone approval is about, in the agent's own argument: the command or the file. */
function subjectOf(approval: RemoteApproval): string | null {
  const payload = parseToolArgs(approval.summaryJson)?.payload
  return payload === undefined ? null : stringArg(payload, SUBJECT_KEYS)
}

const Row = memo(function Row({
  row,
  project,
  stale,
  onOpen,
  onHold,
  onAnswer,
}: {
  row: ShelfRow
  project: string | null
  /** The computer is out of reach: this is the last state it reported. */
  stale: boolean
  onOpen: (sessionId: string) => void
  onHold: (session: ShelfRow['session']) => void
  /** Answers an approval from the list. Absent when the computer cannot take one now. */
  onAnswer?: (sessionId: string, approvalId: string, optionId: string) => Promise<void>
}): ReactNode {
  const { session, ask, agents, parentTitle, state, pending } = row
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false)
  const [answering, setAnswering] = useState(false)
  const cancel = (): void => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  const delegating = agents !== undefined && agents.working > 0
  /** The session's own turn is executing, as opposed to only its agents'. */
  const selfRunning = state === 'running' && isRunning(session)
  const plural = (count: number): string => `${count} agent${count === 1 ? '' : 's'}`
  // The state is a word where the time would be; the line beneath says where and who.
  const word =
    state === 'stalled'
      ? 'Not responding'
      : state === 'failed'
        ? 'Failed'
        : selfRunning
          ? stale
            ? 'Was working'
            : 'Working'
          : null
  const wordTone =
    stale || word === null
      ? 'text-fg-subtle'
      : state === 'failed'
        ? 'text-danger'
        : state === 'running'
          ? 'text-success'
          : 'text-warning'
  const detail = [
    project,
    parentTitle === undefined || ask !== null ? null : `Agent of ${parentTitle || 'a session'}`,
    delegating && !selfRunning ? `${agents.working} of ${plural(agents.total)} working` : null,
    agents === undefined
      ? null
      : selfRunning && delegating
        ? `${plural(agents.working)} working`
        : delegating
          ? null
          : plural(agents.total),
    word !== null ? relativeTime(session.updatedAt) : null,
  ]
    .filter((part) => part !== null)
    .join(' · ')
  // What a running agent is doing, in its own latest words.
  const doing =
    selfRunning && session.lastMessagePreview
      ? session.lastMessagePreview.replace(/\s+/g, ' ').trim()
      : null
  // Only a single approval is safe to answer blind; anything more is read in the session.
  const approval =
    onAnswer !== undefined &&
    pending !== undefined &&
    pending.pendingApprovals.length === 1 &&
    pending.pendingInputs.length === 0
      ? pending.pendingApprovals[0]
      : undefined
  const subject = approval === undefined ? null : subjectOf(approval)
  const allow = approval?.options.find((option) => option.kind === 'allow_once')
  const deny = approval?.options.find((option) => option.kind === 'reject_once')
  const title = session.title || 'Untitled session'
  return (
    <li className="[contain-intrinsic-size:auto_60px] [content-visibility:auto]">
      <button
        type="button"
        aria-label={`Open ${title}`}
        aria-haspopup="menu"
        className="block w-full select-none px-5 py-2.5 text-left [-webkit-touch-callout:none]"
        onClick={() => {
          // A hold has already opened the menu; the release must not also open the session.
          if (held.current) held.current = false
          else onOpen(session.id)
        }}
        onContextMenu={(event) => {
          event.preventDefault()
          cancel()
          onHold(session)
        }}
        onTouchStart={() => {
          held.current = false
          timer.current = setTimeout(() => {
            held.current = true
            onHold(session)
          }, HOLD_MS)
        }}
        onTouchMove={cancel}
        onTouchEnd={cancel}
        onTouchCancel={cancel}
      >
        <span className="flex items-baseline gap-3">
          <span className="min-w-0 flex-1 truncate text-[15px] font-medium leading-[21px] tracking-tight">
            {title}
          </span>
          <span className={`shrink-0 text-xs tabular-nums ${wordTone}`}>
            {word ?? relativeTime(session.updatedAt)}
          </span>
        </span>
        {ask !== null ? (
          <>
            <span className="mt-0.5 line-clamp-2 block text-[13px] leading-[18px] text-fg-muted">
              {parentTitle === undefined ? ask : `Agent of ${parentTitle || 'a session'} · ${ask}`}
            </span>
            {subject !== null && (
              <span className="mt-1 block truncate font-mono text-xs leading-[18px] text-fg-subtle">
                {subject}
              </span>
            )}
          </>
        ) : (
          <span className="mt-0.5 block truncate text-[13px] leading-[18px] text-fg-muted">
            {doing ?? (detail || ' ')}
          </span>
        )}
      </button>
      {approval !== undefined && (allow !== undefined || deny !== undefined) && (
        <div className="flex gap-2 px-5 pb-3">
          {[allow, deny].map(
            (option) =>
              option !== undefined && (
                <button
                  key={option.optionId}
                  type="button"
                  aria-label={`${option.name}: ${title}`}
                  disabled={answering || stale}
                  onClick={() => {
                    if (onAnswer === undefined) return
                    setAnswering(true)
                    void onAnswer(session.id, approval.approvalId, option.optionId).finally(() =>
                      setAnswering(false),
                    )
                  }}
                  className={
                    option === allow
                      ? 'h-8 rounded-lg bg-accent px-3.5 text-[13px] font-medium text-fg-on-accent disabled:opacity-40'
                      : 'h-8 rounded-lg bg-surface-2 px-3.5 text-[13px] font-medium text-fg-muted disabled:opacity-40'
                  }
                >
                  {option.name}
                </button>
              ),
          )}
        </div>
      )}
    </li>
  )
})
