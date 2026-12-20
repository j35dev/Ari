import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { CoworkConnectionView, CoworkHostView } from '@ari/contracts/cowork'
import { TeamSettings } from '../settings/TeamSettings'
import { CreateTeam } from './CoworkSetup'
import { MoveServerDialog } from './MoveServerDialog'
import { resetCoworkStore } from './cowork-store'

const invoke = vi.hoisted(() => vi.fn())
const stream = vi.hoisted(() => ({ push: (_update: unknown): void => undefined }))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke,
    subscribe: (_name: string, _params: unknown, listener: (payload: unknown) => void) => {
      stream.push = listener
      return () => undefined
    },
  },
}))

const CONNECTION: CoworkConnectionView = {
  teamId: 'team-1',
  teamName: 'Northwind',
  server: 'https://old-name.trycloudflare.com',
  memberId: 'jay',
  status: 'offline',
  error: 'The team server could not be reached.',
}

function hostView(patch: Partial<CoworkHostView> = {}): CoworkHostView {
  return {
    enabled: false,
    status: 'off',
    error: null,
    port: null,
    serverId: null,
    lan: [],
    share: null,
    internet: {
      mode: 'off',
      status: 'off',
      address: null,
      error: null,
      namedAddress: null,
      hasToken: false,
    },
    ...patch,
  }
}

beforeEach(() => {
  resetCoworkStore()
  invoke.mockReset()
  invoke.mockResolvedValue([])
})

describe('creating a team', () => {
  it('hosts it on this computer unless told otherwise', async () => {
    const user = userEvent.setup()
    invoke.mockImplementation((method: string) =>
      Promise.resolve(method === 'cowork.host.create' ? { ...CONNECTION, status: 'online' } : []),
    )
    render(<CreateTeam hasTeams={false} />)
    expect(screen.getByRole('radio', { name: 'Host on this computer' })).toBeChecked()
    expect(screen.queryByPlaceholderText('https://team.example.com')).not.toBeInTheDocument()
    await user.type(screen.getByPlaceholderText('Northwind'), 'Northwind')
    await user.type(screen.getByPlaceholderText('Maya'), 'Maya')
    await user.click(screen.getByRole('button', { name: 'Create team' }))
    expect(invoke).toHaveBeenCalledWith('cowork.host.create', { team: 'Northwind', name: 'Maya' })
  })

  it('uses a server address when the team server runs elsewhere', async () => {
    const user = userEvent.setup()
    invoke.mockImplementation((method: string) =>
      Promise.resolve(method === 'cowork.create' ? { ...CONNECTION, status: 'online' } : []),
    )
    render(<CreateTeam hasTeams={false} />)
    await user.click(screen.getByRole('radio', { name: 'On a server you or your company runs' }))
    await user.type(
      screen.getByPlaceholderText('https://team.example.com'),
      'https://t.example.com',
    )
    await user.type(screen.getByPlaceholderText('Northwind'), 'Northwind')
    await user.clear(screen.getByPlaceholderText('Maya'))
    await user.type(screen.getByPlaceholderText('Maya'), 'Maya')
    await user.click(screen.getByRole('button', { name: 'Create team' }))
    expect(invoke).toHaveBeenCalledWith(
      'cowork.create',
      expect.objectContaining({ server: 'https://t.example.com', team: 'Northwind' }),
    )
    expect(invoke).not.toHaveBeenCalledWith('cowork.host.create', expect.anything())
  })
})

describe('a server that moved', () => {
  it('asks Ari to check the new address, and says why it refused', async () => {
    const user = userEvent.setup()
    const onClose = vi.fn()
    invoke.mockRejectedValueOnce(
      new Error('That address is a different team server, so Ari did not send it your team pass.'),
    )
    render(<MoveServerDialog connection={CONNECTION} onClose={onClose} />)
    await user.type(
      screen.getByRole('textbox', { name: 'New server address' }),
      'https://new-name.trycloudflare.com',
    )
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    expect(invoke).toHaveBeenCalledWith('cowork.move', {
      teamId: 'team-1',
      server: 'https://new-name.trycloudflare.com',
    })
    expect(await screen.findByText(/different team server/)).toBeInTheDocument()
    expect(onClose).not.toHaveBeenCalled()

    invoke.mockResolvedValueOnce({ ...CONNECTION, status: 'connecting' })
    await user.click(screen.getByRole('button', { name: 'Connect' }))
    await waitFor(() => expect(onClose).toHaveBeenCalled())
  })
})

describe('Settings, Team', () => {
  it('turns hosting on and shows where teammates connect', async () => {
    const user = userEvent.setup()
    invoke.mockImplementation((method: string) =>
      Promise.resolve(
        method === 'cowork.host.get'
          ? hostView()
          : method === 'cowork.host.set'
            ? hostView({ enabled: true, status: 'starting' })
            : [],
      ),
    )
    render(<TeamSettings />)
    const toggle = await screen.findByRole('switch', {
      name: 'Host a team server on this computer',
    })
    await waitFor(() => expect(toggle).toBeEnabled())
    await user.click(toggle)
    expect(invoke).toHaveBeenCalledWith('cowork.host.set', { enabled: true })

    act(() =>
      stream.push({
        kind: 'host',
        host: hostView({
          enabled: true,
          status: 'running',
          port: 7420,
          lan: ['http://192.168.1.20:7420'],
          share: 'https://bright-otter.trycloudflare.com',
          internet: {
            mode: 'quick',
            status: 'online',
            address: 'https://bright-otter.trycloudflare.com',
            error: null,
            namedAddress: null,
            hasToken: false,
          },
        }),
      }),
    )
    expect(screen.getByText('http://192.168.1.20:7420')).toBeInTheDocument()
    expect(screen.getByText('https://bright-otter.trycloudflare.com')).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Reachable over the internet' })).toBeChecked()
  })
})
