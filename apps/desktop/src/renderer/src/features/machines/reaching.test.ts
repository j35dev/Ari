import { expect, it } from 'vitest'
import type { MachineView } from '@ari/contracts/machines'
import { atRest, machineLabel } from './reaching'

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
  expect(machineLabel(machine('https', {}))).toBe('sandbox · offline')
  expect(machineLabel(machine('ssh', { status: 'revoked' }))).toBe('sandbox · revoked')
  expect(machineLabel(undefined)).toBe('Remote machine · unavailable')
})

it('does not call a machine offline while somebody waits for it, also not after it failed', () => {
  for (const kind of ['ssh', 'https'] as const) {
    const failed = machine(kind, { error: 'It did not answer.' })
    expect(machineLabel(failed)).toBe('sandbox · offline')
    expect(machineLabel({ ...failed, reaching: 'connecting' })).toBe('sandbox')
    expect(machineLabel({ ...failed, reaching: 'waking' })).toBe('sandbox')
    expect(atRest({ ...failed, reaching: 'waking' })).toBe(true)
  }
})
