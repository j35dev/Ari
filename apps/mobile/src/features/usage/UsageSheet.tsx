import { useEffect, useState, type ReactNode } from 'react'
import { RefreshCw } from 'lucide-react'
import type { RemoteAllowance } from '@ari/contracts/remote'
import type { ResetChoice } from '@ari/contracts/usage-reset'
import { LEVEL_BAR, LEVEL_TEXT } from '@ari/ui/usage-gauge'
import { limitLevel, limitName, resetTime } from '@ari/ui/usage-limits'
import { providerName } from '../../components/ModelPicker'
import { BottomSheet } from '../../components/ui'
import { relativeTime } from '../../lib/format'
import { useAllowance } from '../../lib/use-allowance'
import { SavedResets } from './SavedResets'

function stale(row: RemoteAllowance, now: number): boolean {
  return (
    row.status === 'error' ||
    row.windows.some((window) => window.resetsAt !== null && window.resetsAt <= now)
  )
}

function names(kinds: string[]): string {
  return kinds.map(providerName).join(', ')
}

/** One limit: how much is used, and which reset gives it back, when. */
function Limit({
  window,
  provider,
  old,
  now,
}: {
  window: RemoteAllowance['windows'][number]
  provider: string
  old: boolean
  now: number
}): ReactNode {
  const name = limitName(window.label)
  const level = limitLevel(window.usedPercent)
  const reset = resetTime(window, now)
  return (
    <div className="mt-4">
      <div className="flex items-baseline justify-between gap-3 text-[15px]">
        <span className="min-w-0 truncate">
          {name.title}
          {name.scope !== null && <span className="ml-1.5 text-fg-subtle">{name.scope}</span>}
        </span>
        <span
          className={`shrink-0 tabular-nums ${old ? 'text-fg-subtle' : level === 'calm' ? 'text-fg-muted' : LEVEL_TEXT[level]}`}
        >
          {Math.round(window.usedPercent)}% used
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${provider} ${window.label} used`}
        aria-valuenow={Math.round(window.usedPercent)}
        aria-valuemin={0}
        aria-valuemax={100}
        className="mt-2 h-2 overflow-hidden rounded-full bg-fg/10"
      >
        <div
          className={`h-full rounded-full ${old ? 'bg-fg-subtle' : LEVEL_BAR[level]}`}
          style={{ width: `${window.usedPercent}%` }}
        />
      </div>
      <p className="mt-2 flex items-baseline justify-between gap-3 text-[14px] text-fg-subtle">
        <span className="min-w-0">
          <span className="mr-1 text-fg-muted">{name.reset}</span> {reset.when}
        </span>
        {reset.left !== null && <span className="shrink-0 tabular-nums">{reset.left}</span>}
      </p>
    </div>
  )
}

/**
 * Every installed provider's account allowance, the open session's provider
 * first, with the two things to do about a limit: run the provider as another
 * of its accounts, and spend a saved reset. Both happen on the computer.
 */
export function UsageSheet({
  current,
  onClose,
}: {
  current?: string
  onClose: () => void
}): ReactNode {
  const { kinds, rows, accounts, refreshing, canRedeem, refresh, switchAccount, redeem } =
    useAllowance()
  const [now, setNow] = useState(Date.now)
  /** The provider an action is running for; one at a time keeps the sheet honest. */
  const [working, setWorking] = useState<string | null>(null)
  /** The reset that is one tap from being spent. */
  const [confirming, setConfirming] = useState<{ kind: string; reset: string } | null>(null)
  const [notes, setNotes] = useState<Record<string, { ok: boolean; text: string }>>({})
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 15_000)
    return () => clearInterval(timer)
  }, [])

  const note = (kind: string, value: { ok: boolean; text: string } | null): void =>
    setNotes((previous) => {
      const next = { ...previous }
      if (value === null) delete next[kind]
      else next[kind] = value
      return next
    })

  const use = async (kind: string, accountId: string): Promise<void> => {
    setWorking(kind)
    setConfirming(null)
    note(kind, null)
    const problem = await switchAccount(kind, accountId)
    if (problem !== null) note(kind, { ok: false, text: problem })
    setWorking(null)
  }

  const spend = async (kind: string, reset?: ResetChoice): Promise<void> => {
    setWorking(kind)
    setConfirming(null)
    note(kind, await redeem(kind, reset))
    setWorking(null)
  }

  const ordered = [...kinds].sort((a, b) => Number(b === current) - Number(a === current))
  // A provider with a choice of accounts is never hidden: the account in use
  // may be the one with nothing to show, and this is where to leave it.
  const quiet = ordered.filter((kind) => {
    const row = rows[kind]
    return (
      row !== undefined &&
      row.windows.length === 0 &&
      row.bankedResets === 0 &&
      accounts[kind] === undefined
    )
  })
  const unread = quiet.filter((kind) => rows[kind]?.status === 'error')
  const unreported = quiet.filter((kind) => rows[kind]?.status !== 'error')
  return (
    <BottomSheet title="Usage" onClose={onClose}>
      <div className="-mt-2 flex items-center justify-between gap-3 text-[14px] text-fg-subtle">
        <span>{refreshing ? 'Checking your computer…' : 'Updates every minute'}</span>
        <button
          type="button"
          className="icon-button -mr-1.5 text-fg-muted"
          aria-label="Refresh usage"
          disabled={refreshing}
          onClick={() => void refresh()}
        >
          <RefreshCw size={16} className={refreshing ? 'animate-spin' : ''} />
        </button>
      </div>
      <div className="divide-y divide-border">
        {ordered.map((kind) => {
          const row = rows[kind]
          const name = providerName(kind)
          const list = accounts[kind]
          // In its own place, so the list does not jump when a slow provider answers.
          if (row === undefined)
            return (
              <p key={kind} role="status" className="py-4 text-sm text-fg-muted">
                Checking {name}…
              </p>
            )
          if (quiet.includes(kind)) return null
          const old = stale(row, now)
          const active = list?.find((account) => account.active)
          const busy = working !== null
          return (
            <section key={row.driverKind} aria-label={`${name} usage`} className="py-4">
              <div className="flex items-baseline justify-between gap-3">
                <h3 className="text-[17px] font-semibold tracking-tight">
                  {name}
                  {row.driverKind === current && (
                    <span className="ml-2 text-[14px] font-normal tracking-normal text-fg-subtle">
                      this chat
                    </span>
                  )}
                </h3>
                {old && (
                  <span className="shrink-0 text-[14px] text-fg-subtle">
                    {row.updatedAt === null
                      ? 'Out of date'
                      : `Out of date · ${relativeTime(row.updatedAt, now)}`}
                  </span>
                )}
              </div>
              {list !== undefined && (
                <>
                  <div
                    role="group"
                    aria-label={`${name} account`}
                    className="mt-2.5 flex flex-wrap gap-1"
                  >
                    {list.map((account) => (
                      <button
                        key={account.id}
                        type="button"
                        aria-pressed={account.active}
                        disabled={busy}
                        onClick={() => {
                          if (!account.active) void use(kind, account.id)
                        }}
                        className={`relative h-9 rounded-xl px-3.5 text-[15px] after:absolute after:-inset-y-1 after:inset-x-0 disabled:opacity-40 ${account.active ? 'bg-fg/[0.09] font-medium text-fg' : 'text-fg-muted'}`}
                      >
                        {account.label}
                      </button>
                    ))}
                  </div>
                  {active?.signedIn === false && (
                    <p className="mt-2 text-[14px] text-warning">
                      {active.label} is not signed in. Sign it in on your computer, or use another
                      account.
                    </p>
                  )}
                </>
              )}
              {row.windows.map((window) => (
                <Limit key={window.label} window={window} provider={name} old={old} now={now} />
              ))}
              {row.windows.length === 0 && working !== kind && (
                <p className="mt-3 text-[14px] text-fg-subtle">
                  No usage reported for this account.
                </p>
              )}
              {working === kind && (
                <p role="status" className="mt-3 text-[14px] text-fg-muted">
                  Working on your computer…
                </p>
              )}
              {row.bankedResets > 0 && (
                <SavedResets
                  row={row}
                  name={name}
                  now={now}
                  canUse={canRedeem}
                  confirming={confirming?.kind === kind ? confirming.reset : null}
                  disabled={busy}
                  onAsk={(reset) => {
                    note(kind, null)
                    setConfirming({ kind, reset })
                  }}
                  onCancel={() => setConfirming(null)}
                  onConfirm={(reset) => void spend(kind, reset)}
                />
              )}
              {notes[kind] !== undefined && (
                <p
                  role="status"
                  className={`mt-3 text-[14px] ${notes[kind].ok ? 'text-fg-muted' : 'text-danger'}`}
                >
                  {notes[kind].text}
                </p>
              )}
            </section>
          )
        })}
      </div>
      {kinds.length === 0 && (
        <p className="py-3 text-sm text-fg-muted">No providers found on your computer.</p>
      )}
      {unread.length > 0 && (
        <p role="status" className="py-2 text-[14px] text-fg-subtle">
          Could not read {names(unread)}. Trying again shortly.
        </p>
      )}
      {unreported.length > 0 && (
        <p className="py-2 text-[14px] text-fg-subtle">No usage reported by {names(unreported)}.</p>
      )}
    </BottomSheet>
  )
}
