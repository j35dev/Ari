import { expect, it } from 'vitest'
import type { MachineView } from '@ari/contracts/machines'
import { machineLabel } from './reaching'

const machine = (kind: 'ssh' | 'https', next: Partial<MachineView>): MachineView => ({
  id: 'host-a',
  name: 'sandbox',
  routes: [{ kind, origin: `${kind}://sandbox`, label: 'sandbox' } as never],
  status: 'offline',
  identity: null,
  lastSeenAt: null,
  error: null,
  allowTerminal: false,
  ...next,
})

it('calls only a machine that failed offline, not one that nobody uses', () => {
  expect(machineLabel(machine('ssh', { status: 'connected' }))).toBe('sandbox')
  expect(machineLabel(machine('ssh', {}))).toBe('sandbox')
  expect(machineLabel(machine('ssh', { error: 'The host key has changed.' }))).toBe(
    'sandbox · offline',
  )
  expect(machineLabel(machine('ssh', { error: 'Refused.', reaching: 'waking' }))).toBe('sandbox')
  expect(machineLabel(machine('https', {}))).toBe('sandbox · offline')
  expect(machineLabel(machine('ssh', { status: 'revoked' }))).toBe('sandbox · revoked')
  expect(machineLabel(undefined)).toBe('Remote machine · unavailable')
})
