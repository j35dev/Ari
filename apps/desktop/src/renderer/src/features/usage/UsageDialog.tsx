import { useEffect, useState } from 'react'
import { Dialog } from '@ari/ui/dialog'
import { Skeleton } from '@ari/ui/skeleton'
import { X } from 'lucide-react'
import { iconButton, outlineButton } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import { formatRelativeTime } from '../../shell/relative-time'
import { useClock } from '../../shell/use-clock'
import { CcusageDashboard } from './CcusageDashboard'
import { isoDate, parseCcusageJson, type CcusageReport, type Granularity } from './parse-ccusage'

const GRANULARITIES: { value: Granularity; label: string }[] = [
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]

const RANGES: { value: number | null; label: string }[] = [
  { value: 7, label: '7d' },
  { value: 30, label: '30d' },
  { value: 60, label: '60d' },
  { value: 90, label: '90d' },
  { value: null, label: 'All' },
]

/** Segmented chip row shared by the granularity and range switchers. */
function Segmented<T>({
  label,
  options,
  value,
  onChange,
}: {
  label: string
  options: { value: T; label: string }[]
  value: T
  onChange: (next: T) => void
}) {
  return (
    <div
      role="group"
      aria-label={label}
      className="inline-flex items-center rounded-lg bg-fg/[0.05] p-[3px]"
    >
      {options.map((option) => {
        const active = option.value === value
        return (
          <button
            key={String(option.value)}
            type="button"
            aria-pressed={active}
            onClick={() => onChange(option.value)}
            className={`inline-flex h-6 items-center justify-center whitespace-nowrap rounded-md px-2.5 text-[13px] transition-colors duration-[var(--ari-dur-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring motion-reduce:transition-none ${
              active ? 'bg-surface-3 text-fg shadow-1' : 'text-fg-subtle hover:text-fg'
            }`}
          >
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

/** "Updated just now", "Updated 5m ago", or the day once it is over a week old. */
function UpdatedAt({ at }: { at: number }) {
  const age = useClock((now) => formatRelativeTime(at, now))
  if (age === 'now') return 'Updated just now'
  return /^\d+[mhd]$/.test(age) ? `Updated ${age} ago` : `Updated ${age}`
}

export function UsageDialog({
  open,
  onOpenChange,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
}) {
  // Keep the last report on hand so reopening can show it while checking for updates.
  const [report, setReport] = useState<{ data: CcusageReport; at: number | null } | null>(null)
  const [updating, setUpdating] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const [granularity, setGranularity] = useState<Granularity>('daily')
  const [rangeDays, setRangeDays] = useState<number | null>(30)

  useEffect(() => {
    if (!open) return
    let cancelled = false
    let current = false
    setError(null)
    setUpdating(true)
    // The last report on disk shows at once, unless the current one is already here.
    void rpc
      .invoke('usage.ccusage', { saved: true })
      .then((result) => {
        if (cancelled || current || !result.ok) return
        const data = parseCcusageJson(result.output)
        if (data !== null) setReport({ data, at: result.at })
      })
      .catch(() => undefined)
    void rpc
      .invoke('usage.ccusage', { subcommand: 'daily' })
      .then((result) => {
        if (cancelled) return
        if (!result.ok) {
          setError(result.error ?? 'Could not load usage.')
          return
        }
        const data = parseCcusageJson(result.output)
        if (data === null) {
          setError('ccusage returned data Ari could not read.')
          return
        }
        current = true
        setReport({ data, at: result.at })
      })
      .catch(() => {
        if (!cancelled) setError('Could not load usage.')
      })
      .finally(() => {
        if (!cancelled) setUpdating(false)
      })
    return () => {
      cancelled = true
    }
  }, [open, attempt])

  const since =
    rangeDays === null ? null : isoDate(new Date(Date.now() - rangeDays * 24 * 60 * 60 * 1000))

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <Dialog.Content size="lg" className="w-[min(800px,94vw)]! bg-bg!">
        <header className="flex shrink-0 items-start justify-between gap-3 px-4 pb-3 pt-5 sm:px-7">
          <div className="min-w-0">
            <Dialog.Title className="text-[22px]! leading-7 tracking-[-0.02em]">
              Your usage
            </Dialog.Title>
            <Dialog.Description className="mt-1">
              Token counts and estimated API costs from local agent transcripts.
            </Dialog.Description>
            <p role="status" className="mt-1 min-h-4 text-xs tabular-nums text-fg-subtle">
              {report === null &&
                updating &&
                'Reading your agent history. The first time can take a while.'}
              {report !== null && report.at !== null && <UpdatedAt at={report.at} />}
              {report !== null && updating && (
                <span className="motion-safe:animate-pulse"> · Updating…</span>
              )}
            </p>
          </div>
          <Dialog.Close aria-label="Close usage" className={iconButton}>
            <X size={16} strokeWidth={1.7} aria-hidden />
          </Dialog.Close>
        </header>

        <div className="ari-scroll min-h-0 flex-1 overflow-x-hidden overflow-y-auto overscroll-contain bg-bg px-4 pb-7 pt-4 [scrollbar-gutter:stable] sm:px-7">
          <div className="mb-4 flex flex-wrap items-center justify-between gap-2">
            <Segmented
              label="Granularity"
              options={GRANULARITIES}
              value={granularity}
              onChange={setGranularity}
            />
            <Segmented
              label="Time window"
              options={RANGES}
              value={rangeDays}
              onChange={setRangeDays}
            />
          </div>
          <div className="flex min-w-0 flex-col gap-3">
            {report === null && error === null && (
              <div role="status" aria-label="Loading usage" className="flex flex-col gap-8 pt-1">
                <div className="flex flex-col gap-2.5">
                  <Skeleton h={12} w={150} />
                  <Skeleton h={38} w={190} />
                </div>
                <Skeleton h={150} />
                <Skeleton h={44} />
              </div>
            )}
            {error !== null && (
              <div className="flex flex-wrap items-center gap-3">
                <p role="alert" className="text-[13px] text-danger">
                  {error} {report !== null && 'Showing the last report.'}
                </p>
                <button
                  type="button"
                  className={outlineButton}
                  onClick={() => setAttempt((n) => n + 1)}
                >
                  Retry
                </button>
              </div>
            )}
            {report !== null && (
              <CcusageDashboard report={report.data} granularity={granularity} since={since} />
            )}
          </div>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
