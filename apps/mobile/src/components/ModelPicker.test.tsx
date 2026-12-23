// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { ModelPicker, modelChipLabel } from './ModelPicker'

const app = vi.hoisted(() => ({
  catalog: null as RemoteModelCatalog | null,
  refreshing: false,
  refresh: vi.fn(async () => {}),
}))
vi.mock('../lib/app-state', () => ({ useApp: () => app }))
beforeEach(() => {
  app.catalog = {
    providers: [
      { driverKind: 'codex', available: true, models: [{ id: 'gpt-6.1', label: 'GPT 6.1' }] },
      {
        driverKind: 'opencode',
        available: true,
        models: [
          { id: 'anthropic/claude-sonnet', label: 'Sonnet' },
          { id: 'openai/gpt-6.1', label: 'GPT 6.1 via OpenCode' },
        ],
      },
      {
        driverKind: 'claude',
        available: false,
        reason: 'Sign in to Claude on your computer.',
        models: [{ id: 'sonnet', label: 'Sonnet' }],
      },
    ],
    defaults: {
      driverKind: 'opencode',
      modelId: null,
      configuredDriverKind: 'opencode',
      permissionMode: 'ask',
    },
  }
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
describe('the model chip in a session', () => {
  it('names the model, since the provider cannot change mid-session', () => {
    expect(modelChipLabel(app.catalog, 'codex', 'gpt-6.1')).toBe('GPT 6.1')
  })
  it('names the provider when the session uses its default model', () => {
    expect(modelChipLabel(app.catalog, 'codex', '')).toBe('Codex')
    expect(modelChipLabel(null, 'claude', '')).toBe('Claude Code')
  })
  it('shows a model the catalog does not know by its id', () => {
    expect(modelChipLabel(app.catalog, 'codex', 'gpt-next')).toBe('gpt-next')
  })
})

/** Enough models that the list is worth searching. */
function manyModels(): void {
  const provider = app.catalog!.providers.find((entry) => entry.driverKind === 'opencode')!
  provider.models = [
    ...provider.models,
    ...Array.from({ length: 8 }, (_, index) => ({ id: `local/${index}`, label: `Local ${index}` })),
  ]
}

function picker(fixedProvider = false): {
  select: ReturnType<typeof vi.fn>
  close: ReturnType<typeof vi.fn>
} {
  const select = vi.fn()
  const close = vi.fn()
  render(
    <ModelPicker
      driverKind="opencode"
      modelId=""
      fixedProvider={fixedProvider}
      onSelect={select}
      onClose={close}
    />,
  )
  return { select, close }
}

describe('desktop model picker', () => {
  it.each([
    ['qoder', 'Qoder'],
    ['muse', 'Muse Code'],
    ['antigravity', 'Antigravity'],
  ] as const)('selects %s models reported by the desktop', (kind, name) => {
    app.catalog!.providers.push({
      driverKind: kind,
      available: true,
      models: [{ id: 'native-model', label: 'Desktop model' }],
    })
    const { select } = picker()
    fireEvent.click(screen.getByRole('button', { name }))
    fireEvent.click(screen.getByRole('button', { name: /Desktop model/ }))
    expect(select).toHaveBeenCalledWith(kind, 'native-model')
    expect(modelChipLabel(app.catalog, kind, '')).toBe(name)
  })
  it('needs no search for a list read at a glance', () => {
    picker()
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('says why the model cannot change now, and offers none', () => {
    render(
      <ModelPicker
        driverKind="opencode"
        modelId=""
        locked="The model can change once this turn is done."
        onSelect={vi.fn()}
        onClose={vi.fn()}
      />,
    )
    expect(screen.getByRole('status').textContent).toContain('once this turn is done')
    expect(screen.queryByRole('button', { name: /Sonnet/ })).toBeNull()
  })

  it('searches the desktop list and sends the exact native model ID', () => {
    manyModels()
    const { select, close } = picker()
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search models' }), {
      target: { value: 'openai/' },
    })
    expect(screen.queryByRole('button', { name: /^Sonnet/ })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /GPT 6.1 via OpenCode/ }))
    expect(select).toHaveBeenCalledWith('opencode', 'openai/gpt-6.1')
    // The effort belongs to the model just chosen, so the menu stays for it.
    expect(close).not.toHaveBeenCalled()
  })

  it('resets the search when switching agents and exposes only their models', () => {
    manyModels()
    const { select } = picker()
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'sonnet' } })
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    fireEvent.click(screen.getByRole('button', { name: /^GPT 6.1/ }))
    expect(select).toHaveBeenCalledWith('codex', 'gpt-6.1')
  })

  it('chooses an agent by opening it, and finds its last model again on the way back', () => {
    const { select } = picker()
    fireEvent.click(screen.getByRole('button', { name: /^Sonnet/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    expect(select).toHaveBeenLastCalledWith('codex', '')
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }))
    expect(select).toHaveBeenLastCalledWith('opencode', 'anthropic/claude-sonnet')
  })

  it('goes back to the computer’s default when nothing else was chosen', () => {
    const select = vi.fn()
    render(<ModelPicker driverKind="" modelId="" onSelect={select} onClose={vi.fn()} />)
    fireEvent.click(screen.getByRole('button', { name: 'Codex' }))
    fireEvent.click(screen.getByRole('button', { name: 'OpenCode' }))
    expect(select).toHaveBeenLastCalledWith('', '')
  })

  it('explains an unavailable agent and cannot select its models', () => {
    const { select } = picker()
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }))
    expect(screen.getByRole('status').textContent).toContain('Sign in to Claude')
    expect(screen.queryByRole('button', { name: /Sonnet/ })).toBeNull()
    expect(select).not.toHaveBeenCalled()
  })

  it('offers models only, and ticks the default one until another is picked', () => {
    const codex = app.catalog!.providers[0]!
    codex.models.push({ id: 'gpt-mini', label: 'GPT Mini (recommended)', aliases: ['mini'] })
    codex.defaultModelId = 'mini'
    app.catalog!.defaults!.driverKind = 'codex'
    render(<ModelPicker driverKind="" modelId="" onSelect={vi.fn()} onClose={vi.fn()} />)
    const rows = screen.getAllByRole('listitem').map((row) => row.textContent)
    expect(rows).toEqual(['GPT 6.1', 'GPT Mini'])
    const pressed = (name: string): string | null =>
      screen.getByRole('button', { name }).getAttribute('aria-pressed')
    expect(pressed('GPT Mini')).toBe('true')
    expect(pressed('GPT 6.1')).toBe('false')
    expect(modelChipLabel(app.catalog, 'codex', '')).toBe('GPT Mini')
  })

  it('keeps an existing session within its own provider', () => {
    picker(true)
    expect(screen.queryByRole('button', { name: 'Codex' })).toBeNull()
    expect(screen.getByRole('button', { name: /Sonnet/ })).toBeTruthy()
  })
})
