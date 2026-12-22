import { act, render, screen } from '@testing-library/react'
import { beforeEach, expect, it, vi } from 'vitest'
import { localSnapshotFixture } from './fixtures.test-support'
import { MachinesProvider, useMachines } from './use-machines'

const rpc = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => {}) }))
vi.mock('../../lib/rpc', () => ({ rpc }))

function Probe() {
  const { local, inventoryReady } = useMachines()
  return <p>{`${local ? 'catalogued' : 'empty'} ${inventoryReady ? 'ready' : 'reading'}`}</p>
}

beforeEach(() => rpc.invoke.mockReset())

it('keeps the local catalogue when an unchanged machine list lands during the read', async () => {
  let finishRead!: () => void
  const read = new Promise<void>((done) => {
    finishRead = done
  })
  rpc.invoke.mockImplementation(async (method: string) => {
    if (method === 'machines.list') return []
    if (method === 'machines.preferences')
      return { autoEnabled: false, hostTiers: {}, projectHosts: {} }
    await read
    return localSnapshotFixture()
  })
  render(
    <MachinesProvider>
      <Probe />
    </MachinesProvider>,
  )
  await act(async () => {})
  expect(screen.getByText('empty reading')).toBeInTheDocument()

  await act(async () => finishRead())
  // Well before the ten-second poll that used to be the only retry.
  expect(await screen.findByText('catalogued ready')).toBeInTheDocument()
})
