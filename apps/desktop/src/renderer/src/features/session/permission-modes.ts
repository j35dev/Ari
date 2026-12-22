import type { PermissionMode } from '@ari/contracts/common'
import { sentenceCase } from './TextPicker'

export const PERMISSION_MODES: readonly { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'ask', label: 'Ask', hint: 'Confirm every edit and command' },
  { value: 'allow-edits', label: 'Edits', hint: 'Auto-approve edits; ask before commands' },
  { value: 'full', label: 'Full access', hint: 'Approve everything automatically' },
]

export const DEFAULT_PERMISSION_MODE_ENTRY = PERMISSION_MODES[0] as (typeof PERMISSION_MODES)[number]

/** A permission mode the harness advertised over ACP, mapped to Ari's enum. */
export interface DiscoveredModeOption {
  id: string
  label: string
  description?: string
  ariMode: PermissionMode
  current?: boolean
}

/** One picker row: an Ari mode, labeled by the harness's native mode when known. */
export interface ModeEntry {
  value: PermissionMode
  label: string
  hint: string
  /** Advertised mode id this row represents; absent for Ari's own vocabulary. */
  nativeId?: string
  /** True when the harness reported this native mode as its current one. */
  nativeCurrent?: boolean
}

/** Ari maps a harness's plan mode to `ask`, whose hint would describe the wrong thing. */
function isPlanMode(option: DiscoveredModeOption): boolean {
  return /^plan\b/i.test(option.label) || /^plan\b/i.test(option.id)
}

/**
 * Picker rows for a session's permission mode: per Ari mode, the harness's own
 * modes (codex `yolo`, claude `bypassPermissions`, antigravity `accept-edits`)
 * when the probe classified any, otherwise Ari's generic label. Harnesses that
 * omit a native full-auto mode (Antigravity, OpenCode) still keep Ari's `Full
 * access` row, because Ari enforces `full` itself on top of the agent.
 */
export function modeEntries(discovered: readonly DiscoveredModeOption[]): ModeEntry[] {
  const entries: ModeEntry[] = []
  for (const fallback of PERMISSION_MODES) {
    const native = discovered.filter((o) => o.ariMode === fallback.value)
    if (native.length === 0) {
      entries.push(fallback)
      continue
    }
    for (const option of native) {
      entries.push({
        value: fallback.value,
        label: sentenceCase(option.label),
        hint:
          option.description ??
          (isPlanMode(option) ? 'Look around and propose a plan; change nothing' : fallback.hint),
        nativeId: option.id,
        nativeCurrent: option.current === true,
      })
    }
  }
  return entries
}

/** Unique picker option value distinguishing native ids from Ari fallbacks. */
export function modeEntryKey(entry: ModeEntry): string {
  return entry.nativeId !== undefined ? `native:${entry.nativeId}` : `ari:${entry.value}`
}

/** Resolves the active row for a saved Ari mode, preferring an explicit native choice. */
export function selectedModeEntry(
  entries: readonly ModeEntry[],
  mode: PermissionMode,
  nativeModeId?: string | null,
): ModeEntry {
  return (
    (nativeModeId
      ? entries.find((entry) => entry.nativeId === nativeModeId && entry.value === mode)
      : undefined) ??
    entries.find((entry) => entry.value === mode && entry.nativeCurrent === true) ??
    entries.find((entry) => entry.value === mode) ??
    PERMISSION_MODES.find((entry) => entry.value === mode) ??
    DEFAULT_PERMISSION_MODE_ENTRY
  )
}
