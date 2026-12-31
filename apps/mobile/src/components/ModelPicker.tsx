import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Check, RefreshCw } from 'lucide-react'
import type {
  RemoteEffortOption,
  RemoteModelCatalog,
  RemoteSpeedOption,
} from '@ari/contracts/remote'
import { EffortSlider } from '@ari/ui/effort-slider'
import { SpeedChoice } from '@ari/ui/speed-choice'
import { ProviderLogo } from '@ari/ui/provider-logo'
import { useApp } from '../lib/app-state'
import { tapFeedback } from '../lib/attention-signals'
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

type CatalogModel = RemoteModelCatalog['providers'][number]['models'][number]

/**
 * The model that runs: the one picked, else the agent's current default where
 * the computer reports it. With no agent picked, the computer's default stands.
 */
export function modelInEffect(
  catalog: RemoteModelCatalog | null,
  driverKind: string,
  modelId: string,
): CatalogModel | undefined {
  const defaults = catalog?.defaults
  const provider = catalog?.providers.find(
    (entry) => entry.driverKind === (driverKind || defaults?.driverKind),
  )
  const id =
    modelId ||
    (driverKind === '' ? defaults?.modelId : null) ||
    provider?.defaultModelId ||
    'default'
  return provider?.models.find((model) => model.id === id || model.aliases?.includes(id))
}

/** Agents mark their suggested model in its name; the mark is not part of it. */
function plainLabel(label: string): string {
  return label.replace(/\s*\(recommended\)$/i, '')
}

/** A composer's chip: the model that runs, or the agent when its default is not known. */
export function modelChipLabel(
  catalog: RemoteModelCatalog | null,
  driverKind: string,
  modelId: string,
): string {
  const model = modelInEffect(catalog, driverKind, modelId)
  // An agent's own "Default" row says less than the agent's name does.
  if (model === undefined || (modelId === '' && model.id === 'default'))
    return modelId || providerName(driverKind)
  return plainLabel(model.label)
}

/** A list shorter than this is read at a glance and needs no search. */
const SEARCH_FROM = 8

/**
 * One menu for the model and how hard it thinks, for a new session or the
 * current one. Every choice applies at once and the menu stays, so the agent,
 * its model and the effort can be set in one visit.
 */
export function ModelPicker({
  driverKind,
  modelId,
  fixedProvider = false,
  unchosen = false,
  efforts,
  speeds,
  locked,
  onSelect,
  onClose,
}: {
  driverKind: string
  modelId: string
  fixedProvider?: boolean
  /** Nothing was picked yet and no default stands in, so no model is marked. */
  unchosen?: boolean
  /** The levels of the model in effect, which follow the agent and the model as they change. */
  efforts?: {
    options: readonly RemoteEffortOption[]
    selected: string | null
    onSelect: (effort: string) => void
  }
  /** The faster speeds of the model in effect; null selects the standard one. */
  speeds?: {
    options: readonly RemoteSpeedOption[]
    selected: string | null
    onSelect: (speed: string | null) => void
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
  /** The model each agent was last given here, to find it again when switching back. */
  const given = useRef(new Map([[driverKind, modelId]]))
  const choose = (nextDriver: string, nextModel: string): void => {
    given.current.set(nextDriver, nextModel)
    onSelect(nextDriver, nextModel)
  }
  const all = provider?.models ?? []
  const effective = driverKind || app.catalog?.defaults?.driverKind
  const inEffect = modelInEffect(app.catalog, driverKind, modelId)
  // Agents that can be used come first; the rest say why they cannot.
  const agents = (app.catalog?.providers ?? []).toSorted(
    (a, b) => Number(a.available === false) - Number(b.available === false),
  )
  const hasEfforts = efforts !== undefined && efforts.options.length > 1
  const hasSpeeds = speeds !== undefined && speeds.options.length > 0
  const tabs = useRef<HTMLDivElement>(null)
  useEffect(() => {
    tabs.current
      ?.querySelector('[aria-pressed="true"]')
      ?.scrollIntoView?.({ inline: 'center', block: 'nearest' })
  }, [])
  return (
    <BottomSheet
      title={fixedProvider ? 'Model' : 'Agent and model'}
      onClose={onClose}
      {...(hasEfforts || hasSpeeds
        ? {
            footer: (
              <>
                {hasEfforts && <EffortSlider {...efforts} onStep={tapFeedback} />}
                {hasSpeeds && <SpeedChoice {...speeds} />}
              </>
            ),
          }
        : {})}
    >
      {locked !== undefined ? (
        <p role="status" className="pb-5 text-[14px] text-fg-muted">
          {locked}
        </p>
      ) : (
        <>
          {!fixedProvider && (
            <div
              ref={tabs}
              role="group"
              aria-label="Agents on your computer"
              className="no-scrollbar -mx-5 mb-1 flex gap-1 overflow-x-auto px-5"
            >
              {agents.map((entry) => (
                <button
                  key={entry.driverKind}
                  type="button"
                  aria-pressed={providerId === entry.driverKind}
                  onClick={() => {
                    setProviderId(entry.driverKind)
                    setQuery('')
                    // Looking at an agent that is ready is choosing it, so its effort shows at once.
                    if (entry.available === false || entry.driverKind === providerId) return
                    const last = given.current.get(entry.driverKind)
                    const isDefault = entry.driverKind === app.catalog?.defaults?.driverKind
                    // Back to the computer's own agent, untouched here: that is its default again.
                    if (last === undefined && isDefault && given.current.has('')) choose('', '')
                    else choose(entry.driverKind, last ?? '')
                  }}
                  className={`flex min-h-11 shrink-0 items-center gap-2 rounded-[12px] px-3.5 text-[14px] ${providerId === entry.driverKind ? 'bg-surface-2 font-medium text-fg' : 'text-fg-muted'} ${entry.available === false ? 'opacity-50' : ''}`}
                >
                  <ProviderLogo kind={entry.driverKind} size={16} />
                  {providerName(entry.driverKind)}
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
            // As tall for a short list as for a long one, so the sheet holds still while choosing.
            <ul className={fixedProvider && all.length < SEARCH_FROM ? '' : 'min-h-[34dvh]'}>
              {models.map((model) => (
                <Choice
                  key={model.id}
                  label={plainLabel(model.label)}
                  {...(sameLabel(all, model) ? { detail: model.id } : {})}
                  chosen={!unchosen && effective === providerId && model === inEffect}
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
