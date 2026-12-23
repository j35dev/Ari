// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useState, type ReactNode } from 'react'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { SessionControls } from './SessionControls'

const app = vi.hoisted(() => ({
  catalog: null as RemoteModelCatalog | null,
  session: {
    supports: vi.fn((_op: string) => false),
    query: vi.fn<(op: string, params: unknown) => Promise<unknown>>(),
  },
}))
vi.mock('../lib/app-state', () => ({ useApp: () => app }))

beforeEach(() => {
  app.session.supports.mockImplementation(() => false)
  app.catalog = {
    providers: [
      {
        driverKind: 'codex',
        models: [{ id: 'gpt', label: 'GPT' }],
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High', description: 'Thinks longer', current: true },
        ],
        modes: [],
      },
      { driverKind: 'claude', models: [], efforts: [], modes: [] },
      { driverKind: 'opencode', models: [] },
    ],
  }
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

function controls(overrides: Partial<Parameters<typeof SessionControls>[0]> = {}): {
  onEffort: ReturnType<typeof vi.fn>
  onMode: ReturnType<typeof vi.fn>
  onModel: ReturnType<typeof vi.fn>
} {
  const handlers = { onEffort: vi.fn(), onMode: vi.fn(), onModel: vi.fn() }
  render(
    <SessionControls
      driverKind="codex"
      modelId="gpt"
      modelLabel="GPT"
      effort={null}
      permissionMode="ask"
      {...handlers}
      {...overrides}
    />,
  )
  return handlers
}

const slider = (): HTMLElement => screen.getByRole('slider', { name: 'Effort' })

describe('session controls', () => {
  it('shows the levels of the agent switched to at once, before any model is chosen', () => {
    app.catalog!.providers[1] = {
      driverKind: 'claude',
      models: [{ id: 'opus', label: 'Opus' }],
      efforts: [
        { id: 'medium', label: 'Medium', current: true },
        { id: 'ultra', label: 'Ultra' },
      ],
      modes: [],
    }
    function Draft(): ReactNode {
      const [kind, setKind] = useState('codex')
      return (
        <SessionControls
          driverKind={kind}
          modelId=""
          modelLabel={kind}
          effort={null}
          permissionMode="ask"
          onModel={setKind}
          onEffort={vi.fn()}
          onMode={vi.fn()}
        />
      )
    }
    render(<Draft />)
    fireEvent.click(screen.getByRole('button', { name: 'Model: codex, effort: High' }))
    fireEvent.click(screen.getByRole('button', { name: 'Claude Code' }))
    expect(slider().getAttribute('aria-valuetext')).toBe('Medium')
    expect(slider().getAttribute('aria-valuemax')).toBe('1')
    expect(screen.getByRole('button', { name: 'Model: claude, effort: Medium' })).toBeTruthy()
  })

  it('uses the levels the catalog lists for the model itself', () => {
    app.catalog!.providers[0]!.models = [
      { id: 'gpt', label: 'GPT', efforts: [{ id: 'light', label: 'Light', current: true }] },
    ]
    controls()
    expect(screen.getByRole('button', { name: 'Model: GPT, effort: Light' })).toBeTruthy()
  })

  it('chooses the level under the finger as it lets go', () => {
    const { onEffort } = controls()
    fireEvent.click(screen.getByRole('button', { name: /^Model/ }))
    vi.spyOn(slider(), 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 256, 56))
    fireEvent.pointerDown(slider(), { clientX: 200 })
    fireEvent.pointerMove(slider(), { clientX: 40 })
    expect(slider().getAttribute('aria-valuetext')).toBe('Low')
    expect(onEffort).not.toHaveBeenCalled()
    fireEvent.pointerUp(slider(), { clientX: 40 })
    expect(onEffort).toHaveBeenCalledExactlyOnceWith('low')
  })

  it('shows a level as chosen while the computer is still being told, and takes it back if refused', async () => {
    let settle!: () => void
    controls({ onEffort: () => new Promise<void>((done) => (settle = done)) })
    fireEvent.click(screen.getByRole('button', { name: /^Model/ }))
    fireEvent.keyDown(slider(), { key: 'Home' })
    expect(slider().getAttribute('aria-valuetext')).toBe('Low')
    await act(async () => settle())
    expect(slider().getAttribute('aria-valuetext')).toBe('High')
  })

  it('shows the model with the effort in use as one button, beside the permission mode', () => {
    controls()
    expect(screen.getAllByRole('button')).toHaveLength(2)
    expect(screen.getByRole('button', { name: 'Model: GPT, effort: High' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Permissions: Ask' })).toBeTruthy()
  })

  it('changes the model from that button', () => {
    const { onModel } = controls({ modelId: '' })
    fireEvent.click(screen.getByRole('button', { name: /^Model: GPT/ }))
    fireEvent.click(screen.getByRole('button', { name: 'GPT' }))
    expect(onModel).toHaveBeenCalledWith('codex', 'gpt')
    expect(screen.getByRole('slider', { name: 'Effort' })).toBeTruthy()
  })

  it('changes effort in the same menu, explaining the level in use', () => {
    const { onEffort } = controls()
    fireEvent.click(screen.getByRole('button', { name: /effort: High$/ }))
    expect(screen.getByRole('dialog', { name: 'Agent and model' }).textContent).toContain(
      'Thinks longer',
    )
    const slider = screen.getByRole('slider', { name: 'Effort' })
    expect(slider.getAttribute('aria-valuetext')).toBe('High')
    fireEvent.keyDown(slider, { key: 'ArrowLeft' })
    expect(onEffort).toHaveBeenCalledWith('low')
  })

  it('changes permission mode from a sheet that says what each mode allows', () => {
    const { onMode } = controls()
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }))
    expect(screen.getByRole('dialog', { name: 'Permissions' }).textContent).toContain(
      'Approve everything automatically',
    )
    fireEvent.click(screen.getByRole('button', { name: /^Full access/ }))
    expect(onMode).toHaveBeenCalledWith('full')
  })

  it('leaves effort out for a provider with no levels', () => {
    controls({ driverKind: 'claude', modelLabel: 'Claude Code' })
    expect(screen.queryByRole('button', { name: /effort/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Permissions: Ask' })).toBeTruthy()
  })

  it('offers only the model against a desktop that cannot accept effort or mode', () => {
    controls({ driverKind: 'opencode', modelLabel: 'OpenCode' })
    expect(screen.getByRole('button', { name: 'Model: OpenCode' })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /effort/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Permissions/ })).toBeNull()
  })

  it('asks the desktop for the selected model’s own levels when it can', async () => {
    app.session.supports.mockImplementation((op) => op === 'models.efforts')
    app.session.query.mockResolvedValue({
      efforts: [
        { id: 'max', label: 'Max' },
        { id: 'low', label: 'Low', current: true },
      ],
    })
    const { onEffort } = controls()
    fireEvent.click(screen.getByRole('button', { name: /effort: High$/ }))
    await waitFor(() => expect(slider().getAttribute('aria-valuetext')).toBe('Low'))
    // Sent highest first, still drawn lowest first.
    fireEvent.keyDown(slider(), { key: 'End' })
    expect(app.session.query).toHaveBeenCalledWith('models.efforts', {
      driverKind: 'codex',
      modelId: 'gpt',
    })
    expect(onEffort).toHaveBeenCalledWith('max')
  })

  it('keeps the model for this turn, while effort can still change', () => {
    const { onEffort } = controls({ running: true })
    fireEvent.click(screen.getByRole('button', { name: /^Model/ }))
    expect(screen.getByRole('status').textContent).toContain('once this turn is done')
    expect(screen.queryByRole('button', { name: 'GPT' })).toBeNull()
    fireEvent.keyDown(slider(), { key: 'Home' })
    expect(onEffort).toHaveBeenCalledWith('low')
  })

  it('says a mode chosen mid-turn applies to the next turn', () => {
    controls({ running: true })
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }))
    expect(screen.getByRole('dialog').textContent).toContain('Applies to the next turn')
  })

  it('locks every control while disabled', () => {
    controls({ disabled: true })
    for (const chip of screen.getAllByRole('button'))
      expect((chip as HTMLButtonElement).disabled).toBe(true)
  })
})
