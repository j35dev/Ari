import { expect, it } from 'vitest'
import type { SessionSummary } from '@ari/contracts/rpc'
import {
  archiveTargetIds,
  childIndex,
  descendantIds,
  parentOf,
  searchSessionTree,
  selectionRoots,
  sessionTree,
} from './session-tree'

const row = (id: string, parentSessionId?: string): SessionSummary => ({
  id,
  parentSessionId,
  title: id,
  projectId: 'p',
  updatedAt: 1,
  messageCount: 0,
})
it('nests recent children under their parent, including after collapse and search', () => {
  const sessions = [row('child', 'root'), row('root'), row('other')]
  expect(sessionTree(sessions).map((r) => [r.session.id, r.depth, r.lastAtDepth])).toEqual([
    ['root', 0, []],
    ['child', 1, [true]],
    ['other', 0, []],
  ])
  expect(sessionTree(sessions, new Set(['root'])).map((r) => r.session.id)).toEqual([
    'root',
    'other',
  ])
  expect(searchSessionTree(sessions, 'child').map((r) => r.id)).toEqual(['child', 'root'])
})

it('lists descendants deepest-first so a parent can be deleted as a tree', () => {
  const sessions = [row('root'), row('a', 'root'), row('b', 'root'), row('a1', 'a')]
  expect(descendantIds(sessions, 'root')).toEqual(['a1', 'a', 'b'])
  expect(descendantIds(sessions, 'other')).toEqual([])
  expect(archiveTargetIds(sessions, 'root')).toEqual(['root', 'a1', 'a', 'b'])
  expect(selectionRoots(sessions, new Set(['root', 'a', 'b']))).toEqual(['root'])
  expect(selectionRoots(sessions, new Set(['a', 'b'])).sort()).toEqual(['a', 'b'])
})

it('reads a list once however many of its rows are asked about', () => {
  let reads = 0
  const sessions = [row('root'), row('a', 'root'), row('b', 'root'), row('a1', 'a')].map(
    (session) =>
      new Proxy(session, {
        get: (target, key) => {
          if (key === 'parentSessionId') reads++
          return Reflect.get(target, key) as unknown
        },
      }),
  )
  const index = childIndex(sessions)
  const afterBuild = reads
  expect(sessions.map(({ id }) => index.descendants(id))).toEqual([
    ['a1', 'a', 'b'],
    ['a1'],
    [],
    [],
  ])
  expect(sessions.map(({ id }) => index.childCount(id))).toEqual([2, 1, 0, 0])
  expect(reads).toBe(afterBuild)
})
it('counts only children that are not archived, but still finds the archived ones', () => {
  const index = childIndex([row('root'), row('a', 'root'), { ...row('b', 'root'), archived: true }])
  expect(index.childCount('root')).toBe(1)
  expect(index.descendants('root')).toEqual(['a', 'b'])
})
it('ends at a corrupt cycle instead of following it forever', () => {
  expect(descendantIds([row('a', 'b'), row('b', 'a')], 'a')).toEqual(['b'])
})

it('marks last siblings so the sidebar can draw elbows', () => {
  const sessions = [row('root'), row('a', 'root'), row('b', 'root'), row('a1', 'a')]
  expect(sessionTree(sessions).map((r) => [r.session.id, r.lastAtDepth])).toEqual([
    ['root', []],
    ['a', [false]],
    ['a1', [false, true]],
    ['b', [true]],
  ])
})
it('retains orphans and corrupt cycles exactly once', () => {
  expect(
    sessionTree([row('a', 'b'), row('b', 'a'), row('orphan', 'missing')])
      .map((r) => r.session.id)
      .sort(),
  ).toEqual(['a', 'b', 'orphan'])
})
it('finds the parent of a child while that parent is still listed', () => {
  const sessions = [row('a'), row('a1', 'a'), row('orphan', 'missing')]
  expect(parentOf(sessions, 'a1')).toEqual({ id: 'a', title: 'a' })
  expect(parentOf(sessions, 'a')).toBeNull()
  expect(parentOf(sessions, 'orphan')).toBeNull()
})
