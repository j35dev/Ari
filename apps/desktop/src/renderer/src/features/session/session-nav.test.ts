import { describe, expect, it } from 'vitest'
import type { SessionSummary } from '@ari/contracts/rpc'
import {
  inboxSplit,
  moveProjectInList,
  pageMatches,
  projectDropTarget,
  projectMoveForDelta,
  sessionsViewOrder,
  shellRootFor,
  sidebarGroups,
  sidebarOrder,
} from './session-nav'

function row(id: string, updatedAt: number, flags: Partial<SessionSummary> = {}): SessionSummary {
  return {
    id,
    projectId: 'adhoc',
    title: id,
    updatedAt,
    messageCount: 1,
    ...flags,
  }
}

const projects = [
  { id: 'p1', name: 'Ari' },
  { id: 'p2', name: 'Sketch' },
]

it('excludes Aria from groups and both keyboard navigation orders, including legacy topics', () => {
  const sessions = [
    row('aria', 4, { projectId: 'helm' }),
    row('topic', 3, { projectId: 'helm', archived: true }),
    row('normal', 1, { projectId: 'p1' }),
  ]
  const allProjects = [{ id: 'helm', name: 'Aria' }, ...projects]
  expect(sidebarGroups(sessions, allProjects).map((group) => group.id)).toEqual(['p1', 'p2'])
  expect(sidebarOrder(sessions, allProjects).map((session) => session.id)).toEqual(['normal'])
  expect(sidebarOrder(sessions, []).map((session) => session.id)).toEqual(['normal'])
  expect(sessionsViewOrder(sessions).map((session) => session.id)).toEqual(['normal'])
})

describe('pageMatches', () => {
  const ids = (sessions: SessionSummary[]) => sessions.map((session) => session.id)
  const five = ['a', 'b', 'c', 'd', 'e'].map((id, i) => row(id, 5 - i))

  it('draws the first results in order and counts the rest', () => {
    const page = pageMatches(five, 2, null)
    expect(ids(page.shown)).toEqual(['a', 'b'])
    expect(page.hidden).toBe(3)
  })

  it('draws a single leftover instead of a row that offers it', () => {
    expect(pageMatches(five, 4, null)).toEqual({ shown: five, hidden: 0 })
    expect(pageMatches(five, 5, null)).toEqual({ shown: five, hidden: 0 })
  })

  it('keeps the open session drawn in its own place, within the same count', () => {
    const page = pageMatches(five, 2, 'd')
    expect(ids(page.shown)).toEqual(['a', 'd'])
    expect(page.hidden).toBe(3)
    expect(ids(pageMatches(five, 2, 'not-a-match').shown)).toEqual(['a', 'b'])
  })

  it('never draws a child without the parents it was matched with', () => {
    const tree = [
      row('grandchild', 9, { parentSessionId: 'child' }),
      ...five,
      row('child', 1, { parentSessionId: 'root' }),
      row('root', 0),
    ]
    expect(ids(pageMatches(tree, 2, null).shown)).toEqual(['grandchild', 'child', 'root'])
    // A parent that is not among the matches has nothing to bring.
    const orphan = [row('orphan', 9, { parentSessionId: 'elsewhere' }), ...five]
    expect(ids(pageMatches(orphan, 2, null).shown)).toEqual(['orphan', 'a'])
  })

  it('ends at a corrupt parent cycle', () => {
    const cycle = [row('x', 9, { parentSessionId: 'y' }), row('y', 8, { parentSessionId: 'x' })]
    expect(ids(pageMatches([...cycle, ...five], 2, null).shown)).toEqual(['x', 'y'])
  })
})

describe('projectDropTarget', () => {
  // Stacked, variable-height rows: a 40px, b 80px, c 40px, d 60px from y=0.
  const ids = ['a', 'b', 'c', 'd']
  const boxes = new Map(
    ids.map((id, i) => [id, { top: [0, 40, 120, 160][i] ?? 0, height: [40, 80, 40, 60][i] ?? 0 }]),
  )

  it('moves several rows at once from a single drop', () => {
    expect(projectDropTarget(ids, 'a', 200, boxes)).toEqual({ targetIndex: 3, beforeId: null })
    expect(projectDropTarget(ids, 'd', 5, boxes)).toEqual({ targetIndex: 0, beforeId: 'a' })
  })

  it('is a pure function of the pointer: stepping down never flips back', () => {
    // Regression for the oscillating Reorder: with the row pinned, the target
    // can only walk as the pointer does — one slot per midline crossed, in
    // order, and the same pointerY never yields two slots.
    const seen: (string | null)[] = []
    for (let y = 0; y <= 260; y += 1) {
      const slot = projectDropTarget(ids, 'b', y, boxes)
      seen.push(slot === null ? 'self' : slot.beforeId)
    }
    expect(seen).toEqual([
      ...Array(20).fill('a'), // 0..19: above a's midline → slot 0
      ...Array(120).fill('self'), // 20..139: b's own slot
      ...Array(50).fill('d'), // 140..189: past c's midline, before d
      ...Array(71).fill(null), // 190..260: past d's midline → last
    ])
  })

  it('refuses an unknown dragged row', () => {
    expect(projectDropTarget(ids, 'gone', 10, boxes)).toBeNull()
  })

  it('ignores rows without a measured box', () => {
    const sparse = new Map(boxes)
    sparse.delete('c')
    // c's midline no longer votes: the pointer in the empty gap before d's
    // midline still lands b before d, and past it b goes last.
    expect(projectDropTarget(ids, 'b', 150, sparse)).toEqual({ targetIndex: 2, beforeId: 'd' })
    expect(projectDropTarget(ids, 'a', 200, sparse)).toEqual({ targetIndex: 3, beforeId: null })
  })
})

describe('projectMoveForDelta', () => {
  const ids = ['a', 'b', 'c']

  it('swaps with the neighbour above and below', () => {
    expect(projectMoveForDelta(ids, 'b', -1)).toEqual({ id: 'b', beforeId: 'a' })
    expect(projectMoveForDelta(ids, 'b', 1)).toEqual({ id: 'b', beforeId: null })
    expect(projectMoveForDelta(ids, 'a', 1)).toEqual({ id: 'a', beforeId: 'c' })
    expect(projectMoveForDelta(ids, 'c', -1)).toEqual({ id: 'c', beforeId: 'b' })
  })

  it('refuses to nudge past the edges', () => {
    expect(projectMoveForDelta(ids, 'a', -1)).toBeNull()
    expect(projectMoveForDelta(ids, 'c', 1)).toBeNull()
    expect(projectMoveForDelta(ids, 'gone', 1)).toBeNull()
  })
})

describe('moveProjectInList', () => {
  const list = [
    { id: 'a', open: true },
    { id: 'closed', open: false },
    { id: 'b', open: true },
  ]

  it('mirrors the stored splice, closed projects included', () => {
    expect(moveProjectInList(list, 'b', 'a').map((p) => p.id)).toEqual(['b', 'a', 'closed'])
    expect(moveProjectInList(list, 'b', null).map((p) => p.id)).toEqual(['a', 'closed', 'b'])
    expect(moveProjectInList(list, 'b', 'closed').map((p) => p.id)).toEqual(['a', 'b', 'closed'])
  })

  it('leaves the list untouched for unknown ids', () => {
    expect(moveProjectInList(list, 'gone', 'a')).toBe(list)
    expect(moveProjectInList(list, 'a', 'gone')).toBe(list)
  })
})

describe('sidebarGroups', () => {
  it('gathers chats after the projects and before Unfiled, and walks them in that order', () => {
    const sessions = [
      row('stray', 9),
      row('older', 1, { projectId: 'loose' }),
      row('newer', 2, { projectId: 'chat_2026-12-23-ab12' }),
      row('filed', 3, { projectId: 'p1' }),
    ]
    const groups = sidebarGroups(sessions, projects)
    expect(groups.map((group) => group.name)).toEqual(['Ari', 'Sketch', 'Chats', 'Unfiled'])
    expect(sidebarOrder(sessions, projects).map((session) => session.id)).toEqual([
      'filed',
      'newer',
      'older',
      'stray',
    ])
  })

  it('routes sessions of closed or unknown projects to Unfiled instead of hiding them', () => {
    const groups = sidebarGroups([row('orphan', 1, { projectId: 'closed' })], projects)
    expect(groups.at(-1)?.sessions.map((s) => s.id)).toEqual(['orphan'])
  })

  it('floats pinned sessions inside their own group only', () => {
    const groups = sidebarGroups(
      [
        row('fresh', 100, { projectId: 'p1' }),
        row('pinned', 1, { projectId: 'p1', pinned: true }),
        row('other', 50, { projectId: 'p2' }),
      ],
      projects,
    )
    expect(groups[0]?.sessions.map((s) => s.id)).toEqual(['pinned', 'fresh'])
    expect(groups[1]?.sessions.map((s) => s.id)).toEqual(['other'])
  })

  it('excludes archived sessions from every group', () => {
    const groups = sidebarGroups(
      [row('live', 1, { projectId: 'p1' }), row('gone', 9, { projectId: 'p1', archived: true })],
      projects,
    )
    expect(groups[0]?.sessions.map((s) => s.id)).toEqual(['live'])
  })
})

describe('shellRootFor', () => {
  const registered = [
    { id: 'p1', path: 'D:\\Projects\\Ari' },
    { id: 'p2', path: 'D:\\Projects\\Sketch' },
  ]

  it('gives a session its own project folder', () => {
    expect(shellRootFor(row('filed', 1, { projectId: 'p2' }), null, registered)).toBe(
      'D:\\Projects\\Sketch',
    )
  })

  it('refuses the home directory an ad-hoc session resolves to', () => {
    // `resolveWorkspace` answers the home directory for this bucket, so the
    // path comes back clean — and is still one the jail never accepts.
    expect(shellRootFor(row('loose', 1), 'C:\\Users\\me', registered)).toBeNull()
  })

  it('keeps the workspace a managed worktree already has', () => {
    expect(shellRootFor(row('wt', 1, { projectId: 'p1' }), 'D:\\worktrees\\abc', registered)).toBe(
      'D:\\worktrees\\abc',
    )
  })

  it('keeps that worktree after the project behind it is removed', () => {
    // A worktree is a trusted root in its own right, so a session cut against
    // a folder that has since left the registry keeps its shell.
    expect(
      shellRootFor(row('wt', 1, { projectId: 'gone' }), 'D:\\worktrees\\abc', registered),
    ).toBe('D:\\worktrees\\abc')
  })

  it('offers no shell for a session whose project was removed', () => {
    expect(shellRootFor(row('orphan', 1, { projectId: 'gone' }), null, registered)).toBeNull()
  })

  it('roots wherever the caller points it when no session is selected', () => {
    expect(shellRootFor(undefined, 'D:\\Projects\\Ari', registered)).toBe('D:\\Projects\\Ari')
    expect(shellRootFor(undefined, null, [])).toBeNull()
  })
})

describe('inboxSplit', () => {
  const sessions = [
    row('run', 1),
    row('run-child', 2, { parentSessionId: 'run' }),
    row('idle', 3),
    row('idle-child', 4, { parentSessionId: 'idle' }),
    row('pinned', 5, { pinned: true }),
    row('archived', 6, { archived: true }),
    row('pinned-child', 7, { parentSessionId: 'pinned' }),
  ]

  it('keeps running and settled roots in the card lists and hides child agents', () => {
    const split = inboxSplit(sessions)
    expect(split.pinned.map((s) => s.id)).toEqual(['pinned'])
    expect(split.active.map((s) => s.id)).toEqual(['idle', 'run'])
    expect([...split.pinned, ...split.active].some((s) => s.parentSessionId)).toBe(false)
  })
})

describe('sessionsViewOrder', () => {
  it('walks pinned roots then active roots, including ones still working', () => {
    const order = sessionsViewOrder([
      row('run', 1),
      row('run-child', 2, { parentSessionId: 'run' }),
      row('idle', 3),
      row('pinned', 5, { pinned: true }),
    ])
    expect(order.map((s) => s.id)).toEqual(['pinned', 'idle', 'run'])
  })
})

describe('sidebarOrder', () => {
  it('floats pinned sessions above recency ordering', () => {
    const ordered = sidebarOrder([
      row('fresh', 100),
      row('old-but-pinned', 10, { pinned: true }),
      row('middle', 50),
    ])
    expect(ordered.map((s) => s.id)).toEqual(['old-but-pinned', 'fresh', 'middle'])
  })

  it('hides archived sessions entirely', () => {
    const ordered = sidebarOrder([row('a', 2), row('gone', 9, { archived: true })])
    expect(ordered.map((s) => s.id)).toEqual(['a'])
  })

  it('walks the grouped order so keyboard traversal matches the render', () => {
    const sessions = [
      row('p2-new', 100, { projectId: 'p2' }),
      row('unfiled', 90),
      row('p1-old', 10, { projectId: 'p1' }),
      row('p1-pinned', 5, { projectId: 'p1', pinned: true }),
    ]
    // Groups first (project order), pinned first within a group, Unfiled last.
    expect(sidebarOrder(sessions, projects).map((s) => s.id)).toEqual([
      'p1-pinned',
      'p1-old',
      'p2-new',
      'unfiled',
    ])
    expect(sidebarOrder(sessions, projects).map((s) => s.id)).toEqual(
      sidebarGroups(sessions, projects).flatMap((g) => g.sessions.map((s) => s.id)),
    )
  })
})
