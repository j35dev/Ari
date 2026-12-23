import { lazy, Suspense, useEffect, useState, type ReactNode } from 'react'
import { Gauge } from 'lucide-react'
import type { RemoteAllowance } from '@ari/contracts/remote'
import { LEVEL_TEXT, UsageGauge } from '@ari/ui/usage-gauge'
import { headlineLimit, limitLevel } from '@ari/ui/usage-limits'
import { providerName } from '../../components/ModelPicker'
import { useApp } from '../../lib/app-state'

const UsageSheet = lazy(async () => {
  const module = await import('./UsageSheet')
  return { default: module.UsageSheet }
})

/** Each reading has the computer ask the agent, so one is good for this long. */
const FRESH_MS = 60_000
/** Kept between visits to Home, so the pill never empties and fills again. */
const readings = new Map<string, { row: RemoteAllowance; at: number }>()

/**
 * How much of the default agent's nearest limit is used, always in view on
 * Home; every agent's limits are one tap away.
 */
export function UsagePill({ active }: { active: boolean }): ReactNode {
  const { session, catalog, connection, origin } = useApp()
  const [open, setOpen] = useState(false)
  const [, setRead] = useState(0)
  const offered = session?.supports('usage.allowance') === true
  const kind =
    catalog?.defaults?.driverKind ??
    catalog?.providers.find((entry) => entry.available !== false)?.driverKind ??
    null
  const key = `${origin ?? ''}:${kind ?? ''}`
  const connected = connection === 'connected'
  useEffect(() => {
    // The sheet reads for itself, and what it did may have changed the numbers.
    if (!active || !offered || !connected || open || session === null || kind === null) return
    let closed = false
    const read = async (): Promise<void> => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - (readings.get(key)?.at ?? -Infinity) < FRESH_MS) return
      try {
        const row = await session.query<RemoteAllowance | null>('usage.allowance', {
          driverKind: kind,
        })
        if (row === null || !Array.isArray(row.windows)) return
        readings.set(key, { row, at: Date.now() })
        if (!closed) setRead((count) => count + 1)
      } catch (error) {
        console.warn('Ari could not read provider usage', error)
      }
    }
    void read()
    const timer = setInterval(() => void read(), FRESH_MS / 4)
    return () => {
      closed = true
      clearInterval(timer)
    }
  }, [active, offered, connected, open, session, kind, key])
  if (!offered) return null
  const row = readings.get(key)?.row
  const limit = headlineLimit(row?.windows ?? [])
  const old = row?.status === 'error' || !connected
  const used = limit === undefined ? null : Math.round(limit.usedPercent)
  const level = limit === undefined ? 'calm' : limitLevel(limit.usedPercent)
  return (
    <>
      <button
        type="button"
        aria-haspopup="dialog"
        aria-label={
          used === null || kind === null
            ? 'Usage'
            : `Usage: ${providerName(kind)}, ${used}% of ${limit?.label} used`
        }
        className="relative mr-0.5 flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-surface-2 pl-2 pr-2.5 text-[13px] font-medium tabular-nums text-fg-muted after:absolute after:-inset-y-1.5 after:inset-x-0"
        onClick={() => {
          setOpen(true)
          if (row !== undefined) readings.set(key, { row, at: -Infinity })
        }}
      >
        {row === undefined || used === null ? (
          <>
            <Gauge size={16} strokeWidth={1.9} aria-hidden />
            Usage
          </>
        ) : (
          <>
            <UsageGauge windows={row.windows} outdated={old} className="size-[17px]" />
            <span className={old || level === 'calm' ? '' : LEVEL_TEXT[level]}>{used}%</span>
          </>
        )}
      </button>
      {open && (
        <Suspense fallback={null}>
          <UsageSheet
            {...(kind === null ? {} : { current: kind })}
            onClose={() => setOpen(false)}
          />
        </Suspense>
      )}
    </>
  )
}
