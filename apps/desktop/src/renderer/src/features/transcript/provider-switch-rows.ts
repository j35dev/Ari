import { rowTurnId } from './groupBlocks'
import type { ProviderSwitch, ProviderSwitchRow, TranscriptRow } from './types'

/**
 * A switch during a turn belongs after that turn's output, before the next prompt.
 * One whose turn is among older messages still on their way waits for them.
 */
export function insertProviderSwitchRows(
  rows: TranscriptRow[],
  switches: readonly ProviderSwitch[],
  loadingEarlier = false,
): TranscriptRow[] {
  if (switches.length === 0) return rows
  const groups = new Map<number, ProviderSwitchRow[]>()
  for (const change of switches) {
    let target: number | null =
      change.afterMessageId === null && change.afterTurnId === null ? -1 : rows.length - 1
    if (loadingEarlier) target = null
    let messageTarget: number | null = null
    for (let i = rows.length - 1; i >= 0; i--) {
      const row = rows[i]!
      if (row.kind === 'delegation' || row.kind === 'provider-switch') continue
      if (change.afterTurnId !== null && rowTurnId(row) === change.afterTurnId) {
        target = i
        messageTarget = null
        break
      }
      const keys =
        row.kind === 'tool-group'
          ? row.blocks.map((block) => block.key)
          : row.kind === 'subagent'
            ? [row.call.key]
            : [row.key]
      if (
        messageTarget === null &&
        change.afterMessageId !== null &&
        keys.some((key) => key.startsWith(`${change.afterMessageId}#`))
      )
        messageTarget = i
    }
    if (messageTarget !== null) target = messageTarget
    if (target === null) continue
    // Delegation rows follow their owning transcript row, including when a
    // final activity burst is the turn's last output.
    while (rows[target + 1]?.kind === 'delegation') target++
    const group = groups.get(target) ?? []
    group.push({ kind: 'provider-switch', key: `provider-switch:${change.seq}`, switch: change })
    groups.set(target, group)
  }
  return [
    ...(groups.get(-1) ?? []),
    ...rows.flatMap((row, index) => [row, ...(groups.get(index) ?? [])]),
  ]
}
