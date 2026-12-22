import { fireEvent, render, screen, within } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { BotRun } from '@ari/contracts/bots'
import { BotsHome, comingUp, recentRuns } from './BotsHome'
import { botsState } from './bots-store'
import { homeStatus, scheduleText } from '@ari/contracts/bot-format'
import { routineFixture, teamFixture, viewFixture } from './test-fixtures'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
vi.mock('./BotBrain', () => ({ ModelBadge: () => <span>Opus</span> }))
// Owned by other workers and tested there; this page only mounts them.
vi.mock('./extensions/MarketplaceDialog', () => ({ MarketplaceDialog: () => null }))
vi.mock('./teams/NewTeamDialog', () => ({ NewTeamDialog: () => null }))

const NOW = new Date(2026, 11, 9, 12, 0).getTime()
const at = (hours: number, minutes = 0, day = 9): number =>
  new Date(2026, 11, day, hours, minutes).getTime()
const run = (patch: Partial<BotRun>): BotRun => ({
  id: 'run_0001',
  botId: 'bot_scout01',
  routineId: 'rt_morning',
  name: 'Morning PR sweep',
  startedAt: at(9),
  endedAt: at(9, 2),
  outcome: 'completed',
  detail: null,
  turnId: null,
  ...patch,
})

beforeEach(() => {
  invoke.mockReset()
})

describe('the schedule', () => {
  it('lists what runs next, soonest first, without paused routines', () => {
    const rows = comingUp(
      [
        routineFixture({ id: 'rt_tomorrow', name: 'Tomorrow', nextAt: at(9, 0, 10) }),
        routineFixture({ id: 'rt_usage', name: 'Usage report', nextAt: at(18) }),
        routineFixture({ id: 'rt_paused', name: 'Paused', enabled: false, nextAt: at(20) }),
      ],
      NOW,
    )
    expect(rows.map((row) => row.name)).toEqual(['Usage report', 'Tomorrow'])
  })

  it('lists what ran, newest first, with how it went', () => {
    const rows = recentRuns(
      [
        run({ id: 'run_0001', name: 'Dependency check', startedAt: at(2), detail: 'Nothing new' }),
        run({ id: 'run_0002', startedAt: at(9), detail: '3 pull requests' }),
      ],
      NOW,
    )
    expect(rows.map((row) => [row.name, row.detail])).toEqual([
      ['Morning PR sweep', '3 pull requests'],
      ['Dependency check', 'Nothing new'],
    ])
  })
})

describe('home status', () => {
  it('counts who works and who needs you, and finds the next run', () => {
    expect(
      homeStatus(
        [
          viewFixture({ status: 'working' }),
          viewFixture({ status: 'needs-you', nextRunAt: at(18) }),
          viewFixture({ nextRunAt: at(21) }),
        ],
        NOW,
      ),
    ).toEqual({ working: 1, needsYou: 1, nextRun: '18:00' })
  })

  it('describes schedules in a few words', () => {
    expect(scheduleText({ kind: 'daily', time: '09:00', days: [1, 2, 3, 4, 5] }, NOW)).toBe(
      'Weekdays 09:00',
    )
    expect(scheduleText({ kind: 'daily', time: '02:00', days: [] }, NOW)).toBe('Every day 02:00')
    expect(scheduleText({ kind: 'every', everyMs: 2 * 3_600_000 }, NOW)).toBe('Every 2 hours')
    expect(scheduleText({ kind: 'once', at: at(18) }, NOW)).toBe('Once, today 18:00')
  })
})

describe('BotsHome', () => {
  it('shows a card per bot, the status sentence, the actions and the teams', async () => {
    invoke.mockImplementation((method: string) =>
      Promise.resolve(method === 'bots.runs.list' ? [run({ startedAt: Date.now() })] : []),
    )
    render(
      <BotsHome
        bots={[
          viewFixture({ status: 'needs-you', line: 'Asked you about #607', routineCount: 3 }),
          viewFixture(
            { status: 'working', line: 'Running the dry run', routineCount: 1 },
            { id: 'bot_forge01', name: 'Forge', role: 'Builds and ships releases' },
          ),
        ]}
        teams={[teamFixture()]}
        error={null}
      />,
    )
    expect(screen.getByRole('heading', { name: 'Bots' })).toBeInTheDocument()
    expect(screen.getByText(/1 working/)).toHaveTextContent('1 needs you, 1 working.')
    for (const name of ['Marketplace', 'New team', 'New bot'])
      expect(screen.getByRole('button', { name })).toBeInTheDocument()
    const scout = screen.getByRole('button', { name: /^Scout/ })
    expect(scout).toHaveAttribute('title', 'Reviews pull requests')
    expect(within(scout).getByText('Asked you about #607')).toBeInTheDocument()
    expect(
      within(screen.getByRole('button', { name: /^Forge/ })).getByText('Running the dry run'),
    ).toBeInTheDocument()
    expect(await screen.findByText('Morning PR sweep')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /launch/ })).toHaveTextContent('Scout, Forge')
    expect(invoke).toHaveBeenCalledWith('bots.runs.list', { limit: 50 })
  })

  it('handles a backend that is not there yet', async () => {
    invoke.mockImplementation(() => Promise.reject(new Error('Unknown method')))
    const view = render(<BotsHome bots={[]} teams={[]} error="The roster is unavailable." />)
    // With no bots, the page offers ready-made ones to begin from.
    fireEvent.click(screen.getByRole('button', { name: /^Reviewer/ }))
    expect(botsState().route).toEqual({ kind: 'new', starter: 'Reviewer' })
    expect(screen.getByRole('status')).toHaveTextContent('The roster is unavailable.')
    // With bots, the schedule says why it is empty instead of throwing.
    view.rerender(<BotsHome bots={[viewFixture()]} teams={[]} error={null} />)
    expect(await screen.findByText('Unknown method')).toBeInTheDocument()
  })
})
