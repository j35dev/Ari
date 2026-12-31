import { render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefBoard, ChiefView } from '@ari/contracts/chiefs'
import { ChiefPanel } from './ChiefPanel'
import { chiefState } from '@ari/ui/chief-status'
import { cardFixture, chiefViewFixture } from './test-fixtures'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke, subscribe: () => () => undefined } }))
vi.mock('../bots/BotBrain', () => ({ useModelLabel: (_: string, model: string) => model }))

const EMPTY: ChiefBoard = { planned: [], working: [], 'needs-you': [], done: [] }

function show(view: ChiefView, board: ChiefBoard, onOpen = vi.fn()) {
  invoke.mockResolvedValue(board)
  render(<ChiefPanel view={view} onOpen={onOpen} />)
  return onOpen
}

beforeEach(() => invoke.mockReset())

describe('ChiefPanel', () => {
  it('lists the work by what needs the user first, and opens the agent behind a job', async () => {
    const onOpen = show(chiefViewFixture({ status: 'working' }), {
      ...EMPTY,
      done: [cardFixture({ id: 'c', column: 'done', title: 'Find the query', status: 'Done' })],
      working: [cardFixture()],
      planned: [cardFixture({ id: 'p', column: 'planned', title: 'Test it', sessionId: null })],
      'needs-you': [cardFixture({ id: 'n', column: 'needs-you', title: 'Pick', state: 'failed' })],
    })
    await screen.findByText('Speed up search')
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual([
      'Needs you1',
      'Working1',
      'Planned1',
      'Done1',
    ])
    await userEvent.click(screen.getByRole('button', { name: /Speed up search/ }))
    expect(onOpen).toHaveBeenCalledWith('sess_search')
    // Work without a chat yet has nothing to open.
    expect(screen.queryByRole('button', { name: /Test it/ })).toBeNull()
  })

  it('puts the Chief’s own question under Needs you', async () => {
    show(chiefViewFixture({ status: 'needs-you', line: 'Which order?' }), EMPTY)
    const group = await screen.findByRole('region', { name: 'Needs you' })
    expect(within(group).getByText('Which order?')).toBeInTheDocument()
    expect(within(group).getByText('Waiting for your answer')).toBeInTheDocument()
  })

  it('says when Ari cannot hold the Chief to its rule, and only then', async () => {
    show(chiefViewFixture(), EMPTY)
    expect(await screen.findByText('Jobs Rhea hands out appear here.')).toBeInTheDocument()
    expect(screen.queryByText(/edit files|most edits/)).toBeNull()
    show(chiefViewFixture({ rule: 'instructions' }, { driverKind: 'grok' }), EMPTY)
    expect(await screen.findByText(/is told not to edit files/)).toBeInTheDocument()
  })
})

describe('chiefState', () => {
  const none = { planned: 0, working: 0, 'needs-you': 0, done: 0 }
  it.each([
    [{}, 'Ready'],
    [{ status: 'needs-you' as const }, 'Needs your answer'],
    [{ counts: { ...none, done: 1 } }, 'All done'],
    [{ counts: { ...none, done: 1, planned: 1 } }, 'Ready'],
    [{ counts: { ...none, done: 1, 'needs-you': 1 } }, 'Needs a look'],
    [{ projectAvailable: false }, 'Project folder missing'],
  ])('reads %j as %s', (patch, label) => {
    expect(chiefState(chiefViewFixture(patch)).label).toBe(label)
  })
})
