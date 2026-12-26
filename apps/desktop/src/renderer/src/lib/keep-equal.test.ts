import { expect, it } from 'vitest'
import {
  desktopMachineFixture,
  localSnapshotFixture,
} from '../features/machines/fixtures.test-support'
import { keepEqual } from './keep-equal'

type Path = (string | number)[]

/** Every value in `node` that holds no other values. */
function leavesOf(node: unknown, path: Path = []): Path[] {
  if (typeof node !== 'object' || node === null) return [path]
  return Object.entries(node).flatMap(([key, value]) => leavesOf(value, [...path, key]))
}

function withChanged<T>(value: T, path: Path): T {
  const copy = structuredClone(value)
  let at = copy as Record<string | number, unknown>
  for (const key of path.slice(0, -1)) at = at[key] as Record<string | number, unknown>
  at[path.at(-1)!] = 'changed'
  return copy
}

it.each([
  ['the local snapshot', localSnapshotFixture()],
  ['the machine list', [desktopMachineFixture('host-a'), desktopMachineFixture('host-b')]],
])('keeps %s while it is equal, and drops it for a change to any one value', (_, value) => {
  expect(keepEqual<unknown>(value, structuredClone(value))).toBe(value)
  const leaves = leavesOf(value)
  expect(leaves.length).toBeGreaterThan(20)
  for (const path of leaves) {
    const next = withChanged<unknown>(value, path)
    expect(keepEqual<unknown>(value, next), path.join('.')).toBe(next)
  }
})

it('sees values come, go and change places', () => {
  const list = ['a', 'b']
  for (const next of [['a'], ['a', 'b', 'c'], ['b', 'a'], [], null])
    expect(keepEqual<string[] | null>(list, next)).toBe(next)
  expect(keepEqual<string[] | null>(null, list)).toBe(list)
})
