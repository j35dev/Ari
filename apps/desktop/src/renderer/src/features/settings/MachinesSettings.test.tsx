import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { MachinesSettings } from './MachinesSettings'
import { MachinesProvider } from '../machines/use-machines'
import { machineFixture } from '../machines/fixtures.test-support'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => undefined) }))
vi.mock('../../lib/rpc', () => ({ rpc: mocks }))

describe('Machines settings', () => {
  beforeEach(() => {
    mocks.invoke.mockReset()
    mocks.invoke.mockImplementation(async (method) => (method === 'machines.list' ? [] : undefined))
  })
  it('adds a tailnet link and discovers peers without pairing automatically', async () => {
    const user = userEvent.setup()
    const host = machineFixture()
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'machines.list') return []
      if (method === 'machines.discover')
        return [{ name: host.name, routes: host.routes, identity: host.identity }]
      if (method === 'machines.add') return host
      throw new Error('unexpected mutation')
    })
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    await user.type(
      screen.getByRole('textbox', { name: 'SSH host, tailnet URL or pairing link' }),
      'https://host-a.example.ts.net/#pair=invitation',
    )
    await user.click(screen.getByRole('button', { name: 'Add computer' }))
    expect(mocks.invoke).toHaveBeenCalledWith('machines.add', {
      address: 'https://host-a.example.ts.net/#pair=invitation',
    })
    await user.click(screen.getByRole('button', { name: 'Discover computers' }))
    await screen.findByText(host.name)
    expect(mocks.invoke.mock.calls.some(([method]) => method === 'machines.pair')).toBe(false)
  })
  it('shows the confirmation code and waits for host approval, then labels the authenticated terminal grant', async () => {
    const user = userEvent.setup()
    const host = { ...machineFixture(), status: 'unpaired' as const }
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'machines.list') return [host]
      if (method === 'machines.pair') {
        host.status = 'pairing' as 'unpaired'
        return {
          machineId: host.id,
          status: 'pairing',
          confirmationCode: 'ABCD-EFGH',
          expiresAt: 1_790_000_000_000,
          error: null,
        }
      }
      if (method === 'machines.pairStatus')
        return {
          machineId: host.id,
          status: 'pairing',
          confirmationCode: 'ABCD-EFGH',
          expiresAt: 1_790_000_000_000,
          error: null,
        }
      throw new Error('unexpected RPC')
    })
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    await user.type(
      await screen.findByRole('textbox', { name: 'Pairing code from host' }),
      'ABCD1234',
    )
    await user.click(screen.getByRole('button', { name: 'Request pairing' }))
    await screen.findByText('Waiting for host approval')
    expect(screen.getByText('ABCD-EFGH')).toBeInTheDocument()
    expect(screen.getByText(/Terminal not granted/)).toBeInTheDocument()
    expect(mocks.invoke).toHaveBeenCalledWith('machines.pair', {
      machineId: 'host-a',
      displayName: 'Ari desktop',
      code: 'ABCD1234',
    })
    expect(mocks.invoke.mock.calls.some(([method]) => method === 'remote.approve')).toBe(false)
  })
  it('checks an SSH host before anything else, and offers the names of the SSH config', async () => {
    const user = userEvent.setup()
    const host = {
      ...machineFixture(),
      status: 'unpaired' as const,
      routes: [{ kind: 'ssh' as const, origin: 'ssh://my-server', source: 'manual' as const }],
    }
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'machines.list') return [host]
      if (method === 'machines.sshHosts') return ['my-server', 'build-box', 'web']
      if (method === 'machines.sshCheck')
        return {
          ok: false,
          failure: {
            step: 'connect',
            message: 'SSH was refused.',
            command: 'ssh build-box',
            sandbox: false,
          },
        }
      throw new Error('unexpected RPC')
    })
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    // Over SSH there is no code to type, and a saved computer is not offered again.
    await screen.findByRole('button', { name: 'Request pairing' })
    expect(screen.queryByRole('textbox', { name: 'Pairing code from host' })).toBeNull()
    await user.click(await screen.findByRole('button', { name: 'build-box' }))
    expect(screen.queryByRole('button', { name: 'my-server' })).toBeNull()
    expect(mocks.invoke.mock.calls.some(([method]) => method === 'machines.sshCheck')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Add computer' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('SSH was refused.')
    expect(mocks.invoke).toHaveBeenCalledWith('machines.sshCheck', { address: 'build-box' })
    expect(mocks.invoke.mock.calls.some(([method]) => method === 'machines.add')).toBe(false)
  })
  it('offers an update only for an older Ari that was reached over SSH', async () => {
    const host = { ...machineFixture(), sshUpdate: true, status: 'incompatible' as const }
    mocks.invoke.mockImplementation(async (method) => (method === 'machines.list' ? [host] : null))
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    expect(await screen.findByRole('button', { name: 'Update Ari there' })).toBeEnabled()
    expect(screen.queryByText(/Update Ari on the host/)).toBeNull()
  })
  it('lets agents work on a machine only after the user turns it on', async () => {
    let host = machineFixture()
    mocks.invoke.mockImplementation(async (method, params) => {
      if (method === 'machines.setAllowAgents')
        host = { ...host, allowAgents: (params as { allowed: boolean }).allowed }
      return method === 'machines.list' ? [host] : method === 'machines.sshHosts' ? [] : host
    })
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    const row = await screen.findByRole('switch', { name: `Let agents work on ${host.name}` })
    expect(row).not.toBeChecked()
    expect(screen.getByText('Let agents work here')).toBeVisible()
    await userEvent.click(row)
    expect(mocks.invoke).toHaveBeenCalledWith('machines.setAllowAgents', {
      machineId: 'host-a',
      allowed: true,
    })
    await waitFor(() => expect(row).toBeChecked())
  })
  it('says that a computer is waking up after Reconnect, and can stop that', async () => {
    const user = userEvent.setup()
    const offline = {
      ...machineFixture(),
      name: 'Sandbox',
      status: 'offline' as const,
      error: 'SSH could not connect to sandbox.',
    }
    let host: object = offline
    let end: (view: object) => void = () => undefined
    mocks.invoke.mockImplementation(async (method) => {
      if (method === 'machines.list') return [host]
      if (method === 'machines.sshHosts') return []
      if (method === 'machines.connect') {
        host = { ...offline, reaching: 'waking' }
        for (const [topic, , listener] of mocks.subscribe.mock.calls as unknown as [
          string,
          object,
          (rows: unknown) => void,
        ][])
          if (topic === 'machines.updates') listener([host])
        return new Promise((resolve) => (end = resolve))
      }
      if (method === 'machines.stopConnecting') {
        host = { ...offline, error: null }
        end(host)
      }
      return undefined
    })
    render(
      <MachinesProvider>
        <MachinesSettings />
      </MachinesProvider>,
    )
    // One that sleeps is not an alarm.
    expect(await screen.findByText(offline.error)).not.toHaveClass('text-danger')
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(await screen.findByText('Waking up Sandbox…')).toBeInTheDocument()
    expect(screen.queryByText(offline.error)).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(mocks.invoke).toHaveBeenCalledWith('machines.stopConnecting', { machineId: 'host-a' })
    expect(await screen.findByRole('button', { name: 'Reconnect' })).toBeEnabled()
    expect(screen.queryByRole('alert')).toBeNull()
  })
  it('renames and reconnects the selected machine, and removes only after a concrete confirmation', async () => {
    const host = machineFixture()
    const user = userEvent.setup()
    const onOpen = vi.fn()
    mocks.invoke.mockImplementation(async (method) =>
      method === 'machines.list' ? [host] : method === 'machines.sshHosts' ? [] : host,
    )
    render(
      <MachinesProvider>
        <MachinesSettings onOpenMachine={onOpen} />
      </MachinesProvider>,
    )
    await user.click(await screen.findByRole('button', { name: 'Rename' }))
    const name = screen.getByRole('textbox', { name: `Name for ${host.name}` })
    await user.clear(name)
    await user.type(name, 'Build workstation')
    await user.click(screen.getByRole('button', { name: 'Save name' }))
    expect(mocks.invoke).toHaveBeenCalledWith('machines.rename', {
      machineId: 'host-a',
      name: 'Build workstation',
    })
    await user.click(screen.getByRole('button', { name: 'Reconnect' }))
    expect(mocks.invoke).toHaveBeenCalledWith('machines.connect', { machineId: 'host-a' })
    await waitFor(() => expect(screen.getByRole('button', { name: 'New session' })).toBeEnabled())
    await user.click(screen.getByRole('button', { name: 'New session' }))
    expect(onOpen).toHaveBeenCalledWith('host-a')
    await user.click(screen.getByRole('button', { name: 'Remove' }))
    expect(mocks.invoke.mock.calls.some(([method]) => method === 'machines.remove')).toBe(false)
    await user.click(screen.getByRole('button', { name: 'Remove computer' }))
    expect(mocks.invoke).toHaveBeenCalledWith('machines.remove', { machineId: 'host-a' })
  })
})
