import { createContext, useContext, type CSSProperties, type ReactNode } from 'react'
import { GitBranch, Monitor } from 'lucide-react'

/** Compact token formatting for the meter: 200K, 1M, 12.5K, 999. */
export function formatCompactTokens(n: number): string {
  if (n < 1000) return String(n)
  // Rounded first, so 3,982 reads 4K and 999,960 reads 1M, never 4.0K or 1000K.
  const k = Number((n / 1000).toFixed(1))
  return k < 1000 ? `${k}K` : `${Number((n / 1_000_000).toFixed(1))}M`
}

const METER_WARN_PCT = 75
const METER_DANGER_PCT = 90

/** The meter's tone is the one functional colour in the line: it means "act". */
export function contextTone(pct: number | null): 'accent' | 'warning' | 'danger' {
  if (pct !== null && pct >= METER_DANGER_PCT) return 'danger'
  if (pct !== null && pct >= METER_WARN_PCT) return 'warning'
  return 'accent'
}

/**
 * Context-window meter, beside the composer's microphone: a small ring for
 * the share of the window in use, the counts behind it in the tooltip and the
 * accessible name. Without a known window it shows the used count instead —
 * the denominator is the provider's own reading, else the session model's
 * catalog hint, and inventing one would make the ring lie about headroom.
 */
export function ContextMeter({
  used,
  contextWindow,
}: {
  used: number
  contextWindow: number | null
}) {
  const pct =
    contextWindow !== null && contextWindow > 0
      ? Math.min(100, Math.round((used / contextWindow) * 100))
      : null
  const tone = contextTone(pct)
  const label =
    contextWindow !== null
      ? `Context: ${formatCompactTokens(used)} of ${formatCompactTokens(contextWindow)} tokens (${pct}%)`
      : `Context: ${formatCompactTokens(used)} tokens`
  return (
    <span
      role="img"
      aria-label={label}
      title={label}
      className="flex h-7 shrink-0 items-center justify-center px-1.5 text-[11.5px] tabular-nums text-fg-subtle"
    >
      {pct !== null ? (
        // A custom property, not a width: a fresh reading retargets the ring
        // without laying the line out again (see session-canvas.css).
        <span
          aria-hidden="true"
          className="ari-status-capsule-fill"
          data-tone={tone === 'accent' ? undefined : tone}
          style={{ '--ari-context-fill': pct } as CSSProperties}
        />
      ) : (
        formatCompactTokens(used)
      )}
    </span>
  )
}

function Divider() {
  return (
    <span aria-hidden="true" className="ari-status-divider h-3 w-px shrink-0 bg-border-strong" />
  )
}

export interface SessionStatusCapsuleProps {
  /**
   * The computer running the session ("This PC", or a host with its state);
   * null where there is only one computer to name.
   */
  machine: string | null
  /** The session's checkout, from the cheap Git summary; null when unknown. */
  branch: string | null
  /** Uncommitted lines against HEAD; absent when the summary carries none. */
  additions?: number
  deletions?: number
  /** Session totals, summed over every `usage.recorded`. */
  inputTokens: number
  cachedInputTokens: number
  outputTokens: number
  /** Blank welcome canvas: the line belongs to a conversation, not the intro. */
  hidden: boolean
}

/**
 * The session's status as one plain line under the composer: where the work sits (branch and uncommitted
 * lines), what the session has spent, and at the right how much of that was
 * served from cache. The context ring lives in the composer itself.
 *
 * Every figure is a cumulative total or a latest-reading snapshot — never a
 * live stopwatch; a running turn's time belongs to the transcript. It is
 * display-only, so it never enters the tab order, and it carries no live
 * region — streamed readings would otherwise be announced as they arrive.
 */
export function SessionStatusCapsule({
  machine,
  branch,
  additions,
  deletions,
  inputTokens,
  cachedInputTokens,
  outputTokens,
  hidden,
}: SessionStatusCapsuleProps) {
  if (hidden) return null
  const segments: ReactNode[] = []
  if (machine !== null) {
    segments.push(
      <span
        key="machine"
        className="flex min-w-0 shrink items-center gap-1.5 text-fg-muted"
        title={`Running on ${machine}`}
      >
        <Monitor size={12} strokeWidth={2} aria-hidden className="shrink-0" />
        <span className="truncate">{machine}</span>
      </span>,
    )
  }
  const changed = additions !== undefined && deletions !== undefined && additions + deletions > 0
  if (branch !== null || changed) {
    segments.push(
      <span key="git" className="flex min-w-0 items-center gap-3">
        {branch !== null ? (
          <span className="flex min-w-0 items-center gap-1.5 text-fg-muted" title={branch}>
            <GitBranch size={12} strokeWidth={2} aria-hidden className="shrink-0" />
            <span className="truncate">{branch}</span>
          </span>
        ) : null}
        {changed ? (
          <span
            className="ari-status-capsule-lines flex shrink-0 gap-1"
            title={`Uncommitted: ${additions} line${additions === 1 ? '' : 's'} added, ${deletions} removed`}
          >
            <span className="text-success">+{additions.toLocaleString('en-US')}</span>
            <span className="text-danger">−{deletions.toLocaleString('en-US')}</span>
          </span>
        ) : null}
      </span>,
    )
  }
  // Some agents report a context reading but no token totals.
  if (inputTokens + outputTokens > 0) {
    segments.push(
      <span key="tokens" className="ari-status-capsule-tokens flex shrink-0 items-center gap-3">
        <span
          title={`Input tokens this session: ${inputTokens.toLocaleString('en-US')}${
            cachedInputTokens > 0
              ? ` (${cachedInputTokens.toLocaleString('en-US')} read from cache)`
              : ''
          }`}
        >
          ↑ {formatCompactTokens(inputTokens)}
        </span>
        <span title={`Output tokens this session: ${outputTokens.toLocaleString('en-US')}`}>
          ↓ {formatCompactTokens(outputTokens)}
        </span>
      </span>,
    )
  }
  const cachedPct =
    inputTokens > 0 && cachedInputTokens > 0
      ? Math.min(100, Math.round((cachedInputTokens / inputTokens) * 100))
      : null
  // The line keeps its height while empty: the branch arrives a moment after the
  // session does, and the composer above must not jump to make room for it.
  if (segments.length === 0 && cachedPct === null) return <div className="h-8" />

  const body: ReactNode[] = []
  for (const [i, segment] of segments.entries()) {
    if (i > 0) body.push(<Divider key={`divider-${i}`} />)
    body.push(segment)
  }

  return (
    <div className="ari-status-capsule flex h-8 items-center gap-3 whitespace-nowrap px-4 text-[12px] tabular-nums text-fg-subtle">
      {body}
      {cachedPct !== null ? (
        <span
          className="ari-status-capsule-cached ms-auto shrink-0"
          title={`${cachedInputTokens.toLocaleString('en-US')} of ${inputTokens.toLocaleString('en-US')} input tokens read from cache`}
        >
          {cachedPct}% cached
        </span>
      ) : null}
    </div>
  )
}

/** Everything the composer's status tab and context ring read. */
export interface SessionStatus extends SessionStatusCapsuleProps {
  /** The provider's latest context reading; null until it sends one. */
  context: { usedTokens: number } | null
  /** Provider window, else the session model's catalog hint. */
  contextWindow: number | null
}

/**
 * Carries the session's figures past the composer, whose element is built
 * once and kept: a fresh token reading re-renders the tab and the ring that
 * read this, never the editor around them.
 */
export const SessionStatusContext = createContext<SessionStatus | null>(null)

function SessionStatusTab() {
  const status = useContext(SessionStatusContext)
  return status === null ? null : <SessionStatusCapsule {...status} />
}

/** Shown from the first context reading: a reading means a conversation exists. */
function SessionContextMeter() {
  const status = useContext(SessionStatusContext)
  if (status === null || status.context === null) return null
  return <ContextMeter used={status.context.usedTokens} contextWindow={status.contextWindow} />
}

/** Constant elements, so handing them to the composer never changes its props. */
export const SESSION_STATUS_TAB = <SessionStatusTab />
export const SESSION_CONTEXT_METER = <SessionContextMeter />
