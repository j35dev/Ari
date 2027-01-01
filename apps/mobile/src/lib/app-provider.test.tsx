// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AppProvider, useApp } from './app-state'
import { MemoryDeviceStore } from './device-key'
import type { ConnectionState } from './session'

const control = vi.hoisted<{
  state: ConnectionState
  change: (state: ConnectionState) => void
  connect: ReturnType<typeof vi.fn<() => void>>
  query: ReturnType<typeof vi.fn<(op: string) => Promise<unknown>>>
  offers: string[]
}>(() => ({
  state: 'connected',
  change: (_state: ConnectionState): void => {},
  connect: vi.fn(),
  query: vi.fn<(op: string) => Promise<unknown>>(),
  offers: [],
}))
vi.mock('./session', () => ({
  MobileSession: class {
    capabilities = ['project.list', 'session.list', ...control.offers]
    constructor(options: { onState: (state: ConnectionState) => void }) {
      control.change = (state) => {
        control.state = state
        options.onState(state)
      }
    }
    get usable(): boolean {
      return control.state === 'connected'
    }
    get state(): ConnectionState {
      return control.state
    }
    async connect(): Promise<ConnectionState> {
      control.connect()
      control.change('connected')
      return 'connected'
    }
    supports(op: string): boolean {
      return control.offers.includes(op)
    }
    disconnect(): void {}
    query(op: string): Promise<unknown> {
      return control.query(op)
    }
  },
}))

function Probe(): React.ReactNode {
  const app = useApp()
  return <>
    <p>{`${app.connection}:${app.projects.length}:${app.sessions.length}`}</p>
    <p data-testid="origin">{app.origin}</p>
    <p data-testid="computers">{app.computers.map((computer) => computer.origin).join(',')}</p>
    <button onClick={() => app.addComputer('https://studio.tailnet.ts.net:8443/#pair=invite', 'Studio')}>Add private computer</button>
    <button onClick={() => void app.forget()}>Forget selected</button>
  </>
}
afterEach(() => {
  cleanup()
  localStorage.clear()
  sessionStorage.clear()
  vi.clearAllMocks()
  control.offers = []
})

describe('the Chiefs of a computer', () => {
  const Chiefs = (): React.ReactNode => {
    const app = useApp()
    return (
      <>
        <p data-testid="lists">{`${app.sessions.length}:${app.chiefsOff ? 'off' : app.chiefsOffered ? app.chiefs.length : 'none'}`}</p>
        <button onClick={() => void app.refresh()}>Refresh</button>
      </>
    )
  }

  it('never hold back the chats, and stay as they were when they cannot be read', async () => {
    control.offers = ['chiefs.list']
    let answer: ((chiefs: unknown) => void) | undefined
    control.query.mockImplementation((op) =>
      op === 'chiefs.list'
        ? new Promise((resolve) => {
            answer = resolve
          })
        : Promise.resolve([{}]),
    )
    render(
      <AppProvider store={new MemoryDeviceStore()}>
        <Chiefs />
      </AppProvider>,
    )
    const lists = (): string | null => screen.getByTestId('lists').textContent
    await waitFor(() => expect(lists()).toBe('1:none'))
    await act(async () => answer?.([{ id: 'chief_1' }]))
    expect(lists()).toBe('1:1')
    control.query.mockImplementation(async (op) => {
      if (op === 'chiefs.list') throw new Error('unreadable')
      return [{}, {}]
    })
    fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
    await waitFor(() => expect(lists()).toBe('2:1'))
    // Turned off on the computer and on again, without signing in again.
    for (const [answered, shown] of [
      [null, '1:off'],
      [[{ id: 'chief_1' }], '1:1'],
    ] as const) {
      control.query.mockImplementation(async (op) => (op === 'chiefs.list' ? answered : [{}]))
      fireEvent.click(screen.getByRole('button', { name: 'Refresh' }))
      await waitFor(() => expect(lists()).toBe(shown))
    }
  })
})

describe('private computer origin selection', () => {
  it('opens the destination PWA, clears old metadata and never creates a cross-origin client', async () => {
    control.query.mockResolvedValue([{}])
    const navigate = vi.fn()
    render(<AppProvider store={new MemoryDeviceStore()} navigateTo={navigate}><Probe /></AppProvider>)
    await screen.findByText('connected:1:1')
    control.connect.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Add private computer' }))
    expect(navigate).toHaveBeenCalledOnce()
    const destination = new URL(navigate.mock.calls[0]![0] as string)
    expect(destination.origin).toBe('https://studio.tailnet.ts.net:8443')
    expect(new URLSearchParams(destination.hash.slice(1)).get('pair')).toBe('invite')
    expect(screen.getByText('unpaired:0:0')).toBeTruthy()
    expect(control.connect).not.toHaveBeenCalled()
  })
  it('starts at the serving origin and forgets only that computer’s key and receipts', async () => {
    const other = 'https://travel.tailnet.ts.net'
    localStorage.setItem('ari.remote.origin', other)
    sessionStorage.setItem(`ari.pending:${location.origin}:phone:same`, 'current')
    sessionStorage.setItem(`ari.pending:${other}:phone:same`, 'other')
    control.query.mockResolvedValue([])
    render(<AppProvider store={new MemoryDeviceStore()}><Probe /></AppProvider>)
    await screen.findByText('connected:0:0')
    expect(screen.getByTestId('origin').textContent).toBe(location.origin)
    fireEvent.click(screen.getByRole('button', { name: 'Forget selected' }))
    await waitFor(() => expect(screen.getByTestId('computers').textContent).toBe(other))
    expect(sessionStorage.getItem(`ari.pending:${location.origin}:phone:same`)).toBeNull()
    expect(sessionStorage.getItem(`ari.pending:${other}:phone:same`)).toBe('other')
  })
})

describe('the name of the computer', () => {
  it('is asked for once this phone is let in', async () => {
    control.query.mockImplementation((op) =>
      Promise.resolve(op === 'gateway.info' ? { name: 'Office PC' } : []),
    )
    function Name(): React.ReactNode {
      return <p>{useApp().activeComputer?.name}</p>
    }
    render(<AppProvider store={new MemoryDeviceStore()}><Name /></AppProvider>)
    expect(screen.queryByText('Office PC')).toBeNull()
    await screen.findByText('Office PC')
  })
})

describe('the order of the chats', () => {
  function Order(): React.ReactNode {
    const app = useApp()
    return (
      <>
        <p data-testid="order">
          {app.sessions
            .toSorted((a, b) => b.updatedAt - a.updatedAt)
            .map((entry) => entry.id)
            .join()}
        </p>
        <button onClick={() => app.noteSent('old', true)}>Sent</button>
        <button onClick={() => app.noteSent('old', false)}>Not sent</button>
        <button onClick={() => app.showingHome(true)}>Home</button>
      </>
    )
  }
  it('puts a chat first as a message leaves for it, and reads the list again on Home', async () => {
    const rows = [
      { id: 'new', projectId: 'ari', updatedAt: 20 },
      { id: 'old', projectId: 'ari', updatedAt: 10 },
    ]
    control.query.mockImplementation(async (op) => (op === 'session.list' ? rows : []))
    render(
      <AppProvider store={new MemoryDeviceStore()}>
        <Order />
      </AppProvider>,
    )
    const order = (): string | null => screen.getByTestId('order').textContent
    await waitFor(() => expect(order()).toBe('new,old'))
    fireEvent.click(screen.getByRole('button', { name: 'Sent' }))
    expect(order()).toBe('old,new')
    fireEvent.click(screen.getByRole('button', { name: 'Not sent' }))
    expect(order()).toBe('new,old')
    control.query.mockClear()
    fireEvent.click(screen.getByRole('button', { name: 'Home' }))
    await waitFor(() => expect(control.query).toHaveBeenCalledWith('session.list'))
  })
})

describe('revocation privacy', () => {
  it('clears workspace metadata, ignores late reads, and does not reconnect on foreground', async () => {
    let resolveProjects: ((value: unknown) => void) | undefined
    control.query.mockImplementation(async () => [{}])
    render(
      <AppProvider store={new MemoryDeviceStore()}>
        <Probe />
      </AppProvider>,
    )
    await waitFor(() => expect(screen.getByText('connected:1:1')).toBeTruthy())
    control.query.mockImplementation((op) =>
      op === 'project.list'
        ? new Promise((resolve) => {
            resolveProjects = resolve
          })
        : Promise.resolve([{}]),
    )
    act(() => {
      window.dispatchEvent(new Event('online'))
    })
    await waitFor(() => expect(resolveProjects).toBeDefined())
    act(() => {
      control.change('revoked')
    })
    expect(screen.getByText('revoked:0:0')).toBeTruthy()
    await act(async () => {
      resolveProjects?.([{}])
    })
    expect(screen.getByText('revoked:0:0')).toBeTruthy()
    control.connect.mockClear()
    act(() => {
      window.dispatchEvent(new Event('online'))
      document.dispatchEvent(new Event('visibilitychange'))
    })
    expect(control.connect).not.toHaveBeenCalled()
  })
})
