import { act, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import {
  catalogFixture,
  desktopMachineFixture,
  localSnapshotFixture,
  projectCatalogFixture,
  snapshotFixture,
  versionFixture,
} from './fixtures.test-support'
import { MachinesProvider, useMachines } from './use-machines'

const rpc = vi.hoisted(() => ({ invoke: vi.fn(), subscribe: vi.fn(() => () => {}) }))
vi.mock('../../lib/rpc', () => ({ rpc }))

function Probe() {
  const { local, inventoryReady } = useMachines()
  return <p>{`${local ? 'catalogued' : 'empty'} ${inventoryReady ? 'ready' : 'reading'}`}</p>
}

// In braces: vitest would call a returned mock as the teardown.
beforeEach(() => {
  rpc.invoke.mockReset()
})
afterEach(() => vi.useRealTimers())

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

it('shows what a machine last said until it answers, without asking it', async () => {
  const connected = desktopMachineFixture()
  let host = { ...connected, status: 'offline' as (typeof connected)['status'] }
  const summary = snapshotFixture('sess_remote').summary
  const answer = (op: string, title: string): unknown =>
    ({
      'project.catalog': projectCatalogFixture(),
      'session.list': [{ ...summary, title }],
      'models.list': catalogFixture,
    })[op] ?? null
  let finish!: () => void
  const slow = new Promise<void>((done) => (finish = done))
  rpc.invoke.mockImplementation(async (method: string, params?: { query: { op: string } }) => {
    if (method === 'machines.list') return [host]
    if (method === 'machines.preferences')
      return { autoEnabled: false, hostTiers: {}, projectHosts: {} }
    if (method === 'machines.localSnapshot') return localSnapshotFixture()
    if (method === 'machines.remembered') return answer(params!.query.op, 'As it was')
    await slow
    return { ok: true, result: answer(params!.query.op, 'As it is') }
  })
  const seen: (string | undefined)[] = []
  let refresh!: () => Promise<void>
  function Hold() {
    const machines = useMachines()
    refresh = machines.refresh
    const title = machines.inventories
      .get(host.id)
      ?.sessions.map((row) => row.title)
      .join()
    if (title !== seen.at(-1)) seen.push(title)
    return null
  }
  render(
    <MachinesProvider>
      <Hold />
    </MachinesProvider>,
  )
  await waitFor(() => expect(seen).toEqual(['As it was']))
  const asked = () => rpc.invoke.mock.calls.filter(([name]) => name === 'machines.query')
  expect(asked()).toEqual([])
  host = connected
  await act(() => refresh())
  await waitFor(() => expect(asked().length).toBeGreaterThan(0))
  // Nothing goes blank in between.
  expect(seen).toEqual(['As it was'])
  await act(async () => finish())
  await waitFor(() => expect(seen).toEqual(['As it was', 'As it is']))
  expect(rpc.invoke.mock.calls.map(([name]) => name)).not.toContain('machines.connect')
})

it('keeps what it holds when a poll finds nothing new, and takes what changed', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] })
  const host = desktopMachineFixture()
  const local = localSnapshotFixture()
  const summary = snapshotFixture('sess_remote').summary
  let remoteTitle = summary.title
  const results: Record<string, () => unknown> = {
    'project.catalog': () => projectCatalogFixture(),
    'session.list': () => [{ ...summary, title: remoteTitle }],
    'models.list': () => catalogFixture,
    'host.permissions': () => ({
      deviceId: 'device',
      projectScope: { kind: 'all' },
      allowTerminal: false,
      managedLeaseExpiresAt: null,
    }),
    'host.version': () => versionFixture,
  }
  // Every answer is a fresh copy, as it is over IPC.
  rpc.invoke.mockImplementation(async (method: string, params?: { query: { op: string } }) => {
    if (method === 'machines.list') return [structuredClone(host)]
    if (method === 'machines.preferences')
      return { autoEnabled: false, hostTiers: {}, projectHosts: {} }
    if (method === 'machines.localSnapshot') return structuredClone(local)
    if (method !== 'machines.query') throw new Error(`Unexpected RPC ${method}`)
    return { ok: true, result: structuredClone(results[params!.query.op]!()) }
  })
  let held!: ReturnType<typeof useMachines>
  function Hold() {
    held = useMachines()
    return null
  }
  render(
    <MachinesProvider>
      <Hold />
    </MachinesProvider>,
  )
  const poll = async (): Promise<void> => {
    rpc.invoke.mockClear()
    await act(async () => vi.advanceTimersByTimeAsync(30_000))
    for (const method of ['machines.list', 'machines.localSnapshot', 'machines.query'])
      expect(rpc.invoke.mock.calls.filter(([name]) => name === method).length).toBeGreaterThan(1)
  }
  await poll()
  const before = held
  expect(before.inventories.get(host.id)?.sessions[0]?.title).toBe('Remote task')

  await poll()
  for (const key of ['machines', 'local', 'localModels', 'inventories', 'preferences'] as const)
    expect(held[key], key).toBe(before[key])

  remoteTitle = 'Renamed on the host'
  await poll()
  expect(held.inventories.get(host.id)?.sessions[0]?.title).toBe('Renamed on the host')
  expect(held.machines).toBe(before.machines)
  expect(held.local).toBe(before.local)
})
