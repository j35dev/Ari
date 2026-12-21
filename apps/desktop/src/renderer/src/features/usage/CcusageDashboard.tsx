import {
  bucketDays,
  daysSince,
  formatRange,
  formatTokens,
  formatUsd,
  modelShares,
  type CcusageReport,
  type Granularity,
} from './parse-ccusage'

/** The heading of a group, as on the settings pages. */
const caption = 'mb-2.5 text-[15px] font-semibold text-fg'

/**
 * Parsed ccusage report rendered for one time window: hero cost, a per-period
 * cost bar chart, token totals, and a model breakdown. Plain CSS — no chart
 * library. Weekly/monthly buckets are derived client-side from the
 * daily rows (same underlying data, no extra ccusage process).
 */
export function CcusageDashboard({
  report,
  granularity,
  since,
}: {
  report: CcusageReport
  granularity: Granularity
  /** Inclusive `YYYY-MM-DD` window start; null shows every recorded day. */
  since: string | null
}) {
  const days = daysSince(report.daily, since)
  const buckets = bucketDays(days, granularity).map(({ key, label, days }) => ({
    key,
    label,
    cost: days.reduce((total, day) => total + day.totalCost, 0),
  }))
  const shares = modelShares(days)

  const sum = (pick: (day: CcusageReport['daily'][number]) => number): number =>
    days.reduce((total, day) => total + pick(day), 0)
  const totalCost = sum((day) => day.totalCost)
  const inputTokens = sum((day) => day.inputTokens)
  const outputTokens = sum((day) => day.outputTokens)
  const cacheRead = sum((day) => day.cacheReadTokens)
  const cacheCreate = sum((day) => day.cacheCreationTokens)
  const processed = inputTokens + outputTokens + cacheRead + cacheCreate

  const maxCost = buckets.reduce((max, { cost }) => Math.max(max, cost), 0.01)
  const range = formatRange(days)

  return (
    <section aria-label="ccusage" className="flex flex-col gap-9 pt-1">
      <div>
        <div className="min-w-0 wrap-anywhere">
          <p className="text-xs text-fg-subtle">{range || 'No recorded usage'}</p>
          <p className="mt-1 text-[40px] font-semibold leading-[1.15] tracking-[-0.02em] tabular-nums text-fg">
            {formatUsd(totalCost)}
          </p>
          <p className="mt-1 text-xs text-fg-subtle">
            {days.length === 1 ? '1 day' : `${days.length} days`} · API estimate
          </p>
        </div>
        <div className="mt-6 min-w-0">
          {buckets.length > 0 ? (
            <>
              <div
                role="img"
                aria-label={`${granularity} cost chart`}
                className="flex h-[150px] items-end border-b border-border"
                style={{ gap: `min(4px, ${20 / buckets.length}%)` }}
              >
                {buckets.map(({ key, label, cost }) => (
                  <div
                    key={key}
                    title={`${label} · ${formatUsd(cost)}`}
                    className="min-w-0 flex-1 rounded-t-[3px] bg-accent/55 transition-colors duration-[var(--ari-dur-fast)] hover:bg-accent motion-reduce:transition-none"
                    style={{ height: `${Math.max((cost / maxCost) * 100, 2)}%` }}
                  />
                ))}
              </div>
              <div className="mt-1.5 flex justify-between gap-3 text-xs tabular-nums text-fg-subtle">
                <span className="truncate">{buckets[0]?.label}</span>
                <span className="truncate">{buckets[buckets.length - 1]?.label}</span>
              </div>
            </>
          ) : (
            <div className="flex h-[150px] items-center justify-center rounded-md border border-dashed border-border text-xs text-fg-subtle">
              No usage in this window
            </div>
          )}
        </div>
      </div>

      <div>
        <h3 className={caption}>Totals</h3>
        <dl className="grid grid-cols-2 gap-x-3 gap-y-4 border-y border-border py-4 sm:grid-cols-3 md:grid-cols-5">
          <Stat label="Processed tokens" value={formatTokens(processed)} />
          <Stat label="Cached input" value={formatTokens(cacheRead)} />
          <Stat label="Uncached input" value={formatTokens(inputTokens)} />
          <Stat label="Output" value={formatTokens(outputTokens)} />
          <Stat label="Cache create" value={formatTokens(cacheCreate)} />
        </dl>
      </div>

      {shares.length > 0 ? (
        <div>
          <h3 className={caption}>Breakdown</h3>
          <div
            role="region"
            aria-label="Model breakdown"
            tabIndex={0}
            className="ari-scroll overflow-x-auto overscroll-x-contain border-b border-border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <table className="w-full min-w-[26rem] text-left text-[13px]">
              <thead>
                <tr className="text-xs text-fg-subtle">
                  <th className="w-full py-2.5 pr-3 font-normal">Model</th>
                  <th className="px-3 py-2.5 text-right font-normal">Cost</th>
                  <th className="px-3 py-2.5 text-right font-normal">Share</th>
                  <th className="py-2.5 pl-3 text-right font-normal">Tokens</th>
                </tr>
              </thead>
              <tbody>
                {shares.map((row) => (
                  <tr key={row.modelName} className="border-t border-border">
                    <td className="max-w-0 py-3 pr-3 text-[13.5px] text-fg">
                      <span className="block truncate" title={row.modelName}>
                        {row.modelName}
                      </span>
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-fg">
                      {formatUsd(row.cost)}
                    </td>
                    <td className="px-3 py-3 text-right tabular-nums text-fg-muted">
                      <span className="flex items-center justify-end gap-2.5">
                        <span
                          aria-hidden
                          className="h-1 w-16 overflow-hidden rounded-full bg-fg/[0.08]"
                        >
                          <span
                            className="block h-full rounded-full bg-accent"
                            style={{ width: `${row.share * 100}%` }}
                          />
                        </span>
                        <span className="w-12">{(row.share * 100).toFixed(1)}%</span>
                      </span>
                    </td>
                    <td className="py-3 pl-3 text-right tabular-nums text-fg-muted">
                      {formatTokens(row.tokens)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </section>
  )
}

/** A number with its caption beneath it; the caption stays first for assistive tech. */
function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex flex-col-reverse">
      <dt className="mt-0.5 text-xs text-fg-subtle">{label}</dt>
      <dd className="text-[15px] font-medium tabular-nums text-fg">{value}</dd>
    </div>
  )
}
