import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TerminalDock } from './TerminalDock'
import { openTerminalTab, resetTerminalDock } from './terminal-dock'
import { requestTerminalTab } from './terminal-requests'

const { invokeFn } = vi.hoisted(() => ({ invokeFn: vi.fn() }))

vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke: invokeFn,
    subscribe: vi.fn(() => () => undefined),
  },
}))

// xterm needs a real layout engine. Standing in for the pane keeps the rail's
// own behaviour — tab state, cwd plumbing, mounted background shells — testable.
vi.mock('./TerminalPane', () => ({
  TerminalPane: ({
    terminalId,
    cwd,
    initialCommand,
    attachOnly,
    active,
  }: {
    terminalId: string
    cwd: string | null
    initialCommand?: string
    attachOnly?: boolean
    active: boolean
  }) => (
    <div
      data-testid="pane"
      data-id={terminalId}
      data-cwd={cwd ?? ''}
      data-command={initialCommand ?? ''}
      data-attach-only={String(attachOnly === true)}
      data-active={String(active)}
    />
  ),
}))

// `app.info` is deliberately absent: the dock used to fall back to the home
// directory when it had no project, and terminal.create refuses that path, so
// a resurrected fallback should blow up here rather than pass quietly.
function installRpc(detections: { kind: string; binaryPath: string | null }[] = []): void {
  invokeFn.mockImplementation(async (method: string) => {
    switch (method) {
      case 'providers.detect':
        return detections
      case 'terminal.kill':
        return undefined
      default:
        throw new Error(`unexpected method: ${String(method)}`)
    }
  })
}

function panes(): HTMLElement[] {
  return screen.queryAllByTestId('pane')
}

describe('TerminalDock', () => {
  beforeEach(() => {
    invokeFn.mockReset()
    resetTerminalDock()
  })

  it('opens one shell in the project folder as soon as the rail mounts', async () => {
    installRpc()
    render(<TerminalDock cwd={'D:\\Projects\\Ari'} />)

    await waitFor(() => expect(panes()).toHaveLength(1))
    // The shell must start where the user is working, not in the app's cwd.
    expect(panes()[0]).toHaveAttribute('data-cwd', 'D:\\Projects\\Ari')
    expect(panes()[0]).toHaveAttribute('data-active', 'true')
    expect(screen.getByRole('button', { name: 'Ari Terminal' })).toBeInTheDocument()
  })

  it('never mounts a remote-owned stored shell in the local rail', async () => {
    installRpc()
    const id = openTerminalTab({
      title: 'remote-only',
      cwd: '/remote',
      owner: {
        kind: 'remote',
        machineId: 'host',
        sessionId: 'sess_remote',
      },
    })
    render(<TerminalDock cwd="/local" />)
    await waitFor(() => expect(panes()).toHaveLength(1))
    expect(panes()[0]).toHaveAttribute('data-cwd', '/local')
    expect(panes()[0]).not.toHaveAttribute('data-id', id)
    expect(screen.queryByRole('button', { name: 'remote-only' })).not.toBeInTheDocument()
  })

  it('asks for a project instead of opening a shell it cannot run', async () => {
    const user = userEvent.setup()
    const onAddProject = vi.fn()
    installRpc()
    render(<TerminalDock cwd={null} onAddProject={onAddProject} />)

    expect(
      await screen.findByText(
        'Add a project to open a terminal — shells run inside a project folder.',
      ),
    ).toBeInTheDocument()
    // No shell: terminal.create jails its working directory against the
    // registered project folders, so a spawn from here only comes back refused.
    expect(panes()).toHaveLength(0)
    expect(screen.queryByRole('button', { name: 'New terminal' })).not.toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Add project' }))
    expect(onAddProject).toHaveBeenCalledOnce()
  })

  it('keeps parked shells when the new root has nowhere to run', async () => {
    installRpc()
    const rail = render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    rail.rerender(<TerminalDock cwd={null} />)

    // Parking the rail is not closing it: a shell still running must not blink
    // out because the next session has no project behind it.
    expect(panes()).toHaveLength(1)
    expect(screen.queryByText(/Add a project to open a terminal/)).not.toBeInTheDocument()
  })

  it('keeps background shells mounted when another tab takes focus', async () => {
    const user = userEvent.setup()
    installRpc()
    render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'New terminal' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Ari Terminal' }))

    // Both shells stay in the tree; only the newest is focused and visible.
    expect(panes()).toHaveLength(2)
    expect(panes().map((pane) => pane.dataset['active'])).toEqual(['false', 'true'])
    expect(screen.getByRole('button', { name: 'Ari Terminal 2' })).toBeInTheDocument()

    await user.click(screen.getByRole('button', { name: 'Ari Terminal' }))
    expect(panes().map((pane) => pane.dataset['active'])).toEqual(['true', 'false'])
  })

  it('closing a tab kills its pty and hands focus to the neighbour', async () => {
    const user = userEvent.setup()
    installRpc()
    render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))
    const firstId = panes()[0]?.dataset['id']

    await user.click(screen.getByRole('button', { name: 'New terminal' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Ari Terminal' }))
    const secondId = panes()[1]?.dataset['id']

    await user.click(screen.getByRole('button', { name: 'Close Ari Terminal 2' }))

    expect(invokeFn).toHaveBeenCalledWith('terminal.kill', { id: secondId })
    expect(panes()).toHaveLength(1)
    expect(panes()[0]).toHaveAttribute('data-id', firstId)
    expect(panes()[0]).toHaveAttribute('data-active', 'true')
  })

  it('emptying the rail by hand stays empty instead of respawning', async () => {
    const user = userEvent.setup()
    installRpc()
    render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'Close Ari Terminal' }))

    expect(await screen.findByText('No terminal open.')).toBeInTheDocument()
    expect(panes()).toHaveLength(0)
    await user.click(screen.getByRole('button', { name: 'Open a terminal' }))
    expect(panes()).toHaveLength(1)
  })

  it('offers installed agent CLIs in the launcher and runs them in a tab', async () => {
    const user = userEvent.setup()
    installRpc([
      { kind: 'claude', binaryPath: 'C:\\cli\\claude.cmd' },
      { kind: 'codex', binaryPath: null },
    ])
    render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    await user.click(screen.getByRole('button', { name: 'New terminal' }))

    const menu = await screen.findByRole('menu', { name: 'New terminal' })
    expect(menu).toHaveTextContent('Claude Code (claude)')
    // codex has no binary on this machine — it must not be offered.
    expect(menu).not.toHaveTextContent('Codex CLI')

    await user.click(screen.getByRole('menuitem', { name: 'Claude Code (claude)' }))

    expect(panes()[1]).toHaveAttribute('data-command', 'claude')
    expect(screen.getByRole('button', { name: 'Claude Code' })).toBeInTheDocument()
  })

  it('takes run-script requests as their own titled tab', async () => {
    installRpc()
    render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    act(() => {
      requestTerminalTab({ title: 'my-app: dev', cwd: '/repo/app', command: 'pnpm dev' })
    })

    await waitFor(() => expect(panes()).toHaveLength(2))
    expect(panes()[1]).toHaveAttribute('data-cwd', '/repo/app')
    expect(panes()[1]).toHaveAttribute('data-command', 'pnpm dev')
    expect(screen.getByRole('button', { name: 'my-app: dev' })).toBeInTheDocument()
  })

  it('attaches to a provider login terminal without a project and closes it by its host id', async () => {
    installRpc()
    requestTerminalTab({ id: 'setup_login', title: 'Work sign-in', cwd: '/home/user' })
    render(<TerminalDock cwd={null} />)

    expect(await screen.findByTestId('pane')).toHaveAttribute('data-id', 'setup_login')
    expect(panes()[0]).toHaveAttribute('data-attach-only', 'true')
    expect(panes()[0]).toHaveAttribute('data-command', '')
    await userEvent.click(screen.getByRole('button', { name: 'Close Work sign-in' }))
    expect(invokeFn).toHaveBeenCalledWith('terminal.kill', { id: 'setup_login' })
  })

  it('shows a queued sign-in instead of auto-opening a project shell over it', async () => {
    installRpc()
    requestTerminalTab({ id: 'setup_login', title: 'Work sign-in', cwd: '/home/user' })
    render(<TerminalDock cwd="/repo" />)

    expect(await screen.findByTestId('pane')).toHaveAttribute('data-id', 'setup_login')
    expect(panes()[0]).toHaveAttribute('data-active', 'true')
  })

  it('reopening the rail adopts the parked shells instead of spawning more', async () => {
    installRpc()
    const first = render(<TerminalDock cwd="/repo" />)
    await waitFor(() => expect(panes()).toHaveLength(1))
    const id = panes()[0]?.dataset['id']
    first.unmount()

    render(<TerminalDock cwd="/repo" />)

    await waitFor(() => expect(panes()).toHaveLength(1))
    expect(panes()[0]).toHaveAttribute('data-id', id)
    expect(invokeFn).not.toHaveBeenCalledWith('terminal.kill', expect.anything())
  })

  it('leaves closing the panel to the host tab row', async () => {
    const onClose = vi.fn()
    installRpc()
    render(<TerminalDock cwd="/repo" onClose={onClose} />)
    await waitFor(() => expect(panes()).toHaveLength(1))

    // The docked panel's tab row draws the one close button; the rail must not
    // repeat it, and the only × it shows belongs to a tab.
    expect(screen.queryByRole('button', { name: 'Close terminal panel' })).not.toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close Ari Terminal' })).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()
    expect(invokeFn).not.toHaveBeenCalledWith('terminal.kill', expect.anything())
  })
})
