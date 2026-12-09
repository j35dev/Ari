import { useEffect, useState } from 'react'
import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'
import { driverLabel } from '../composer/agent-mark'
import { ModelSelector } from '../composer/ModelSelector'
import { hasProviderLogo, ProviderLogo } from '../composer/provider-logo'
import { EffortChip } from '../session/SessionView'
import { TextPicker } from '../session/TextPicker'

type Catalog = RpcResults['providers.models']

let catalog: Promise<Catalog> | null = null

/** The model catalog the composer's picker reads, fetched once for every label on screen. */
function loadCatalog(): Promise<Catalog> {
  catalog ??= rpc.invoke('providers.models').catch(() => {
    catalog = null
    return [] as Catalog
  })
  return catalog
}

/** Test seam: forget the cached catalog. */
export function resetModelCatalog(): void {
  catalog = null
}

/** A model's display name, falling back to the provider's name while the catalog loads. */
export function useModelLabel(driverKind: DriverKind, modelId: string | null): string {
  const [rows, setRows] = useState<Catalog>([])
  useEffect(() => {
    let live = true
    void loadCatalog().then((next) => {
      if (live) setRows(next)
    })
    return () => {
      live = false
    }
  }, [])
  if (modelId === null) return driverLabel(driverKind)
  const found = rows
    .find((row) => row.kind === driverKind)
    ?.models.find((model) => model.id === modelId || model.aliases?.includes(modelId))
  return found?.label ?? modelId.replace(/^[^:]+:/, '')
}

/** The provider's mark and the model's name: a bot's brain in one glance. */
export function ModelBadge({
  driverKind,
  modelId,
}: {
  driverKind: DriverKind
  modelId: string | null
}) {
  const label = useModelLabel(driverKind, modelId)
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5">
      {hasProviderLogo(driverKind) ? <ProviderLogo kind={driverKind} size={12} /> : null}
      <span className="truncate">{label}</span>
    </span>
  )
}

export const PERMISSION_OPTIONS: { value: PermissionMode; label: string; hint: string }[] = [
  { value: 'ask', label: 'Asks first', hint: 'Confirms every edit and command' },
  { value: 'allow-edits', label: 'Edits', hint: 'Edits freely; asks before commands' },
  { value: 'full', label: 'Full access', hint: 'Runs everything without asking' },
]

export interface Brain {
  driverKind: DriverKind
  modelId: string | null
  effort: string | null
  permissionMode: PermissionMode
}

/**
 * The three choices that make a bot's brain, as the composer's own pickers:
 * model (any provider), effort (whatever that model offers) and permissions.
 */
export function BrainPickers({
  brain,
  onChange,
  permissions = true,
}: {
  brain: Brain
  onChange: (patch: Partial<Brain>) => void
  /** The profile draws permissions as its own segmented row. */
  permissions?: boolean
}) {
  return (
    <>
      <ModelSelector
        driverKind={brain.driverKind}
        modelId={brain.modelId}
        onChange={(next) =>
          onChange({
            ...next,
            // One provider's effort levels mean nothing to another.
            ...(next.driverKind !== brain.driverKind ? { effort: null } : {}),
          })
        }
      />
      <EffortChip
        driverKind={brain.driverKind}
        modelId={brain.modelId}
        effort={brain.effort}
        onChange={(effort) => onChange({ effort })}
      />
      {permissions ? (
        <TextPicker
          label="Permissions"
          value={brain.permissionMode}
          options={PERMISSION_OPTIONS}
          onChange={(value) => onChange({ permissionMode: value as PermissionMode })}
        />
      ) : null}
    </>
  )
}
