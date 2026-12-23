// @vitest-environment jsdom
// @vitest-environment-options {"url":"https://phone.test/"}
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { App } from './App'
import { useApp, type AppValue } from './lib/app-state'
import { DeviceKeyring, MemoryDeviceStore } from './lib/device-key'
import { GatewayClient, RemoteError } from './lib/gateway-client'
import { MobileSession } from './lib/session'
import type * as AppStateModule from './lib/app-state'

vi.mock('./lib/app-state', async (original) => ({
  ...(await original<typeof AppStateModule>()),
  useApp: vi.fn(),
}))
vi.mock('./shell/AppShell', () => ({ AppShell: () => <p>Workspace</p> }))

let app: AppValue
beforeEach(() => {
  history.replaceState(null, '', '/')
  app = {
    computers: [],
    activeComputer: null,
    addComputer: vi.fn(),
    switchComputer: vi.fn(),
    renameComputer: vi.fn(),
    origin: location.origin,
    booted: true,
    connection: 'revoked',
    session: new MobileSession({
      keyring: new DeviceKeyring(new MemoryDeviceStore()),
      client: new GatewayClient({ origin: location.origin }),
    }),
    capabilities: [],
    projects: [],
    sessions: [],
    aria: null,
    openAria: vi.fn(async () => 'aria'),
    newAriaChat: vi.fn(async () => 'aria'),
    bots: [],
    botsOffered: false,
    catalog: null,
    wake: 0,
    error: null,
    refreshing: false,
    lastSyncedAt: null,
    pairingCode: null,
    managedComputerId: null,
    chooseComputer: vi.fn(),
    changeComputer: vi.fn(),
    refresh: vi.fn(async () => {}),
    pair: vi.fn(async () => {}),
    reconnect: vi.fn(async () => {}),
    forget: vi.fn(async () => {}),
    rememberOrigin: vi.fn(),
  noteSent: vi.fn(),
  showingHome: vi.fn(),
  }
  vi.mocked(useApp).mockImplementation(() => app)
})
afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('Home Screen setup', () => {
  it('pairs the installed app from the short code shown on the computer', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'unpaired'
    const resolve = vi
      .spyOn(MobileSession.prototype, 'resolvePairingCode')
      .mockResolvedValue('inv_from_code')
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Connect to your computer' })).toBeTruthy()
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), {
      target: { value: 'k7qf-2m9x' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(app.pair).not.toHaveBeenCalled()
    await waitFor(() =>
      expect(app.pair).toHaveBeenCalledExactlyOnceWith('inv_from_code', 'My browser'),
    )
    expect(resolve).toHaveBeenCalledWith('K7QF2M9X')
    // Asking is all this phone can do: the workspace waits for the computer's Allow.
    expect(screen.queryByText('Workspace')).toBeNull()
  })

  it('says a wrong or expired code is wrong without leaving the screen', async () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'unpaired'
    vi.spyOn(MobileSession.prototype, 'resolvePairingCode').mockRejectedValue(
      new RemoteError('not_found', 'unknown code'),
    )
    render(<App />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), {
      target: { value: '0000-0000' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect((await screen.findByRole('alert')).textContent).toMatch(/not right, or it has run out/)
    expect(screen.getByRole('textbox', { name: 'Code' })).toBeTruthy()
  })

  it('accepts a pasted link within the installed app, and waits for the computer to allow it', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'unpaired'
    render(<App />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), {
      target: { value: `${location.origin}/#pair=inv_installed` },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(location.hash).toBe('')
    expect(app.pair).toHaveBeenCalledExactlyOnceWith('inv_installed', 'My browser')
    expect(screen.queryByText('Workspace')).toBeNull()
  })

  it('explains an address that carries no pairing code', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'unpaired'
    render(<App />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Code' }), {
      target: { value: 'https://phone.test/' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Connect' }))
    expect(screen.getByRole('alert').textContent).toMatch(/8-character code/)
    expect(app.pair).not.toHaveBeenCalled()
  })

  it('warns an iPhone in Safari that pairing here does not pair the Home Screen app', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS)')
    app.connection = 'unpaired'
    app.pairingCode = '482 913'
    history.replaceState(null, '', '/#pair=inv_safari')
    render(<App />)
    expect(screen.getByText(/connects Safari only/)).toBeTruthy()
    expect(screen.getByText(/Add to Home Screen/)).toBeTruthy()
  })

  it('does not show the Safari warning inside the installed app', () => {
    vi.spyOn(navigator, 'userAgent', 'get').mockReturnValue('Mozilla/5.0 (iPhone; CPU iPhone OS)')
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'unpaired'
    app.pairingCode = '482 913'
    history.replaceState(null, '', '/#pair=inv_app')
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Tap Allow on your computer' })).toBeTruthy()
    expect(screen.getByLabelText('Code 482 913')).toBeTruthy()
    expect(screen.queryByText(/connects Safari only/)).toBeNull()
  })

  it('opens a saved installed-app connection directly into the workspace', () => {
    vi.stubGlobal('matchMedia', () => ({ matches: true }))
    app.connection = 'connected'
    render(<App />)
    expect(screen.getByText('Workspace')).toBeTruthy()
    expect(screen.queryByRole('heading', { name: 'Connect to your computer' })).toBeNull()
  })
})

describe('revoked phone recovery', () => {
  it('replaces Retry with instructions for a fresh desktop approval', () => {
    render(<App />)
    expect(screen.getByRole('heading', { name: 'This phone was disconnected' })).toBeTruthy()
    expect(screen.getByText(/access was turned off on your computer/)).toBeTruthy()
    expect(screen.getByText(/Scan the code with this phone/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Retry' })).toBeNull()
    expect(app.pair).not.toHaveBeenCalled()
    expect(app.reconnect).not.toHaveBeenCalled()
  })

  it('accepts a fresh QR at launch despite a saved revoked identity', () => {
    history.replaceState(null, '', '/#pair=inv_fresh')
    render(<App />)
    expect(location.hash).toBe('')
    expect(app.pair).toHaveBeenCalledExactlyOnceWith('inv_fresh', 'My browser')
  })

  it('accepts a new fragment in an already running app, asking once', () => {
    const view = render(<App />)
    expect(app.pair).not.toHaveBeenCalled()
    act(() => {
      history.replaceState(null, '', '/#pair=inv_second')
      window.dispatchEvent(new HashChangeEvent('hashchange'))
    })
    expect(location.hash).toBe('')
    view.rerender(<App />)
    expect(app.pair).toHaveBeenCalledExactlyOnceWith('inv_second', 'My browser')
  })

  it('discards a consumed invitation after successful pairing', () => {
    history.replaceState(null, '', '/#pair=inv_consumed')
    const view = render(<App />)
    app.connection = 'connected'
    view.rerender(<App />)
    expect(screen.getByText('Workspace')).toBeTruthy()
    app.connection = 'unreachable'
    view.rerender(<App />)
    expect(screen.getByText('Workspace')).toBeTruthy()
    expect(screen.queryByText(/Tap Allow/)).toBeNull()
    expect(app.pair).toHaveBeenCalledOnce()
  })

  it('never asks again for a phone that already has access', () => {
    app.connection = 'unreachable'
    history.replaceState(null, '', '/#pair=inv_replayed')
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Can’t reach your computer' })).toBeTruthy()
    expect(app.pair).not.toHaveBeenCalled()
  })

  it('says why the computer refused, and leads back to typing a code', async () => {
    vi.mocked(app.pair).mockRejectedValue(new RemoteError('pairing_denied', 'denied'))
    history.replaceState(null, '', '/#pair=inv_refused')
    render(<App />)
    expect((await screen.findByRole('alert')).textContent).toMatch(/did not allow this phone/)
    // A refusal is final for this code: there is nothing to try again with.
    expect(screen.queryByRole('button', { name: 'Try again' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Type a code' }))
    expect(screen.getByRole('textbox', { name: 'Code' })).toBeTruthy()
    expect(app.pair).toHaveBeenCalledOnce()
  })

  it('welcomes the phone in once, when it is first let in', () => {
    app.connection = 'unpaired'
    const view = render(<App />)
    app.connection = 'connected'
    view.rerender(<App />)
    expect(screen.getByText('Workspace')).toBeTruthy()
    expect(document.querySelector('.arrival-words, .arrival')).toBeTruthy()
  })

  it('also offers pairing when the desktop has lost its device record', () => {
    app.connection = 'unknown-device'
    render(<App />)
    expect(screen.getByRole('heading', { name: 'Connect this phone again' })).toBeTruthy()
    expect(screen.getByText(/no longer knows this phone/)).toBeTruthy()
  })
})
