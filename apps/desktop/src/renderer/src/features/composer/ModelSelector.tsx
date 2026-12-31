import { Fragment, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react'
import { Check, ChevronDown, FastForward, Search } from 'lucide-react'
import type { DriverKind } from '@ari/contracts/common'
import type { CatalogModelInfo } from '@ari/contracts/rpc'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { modelsFor, resolveOfferedModel } from '@ari/providers/catalogs'
import type { CatalogSource } from '@ari/providers/catalogs'
import { Popover } from '@ari/ui/popover'
import { rpc } from '../../lib/rpc'
import { cx, textButton } from '../../lib/recipes'
import { driverLabel } from './agent-mark'
import { partitionProviders } from './provider-readiness'
import type { ProviderReadiness } from './provider-readiness'
import { EffortFooter, effortName, type EffortControl } from './EffortFooter'
import { SpeedChoice } from '@ari/ui/speed-choice'
import { ProviderLogo } from '@ari/ui/provider-logo'

export interface SelectorOption {
  id: string
  label: string
  group: string
  hint?: string
  /** One-line summary in the agent's own words, set under the label. */
  description?: string
  /** Other ids that resolve to this same model; matched when marking selection. */
  aliases?: string[]
  /** Superseded within its family; hidden behind the picker's disclosure. */
  isLegacy?: boolean
}

/** True when an option is the current one, following version-less aliases. */
function matchesCurrent(option: SelectorOption, currentId: string): boolean {
  if (option.id === currentId || (option.aliases?.includes(currentId) ?? false)) return true
  // Only the driver's empty model id denotes its default, not model ids ending in ':'.
  return /^[^:]+:$/.test(currentId) && option.id === `${currentId}default`
}

/**
 * Agents mark their suggested row in the name itself ("Default (recommended)");
 * the note reads better as a tag beside the name than as part of it.
 */
function splitRecommended(label: string): { name: string; recommended: boolean } {
  const tagged = /^(.+?)\s*\(recommended\)$/i.exec(label)
  return { name: tagged?.[1] ?? label, recommended: tagged !== null }
}

/** Live catalogs by kind; absent kinds fall back to the bundled snapshot. */
type CatalogByKind = Partial<Record<DriverKind, CatalogModelInfo[]>>

/** Where each served catalog came from, so the picker can say when it is not the agent's own. */
type SourcesByKind = Partial<Record<DriverKind, CatalogSource>>

/** These optional harnesses supply their own models; no bundled catalog is assumed. */
function bundledModels(kind: DriverKind) {
  return kind === 'qoder' || kind === 'muse' || kind === 'antigravity' ? [] : modelsFor(kind)
}

/**
 * Names a non-`live` catalog for what it is. Only `live` is the agent's own
 * list of what it accepts; everything else is Ari's guess at it, which is
 * exactly the list that can offer a model the agent will refuse.
 */
function fallbackNote(source: CatalogSource): string | null {
  switch (source) {
    case 'live':
      return null
    case 'cache':
      return 'a cached list from the model registry'
    case 'snapshot':
      return 'a bundled list'
    case 'static':
      return 'a placeholder list'
  }
}

/** One left-rail entry: an installed provider and how many models it serves. */
interface ProviderRow {
  kind: DriverKind
  label: string
  count: number
}

/** Cross-provider search hits, grouped under their provider header. */
interface ResultGroup {
  kind: DriverKind
  label: string
  /** Index of the group's first option in the flat keyboard order. */
  start: number
  options: SelectorOption[]
}

/**
 * Two-pane model picker: a provider rail on the left, the active provider's
 * models on the right — no drill-in step, every model is one click away.
 * Search cuts across ready providers when unlocked, and only the session's
 * provider when locked. Arrows move the selection, Left/Right switch provider,
 * Enter picks, Esc closes. Where the caller sets effort too, a pick leaves the
 * menu open on it, so the model and how hard it thinks are one visit.
 *
 * `lockedTo` hides the rail and pins the pane to one provider. Ordinary
 * sessions keep their harness after the first turn; Aria can remain unlocked
 * because Ari carries its conversation into a fresh provider context.
 */
export function ModelSelector({
  driverKind,
  modelId,
  onChange,
  lockedTo = null,
  hostCatalog,
  suggestedModelFor,
  effort,
  speed,
  disabled = false,
  unchosen,
}: {
  driverKind: DriverKind
  modelId: string | null
  onChange: (next: { driverKind: DriverKind; modelId: string | null }) => void
  /** When set, only this provider's models are selectable. */
  lockedTo?: DriverKind | null
  /** Undefined uses this PC. Null waits for host metadata without local probes. */
  hostCatalog?: RemoteModelCatalog | null
  /** Prefocus a project's model when browsing another provider. */
  suggestedModelFor?: (kind: DriverKind) => string | null
  /**
   * The chosen model's effort levels, set in the same panel. Null when that
   * model has none; left out where effort is not set at all.
   */
  effort?: EffortControl | null
  /**
   * The chosen speed, null for standard. The row shows only for a model whose
   * own catalog entry lists a faster one; left out where speed is not set.
   */
  speed?: {
    value: string | null
    onChange: (speed: string | null) => void
    disabled?: boolean
  }
  disabled?: boolean
  /** Nothing is picked yet: the trigger says this, and no row is checked. */
  unchosen?: string | undefined
}) {
  const [open, setOpen] = useState(false)
  const [activeKind, setActiveKind] = useState<DriverKind | null>(null)
  const [query, setQuery] = useState('')
  const [activeOptionId, setActiveOptionId] = useState<string | null>(null)
  const [detections, setDetections] = useState<ProviderReadiness[]>([])
  const [catalog, setCatalog] = useState<CatalogByKind>({})
  const [sources, setSources] = useState<SourcesByKind>({})
  /** The model each agent runs when a session names none, as it reported. */
  const [agentDefaults, setAgentDefaults] = useState<Partial<Record<DriverKind, string>>>({})
  const [endpointModels, setEndpointModels] = useState<SelectorOption[]>([])
  const [showLegacy, setShowLegacy] = useState(false)
  const [loaded, setLoaded] = useState(false)
  const listRef = useRef<HTMLDivElement>(null)
  const searchRef = useRef<HTMLInputElement>(null)
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)
  const listboxId = useId()

  /** Drivers + model catalogs; cheap enough to re-run on every picker open so
   * late-landing ACP probes (which spawn the agent CLI) show up without a
   * restart. */
  const loadCatalogs = useCallback(() => {
    if (hostCatalog !== undefined) {
      const rows = hostCatalog?.providers ?? []
      setDetections(
        rows.map((row) => ({
          kind: row.driverKind,
          installed: row.installed ?? row.available === true,
          authStatus: row.authStatus ?? 'unknown',
          enabled: row.available !== false,
          authReason: row.reason ?? undefined,
        })),
      )
      setCatalog(Object.fromEntries(rows.map((row) => [row.driverKind, row.models])))
      setSources(Object.fromEntries(rows.map((row) => [row.driverKind, row.source ?? 'live'])))
      setAgentDefaults(
        Object.fromEntries(
          rows
            .filter((row) => row.defaultModelId)
            .map((row) => [row.driverKind, row.defaultModelId!]),
        ),
      )
      setEndpointModels(
        rows
          .filter((row) => row.driverKind === 'ari-core')
          .flatMap((row) =>
            row.models.map((model) => ({
              id: model.id,
              label: model.label,
              group: 'Ari Core',
              hint: model.contextHint,
            })),
          ),
      )
      setLoaded(hostCatalog !== null)
      return
    }
    void Promise.allSettled([
      rpc.invoke('providers.detect').then((rows) => {
        // Stored raw: the readiness split happens in a memo, because the
        // withheld half is what the picker needs to explain an absent rail row.
        setDetections(rows)
      }),
      rpc.invoke('providers.models').then((rows) => {
        const byKind: CatalogByKind = {}
        const sources: SourcesByKind = {}
        const defaults: Partial<Record<DriverKind, string>> = {}
        // Every source is usable: snapshot/cache are curated to what each CLI
        // currently serves and `live` rows are the harness's own model list.
        // Which one it was is kept: only `live` is the agent's own word, and
        // the picker says so when a list came from anywhere else.
        for (const row of rows) {
          byKind[row.kind as DriverKind] = row.models
          sources[row.kind as DriverKind] = row.source
          if (typeof row.defaultModelId === 'string') {
            defaults[row.kind as DriverKind] = row.defaultModelId
          }
        }
        setCatalog(byKind)
        setSources(sources)
        setAgentDefaults(defaults)
      }),
      rpc.invoke('endpoints.list').then((endpoints) => {
        // One row per model an endpoint serves, so a single endpoint holding
        // twenty models is twenty selectable entries. The id carries both
        // parts (`ep:<endpointId>:<modelId>`); model ids may contain colons,
        // and the driver splits on the first one only.
        setEndpointModels(
          endpoints.flatMap((endpoint) => {
            const models =
              Array.isArray(endpoint.models) && endpoint.models.length > 0
                ? endpoint.models
                : [{ id: endpoint.model, label: endpoint.model, contextWindow: null }]
            return models.map((model) => ({
              id: `ep:${endpoint.id}:${model.id}`,
              label: `${endpoint.name} · ${model.label}`,
              group: 'Ari Core',
              aliases: model.id === endpoint.model ? [`ep:${endpoint.id}`] : undefined,
              hint:
                model.contextWindow != null
                  ? `${Math.round(model.contextWindow / 1000)}k`
                  : model.id,
            }))
          }),
        )
      }),
    ]).finally(() => setLoaded(true))
  }, [hostCatalog])

  useEffect(() => {
    loadCatalogs()
    if (hostCatalog !== undefined) return
    return rpc.subscribe('providers.updates', {}, (payload) => {
      const frame = payload as { type?: string }
      if (frame.type === 'catalog' || frame.type === 'detections') loadCatalogs()
    })
  }, [loadCatalogs, hostCatalog])

  /** Models for one provider — the right-hand pane. */
  const optionsFor = useMemo(() => {
    const compute = (kind: DriverKind): SelectorOption[] => {
      if (kind === 'ari-core') return endpointModels
      // The catalog is already scoped to what this CLI serves; when it is
      // genuinely empty fall back to the CLI's own default rather than nothing.
      const live = catalog[kind]
      const list =
        hostCatalog !== undefined
          ? (live ?? [])
          : live && live.length > 0
            ? live
            : bundledModels(kind)
      return list.map((model) => ({
        id: `${kind}:${model.id}`,
        label: model.label,
        group: driverLabel(kind),
        hint: model.contextHint,
        description: model.description,
        aliases: model.aliases?.map((alias) => `${kind}:${alias}`),
        isLegacy: model.isLegacy,
      }))
    }
    return compute
  }, [catalog, endpointModels, hostCatalog])

  /**
   * The row to check. No pick runs whatever the agent is set to; a pick made
   * from the registry's list (`claude-opus-5-5`) is the agent's row for that
   * same model ("Opus 5.5") once the agent's own list replaces it.
   */
  const currentId = useMemo(() => {
    if (unchosen !== undefined) return ''
    const pick = modelId ?? agentDefaults[driverKind] ?? null
    if (driverKind === 'ari-core') return pick ?? ''
    if (pick === null) return `${driverKind}:`
    const live = catalog[driverKind]
    const list =
      hostCatalog !== undefined
        ? (live ?? [])
        : live && live.length > 0
          ? live
          : bundledModels(driverKind)
    return `${driverKind}:${resolveOfferedModel(pick, list) ?? pick}`
  }, [driverKind, modelId, agentDefaults, catalog, hostCatalog, unchosen])
  const currentKindLabel = driverLabel(driverKind)
  const speeds = useMemo(
    () =>
      catalog[driverKind]?.find((model) => `${driverKind}:${model.id}` === currentId)?.speeds ?? [],
    [catalog, driverKind, currentId],
  )
  const faster = speeds.find((option) => option.id === speed?.value)

  const { ready, withheld } = useMemo(() => partitionProviders(detections), [detections])

  const providers = useMemo<ProviderRow[]>(
    () =>
      ready.map((detection) => {
        const kind = detection.kind as DriverKind
        return { kind, label: driverLabel(kind), count: optionsFor(kind).length }
      }),
    [ready, optionsFor],
  )

  const searching = query.trim().length > 0
  const paneKind = lockedTo ?? activeKind
  const suggested =
    paneKind !== null && paneKind !== driverKind ? suggestedModelFor?.(paneKind) : null
  const focusedModelId = suggested
    ? paneKind === 'ari-core'
      ? suggested
      : `${paneKind}:${suggested}`
    : currentId

  /** Every model the active provider serves, superseded ones included. */
  const allPaneModels = useMemo(
    () => (paneKind === null ? [] : optionsFor(paneKind)),
    [paneKind, optionsFor],
  )

  /**
   * Pane rows: the current models, then superseded ones once disclosed. Older
   * rows always follow the current ones, whatever order the source listed them
   * in, so the disclosure can sit between the two as their divider.
   */
  const paneModels = useMemo(() => {
    const current = allPaneModels.filter((o) => o.isLegacy !== true)
    return showLegacy ? [...current, ...allPaneModels.filter((o) => o.isLegacy === true)] : current
  }, [allPaneModels, showLegacy])

  const legacyCount = useMemo(
    () => allPaneModels.filter((o) => o.isLegacy === true).length,
    [allPaneModels],
  )

  /** Why the active pane's list is not the agent's own, when it is not. */
  const fallbackLabel = useMemo(() => {
    if (paneKind === null || paneKind === 'ari-core') return null
    const source = sources[paneKind]
    return source === undefined ? null : fallbackNote(source)
  }, [paneKind, sources])

  /** Search rows: matching models from eligible providers, grouped, flat order. */
  const results = useMemo<ResultGroup[]>(() => {
    const q = query.trim().toLowerCase()
    if (q.length === 0) return []
    const groups: ResultGroup[] = []
    let start = 0
    const eligible =
      lockedTo === null ? providers : [{ kind: lockedTo, label: driverLabel(lockedTo) }]
    for (const provider of eligible) {
      const options = optionsFor(provider.kind).filter(
        (o) =>
          o.label.toLowerCase().includes(q) ||
          (o.hint?.toLowerCase().includes(q) ?? false) ||
          (o.description?.toLowerCase().includes(q) ?? false),
      )
      if (options.length > 0) {
        groups.push({ kind: provider.kind, label: provider.label, start, options })
        start += options.length
      }
    }
    return groups
  }, [providers, optionsFor, query, lockedTo])

  /** Flat keyboard order: pane rows normally, grouped hits while searching. */
  const flatOptions = useMemo(
    () => (searching ? results.flatMap((g) => g.options) : paneModels),
    [searching, results, paneModels],
  )
  const visibleCount = flatOptions.length
  const activeIndex = useMemo(() => {
    const candidate =
      activeOptionId === null ? -1 : flatOptions.findIndex((option) => option.id === activeOptionId)
    if (candidate >= 0) return candidate
    return Math.max(
      0,
      flatOptions.findIndex((option) =>
        matchesCurrent(option, searching ? currentId : focusedModelId),
      ),
    )
  }, [flatOptions, activeOptionId, currentId, focusedModelId, searching])
  const activeId = `${listboxId}-opt-${activeIndex}`
  const focusOption = (index: number): void => {
    setActiveOptionId(flatOptions[index]?.id ?? null)
  }

  /** Provider the pane opens on: the session's current one (or the lock). */
  const defaultKind = useMemo<DriverKind | null>(() => {
    // A locked session keeps its own harness even when that harness is
    // currently withheld — a mid-session logout must not silently swap the
    // pane onto a different provider's models.
    if (lockedTo !== null) return lockedTo
    if (providers.length === 0) return null
    return providers.some((p) => p.kind === driverKind) ? driverKind : (providers[0]?.kind ?? null)
  }, [providers, lockedTo, driverKind])

  useEffect(() => {
    if (!open) return
    // Each provider starts on its current models; a disclosure left open
    // across a provider switch would hide which list you are looking at.
    // The exception is a session already on an older model: folding that away
    // would open the picker with nothing checked.
    setShowLegacy(
      paneKind !== null &&
        optionsFor(paneKind).some((o) => o.isLegacy === true && matchesCurrent(o, focusedModelId)),
    )
    // Deliberately not re-run when catalogs refresh: a late probe must not
    // fold a list the user just opened.
  }, [open, paneKind])

  useEffect(() => {
    if (!open) return
    if (activeKind === null && defaultKind !== null) setActiveKind(defaultKind)
    setActiveOptionId(null)
    // Focus synchronously: a deferred (rAF) focus let keystrokes land on
    // <body> when they were dispatched between commit and the frame callback.
    searchRef.current?.focus()
  }, [open, query, activeKind, defaultKind])

  useEffect(() => {
    if (!open) return
    listRef.current
      ?.querySelector(`[data-option-index="${activeIndex}"]`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [open, activeIndex, flatOptions])

  const close = useCallback((): void => {
    setOpen(false)
    setQuery('')
    setActiveKind(null)
    setActiveOptionId(null)
  }, [])

  const pickModel = (opt: SelectorOption): void => {
    // Endpoint handles ride Ari Core, not a CLI named `ep`; keep their model
    // suffix intact, including any colons in the endpoint's model id.
    const endpoint = opt.id.startsWith('ep:')
    const [kind, ...rest] = opt.id.split(':')
    const nextKind: DriverKind = endpoint ? 'ari-core' : (kind as DriverKind)
    if (lockedTo !== null && nextKind !== lockedTo) return
    onChange({ driverKind: nextKind, modelId: endpoint ? opt.id : rest.join(':') || null })
    if (effort === undefined) {
      close()
      return
    }
    setActiveOptionId(opt.id)
    // The arrows keep working from the row just picked.
    searchRef.current?.focus()
  }

  const switchProvider = (step: 1 | -1): void => {
    if (lockedTo !== null || providers.length === 0) return
    const at = Math.max(
      0,
      providers.findIndex((p) => p.kind === activeKind),
    )
    const next = providers[(at + step + providers.length) % providers.length]
    if (next !== undefined) {
      setActiveKind(next.kind)
      setQuery('')
    }
  }

  const onMenuKeyDown = (e: React.KeyboardEvent<HTMLDivElement>): void => {
    // A focused button or the effort slider owns its own keys — the disclosure
    // toggle would otherwise both expand and pick the highlighted model on one
    // Enter. Escape still reaches the popover, which closes from anywhere.
    if ((e.target as HTMLElement).closest('button, [role=slider]')) return
    if (e.key === 'Escape') {
      e.preventDefault()
      close()
      return
    }
    if (e.key === 'ArrowLeft') {
      if (searching) return // caret movement in the query wins over rail switching
      e.preventDefault()
      switchProvider(-1)
      return
    }
    if (e.key === 'ArrowRight') {
      if (searching) return
      e.preventDefault()
      switchProvider(1)
      return
    }
    if (e.key === 'ArrowDown') {
      e.preventDefault()
      focusOption(Math.min(Math.max(visibleCount - 1, 0), activeIndex + 1))
      return
    }
    if (e.key === 'ArrowUp') {
      e.preventDefault()
      focusOption(Math.max(0, activeIndex - 1))
      return
    }
    if (e.key === 'Home') {
      e.preventDefault()
      focusOption(0)
      return
    }
    if (e.key === 'End') {
      e.preventDefault()
      focusOption(Math.max(visibleCount - 1, 0))
      return
    }
    if (e.key === 'Enter') {
      e.preventDefault()
      const opt = flatOptions[activeIndex]
      if (opt !== undefined) pickModel(opt)
    }
  }

  const triggerLabel = useMemo(() => {
    if (driverKind === 'ari-core') {
      // Bare endpoint handles resolve to the configured default model's alias,
      // not whichever model happens to be listed first.
      const current = endpointModels.find((option) => matchesCurrent(option, currentId))
      return current?.label ?? modelId ?? 'Ari Core'
    }
    const current = optionsFor(driverKind).find((o) => matchesCurrent(o, currentId))
    if (current === undefined) {
      // While a host's catalog is still loading, the bundled list names the
      // model, so the chip reads "GPT-6.1-Sol" rather than its raw id.
      const known =
        modelId === null
          ? undefined
          : bundledModels(driverKind).find(
              (model) => model.id === modelId || (model.aliases?.includes(modelId) ?? false),
            )
      return known ? splitRecommended(known.label).name : (modelId ?? currentKindLabel)
    }
    const { name } = splitRecommended(current.label)
    if (current.id !== `${driverKind}:default`) return name
    // The agent's default row says which model it resolves to, and that model
    // is what the chip is there to show. A default row that names nothing
    // (a placeholder catalog) says less than the agent's own name does.
    const resolved = current.description
    return resolved !== undefined && resolved.length <= 16 ? resolved : currentKindLabel
  }, [driverKind, modelId, currentId, currentKindLabel, optionsFor, endpointModels])

  const optionRow = (opt: SelectorOption, index: number) => {
    const isSelected = matchesCurrent(opt, currentId)
    const isActive = index === activeIndex
    return (
      <button
        key={opt.id}
        id={`${listboxId}-opt-${index}`}
        type="button"
        role="option"
        aria-selected={isSelected}
        data-option-index={index}
        onMouseEnter={() => setActiveOptionId(opt.id)}
        onClick={() => pickModel(opt)}
        className={`flex h-8 w-full items-center gap-3 rounded-md px-2.5 text-left transition-colors duration-[var(--ari-dur-fast)] motion-reduce:transition-none ${
          isSelected ? 'bg-fg/9 text-fg' : isActive ? 'bg-fg/6 text-fg' : 'text-fg-muted'
        }`}
      >
        <span className="min-w-0 truncate text-[13px]">{splitRecommended(opt.label).name}</span>
        {/* The agent's own summary, only for the row in hand: a list of twelve
            taglines is noise, one beside the row being considered is an answer. */}
        <span
          className={`min-w-0 flex-1 basis-0 truncate text-right text-xs ${isSelected ? 'text-fg-muted' : 'text-fg-subtle'}`}
        >
          {isActive ? (opt.description ?? opt.hint) : null}
        </span>
        {isSelected ? (
          <Check size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-fg" />
        ) : null}
      </button>
    )
  }

  const emptyState = (
    <p className="px-3 py-10 text-center text-xs text-fg-subtle">
      {!loaded
        ? 'Loading…'
        : providers.length === 0 && lockedTo === null
          ? 'No agents ready yet.'
          : searching
            ? `No models match “${query.trim()}”.`
            : 'No models available.'}
    </p>
  )

  /** Providers that were detected but cannot run a turn, and why. */
  const withheldNote = (
    <ul className="space-y-0.5">
      {withheld.map((entry) => (
        <li key={entry.detection.kind}>
          {driverLabel(entry.detection.kind)} — {entry.reason}
        </li>
      ))}
    </ul>
  )

  const currentCount = paneModels.length - (showLegacy ? legacyCount : 0)

  /** Opens the older models, and once open marks where they begin. */
  const olderToggle =
    legacyCount > 0 ? (
      <button
        type="button"
        onClick={() => setShowLegacy((shown) => !shown)}
        aria-expanded={showLegacy}
        className="flex h-8 w-full items-center gap-1.5 rounded-md px-2.5 text-xs text-fg-subtle transition-colors duration-[var(--ari-dur-fast)] hover:bg-fg/5 hover:text-fg focus-visible:text-fg focus-visible:outline-none motion-reduce:transition-none"
      >
        {showLegacy ? 'Older models' : `${legacyCount} older`}
        <ChevronDown
          size={12}
          aria-hidden
          className={`transition-transform duration-[var(--ari-dur-fast)] motion-reduce:transition-none ${showLegacy ? 'rotate-180' : ''}`}
        />
      </button>
    ) : null

  const noteClasses =
    'shrink-0 border-t border-border px-2.5 py-2 text-[11px] leading-4 text-fg-subtle'

  return (
    <div ref={setAnchor} className="relative min-w-8">
      <button
        type="button"
        onClick={() => {
          if (open) {
            close()
            return
          }
          setOpen(true)
          setActiveKind(lockedTo ?? defaultKind)
          loadCatalogs()
        }}
        aria-label={
          unchosen !== undefined
            ? `Model: ${unchosen}`
            : `Model: ${currentKindLabel} · ${triggerLabel}${faster ? `, ${faster.label} speed` : ''}`
        }
        title={
          effort
            ? `${triggerLabel}, ${effortName(effort)} effort${faster ? `, ${faster.label} speed` : ''}`
            : undefined
        }
        aria-haspopup="listbox"
        disabled={disabled}
        aria-expanded={open}
        // Squeezed by a narrow pane it keeps the logo and clips the name,
        // never painting under the next chip.
        className={cx(textButton, 'w-full min-w-8 max-w-72 overflow-hidden', open && 'bg-fg/6')}
      >
        {unchosen !== undefined ? (
          <span className="min-w-0 flex-1 truncate text-start text-fg-subtle">{unchosen}</span>
        ) : (
          <>
            <span className="flex shrink-0">
              <ProviderLogo kind={driverKind} size={13} />
            </span>
            <span className="min-w-0 flex-1 truncate font-medium text-fg">{triggerLabel}</span>
          </>
        )}
        {effort && !(effort.resettable && effort.value === null) ? (
          <span className="ari-picker-label shrink-0 text-fg-subtle">{effortName(effort)}</span>
        ) : null}
        {faster ? (
          <FastForward
            size={11}
            strokeWidth={1.75}
            aria-hidden
            className="shrink-0 fill-current text-fg-subtle"
          />
        ) : null}
        <ChevronDown
          size={13}
          strokeWidth={1.75}
          aria-hidden
          className={`shrink-0 text-fg-subtle transition-transform duration-[var(--ari-dur-fast)] ease-[var(--ari-ease-out-expo)] motion-reduce:transition-none ${open ? 'rotate-180' : ''}`}
        />
      </button>

      {/* Portaled to the layer root, so a narrow split pane cannot clip it. An
          outside press closes it; one on a sibling chip still opens that chip. */}
      <Popover
        open={open}
        onOpenChange={(next) => {
          if (!next) close()
        }}
        anchor={anchor}
      >
        <Popover.Content
          side="top"
          align="start"
          bare
          role="presentation"
          onKeyDown={onMenuKeyDown}
          // The menu surface: rows sit 4px in from the edge, and so do the
          // hairlines between the search, the agents and the list.
          className="group/menu ari-scroll flex w-[21rem] flex-col overflow-x-hidden overflow-y-auto rounded-xl border border-border-strong bg-surface-1 p-1 shadow-3"
        >
          <div className="relative shrink-0 border-b border-border">
            <Search
              size={13}
              aria-hidden
              className="pointer-events-none absolute start-2.5 top-1/2 -translate-y-1/2 text-fg-subtle"
            />
            <input
              ref={searchRef}
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search models…"
              aria-label="Search models"
              aria-controls={listboxId}
              aria-activedescendant={visibleCount > 0 ? activeId : undefined}
              role="combobox"
              aria-autocomplete="list"
              aria-expanded
              autoComplete="off"
              spellCheck={false}
              className="h-9 w-full bg-transparent pe-2.5 ps-8 text-[13px] text-fg placeholder:text-fg-subtle focus:outline-none"
            />
          </div>
          {/* Agents run across the top as tabs: the one in view carries its
              name, the rest are their marks. Left/Right walks them. The row stays
              put during a search so the panel never resizes under the cursor. */}
          {lockedTo !== null ? (
            <div className="flex h-10 shrink-0 items-center gap-2 border-b border-border px-2.5 text-fg">
              <ProviderLogo kind={lockedTo} />
              <span className="text-[13px] font-medium">{driverLabel(lockedTo)}</span>
              <span className="min-w-0 flex-1 truncate text-right text-[11px] text-fg-subtle">
                Start a new session to use another agent
              </span>
            </div>
          ) : providers.length > 0 ? (
            <div
              role="presentation"
              aria-label="Providers"
              className="flex h-10 shrink-0 items-center gap-0.5 border-b border-border"
            >
              {providers.map((provider) => {
                const isCurrent = !searching && provider.kind === activeKind
                return (
                  <button
                    key={provider.kind}
                    type="button"
                    aria-current={isCurrent}
                    title={isCurrent ? undefined : provider.label}
                    onClick={() => {
                      setActiveKind(provider.kind)
                      setQuery('')
                    }}
                    // Many agents narrow their tabs rather than push the last ones out.
                    className={`flex h-8 min-w-6 items-center justify-center gap-2 rounded-md transition-colors duration-[var(--ari-dur-fast)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring motion-reduce:transition-none ${
                      isCurrent
                        ? 'bg-fg/9 px-2.5 text-fg'
                        : 'w-8 text-fg-muted hover:bg-fg/6 hover:text-fg'
                    }`}
                  >
                    <ProviderLogo kind={provider.kind} />
                    <span className={isCurrent ? 'min-w-0 truncate text-[13px]' : 'sr-only'}>
                      {provider.label}
                    </span>
                  </button>
                )
              })}
            </div>
          ) : null}

          {/* A fixed height: switching agents must not make the panel jump. With
              one agent there is nothing to switch, so the panel fits its list. In a short
              window this is the part that gives way, and the notes scroll with the models. */}
          <div
            className={`ari-scroll flex min-h-12 flex-col group-data-short/menu:overflow-y-auto ${lockedTo === null ? 'group-data-short/menu:h-[15.5rem]' : 'group-data-short/menu:max-h-[15.5rem]'}`}
          >
            <div
              ref={listRef}
              className={`ari-scroll overflow-y-auto pt-1 group-data-short/menu:h-auto group-data-short/menu:max-h-none group-data-short/menu:shrink-0 group-data-short/menu:overflow-visible ${lockedTo === null ? 'h-[15.5rem]' : 'max-h-[15.5rem]'}`}
            >
              {searching ? (
                <div id={listboxId} role="listbox" aria-label="Search results">
                  {visibleCount === 0
                    ? emptyState
                    : results.map((group) => (
                        <div key={group.kind} role="presentation" className="pb-1">
                          <p className="flex h-7 items-center gap-2 px-2.5 text-xs text-fg-subtle">
                            <ProviderLogo kind={group.kind} />
                            <span>{group.label}</span>
                          </p>
                          {group.options.map((opt, i) => optionRow(opt, group.start + i))}
                        </div>
                      ))}
                </div>
              ) : (
                <>
                  <div id={listboxId} role="listbox" aria-label="Models">
                    {visibleCount === 0
                      ? emptyState
                      : paneModels.map((opt, index) => (
                          <Fragment key={opt.id}>
                            {index === currentCount ? olderToggle : null}
                            {optionRow(opt, index)}
                          </Fragment>
                        ))}
                  </div>
                  {showLegacy ? null : olderToggle}
                </>
              )}
            </div>

            {!searching && fallbackLabel !== null && paneKind !== null ? (
              <div className={`flex items-start gap-3 ${noteClasses}`}>
                <span className="min-w-0 flex-1">
                  {driverLabel(paneKind)} has not reported its own models — this is {fallbackLabel}.
                  It may not accept every entry.
                </span>
                <button
                  type="button"
                  onClick={() => {
                    // Plain reads leave a silent agent alone for a while; this asks
                    // it now, and the frame that follows brings its rows in.
                    if (hostCatalog === undefined)
                      rpc.invoke('providers.models', { fresh: true }).catch(() => undefined)
                  }}
                  aria-label="Refresh models from the agent"
                  className="shrink-0 font-medium text-fg-muted transition-colors duration-[var(--ari-dur-fast)] hover:text-fg focus-visible:text-fg focus-visible:outline-none motion-reduce:transition-none"
                >
                  Refresh
                </button>
              </div>
            ) : null}

            {lockedTo === null && withheld.length > 0 ? (
              <div className={noteClasses}>
                <p className="pb-0.5 font-medium text-fg-muted">Not shown</p>
                {withheldNote}
              </div>
            ) : null}
          </div>
          {effort === undefined ? null : (
            <EffortFooter
              effort={effort}
              none={unchosen === undefined ? undefined : 'Effort shows once a model is picked'}
            />
          )}
          {speed === undefined || speeds.length === 0 ? null : (
            <div className="shrink-0 border-t border-border px-2.5">
              <SpeedChoice
                size="compact"
                options={speeds}
                selected={speed.value}
                onSelect={speed.onChange}
                disabled={speed.disabled ?? false}
              />
            </div>
          )}
        </Popover.Content>
      </Popover>
    </div>
  )
}
