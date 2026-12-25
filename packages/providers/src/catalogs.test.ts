import { afterEach, describe, expect, it } from 'vitest'
import type { DriverKind } from '@ari/contracts/common'
import {
  catalogSource,
  clearDynamicEfforts,
  clearDynamicModels,
  clearDynamicModes,
  collapseCatalog,
  effortsFor,
  MODEL_CATALOGS,
  modelsFor,
  offeredSpeed,
  modesFor,
  resolveOfferedModel,
  setDynamicEfforts,
  setDynamicModels,
  setDynamicModes,
} from './catalogs'

const ALL_KINDS: DriverKind[] = ['claude', 'codex', 'opencode', 'grok', 'pi', 'hermes', 'ari-core']

afterEach(() => {
  for (const kind of ALL_KINDS) {
    clearDynamicModels(kind)
    clearDynamicEfforts(kind)
    clearDynamicModes(kind)
  }
})

describe('MODEL_CATALOGS', () => {
  it('has a list for every driver kind', () => {
    for (const kind of ALL_KINDS) {
      expect(Array.isArray(MODEL_CATALOGS[kind])).toBe(true)
    }
  })

  it('keeps labels unique within each kind', () => {
    for (const kind of ALL_KINDS) {
      const labels = MODEL_CATALOGS[kind].map((model) => model.label)
      expect(new Set(labels).size).toBe(labels.length)
    }
  })

  it('ships a single default for flag-driven CLIs and leaves ari-core empty', () => {
    for (const kind of ['claude', 'codex', 'opencode', 'grok', 'pi', 'hermes'] as const) {
      expect(MODEL_CATALOGS[kind]).toEqual([{ id: 'default', label: 'CLI default' }])
    }
    expect(MODEL_CATALOGS['ari-core']).toEqual([])
  })
})

describe('modelsFor fallback chain', () => {
  it('returns at least one entry for every kind that ships models', () => {
    for (const kind of ALL_KINDS.filter((kind) => kind !== 'ari-core')) {
      expect(modelsFor(kind).length).toBeGreaterThanOrEqual(1)
    }
  })

  it('returns no entries for ari-core because endpoints supply models', () => {
    expect(modelsFor('ari-core')).toEqual([])
  })

  it('falls back to the bundled snapshot for claude/codex/grok before static defaults', () => {
    // Snapshot data is generated from models.dev; ids drift by design, but
    // claude/codex/grok must always resolve to real model ids, not "default".
    for (const kind of ['claude', 'codex', 'grok'] as const) {
      const models = modelsFor(kind)
      expect(models.length).toBeGreaterThan(1)
      expect(models.some((m) => m.id === 'default')).toBe(false)
      expect(catalogSource(kind)).toBe('snapshot')
    }
  })

  it('prefers the dynamic overlay over the snapshot and reports its source', () => {
    setDynamicModels('claude', 'live', [{ id: 'claude-live-model', label: 'Live' }])
    expect(modelsFor('claude')).toEqual([{ id: 'claude-live-model', label: 'Live' }])
    expect(catalogSource('claude')).toBe('live')
  })

  it('gives Claude rows a provisional effort set until the agent answers', () => {
    const row = modelsFor('claude').find((model) => model.id.startsWith('claude-'))
    expect(row?.effortsSource).toBe('fallback')
    expect(row?.efforts?.map((effort) => effort.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
      'max',
    ])
  })

  it("leaves a live catalog's own per-model levels alone", () => {
    setDynamicModels('claude', 'live', [
      {
        id: 'claude-opus-5-5',
        label: 'Opus 5.5',
        efforts: [{ id: 'high', label: 'High', current: true }],
        effortsSource: 'agent',
      },
    ])
    expect(modelsFor('claude')).toMatchObject([
      {
        id: 'claude-opus-5-5',
        label: 'Opus 5.5',
        efforts: [{ id: 'high', label: 'High', current: true }],
        effortsSource: 'agent',
      },
    ])
  })

  it('ignores empty dynamic overlays instead of blanking a kind', () => {
    setDynamicModels('codex', 'live', [])
    expect(modelsFor('codex').length).toBeGreaterThan(1)
  })

  it('keeps CLI-default kinds on static until a live source lands', () => {
    for (const kind of ['opencode', 'pi', 'hermes'] as const) {
      expect(modelsFor(kind)).toEqual([{ id: 'default', label: 'CLI default' }])
      expect(catalogSource(kind)).toBe('static')
    }
  })

  it('scopes the snapshot to models the CLI currently serves', () => {
    // models.dev ships the whole vendor history; a picker showing gpt-3.5 or
    // claude-4-5-20250929 next to gpt-5.6 is what the filter exists to stop.
    const codex = modelsFor('codex').map((m) => m.id)
    expect(codex.length).toBeLessThan(39)
    // Codex's own visible catalog (bundled models.json, visibility=list).
    expect([...codex].sort()).toEqual([
      'gpt-5.5',
      'gpt-5.6-luna',
      'gpt-5.6-sol',
      'gpt-5.6-terra',
      'gpt-6-astra',
      'gpt-6-luna',
      'gpt-6-sol',
      'gpt-6.1-sol',
    ])
    expect(codex.some((id) => id.startsWith('gpt-4'))).toBe(false)
    expect(codex.some((id) => id.startsWith('o1') || id.startsWith('o3'))).toBe(false)

    const claude = modelsFor('claude').map((m) => m.id)
    expect(claude).toContain('claude-fable-5-1')
    expect(claude).toContain('claude-opus-5')
    expect(claude).not.toContain('claude-opus-4-5-20251101')
    // What Claude Code 2.1.296 serves; an offline first launch must offer it.
    for (const id of ['claude-opus-5-5', 'claude-sonnet-5-5', 'claude-haiku-5-5']) {
      const row = modelsFor('claude').find((m) => m.id === id)
      expect(row, id).toBeDefined()
      expect(row?.isLegacy, id).toBeUndefined()
    }
    // Version-less family pointers are metadata now, not rows of their own:
    // a standalone `fable` row is what duplicated "Fable (latest)" beside
    // "Claude Fable 5.1" in the picker.
    expect(claude).not.toContain('fable')
    expect(claude).not.toContain('opus')

    const grok = modelsFor('grok').map((m) => m.id)
    expect(grok).toContain('grok-4.6')
    expect(grok.some((id) => id.startsWith('grok-4.20'))).toBe(false)
  })
})

describe('collapseCatalog', () => {
  it('folds a version-less family alias onto the family freshest row', () => {
    const models = collapseCatalog('claude', [
      { id: 'claude-opus-5', label: 'Claude Opus 5' },
      { id: 'claude-opus-4-8', label: 'Claude Opus 4.8' },
    ])
    expect(models.map((m) => m.id)).toEqual(['claude-opus-5', 'claude-opus-4-8'])
    expect(models[0]?.aliases).toEqual(['opus'])
  })

  it('marks every superseded member of a family as legacy', () => {
    const models = collapseCatalog('claude', [
      { id: 'claude-opus-5', label: 'Claude Opus 5' },
      { id: 'claude-opus-4-8', label: 'Claude Opus 4.8' },
    ])
    expect(models[0]?.isLegacy).toBeUndefined()
    expect(models[1]?.isLegacy).toBe(true)
  })

  it('keeps a model whose id merely prefixes its successor', () => {
    // `claude-opus-5` is Opus 5, not a pointer at `claude-opus-5-5`: what
    // follows the shorter id is a version number, not a date or a variant.
    const models = collapseCatalog('claude', [
      { id: 'claude-opus-5-5', label: 'Claude Opus 5.5', family: 'claude-opus' },
      { id: 'claude-opus-5', label: 'Claude Opus 5', family: 'claude-opus' },
    ])
    expect(models.map((m) => m.id)).toEqual(['claude-opus-5-5', 'claude-opus-5'])
    expect(models[0]?.aliases).toEqual(['opus'])
    expect(models[1]?.isLegacy).toBe(true)
  })

  it('files a pinned older Haiku under legacy beside the CLI haiku pointer', () => {
    // As the Claude adapter advertises them: the pointer first, then pins.
    const models = collapseCatalog('claude', [
      { id: 'sonnet', label: 'Sonnet 5.5' },
      { id: 'haiku', label: 'Haiku 5.5' },
      { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
      { id: 'claude-sonnet-5', label: 'Sonnet 5' },
    ])
    const legacy = models.filter((m) => m.isLegacy === true).map((m) => m.id)
    expect(legacy).toEqual(['claude-haiku-4-5-20251001', 'claude-sonnet-5'])
  })

  it('collapses two rows sharing a display name into one', () => {
    const models = collapseCatalog('claude', [
      { id: 'claude-haiku-4-5-latest', label: 'Claude Haiku 4.5' },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5' },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]?.id).toBe('claude-haiku-4-5-latest')
    // The dropped id still resolves to the surviving row.
    expect(models[0]?.aliases).toEqual(['haiku', 'claude-haiku-4-5'])
  })

  it('folds a version-less family pointer onto its dated sibling', () => {
    // models.dev lists both `claude-haiku-4-5` (named "Claude Haiku 4.5
    // (latest)") and its dated release under one family; the two names differ
    // only by the suffix, so label dedupe cannot see that they are one model.
    const models = collapseCatalog('claude', [
      { id: 'claude-haiku-4-5-20251001', label: 'Claude Haiku 4.5', family: 'claude-haiku' },
      { id: 'claude-haiku-4-5', label: 'Claude Haiku 4.5 (latest)', family: 'claude-haiku' },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]?.id).toBe('claude-haiku-4-5-20251001')
    expect(models[0]?.label).toBe('Claude Haiku 4.5')
    expect(models[0]?.aliases).toEqual(['claude-haiku-4-5', 'haiku'])
  })

  it('folds a bare family id onto its named sibling', () => {
    const models = collapseCatalog('codex', [
      { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol', family: 'gpt-sol' },
      { id: 'gpt-5.6', label: 'GPT-5.6', family: 'gpt-sol' },
    ])
    expect(models).toHaveLength(1)
    expect(models[0]?.id).toBe('gpt-5.6-sol')
    expect(models[0]?.aliases).toEqual(['gpt-5.6'])
  })

  it('keeps same-prefixed ids from different families apart', () => {
    // `gpt-5.5` is family `gpt`, `gpt-5.5-pro` is family `gpt-pro`: the
    // prefix alone would wrongly fold a genuinely different model away.
    const models = collapseCatalog('codex', [
      { id: 'gpt-5.5-pro', label: 'GPT-5.5 Pro', family: 'gpt-pro' },
      { id: 'gpt-5.5', label: 'GPT-5.5', family: 'gpt' },
    ])
    expect(models.map((m) => m.id)).toEqual(['gpt-5.5-pro', 'gpt-5.5'])
  })

  it('marks superseded members of a registry family as legacy', () => {
    const models = collapseCatalog('claude', [
      { id: 'claude-opus-5', label: 'Claude Opus 5', family: 'claude-opus' },
      { id: 'claude-opus-4-8', label: 'Claude Opus 4.8', family: 'claude-opus' },
    ])
    expect(models[0]?.isLegacy).toBeUndefined()
    expect(models[1]?.isLegacy).toBe(true)
  })

  it("treats the CLI's own family pointers as current and pinned versions as older", () => {
    // The shape Claude Code advertises: version-less rows first, then pins.
    const collapsed = collapseCatalog('claude', [
      { id: 'default', label: 'Default' },
      { id: 'opus', label: 'Opus 5.5' },
      { id: 'opus[1m]', label: 'Opus 5.5 (1M)' },
      { id: 'sonnet', label: 'Sonnet 5.5' },
      { id: 'haiku', label: 'Haiku 4.5' },
      { id: 'claude-opus-5', label: 'Opus 5' },
      { id: 'claude-sonnet-5', label: 'Sonnet 5' },
      { id: 'claude-opus-4-8', label: 'Opus 4.8' },
    ])

    const legacy = collapsed.filter((m) => m.isLegacy === true).map((m) => m.id)
    expect(legacy).toEqual(['claude-opus-5', 'claude-sonnet-5', 'claude-opus-4-8'])
    // A row the list already offers as `opus` must not also be an alias of the
    // pinned rows, or selecting it would mark several rows current.
    expect(collapsed.some((m) => m.aliases?.includes('opus'))).toBe(false)
  })

  it('still supersedes pinned versions when only a 1M pointer is offered', () => {
    const collapsed = collapseCatalog('claude', [
      { id: 'opus[1m]', label: 'Opus (1M)' },
      { id: 'claude-opus-5', label: 'Opus 5' },
    ])
    expect(collapsed.map((m) => m.isLegacy === true)).toEqual([false, true])
  })

  it('leaves kinds with no declared families untouched', () => {
    const models = collapseCatalog('codex', [
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    ])
    expect(models).toEqual([
      { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
      { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    ])
  })

  it('does not mutate the caller list', () => {
    const input = [{ id: 'claude-opus-5', label: 'Claude Opus 5' }]
    collapseCatalog('claude', input)
    expect(input[0]).toEqual({ id: 'claude-opus-5', label: 'Claude Opus 5' })
  })
})

describe('effortsFor', () => {
  it('ships Grok and Ari Core vocabularies before any probe', () => {
    expect(effortsFor('grok').options.map((o) => o.id)).toEqual([
      'minimal',
      'low',
      'medium',
      'high',
      'xhigh',
    ])
    expect(effortsFor('ari-core').options.map((o) => o.id)).toEqual([
      'low',
      'medium',
      'high',
      'xhigh',
    ])
    expect(effortsFor('hermes').options).toEqual([])
  })

  it('lets a live probe replace the fallback', () => {
    setDynamicEfforts('grok', {
      currentId: 'low',
      options: [
        { id: 'low', label: 'Low' },
        { id: 'high', label: 'High' },
      ],
    })
    expect(effortsFor('grok').options.map((o) => o.id)).toEqual(['low', 'high'])
    setDynamicEfforts('grok', { currentId: null, options: [] })
    expect(effortsFor('grok').options.map((o) => o.id)).toContain('xhigh')
  })
})

describe('modesFor', () => {
  it('is empty for every kind until a probe classifies the agent vocabulary', () => {
    for (const kind of ALL_KINDS) {
      expect(modesFor(kind)).toEqual({ currentId: null, options: [] })
    }
  })

  it('carries the probe result, unclassified modes included', () => {
    setDynamicModes('codex', {
      currentId: 'yolo',
      options: [
        { id: 'chat', label: 'Chat', ariMode: 'ask' },
        { id: 'yolo', label: 'Yolo', ariMode: 'full' },
        { id: 'mystery', label: 'Mystery', ariMode: null },
      ],
    })
    expect(modesFor('codex').currentId).toBe('yolo')
    expect(modesFor('codex').options.map((o) => [o.id, o.ariMode])).toEqual([
      ['chat', 'ask'],
      ['yolo', 'full'],
      ['mystery', null],
    ])
    // The picker filter is the RPC layer's job; the overlay keeps raw data.
    setDynamicModes('codex', { currentId: null, options: [] })
    expect(modesFor('codex')).toEqual({ currentId: null, options: [] })
  })
})

describe('offeredSpeed', () => {
  it('passes a chosen speed only to a model that offers it', () => {
    const speeds = [{ id: 'fast', label: 'Fast' }]
    setDynamicModels('claude', 'live', [
      { id: 'default', label: 'Default', aliases: ['claude-opus-5-5'], speeds },
      { id: 'sonnet', label: 'Sonnet 5.5' },
    ])
    expect(offeredSpeed('claude', 'claude-opus-5-5', 'fast')).toBe('fast')
    // No pick runs the agent's default row.
    expect(offeredSpeed('claude', null, 'fast')).toBe('fast')
    expect(offeredSpeed('claude', 'sonnet', 'fast')).toBeNull()
    expect(offeredSpeed('claude', 'claude-opus-5-5', 'ultrafast')).toBeNull()
    expect(offeredSpeed('claude', 'gone', 'fast')).toBeNull()
    expect(offeredSpeed('claude', 'claude-opus-5-5', undefined)).toBeNull()
  })
})

describe('resolveOfferedModel', () => {
  const claude = [
    { id: 'default', label: 'Default (recommended)' },
    { id: 'opus', label: 'Opus 5.5' },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5' },
    { id: 'claude-opus-4-8', label: 'Opus 4.8' },
  ]

  it('prefers an exact id or alias', () => {
    expect(resolveOfferedModel('claude-opus-4-8', claude)).toBe('claude-opus-4-8')
    expect(
      resolveOfferedModel('opus-latest', [{ id: 'opus', label: 'Opus', aliases: ['opus-latest'] }]),
    ).toBe('opus')
  })

  it('matches a registry id to the row the agent names the same model by', () => {
    expect(resolveOfferedModel('claude-opus-5-5', claude)).toBe('opus')
    expect(resolveOfferedModel('claude-haiku-4-5', claude)).toBe('claude-haiku-4-5-20251001')
  })

  it('finds nothing for a model the agent does not offer', () => {
    expect(resolveOfferedModel('claude-sonnet-5-5', claude)).toBeNull()
  })
})
