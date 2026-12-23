import { useEffect, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import { Popover } from '@ari/ui/popover'
import { driverKindSchema } from '@ari/contracts/common'
import type { DriverKind } from '@ari/contracts/common'
import type { ProviderAllowance, ResetCreditOutcome } from '@ari/contracts/rpc'
import {
  headlineLimit,
  limitLevel,
  limitName,
  resetTime,
  timeLeft,
  type LimitLevel,
} from '@ari/ui/usage-limits'
import { AccountSwitch } from '../providers/AccountSwitch'
import { SavedResets } from './SavedResets'
import { useProviderAllowance } from './use-provider-allowance'

const OUTCOME_TEXT: Record<ResetCreditOutcome, string> = {
  reset: 'Applied',
  nothingToReset: 'Not limited',
  noCredit: 'None left',
  alreadyRedeemed: 'Already used',
}

/** Outlasts a double-click, so its second click cannot reach an enabled Confirm. */
const CONFIRM_ARM_MS = 600
const OUTCOME_SHOWN_MS = 4_000

const NAMES: Record<string, string> = {
  claude: 'Claude',
  codex: 'Codex',
  grok: 'Grok',
  opencode: 'OpenCode',
  pi: 'Pi',
  hermes: 'Hermes',
  qoder: 'Qoder',
  muse: 'Muse Code',
  antigravity: 'Antigravity',
  'ari-core': 'Ari Core',
}

function ago(at: number, now: number): string {
  return now - at < 60_000 ? 'just now' : `${Math.floor((now - at) / 60_000)}m ago`
}

function stale(row: ProviderAllowance | undefined, now: number): boolean {
  return (
    !!row &&
    row.windows.length > 0 &&
    (row.status === 'error' ||
      (row.updatedAt !== null && now - row.updatedAt > 90_000) ||
      row.windows.some((window) => window.resetsAt !== null && window.resetsAt <= now))
  )
}

const LEVEL_TEXT: Record<LimitLevel, string> = {
  calm: 'text-fg-muted',
  near: 'text-warning',
  critical: 'text-danger',
}
const LEVEL_BAR: Record<LimitLevel, string> = {
  // Not the accent: in a red or amber theme a healthy limit would look like a warning.
  calm: 'bg-fg/60',
  near: 'bg-warning',
  critical: 'bg-danger',
}

/** One ring of the pill's gauge, filled clockwise from the top. */
function Ring({ radius, used, tone }: { radius: number; used: number; tone: string }) {
  const circle = {
    cx: 8,
    cy: 8,
    r: radius,
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 1.75,
  }
  return (
    <g className={tone}>
      <circle {...circle} opacity="0.2" />
      {used > 0 ? (
        <circle
          {...circle}
          pathLength="100"
          strokeDasharray={`${Math.min(100, used)} 100`}
          strokeLinecap="round"
          transform="rotate(-90 8 8)"
        />
      ) : null}
    </g>
  )
}

/** One limit: how much is used, and which reset gives it back, when. */
function LimitRow({
  window,
  provider,
  outdated,
  now,
}: {
  window: ProviderAllowance['windows'][number]
  provider: string
  outdated: boolean
  now: number
}) {
  const name = limitName(window.label)
  const level = limitLevel(window.usedPercent)
  const reset = resetTime(window, now)
  return (
    <div className="mt-3 text-xs">
      <div className="flex items-baseline justify-between gap-3">
        <span className="min-w-0 truncate text-fg">
          {name.title}
          {name.scope ? <span className="ml-1.5 text-fg-subtle">{name.scope}</span> : null}
        </span>
        <span
          className={`shrink-0 tabular-nums ${outdated ? 'text-fg-subtle' : level === 'calm' ? 'text-fg-muted' : LEVEL_TEXT[level]}`}
        >
          {Math.round(window.usedPercent)}% used
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${provider} ${window.label} used`}
        aria-valuenow={window.usedPercent}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-fg/10"
      >
        <div
          className={`h-full rounded-full ${outdated ? 'bg-fg-subtle' : LEVEL_BAR[level]}`}
          style={{ width: `${window.usedPercent}%` }}
        />
      </div>
      <p className="mt-1.5 flex items-baseline justify-between gap-3 text-fg-subtle">
        <span className="min-w-0">
          <span className="mr-1 text-fg-muted">{name.reset}</span> {reset.when}
        </span>
        {reset.left ? <span className="shrink-0 tabular-nums">{reset.left}</span> : null}
      </p>
    </div>
  )
}

/** The account switch for one usage row; rows carry their kind as a plain string. */
function UsageAccountSwitch({ kind, onSwitched }: { kind: string; onSwitched: () => void }) {
  const parsed = driverKindSchema.safeParse(kind)
  if (!parsed.success) return null
  return <AccountSwitch kind={parsed.data} name={NAMES[kind] ?? kind} onSwitched={onSwitched} />
}

/** Always-visible account allowance for the session, with all installed providers one click away. */
export function ProviderUsagePill({
  sessionId,
  kind,
}: {
  sessionId: string | null
  kind: DriverKind
}) {
  const { rows, refreshing, checking, error, checkedAt, refresh, consumeReset } =
    useProviderAllowance(sessionId, kind)
  const [open, setOpen] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [confirm, setConfirm] = useState<{ kind: string; armed: boolean } | null>(null)
  const [workingKind, setWorkingKind] = useState<string | null>(null)
  const [notice, setNotice] = useState<{ kind: string; text: string; failed: boolean } | null>(null)
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])
  // A finished pass moves the clock, or "checked just now" waits for the tick.
  useEffect(() => {
    if (checkedAt !== null) setNow(Date.now())
  }, [checkedAt])
  useEffect(() => {
    if (!confirm || confirm.armed) return
    const timer = setTimeout(() => setConfirm({ ...confirm, armed: true }), CONFIRM_ARM_MS)
    return () => clearTimeout(timer)
  }, [confirm])
  useEffect(() => {
    if (!notice || notice.failed) return
    const timer = setTimeout(() => setNotice(null), OUTCOME_SHOWN_MS)
    return () => clearTimeout(timer)
  }, [notice])
  const selected = rows.find((row) => row.kind === kind)
  const primary = headlineLimit(selected?.windows ?? [])
  const used = primary ? Math.round(primary.usedPercent) : null
  const outdated = stale(selected, now)
  const banked = selected?.resetCredits?.availableCount ?? 0
  const label = NAMES[kind] ?? kind
  // The chat's own provider leads; those with nothing to show close the list.
  const rank = (row: ProviderAllowance): number =>
    row.kind === kind
      ? 0
      : row.windows.length > 0 || (row.resetCredits?.availableCount ?? 0) > 0
        ? 1
        : 2
  const shown = [...rows].sort((a, b) => rank(a) - rank(b))

  async function useReset(row: ProviderAllowance) {
    const parsed = driverKindSchema.safeParse(row.kind)
    if (!parsed.success) return
    setWorkingKind(row.kind)
    setNotice(null)
    const result = await consumeReset(parsed.data, row.resetCredits?.nextCreditId)
    setNotice({
      kind: row.kind,
      text: result.ok ? OUTCOME_TEXT[result.value] : result.error,
      failed: !result.ok,
    })
    setConfirm((current) => (current?.kind === row.kind ? null : current))
    setWorkingKind(null)
  }
  const toneOf = (percent: number): string =>
    outdated ? 'text-fg-subtle' : LEVEL_TEXT[limitLevel(percent)]
  // The 5-hour limit inside, the longer one around it, whichever is in words.
  const everyday = (selected?.windows ?? []).filter((window) => !window.label.includes(' · '))
  const inner = headlineLimit(everyday.map((window) => ({ ...window, usedPercent: 0 })))?.label
  const rings = everyday
    .filter((window) => window.label === inner)
    .concat(everyday.filter((window) => window.label !== inner))
    .slice(0, 2)
  const near = !outdated && primary !== undefined && limitLevel(primary.usedPercent) !== 'calm'
  const comesBack =
    near && primary.resetsAt !== null && primary.resetsAt > now
      ? timeLeft(primary.resetsAt - now)
      : null

  return (
    <div className="min-w-0" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <Popover
        open={open}
        onOpenChange={(next) => {
          setOpen(next)
          if (next) void refresh()
          else {
            setConfirm(null)
            setNotice(null)
          }
        }}
      >
        <Popover.Trigger
          aria-label={`${label} usage: ${used === null ? 'unavailable' : `${primary?.label} ${used}% used${outdated ? ', stale' : ''}`}${banked > 0 ? `, ${banked} banked ${banked === 1 ? 'reset' : 'resets'}` : ''}`}
          title={outdated ? 'Last known usage; awaiting a fresh reading' : undefined}
          className="flex h-7 min-w-0 max-w-full items-center gap-2 rounded-md px-2 text-[12.5px] text-fg-subtle transition-colors hover:bg-fg/6 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
        >
          <svg viewBox="0 0 16 16" className="size-4 shrink-0" aria-hidden="true">
            {(rings.length > 0 ? rings.map((window) => window.usedPercent) : [0]).map(
              (percent, index, all) => (
                <Ring
                  key={index}
                  radius={all.length === 1 ? 6 : index === 0 ? 3.5 : 6.75}
                  used={percent}
                  tone={toneOf(percent)}
                />
              ),
            )}
          </svg>
          <span className="hidden truncate @[72rem]:inline">{label}</span>
          {primary ? (
            <span
              className={`flex items-baseline gap-1 tabular-nums ${outdated ? 'opacity-60' : ''}`}
            >
              <span>{limitName(primary.label).short}</span>
              <span
                className={near ? LEVEL_TEXT[limitLevel(primary.usedPercent)] : 'text-fg-muted'}
              >
                {used}%
              </span>
              {comesBack ? (
                <span className="hidden whitespace-nowrap @[56rem]:inline">
                  resets in {comesBack}
                </span>
              ) : null}
            </span>
          ) : (
            <span>{refreshing && !selected?.checkedAt ? '…' : '—'}</span>
          )}
        </Popover.Trigger>
        <Popover.Content
          align="end"
          aria-label="Provider usage"
          className="w-80 max-w-[calc(100vw-24px)] !p-0"
        >
          <div className="flex items-center gap-2 px-3.5 pb-1 pt-2.5">
            <span className="text-[13px] font-medium text-fg">Usage</span>
            <p
              aria-live="polite"
              title="Refreshes every minute"
              className="min-w-0 flex-1 truncate text-right text-xs text-fg-subtle"
            >
              {refreshing
                ? 'Refreshing…'
                : checkedAt === null
                  ? ''
                  : `Checked ${ago(checkedAt, now)}`}
            </p>
            <button
              type="button"
              aria-label="Refresh usage"
              aria-busy={refreshing || undefined}
              disabled={refreshing}
              onClick={() => void refresh()}
              className="rounded p-1 text-fg-subtle hover:text-fg focus-visible:ring-2 focus-visible:ring-accent-ring disabled:text-fg-muted"
            >
              <RefreshCw
                size={12}
                aria-hidden="true"
                className={refreshing ? 'animate-spin motion-reduce:animate-none' : undefined}
              />
            </button>
          </div>
          <div className="max-h-[min(70vh,560px)] overflow-y-auto px-3.5 pb-1">
            {shown.map((row) => {
              const name = NAMES[row.kind] ?? row.kind
              const old = stale(row, now)
              const quiet = row.windows.length === 0
              const state = checking.includes(row.kind)
                ? 'Checking…'
                : quiet
                  ? !row.checkedAt && refreshing
                    ? 'Checking…'
                    : row.status === 'error'
                      ? 'Could not read'
                      : 'Not reported'
                  : old
                    ? row.updatedAt === null
                      ? 'Out of date'
                      : `From ${ago(row.updatedAt, now)}`
                    : null
              return (
                <section
                  key={row.kind}
                  aria-label={`${name} usage`}
                  className="border-b border-border py-3 last:border-0"
                >
                  <div className="flex items-baseline justify-between gap-2 text-xs">
                    <h3
                      className={
                        row.kind === kind || !quiet ? 'font-medium text-fg' : 'text-fg-muted'
                      }
                    >
                      {name}
                      {row.kind === kind ? (
                        <span className="ml-1.5 font-normal text-fg-subtle">this chat</span>
                      ) : null}
                    </h3>
                    {state ? (
                      <span className="text-fg-subtle" title={quiet ? row.detail : undefined}>
                        {state}
                      </span>
                    ) : null}
                  </div>
                  <UsageAccountSwitch kind={row.kind} onSwitched={() => void refresh()} />
                  {row.windows.map((window) => (
                    <LimitRow
                      key={window.label}
                      window={window}
                      provider={name}
                      outdated={old}
                      now={now}
                    />
                  ))}
                  <SavedResets
                    row={row}
                    name={name}
                    now={now}
                    confirming={confirm?.kind === row.kind}
                    armed={confirm?.armed === true}
                    working={workingKind === row.kind}
                    notice={notice?.kind === row.kind && !notice.failed ? notice.text : null}
                    onAsk={() => {
                      setConfirm({ kind: row.kind, armed: false })
                      setNotice(null)
                    }}
                    onCancel={() => setConfirm(null)}
                    onConfirm={() => void useReset(row)}
                  />
                  {notice?.kind === row.kind && notice.failed ? (
                    <p role="status" className="mt-2 text-xs text-fg-muted">
                      {notice.text}
                    </p>
                  ) : null}
                  {row.status === 'error' ? (
                    <p className="mt-2 text-xs text-fg-subtle">
                      Could not refresh. Trying again by itself.
                    </p>
                  ) : null}
                </section>
              )
            })}
            {!rows.length ? (
              <p className="py-3 text-xs text-fg-subtle">
                {refreshing ? 'Checking providers…' : 'No providers detected'}
              </p>
            ) : null}
            {error ? (
              <p role="status" className="py-2 text-xs text-fg-muted">
                Could not refresh providers.
              </p>
            ) : null}
          </div>
        </Popover.Content>
      </Popover>
    </div>
  )
}
