import { CalendarDays, Clock3, RotateCcw, Sparkles } from 'lucide-react'
import type { ProviderAllowance } from '@ari/contracts/rpc'
import type { ResetKind } from '@ari/contracts/usage-reset'
import { groupResets, resetDeadline, resetWords } from '@ari/ui/usage-limits'

const ICONS: Record<ResetKind, typeof Clock3> = {
  session: Clock3,
  weekly: CalendarDays,
  fable: Sparkles,
  full: RotateCcw,
  provider: RotateCcw,
}

const BUTTON =
  'h-6 shrink-0 rounded-md px-2 text-xs transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-40'

/**
 * The resets an account has saved up: what each refills, until when, and a
 * button on the one that would be spent. The provider picks that one, so only
 * the first row offers it.
 */
export function SavedResets({
  row,
  name,
  now,
  confirming,
  armed,
  working,
  notice,
  onAsk,
  onCancel,
  onConfirm,
}: {
  row: ProviderAllowance
  name: string
  now: number
  confirming: boolean
  armed: boolean
  working: boolean
  notice: string | null
  onAsk: () => void
  onCancel: () => void
  onConfirm: () => void
}) {
  const bank = row.resetCredits
  const count = bank?.availableCount ?? 0
  const outcome = notice ? (
    <span role="status" className="shrink-0 text-xs text-fg-subtle">
      {notice}
    </span>
  ) : null
  if (count <= 0) return outcome && <div className="mt-3 flex justify-end">{outcome}</div>
  const groups = groupResets(bank?.credits, count, bank?.nextExpiresAt ?? null)
  return (
    <section aria-label={`${name} saved resets`} className="mt-3 rounded-lg bg-fg/4 px-2.5 py-2">
      <h4 className="flex items-baseline justify-between text-xs text-fg-subtle">
        <span>Saved resets</span>
        <span className="tabular-nums">{count}</span>
      </h4>
      <ul>
        {groups.map((group, index) => {
          const { name: title, effect } = resetWords(group, name)
          const deadline = resetDeadline(group.expiresAt, now)
          const Icon = group.kind ? ICONS[group.kind] : RotateCcw
          const spends = index === 0
          return (
            <li
              key={`${group.kind ?? ''}-${group.title ?? ''}-${group.expiresAt ?? 'open'}`}
              className="mt-2 flex items-start gap-2.5"
            >
              <Icon size={14} aria-hidden="true" className="mt-0.5 shrink-0 text-fg-muted" />
              <div className="min-w-0 flex-1 text-xs">
                <p className="font-medium text-fg">
                  {title}
                  {group.count > 1 ? (
                    <span className="ml-1.5 font-normal tabular-nums text-fg-subtle">
                      ×{group.count}
                    </span>
                  ) : null}
                  {deadline && !(spends && confirming) ? (
                    <span
                      className={`ml-2 font-normal ${deadline.soon ? 'text-warning' : 'text-fg-subtle'}`}
                    >
                      {deadline.text}
                    </span>
                  ) : null}
                </p>
                {spends && confirming ? (
                  <p className="mt-0.5 text-fg-subtle">Use it now?</p>
                ) : effect ? (
                  <p className="mt-0.5 text-fg-subtle">{effect}</p>
                ) : null}
              </div>
              {!spends ? null : outcome ? (
                outcome
              ) : confirming ? (
                // Cancel sits where Use was, so the second click of a double-click lands on it.
                <span className="flex shrink-0 items-center gap-1">
                  <button
                    type="button"
                    aria-label={`Use one ${name} reset`}
                    disabled={working || !armed}
                    onClick={onConfirm}
                    className={`${BUTTON} bg-accent font-medium text-fg-on-accent`}
                  >
                    {working ? 'Using…' : 'Confirm'}
                  </button>
                  <button
                    type="button"
                    aria-label={`Cancel ${name} reset`}
                    onClick={onCancel}
                    className={`${BUTTON} text-fg-subtle hover:bg-fg/6 hover:text-fg`}
                  >
                    Cancel
                  </button>
                </span>
              ) : (
                <button
                  type="button"
                  aria-label={`Use reset for ${name}`}
                  title={groups.length > 1 ? 'This one is used first' : undefined}
                  disabled={working}
                  onClick={onAsk}
                  className={`${BUTTON} bg-fg/8 text-fg hover:bg-fg/12`}
                >
                  Use
                </button>
              )}
            </li>
          )
        })}
      </ul>
    </section>
  )
}
