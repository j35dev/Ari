import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { AgentNeeded, useAgentNeeded } from './AgentNeeded'
import { setSetupOpener } from './onboarding-presence'

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, params?: unknown) => Promise<unknown>>(),
}))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const catalog = (...providers: Partial<RemoteModelCatalog['providers'][number]>[]) =>
  ({
    providers: [
      // Always listed; without a key it cannot answer.
      { driverKind: 'ari-core', installed: true, available: false, models: [] },
      ...providers,
    ],
  }) as unknown as RemoteModelCatalog
const signedIn = (value: boolean | null) =>
  invoke.mockResolvedValue({
    accounts: [{ id: 'a', active: true, identity: value === null ? null : { signedIn: value } }],
  })
beforeEach(() => {
  invoke.mockReset()
})

describe('agent needed', () => {
  it('is needed when nothing is installed or everything is signed out', () => {
    const { result } = renderHook(() =>
      useAgentNeeded(
        catalog(
          { driverKind: 'claude', installed: false },
          { driverKind: 'codex', installed: true, authStatus: 'unauthenticated' },
        ),
      ),
    )
    expect(result.current).toBe(true)
    expect(invoke).not.toHaveBeenCalled()
  })

  it.each([
    [false, true],
    [true, false],
    [null, false],
  ])('believes Claude itself over the files it leaves (%s)', async (value, needed) => {
    signedIn(value)
    const rows = catalog({ driverKind: 'claude', installed: true, authStatus: 'authenticated' })
    const { result } = renderHook(() => useAgentNeeded(rows))
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    await act(async () => undefined)
    expect(result.current).toBe(needed)
  })

  it('is not needed with a key, or before the catalog is known', () => {
    const core = {
      providers: [{ driverKind: 'ari-core', available: true, models: [] }],
    } as unknown as RemoteModelCatalog
    expect(renderHook(() => useAgentNeeded(core)).result.current).toBe(false)
    expect(renderHook(() => useAgentNeeded(null)).result.current).toBe(false)
  })

  it('opens setup from its one button', () => {
    const open = vi.fn()
    setSetupOpener(open)
    render(<AgentNeeded />)
    fireEvent.click(screen.getByRole('button', { name: 'Set up' }))
    expect(open).toHaveBeenCalledOnce()
    setSetupOpener(null)
  })
})
