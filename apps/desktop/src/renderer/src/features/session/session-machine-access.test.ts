import { expect, it, vi } from 'vitest'
import { desktopMachineFixture } from '../machines/fixtures.test-support'
import {
  assertMachineOperation,
  refreshMachineInventory,
  sessionMachine,
} from './session-machine-access'

const bridge = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: bridge }))

/** Each call of `machines.list`, answered by hand. */
function answers(): ((name: string) => void)[] {
  const calls: ((name: string) => void)[] = []
  bridge.invoke.mockImplementation(
    () =>
      new Promise((resolve) =>
        calls.push((name) => resolve([{ ...desktopMachineFixture('host-a'), name }])),
      ),
  )
  return calls
}

it('finds the machine of the first list, also when another read started meanwhile', async () => {
  const calls = answers()
  const allowed = assertMachineOperation('host-a', 'session.desktop.create')
  const second = refreshMachineInventory()
  calls[0]!('first')
  await expect(allowed).resolves.toBe(0)
  calls[1]!('second')
  await second
  expect(sessionMachine('host-a')?.name).toBe('second')
})

it('never puts an older list in place of a newer one', async () => {
  const calls = answers()
  const older = refreshMachineInventory()
  const newer = refreshMachineInventory()
  calls[1]!('newer')
  await newer
  calls[0]!('older')
  await older
  expect(sessionMachine('host-a')?.name).toBe('newer')
})
