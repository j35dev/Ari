import { useState, type ReactNode } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import type { RemoteEffortOption, RemoteModelCatalog } from '@ari/contracts/remote'
import { useApp } from '../lib/app-state'
import { BottomSheet, SearchField } from './ui'

const names: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  grok: 'Grok',
  pi: 'Pi',
  hermes: 'Hermes',
  qoder: 'Qoder',
  muse: 'Muse Code',
  antigravity: 'Antigravity',
  'ari-core': 'Ari Core',
}

/** A provider as the user knows it; an id this build has no name for stays visible. */
export function providerName(driverKind: string): string {
  return names[driverKind] ?? driverKind
}

/** Human labels come from the desktop catalog; unknown IDs remain visible. */
export function modelSelectionLabel(
  catalog: RemoteModelCatalog | null,
  driverKind: string,
  modelId: string,
): string {
  if (!driverKind) {
    const defaults = catalog?.defaults
    if (!defaults?.driverKind) return 'Same as your computer'
    const model = catalog?.providers
      .find((entry) => entry.driverKind === defaults.driverKind)
      ?.models.find((entry) => entry.id === defaults.modelId)
    return `Same as your computer, ${model?.label ?? names[defaults.driverKind] ?? defaults.driverKind}`
  }
  const provider = catalog?.providers.find((entry) => entry.driverKind === driverKind)
  const model = provider?.models.find((entry) => entry.id === modelId)
  return `${names[driverKind] ?? driverKind}, ${model?.label ?? (modelId || 'Default model')}`
}

/** A session's chip: the model alone, or the provider when the session uses its default. */
export function modelChipLabel(
  catalog: RemoteModelCatalog | null,
  driverKind: string,
  modelId: string,
): string {
  if (!modelId) return names[driverKind] ?? driverKind
  const provider = catalog?.providers.find((entry) => entry.driverKind === driverKind)
  return provider?.models.find((entry) => entry.id === modelId)?.label ?? modelId
}

/** A list shorter than this is read at a glance and needs no search. */
const SEARCH_FROM = 8

/** One menu for the model and how hard it thinks, for a new session or the current one. */
export function ModelPicker({
  driverKind,
  modelId,
  fixedProvider = false,
  efforts,
  locked,
  onSelect,
  onClose,
}: {
  driverKind: string
  modelId: string
  fixedProvider?: boolean
  /** The current model's levels; choosing one applies at once and leaves the menu open. */
  efforts?: {
    options: readonly RemoteEffortOption[]
    selected: string | null
    onSelect: (effort: string) => void
  }
  /** Why the model cannot change now. */
  locked?: string
  onSelect: (driverKind: string, modelId: string) => void
  onClose: () => void
}): ReactNode {
  const app = useApp()
  const [providerId, setProviderId] = useState(
    driverKind || app.catalog?.defaults?.driverKind || app.catalog?.providers[0]?.driverKind || '',
  )
  const [query, setQuery] = useState('')
  const [failure, setFailure] = useState<string | null>(null)
  const provider = app.catalog?.providers.find((entry) => entry.driverKind === providerId)
  const available = provider !== undefined && provider.available !== false
  const needle = query.trim().toLowerCase()
  const models = (provider?.models ?? []).filter((model) =>
    `${model.label} ${model.id} ${(model.aliases ?? []).join(' ')}`.toLowerCase().includes(needle),
  )
  const choose = (nextDriver: string, nextModel: string): void => {
    onSelect(nextDriver, nextModel)
    onClose()
  }
  const all = provider?.models ?? []
  const level = efforts?.options.find((option) => option.id === efforts.selected)
  return (
    <BottomSheet title={fixedProvider ? 'Model' : 'Agent and model'} onClose={onClose}>
      {efforts !== undefined && efforts.options.length > 0 && (
        <section aria-label="Effort" className="pb-5">
          <h3 className="pb-2 text-[13px] text-fg-muted">Effort</h3>
          <div className="flex rounded-[14px] bg-surface-2 p-1">
            {efforts.options.map((option) => (
              <button
                key={option.id}
                type="button"
                aria-pressed={option.id === efforts.selected}
                onClick={() => efforts.onSelect(option.id)}
                className="min-h-11 min-w-0 flex-1 truncate rounded-[10px] px-1 text-[14px] text-fg-muted aria-pressed:bg-surface-3 aria-pressed:font-medium aria-pressed:text-fg"
              >
                {option.label}
              </button>
            ))}
          </div>
          {level?.description !== undefined && (
            <p className="pt-2 text-[13px] text-fg-subtle">{level.description}</p>
          )}
        </section>
      )}
      {locked !== undefined ? (
        <p role="status" className="pb-5 text-[14px] text-fg-muted">
          {locked}
        </p>
      ) : (
        <>
          {!fixedProvider && (
            <div
              role="group"
              aria-label="Agents on your computer"
              className="no-scrollbar -mx-5 mb-1 flex gap-1 overflow-x-auto px-5"
            >
              {app.catalog?.providers.map((entry) => (
                <button
                  key={entry.driverKind}
                  type="button"
                  aria-pressed={providerId === entry.driverKind}
                  onClick={() => {
                    setProviderId(entry.driverKind)
                    setQuery('')
                  }}
                  className={`min-h-11 shrink-0 rounded-[12px] px-3.5 text-[14px] ${providerId === entry.driverKind ? 'bg-surface-2 font-medium text-fg' : 'text-fg-muted'} ${entry.available === false ? 'opacity-50' : ''}`}
                >
                  {names[entry.driverKind] ?? entry.driverKind}
                </button>
              ))}
            </div>
          )}
          {all.length >= SEARCH_FROM && (
            <div className="sticky top-0 z-10 bg-bg py-2">
              <SearchField
                value={query}
                onChange={setQuery}
                placeholder="Find a model"
                label="Search models"
              />
            </div>
          )}
          {!available ? (
            <p role="status" className="py-4 text-[14px] leading-relaxed text-fg-muted">
              {provider?.reason ??
                'No agent is ready on your computer. Open Ari there, then Settings, to set one up.'}
            </p>
          ) : (
            <ul>
              {!needle && !fixedProvider && app.catalog?.defaults?.driverKind != null && (
                <Choice
                  label="Same as your computer"
                  detail={modelSelectionLabel(
                    app.catalog,
                    app.catalog.defaults.driverKind,
                    app.catalog.defaults.modelId ?? '',
                  )}
                  chosen={driverKind === ''}
                  onPress={() => choose('', '')}
                />
              )}
              {!needle && (
                <Choice
                  label={`${providerName(providerId)}’s own choice`}
                  chosen={driverKind === providerId && modelId === ''}
                  onPress={() => choose(providerId, '')}
                />
              )}
              {models.map((model) => (
                <Choice
                  key={model.id}
                  label={model.label}
                  {...(sameLabel(all, model) ? { detail: model.id } : {})}
                  chosen={driverKind === providerId && modelId === model.id}
                  onPress={() => choose(providerId, model.id)}
                />
              ))}
            </ul>
          )}
          {available && models.length === 0 && needle && (
            <p className="py-4 text-[14px] text-fg-muted">No model by that name.</p>
          )}
        </>
      )}
      {locked === undefined && (
        <>
          {failure !== null && (
            <p role="alert" className="error-banner">
              {failure}
            </p>
          )}
          <button
            type="button"
            className="mt-2 flex min-h-11 items-center gap-2 text-[13px] text-fg-subtle"
            disabled={app.refreshing}
            onClick={() => {
              setFailure(null)
              void app
                .refresh()
                .catch((error: unknown) =>
                  setFailure(
                    error instanceof Error ? error.message : 'Could not read the list again.',
                  ),
                )
            }}
          >
            <RefreshCw size={13} className={app.refreshing ? 'animate-spin' : ''} />
            {app.refreshing ? 'Reading the list…' : 'Refresh the list'}
          </button>
        </>
      )}
    </BottomSheet>
  )
}

/** Two models can share a name; only then does the id help tell them apart. */
function sameLabel(
  models: readonly { id: string; label: string }[],
  model: { id: string; label: string },
): boolean {
  return models.some((other) => other.id !== model.id && other.label === model.label)
}

function Choice({
  label,
  detail,
  chosen,
  onPress,
}: {
  label: string
  detail?: string
  chosen: boolean
  onPress: () => void
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        aria-pressed={chosen}
        className="flex min-h-[52px] w-full items-center gap-3 py-2 text-left"
        onClick={onPress}
      >
        <span className="min-w-0 flex-1">
          <span className="block break-words text-[16px]">{label}</span>
          {detail !== undefined && (
            <span className="mt-0.5 block truncate text-[13px] text-fg-subtle">{detail}</span>
          )}
        </span>
        {chosen && <Check size={18} aria-hidden className="shrink-0 text-accent" />}
      </button>
    </li>
  )
}
