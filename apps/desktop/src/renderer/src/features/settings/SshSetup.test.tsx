import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { SshCheck } from '@ari/contracts/machines'
import { SshSetup } from './SshSetup'

const mocks = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => undefined) }))
vi.mock('../../lib/rpc', () => ({ rpc: mocks }))

const empty: SshCheck = {
  address: 'ssh://my-server',
  system: 'Ubuntu 24.04.5 LTS',
  installed: null,
  usable: false,
  running: false,
  sessions: 0,
  install: { version: '0.6.0', bytes: 187_000_000, command: null },
  needs: null,
  sandbox: 'ok',
}
const running: SshCheck = {
  ...empty,
  installed: { version: '0.6.0', by: 'system' },
  usable: true,
  running: true,
  install: null,
}
function show(
  check: Partial<SshCheck>,
  setup: unknown = { ok: true, machine: {} },
  update = false,
) {
  const onDone = vi.fn(async () => undefined)
  const onClose = vi.fn()
  mocks.invoke.mockImplementation(async (method) => {
    if (method === 'machines.sshCheck') return { ok: true, check: { ...empty, ...check } }
    if (method === 'machines.sshSetup') return setup
    return null
  })
  render(<SshSetup address="my-server" update={update} onDone={onDone} onClose={onClose} />)
  return { onDone, onClose, user: userEvent.setup() }
}
const sent = () =>
  mocks.invoke.mock.calls.filter(([method]) => method === 'machines.sshSetup').map(([, p]) => p)
const click = {
  address: 'ssh://my-server',
  allowTerminal: false,
  install: true,
  stopSessions: false,
  withoutSandbox: false,
}

describe('setting up a computer over SSH', () => {
  beforeEach(() => mocks.invoke.mockReset())

  it('installs nothing before the click, and says what the click does', async () => {
    const { user, onDone } = show({})
    const button = await screen.findByRole('button', { name: 'Install Ari 0.6.0 and connect' })
    expect(screen.getByText('Ubuntu 24.04.5 LTS · Ari is not installed')).toBeInTheDocument()
    expect(sent()).toEqual([])
    await user.click(screen.getByRole('switch', { name: 'Allow terminals' }))
    await user.click(button)
    await waitFor(() => expect(onDone).toHaveBeenCalled())
    expect(sent()).toEqual([{ ...click, allowTerminal: true }])
  })

  it('goes straight to pairing when a host already runs there', async () => {
    const { user } = show(running)
    await user.click(await screen.findByRole('button', { name: 'Connect' }))
    expect(screen.queryByRole('button', { name: /Install|Update/ })).toBeNull()
    expect(sent()).toEqual([{ ...click, install: false }])
  })

  it('shows the command for root, and cannot go on before another check', async () => {
    const { user } = show({ needs: { names: ['Xvfb', 'GTK 3'], command: 'sudo apt-get x' } })
    expect(await screen.findByText('sudo apt-get x')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Install/ })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Check again' }))
    expect(
      mocks.invoke.mock.calls.filter(([method]) => method === 'machines.sshCheck'),
    ).toHaveLength(2)
  })

  it('goes without the sandbox only when told to', async () => {
    const { user } = show({ sandbox: 'blocked' })
    const button = await screen.findByRole('button', { name: /Install Ari/ })
    expect(button).toBeDisabled()
    await user.click(screen.getByRole('switch', { name: 'Run without the browser sandbox' }))
    await user.click(button)
    expect(sent()).toEqual([{ ...click, withoutSandbox: true }])
  })

  it('says that a computer wakes up, and stops waiting when it is cancelled', async () => {
    const onClose = vi.fn()
    mocks.invoke.mockImplementation((method) =>
      method === 'machines.sshCheck'
        ? new Promise(() => undefined)
        : Promise.resolve({ step: 'connect', percent: null, waking: true }),
    )
    const { unmount } = render(
      <SshSetup address="my-server" onDone={vi.fn(async () => undefined)} onClose={onClose} />,
    )
    expect(screen.getByText('Checking my-server')).toBeInTheDocument()
    expect(await screen.findByText('Waking up my-server')).toBeInTheDocument()
    await userEvent.setup().click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalled()
    unmount()
    expect(mocks.invoke).toHaveBeenLastCalledWith('machines.sshCancel', { address: 'my-server' })
  })

  it.each([true, false])('closes a waiting setup only if it was cancelled: %s', async (stopped) => {
    const { user, onClose } = show({})
    const answer = mocks.invoke.getMockImplementation()!
    mocks.invoke.mockImplementation((method, params) => {
      if (method === 'machines.sshSetup') return new Promise(() => undefined)
      if (method === 'machines.sshProgress')
        return Promise.resolve({ step: 'connect', percent: null, waking: true })
      return method === 'machines.sshCancel' ? Promise.resolve(stopped) : answer(method, params)
    })
    await user.click(await screen.findByRole('button', { name: /Install Ari/ }))
    expect(screen.queryByRole('button', { name: 'Cancel' })).toBeNull()
    expect(await screen.findByText('Waking up my-server')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onClose).toHaveBeenCalledTimes(stopped ? 1 : 0)
  })

  it('says how many sessions an update stops', async () => {
    const { user } = show(
      { ...running, sessions: 2, install: { version: '0.7.0', bytes: 1, command: null } },
      undefined,
      true,
    )
    await user.click(await screen.findByRole('button', { name: 'Stop 2 sessions and update' }))
    expect(sent()).toEqual([{ ...click, stopSessions: true }])
  })

  it('names a failure with its step and command, and checks before another try', async () => {
    const failure = {
      step: 'verify',
      message: 'It does not match.',
      command: 'ssh my-server',
      sandbox: false,
    }
    const { user, onDone } = show({}, { ok: false, failure })
    await user.click(await screen.findByRole('button', { name: /Install Ari/ }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'The download was refusedIt does not match.',
    )
    expect(screen.getByText('ssh my-server')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Install Ari/ })).toBeNull()
    expect(screen.getByRole('button', { name: 'Check again' })).toBeEnabled()
    expect(onDone).not.toHaveBeenCalled()
  })
})
