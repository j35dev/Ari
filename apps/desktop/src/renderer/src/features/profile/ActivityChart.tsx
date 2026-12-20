import { useMemo, useState } from 'react'

/** One day: its total, and what it was made of, for the line under the chart. */
export interface ChartDay {
  date: string
  total: number
  parts: readonly (readonly [label: string, count: number])[]
}

const CELL = 11
const WEEKS = 53
const LEFT = 24
const TOP = 16
/** Each day is a rounded square with a gap around it; busier days take a stronger shade. */
const GAP = 2
const SIZE = CELL - GAP
const OPACITY = [0.08, 0.3, 0.52, 0.76, 1] as const
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

function dateKey(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0')
  return `${String(d.getFullYear())}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function plural(count: number, [one, many]: readonly [string, string]): string {
  return `${count.toLocaleString()} ${count === 1 ? one : many}`
}

/** Levels 1–4 split the busy days into quarters, so one huge day does not wash out the rest. */
export function levels(totals: readonly number[]): (total: number) => number {
  const busy = totals.filter((total) => total > 0).sort((a, b) => a - b)
  const at = (q: number) => busy[Math.min(busy.length - 1, Math.floor(q * busy.length))] ?? 0
  const [a, b, c] = [at(0.25), at(0.5), at(0.75)]
  const most = busy.at(-1) ?? 0
  // The busiest day always takes the strongest shade, even when there are only a few.
  return (total) =>
    total <= 0 ? 0 : total >= most ? 4 : total <= a ? 1 : total <= b ? 2 : total <= c ? 3 : 4
}

/** The longest run of busy days, and the one reaching today (or yesterday, if today is still quiet). */
export function streaks(busy: ReadonlySet<string>, today: Date): { current: number; best: number } {
  let best = 0
  let run = 0
  const day = new Date(today)
  day.setDate(day.getDate() - WEEKS * 7)
  for (; day <= today; day.setDate(day.getDate() + 1)) {
    run = busy.has(dateKey(day)) ? run + 1 : 0
    best = Math.max(best, run)
  }
  let current = 0
  const back = new Date(today)
  if (!busy.has(dateKey(back))) back.setDate(back.getDate() - 1)
  while (busy.has(dateKey(back))) {
    current++
    back.setDate(back.getDate() - 1)
  }
  return { current, best }
}

/** A year of days as squares, a week to a column, shaded by how much happened. */
export function ActivityChart({
  days,
  noun,
  today = new Date(),
}: {
  days: readonly ChartDay[]
  /** What a day's total counts, singular and plural. */
  noun: readonly [string, string]
  today?: Date
}) {
  const [hover, setHover] = useState<string | null>(null)
  const byDate = useMemo(() => new Map(days.map((day) => [day.date, day])), [days])
  const level = useMemo(() => levels(days.map((day) => day.total)), [days])

  const end = new Date(today.getFullYear(), today.getMonth(), today.getDate())
  // Columns run Monday to Sunday; the last one holds today.
  const start = new Date(end)
  start.setDate(start.getDate() - ((end.getDay() + 6) % 7) - (WEEKS - 1) * 7)

  const cells: { key: string; x: number; y: number; total: number }[] = []
  const months: { x: number; label: string }[] = []
  let lastMonth = -1
  for (let week = 0; week < WEEKS; week++) {
    for (let weekday = 0; weekday < 7; weekday++) {
      const day = new Date(start)
      day.setDate(start.getDate() + week * 7 + weekday)
      if (day > end) break
      if (weekday === 0 && day.getMonth() !== lastMonth) {
        if (week < WEEKS - 2)
          months.push({ x: LEFT + week * CELL, label: MONTHS[day.getMonth()] ?? '' })
        lastMonth = day.getMonth()
      }
      const key = dateKey(day)
      cells.push({
        key,
        x: LEFT + week * CELL,
        y: TOP + weekday * CELL,
        total: byDate.get(key)?.total ?? 0,
      })
    }
  }

  const shown = cells.filter((cell) => cell.total > 0)
  const total = shown.reduce((sum, cell) => sum + cell.total, 0)
  const { current, best } = streaks(new Set(shown.map((cell) => cell.key)), end)
  const top = shown.reduce<(typeof shown)[number] | null>(
    (most, cell) => (most === null || cell.total > most.total ? cell : most),
    null,
  )
  const hovered = hover ? byDate.get(hover) : undefined
  const label = (key: string) =>
    new Date(`${key}T12:00:00`).toLocaleDateString(undefined, {
      weekday: 'short',
      month: 'short',
      day: 'numeric',
    })

  return (
    <div className="min-w-0">
      <div className="mb-2 flex flex-wrap items-baseline gap-x-4 gap-y-1 text-[12.5px] text-fg-subtle">
        <span>
          <span className="text-[15px] font-semibold tabular-nums text-fg">
            {total.toLocaleString()}
          </span>{' '}
          {total === 1 ? noun[0] : noun[1]} in the last year
        </span>
        <span>
          <span className="tabular-nums text-fg">{current}</span>-day streak
        </span>
        <span>
          Longest <span className="tabular-nums text-fg">{best}</span>
        </span>
      </div>
      <svg
        role="img"
        aria-label={`${plural(total, noun)} in the last year`}
        viewBox={`0 0 ${String(LEFT + WEEKS * CELL)} ${String(TOP + 7 * CELL)}`}
        className="block w-full text-accent"
        onMouseLeave={() => setHover(null)}
      >
        {months.map((month) => (
          <text key={month.x} x={month.x} y={10} className="fill-fg-subtle text-[9px]">
            {month.label}
          </text>
        ))}
        {['Mon', 'Wed', 'Fri'].map((name, index) => (
          <text
            key={name}
            x={0}
            y={TOP + (index * 2 + 0.5) * CELL + 3}
            className="fill-fg-subtle text-[9px]"
          >
            {name}
          </text>
        ))}
        {cells.map((cell) => {
          const l = level(cell.total)
          return (
            <g key={cell.key} onMouseEnter={() => setHover(cell.key)}>
              {/* A full-size target, so the gaps between days still count as the day. */}
              <rect x={cell.x} y={cell.y} width={CELL} height={CELL} fill="transparent" />
              <rect
                x={cell.x + GAP / 2}
                y={cell.y + GAP / 2}
                width={SIZE}
                height={SIZE}
                rx={2}
                fill={l === 0 ? 'var(--color-fg)' : 'currentColor'}
                opacity={OPACITY[l]}
              />
              {hover === cell.key ? (
                <rect
                  x={cell.x + GAP / 2 - 0.5}
                  y={cell.y + GAP / 2 - 0.5}
                  width={SIZE + 1}
                  height={SIZE + 1}
                  rx={2.5}
                  fill="none"
                  stroke="var(--color-fg)"
                  strokeOpacity={0.6}
                  strokeWidth={1}
                />
              ) : null}
            </g>
          )
        })}
      </svg>
      <div className="mt-1.5 flex min-h-5 items-center gap-3 text-[12px] text-fg-subtle">
        <span className="min-w-0 flex-1 truncate">
          {hover ? (
            <>
              <span className="text-fg">{label(hover)}</span>
              {' · '}
              {hovered && hovered.total > 0
                ? hovered.parts
                    .filter(([, count]) => count > 0)
                    .map(([name, count]) => `${count.toLocaleString()} ${name}`)
                    .join(', ')
                : 'Nothing'}
            </>
          ) : top ? (
            <>
              Busiest day <span className="text-fg">{label(top.key)}</span> ·{' '}
              {plural(top.total, noun)}
            </>
          ) : (
            'Nothing yet. Days fill in as you work.'
          )}
        </span>
        <span className="flex shrink-0 items-center gap-1" aria-hidden>
          Less
          <svg width={5 * CELL} height={CELL} className="text-accent">
            {OPACITY.map((opacity, l) => (
              <rect
                key={opacity}
                x={l * CELL + GAP / 2}
                y={GAP / 2}
                width={SIZE}
                height={SIZE}
                rx={2}
                fill={l === 0 ? 'var(--color-fg)' : 'currentColor'}
                opacity={opacity}
              />
            ))}
          </svg>
          More
        </span>
      </div>
    </div>
  )
}
