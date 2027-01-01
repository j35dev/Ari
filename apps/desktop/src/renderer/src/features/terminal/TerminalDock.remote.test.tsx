import { act, render, screen } from '@testing-library/react'
import { expect, it, vi } from 'vitest'
import type { SessionClient } from '../session/session-client'
import { TerminalDock } from './TerminalDock'

const remote = vi.hoisted(() => ({
  client: {} as SessionClient,
  report: (_message: string): void => undefined,
}))
vi.mock('../../lib/rpc', () => ({
  rpc: { invoke: vi.fn(async () => []), subscribe: () => () => undefined },
}))
vi.mock('./tool-session-client', () => ({ useToolSessionClient: () => remote.client }))
vi.mock('../session/session-machine-access', () => ({
  sessionMachine: () => ({ allowTerminal: true }),
  assertMachineOperation: async () => 0,
  machineEpoch: () => 0,
}))
vi.mock('./TerminalPane', () => ({
  TerminalPane: ({ onError }: { onError: (message: string) => void }) => {
    remote.report = onError
    return <div data-testid="pane" />
  },
}))

it('has one calm line while the machine is away, and no old failure after it', async () => {
  const client = (availability: 'available' | 'offline') =>
    ({
      scope: { kind: 'remote', machineId: 'host-a', sessionId: 'sess_1' },
      availability,
      readOnly: availability === 'offline',
      authorizationEpoch: 0,
      capabilityReason: () => null,
    }) as unknown as SessionClient
  remote.client = client('available')
  const shown = render(<TerminalDock cwd="." />)
  await screen.findByTestId('pane')
  remote.client = client('offline')
  shown.rerender(<TerminalDock cwd="." />)
  act(() => remote.report('Reconnect this terminal to its owning machine.'))
  expect(screen.getByRole('button', { name: 'Reconnect' })).toBeInTheDocument()
  expect(screen.queryByText(/failed to start/)).toBeNull()
  remote.client = client('available')
  shown.rerender(<TerminalDock cwd="." />)
  expect(screen.queryByText(/failed to start/)).toBeNull()
  act(() => remote.report('The shell did not open.'))
  expect(screen.getByText(/failed to start: The shell did not open/)).toBeInTheDocument()
})
