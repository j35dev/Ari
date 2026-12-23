import { useEffect, useState, type ReactNode } from 'react'
import type { RemoteAllowance } from '@ari/contracts/remote'
import { LEVEL_TEXT, UsageGauge } from '@ari/ui/usage-gauge'
import { headlineLimit, limitLevel, limitName } from '@ari/ui/usage-limits'
import { useApp } from '../../lib/app-state'

/** One provider's limits on a menu row: the desktop's usage pill, read once as the menu opens. */
export function UsageGlance({ kind }: { kind: string }): ReactNode {
  const { session } = useApp()
  const [row, setRow] = useState<RemoteAllowance | null>(null)
  useEffect(() => {
    let closed = false
    session?.query<RemoteAllowance | null>('usage.allowance', { driverKind: kind }).then(
      (next) => {
        if (!closed) setRow(next)
      },
      // The row still opens the sheet, which says what went wrong.
      (error: unknown) => console.warn('Ari could not read provider usage', error),
    )
    return () => {
      closed = true
    }
  }, [session, kind])
  const limit = headlineLimit(row?.windows ?? [])
  if (row === null || limit === undefined) return null
  const level = limitLevel(limit.usedPercent)
  const old = row.status === 'error'
  return (
    <span className="flex items-center gap-2 tabular-nums">
      <UsageGauge windows={row.windows} outdated={old} className="size-[18px]" />
      <span>
        {limitName(limit.label).short}{' '}
        <span className={old || level === 'calm' ? 'text-fg-muted' : LEVEL_TEXT[level]}>
          {Math.round(limit.usedPercent)}%
        </span>
      </span>
    </span>
  )
}
