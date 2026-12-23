import { StrictMode, useState } from 'react'
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { defaultSettings } from '@ari/contracts/settings'
import {
  ONBOARDING_EXIT_MS,
  ONBOARDING_LAND_TIMEOUT_MS,
  OnboardingGate,
  type OnboardingWorkspaceProps,
} from './OnboardingGate'
import { isOnboardingShown, openSetup } from './onboarding-presence'

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, params?: unknown) => Promise<unknown>>(),
}))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
vi.mock('@ari/ui/theme-provider', () => ({
  useTheme: () => ({ resolvedScheme: 'dark', setMode: vi.fn() }),
}))
vi.mock('./OnboardingWizard', () => ({
  OnboardingWizard: ({
    returning,
    onLeave,
    onFinished,
  }: {
    returning: boolean
    onLeave: () => void
    onFinished: (outcome: unknown, finish: { animate: boolean }) => void
  }) => (
    <div>
      <h2>{returning ? 'Run setup again' : 'First setup'}</h2>
      <button onClick={onLeave}>Leave wizard</button>
      <button
        onClick={() =>
          onFinished({ sessionId: null, projectId: 'p1', driverKind: null }, { animate: true })
        }
      >
        Finish wizard
      </button>
    </div>
  ),
}))
function Workspace({ onOpenSetup, onLanded }: OnboardingWorkspaceProps) {
  const [count, setCount] = useState(0)
  return (
    <main aria-label="Workspace">
      <button onClick={() => setCount(count + 1)}>Count {count}</button>
      <button onClick={onOpenSetup}>Open setup</button>
      <button onClick={onLanded}>Land</button>
    </main>
  )
}
const mount = () => render(<OnboardingGate>{(props) => <Workspace {...props} />}</OnboardingGate>)
beforeEach(() => {
  invoke.mockReset()
  invoke.mockImplementation(async (method) =>
    method === 'settings.get' || method === 'settings.update' ? defaultSettings : [],
  )
})
afterEach(() => vi.useRealTimers())

describe('first-run gate', () => {
  it('keeps first-run setup when the only project and session belong to Aria', async () => {
    invoke.mockImplementation(async (method) => {
      if (method === 'settings.get' || method === 'settings.update') return defaultSettings
      if (method === 'project.list') return [{ id: 'helm' }]
      if (method === 'session.list') return [{ id: 'aria', projectId: 'helm' }]
      return []
    })
    mount()
    expect(await screen.findByText('First setup')).toBeInTheDocument()
  })
  it('waits for both lists and settings before deciding this is a new installation', async () => {
    let resolve!: (value: unknown[]) => void
    invoke.mockImplementation(async (method) => {
      if (method === 'settings.get' || method === 'settings.update') return defaultSettings
      if (method === 'session.list')
        return new Promise((done) => {
          resolve = done
        })
      return []
    })
    mount()
    expect(screen.getByRole('status')).toHaveTextContent('Checking your saved settings')
    expect(screen.queryByText('First setup')).not.toBeInTheDocument()
    await act(async () => {
      resolve([])
    })
    expect(screen.getByText('First setup')).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledWith('settings.update', { onboarding: { completedAt: null } })
  })

  it('does not mistake an interrupted setup for a legacy workspace', async () => {
    invoke.mockImplementation(async (method) =>
      method === 'settings.get'
        ? { ...defaultSettings, onboarding: { completedAt: null } }
        : [{ id: 'partially-added' }],
    )
    mount()
    expect(await screen.findByText('First setup')).toBeInTheDocument()
    expect(invoke.mock.calls.some(([method]) => method === 'settings.update')).toBe(false)
  })

  it('requires the pending marker to save before opening a new setup', async () => {
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation((method, params) =>
      method === 'settings.update' ? Promise.reject(new Error('read only')) : base(method, params),
    )
    mount()
    expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t read its saved settings')
    expect(screen.queryByText('First setup')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Ari for now' }))
    expect(screen.getByRole('main', { name: 'Workspace' })).toBeInTheDocument()
  })

  it('bypasses completed setup even with an empty workspace and a zero completion timestamp', async () => {
    invoke.mockImplementation(async (method) =>
      method === 'settings.get' ? { ...defaultSettings, onboarding: { completedAt: 0 } } : [],
    )
    mount()
    expect(await screen.findByRole('main', { name: 'Workspace' })).toBeInTheDocument()
    expect(screen.queryByText('First setup')).not.toBeInTheDocument()
    expect(invoke.mock.calls.some(([method]) => method === 'settings.update')).toBe(false)
  })

  it.each(['project.list', 'session.list'])(
    'migrates existing users when %s is non-empty, only once under StrictMode',
    async (existing) => {
      invoke.mockImplementation(async (method) => {
        if (method === 'settings.get' || method === 'settings.update') return defaultSettings
        return method === existing ? [{ id: 'existing' }] : []
      })
      render(
        <StrictMode>
          <OnboardingGate>{(props) => <Workspace {...props} />}</OnboardingGate>
        </StrictMode>,
      )
      await screen.findByRole('main', { name: 'Workspace' })
      expect(invoke.mock.calls.filter(([method]) => method === 'settings.update')).toHaveLength(1)
      expect(invoke).toHaveBeenCalledWith('settings.update', {
        onboarding: { completedAt: expect.any(Number) as unknown },
      })
    },
  )

  it.each(['settings.get', 'project.list', 'session.list'])(
    'does not classify a failed %s as first run and permits retry',
    async (failing) => {
      const base = invoke.getMockImplementation()!
      invoke.mockImplementation((method, params) =>
        method === failing ? Promise.reject(new Error('unreadable')) : base(method, params),
      )
      mount()
      expect(await screen.findByRole('alert')).toHaveTextContent('couldn’t read its saved settings')
      expect(screen.queryByText('First setup')).not.toBeInTheDocument()
      expect(invoke.mock.calls.some(([method]) => method === 'settings.update')).toBe(false)
      invoke.mockImplementation(base)
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }))
      expect(await screen.findByText('First setup')).toBeInTheDocument()
    },
  )

  it('never traps a hung boot request and ignores its late result after leaving', async () => {
    vi.useFakeTimers()
    let resolve!: (value: unknown) => void
    invoke.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    mount()
    await act(async () => {
      await vi.advanceTimersByTimeAsync(15_001)
    })
    expect(screen.getByRole('alert')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Open Ari for now' }))
    await act(async () => {
      resolve(defaultSettings)
    })
    expect(screen.getByRole('main', { name: 'Workspace' })).toBeInTheDocument()
    expect(invoke.mock.calls.some(([method]) => method === 'settings.update')).toBe(false)
    expect(screen.queryByText('First setup')).not.toBeInTheDocument()
  })

  it('does not block established users when their migration marker cannot be saved', async () => {
    invoke.mockImplementation(async (method) => {
      if (method === 'settings.get') return defaultSettings
      if (method === 'project.list') return [{ id: 'existing' }]
      if (method === 'settings.update') throw new Error('read only')
      return []
    })
    mount()
    expect(await screen.findByRole('main', { name: 'Workspace' })).toBeInTheDocument()
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
  })

  it('reopens setup without remounting the workspace or resetting its data', async () => {
    invoke.mockImplementation(async (method) =>
      method === 'settings.get' ? { ...defaultSettings, onboarding: { completedAt: 1 } } : [],
    )
    mount()
    fireEvent.click(await screen.findByRole('button', { name: 'Count 0' }))
    const trigger = screen.getByRole('button', { name: 'Open setup' })
    trigger.focus()
    fireEvent.click(trigger)
    expect(await screen.findByText('Run setup again')).toBeInTheDocument()
    expect(screen.queryByRole('main', { name: 'Workspace' })).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Leave wizard' }))
    await waitFor(() => expect(screen.getByRole('button', { name: 'Count 1' })).toBeVisible())
    expect(trigger).toHaveFocus()
    expect(
      invoke.mock.calls.every(([method]) =>
        ['settings.get', 'project.list', 'session.list'].includes(method),
      ),
    ).toBe(true)
  })

  it('opens setup for any surface that finds nothing is set up', async () => {
    invoke.mockImplementation(async (method) =>
      method === 'settings.get' ? { ...defaultSettings, onboarding: { completedAt: 1 } } : [],
    )
    const { unmount } = mount()
    await screen.findByRole('main', { name: 'Workspace' })
    act(() => openSetup())
    expect(await screen.findByText('Run setup again')).toBeInTheDocument()
    unmount()
    expect(() => openSetup()).not.toThrow()
  })

  it('marks setup as shown, then zooms it away over the live workspace', async () => {
    mount()
    expect(await screen.findByText('First setup')).toBeInTheDocument()
    expect(isOnboardingShown()).toBe(true)
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Finish wizard' }))
    expect(isOnboardingShown()).toBe(false)
    expect(screen.getByRole('main', { name: 'Workspace' })).toBeVisible()
    // The finished stage holds on top, inert, until the workspace has landed.
    const exit = document.querySelector('.ari-onboarding-exit')
    expect(exit).toHaveClass('is-holding')
    expect(exit).toHaveAttribute('inert')
    act(() => vi.advanceTimersByTime(ONBOARDING_EXIT_MS * 2))
    expect(exit).toHaveClass('is-holding')
    fireEvent.click(screen.getByRole('button', { name: 'Land' }))
    expect(exit).not.toHaveClass('is-holding')
    act(() => vi.advanceTimersByTime(ONBOARDING_EXIT_MS))
    expect(document.querySelector('.ari-onboarding-exit')).toBeNull()
    expect(screen.queryByText('First setup')).not.toBeInTheDocument()
  })

  it('zooms anyway when the workspace never reports landing', async () => {
    mount()
    expect(await screen.findByText('First setup')).toBeInTheDocument()
    vi.useFakeTimers()
    fireEvent.click(screen.getByRole('button', { name: 'Finish wizard' }))
    act(() => vi.advanceTimersByTime(ONBOARDING_LAND_TIMEOUT_MS))
    expect(document.querySelector('.ari-onboarding-exit')).not.toHaveClass('is-holding')
    act(() => vi.advanceTimersByTime(ONBOARDING_EXIT_MS))
    expect(document.querySelector('.ari-onboarding-exit')).toBeNull()
  })
})
