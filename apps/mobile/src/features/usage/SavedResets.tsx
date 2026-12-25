import { CalendarDays, Clock3, RotateCcw, Sparkles, type LucideIcon } from 'lucide-react'
import type { ReactNode } from 'react'
import type { RemoteAllowance } from '@ari/contracts/remote'
import type { ResetChoice, ResetKind } from '@ari/contracts/usage-reset'
import { groupResets, resetDeadline, resetKey, resetWords } from '@ari/ui/usage-limits'

const ICONS: Record<ResetKind, LucideIcon> = {
  session: Clock3,
  weekly: CalendarDays,
  fable: Sparkles,
  full: RotateCcw,
  provider: RotateCcw,
}

/**
 * The resets an account has saved up: what each refills, until when, and a
 * button to use it. Where the provider picks which one is spent, only that one,
 * the first, offers it.
 */
export function SavedResets({
  row,
  name,
  now,
  canUse,
  confirming,
  disabled,
  onAsk,
  onCancel,
  onConfirm,
}: {
  row: RemoteAllowance
  name: string
  now: number
  /** False on a desktop too old to spend one for a phone. */
  canUse: boolean
  /** The key of the reset being confirmed. */
  confirming: string | null
  disabled: boolean
  onAsk: (reset: string) => void
  onCancel: () => void
  /** Without a choice, the provider's next one is spent. */
  onConfirm: (reset?: ResetChoice) => void
}): ReactNode {
  const groups = groupResets(row.resets, row.bankedResets)
  return (
    <section
      aria-label={`${name} saved resets`}
      className="mt-5 rounded-2xl bg-fg/[0.045] px-4 py-3.5"
    >
      <h4 className="flex items-baseline justify-between text-[14px] text-fg-subtle">
        <span>Saved resets</span>
        <span className="tabular-nums">{row.bankedResets}</span>
      </h4>
      <ul>
        {groups.map((group, index) => {
          const words = resetWords(group, name)
          const deadline = resetDeadline(group.expiresAt, now)
          const Icon = group.kind === undefined ? RotateCcw : ICONS[group.kind]
          const spends = canUse && (index === 0 || group.pick === true)
          const key = resetKey(group)
          const asking = confirming === key
          return (
            <li key={key}>
              <div className="mt-3 flex items-center gap-3">
                <Icon size={18} strokeWidth={1.8} aria-hidden className="shrink-0 text-fg-muted" />
                <div className="min-w-0 flex-1">
                  <p className="text-[15px] font-medium">
                    {words.name}
                    {group.count > 1 && (
                      <span className="ml-1.5 font-normal tabular-nums text-fg-subtle">
                        ×{group.count}
                      </span>
                    )}
                  </p>
                  {words.effect !== null && (
                    <p className="mt-0.5 text-[14px] text-fg-subtle">{words.effect}</p>
                  )}
                  {deadline !== null && (
                    <p
                      className={`mt-0.5 text-[14px] ${deadline.soon ? 'text-warning' : 'text-fg-subtle'}`}
                    >
                      {deadline.text}
                    </p>
                  )}
                </div>
                {spends && !asking && (
                  <button
                    type="button"
                    className="min-h-11 shrink-0 rounded-xl bg-fg/[0.08] px-4 text-[15px] font-medium disabled:opacity-40"
                    disabled={disabled}
                    aria-label={`Use ${words.name} for ${name}`}
                    onClick={() => onAsk(key)}
                  >
                    Use
                  </button>
                )}
              </div>
              {spends && asking && (
                <div className="mb-1 mt-3">
                  <p className="text-[14px] text-fg-muted">
                    Use it now? This cannot be taken back.
                  </p>
                  <div className="mt-3 flex gap-2">
                    <button
                      type="button"
                      className="secondary-button min-h-11 flex-1"
                      onClick={onCancel}
                    >
                      Cancel
                    </button>
                    <button
                      type="button"
                      className="primary-button flex-1"
                      onClick={() =>
                        onConfirm(
                          group.pick === true
                            ? {
                                expiresAt: group.expiresAt,
                                ...(group.kind === undefined ? {} : { kind: group.kind }),
                              }
                            : undefined,
                        )
                      }
                    >
                      Use reset
                    </button>
                  </div>
                </div>
              )}
            </li>
          )
        })}
      </ul>
      {!canUse && (
        <p className="mt-3 text-[14px] text-fg-subtle">You can use these on your computer.</p>
      )}
    </section>
  )
}
