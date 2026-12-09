import { act, render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BotRoster } from './BotRoster'
import { botsCrumbs } from './BotsSpace'
import { botsState, refreshBots, resetBotsStore, setBotsRoute } from './bots-store'
import { teamFixture, viewFixture } from './test-fixtures'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const scout = viewFixture({ status: 'needs-you', line: 'Asked you about #607', lineAt: 1 })
const forge = viewFixture(
  { status: 'working', line: 'Running the release dry run' },
  { id: 'bot_forge01', name: 'Forge', look: { shape: 'hex', style: 'pixel', colour: 1 } },
)

function serve(bots: unknown, teams: unknown): void {
  invoke.mockImplementation((method: string) => {
    const value = method === 'bots.list' ? bots : method === 'bots.teams.list' ? teams : undefined
    return value instanceof Error ? Promise.reject(value) : Promise.resolve(value)
  })
}

beforeEach(() => {
  invoke.mockReset()
  resetBotsStore()
})

describe('BotRoster', () => {
  it('lists the bots, then the teams under their own caption', async () => {
    serve([scout, forge], [teamFixture()])
    render(<BotRoster />)
    const bots = await screen.findByRole('list', { name: 'Bots' })
    expect(
      within(bots)
        .getAllByRole('button')
        .map((row) => row.textContent),
    ).toEqual(['ScoutAsked you about #607', 'ForgeRunning the release dry run'])
    expect(within(bots).getByRole('img', { name: 'Needs you' })).toBeInTheDocument()
    expect(within(bots).getByRole('img', { name: 'Working' })).toBeInTheDocument()
    expect(screen.getByRole('heading', { name: 'Teams' })).toBeInTheDocument()
    const teams = screen.getByRole('list', { name: 'Teams' })
    expect(within(teams).getByRole('button')).toHaveTextContent('launchQuill: corrected to 38%')
    // The roster is exactly what the bots RPC returns: Aria is never added to it.
    expect(screen.queryByText('Aria')).toBeNull()
  })

  it('opens a bot’s chat or a team from its row and marks it current', async () => {
    serve([scout, forge], [teamFixture()])
    render(<BotRoster />)
    await userEvent.click(await screen.findByRole('button', { name: /Forge/ }))
    expect(botsState().route).toEqual({ kind: 'chat', botId: 'bot_forge01' })
    expect(screen.getByRole('button', { name: /Forge/ })).toHaveAttribute('aria-current', 'page')
    expect(botsCrumbs(botsState())).toEqual(['Bots', 'Forge'])
    await userEvent.click(screen.getByRole('button', { name: /launch/ }))
    expect(botsState().route).toEqual({ kind: 'team', teamId: 'team_launch1' })
    expect(botsCrumbs(botsState())).toEqual(['Bots', 'launch'])
    act(() => setBotsRoute({ kind: 'new' }))
    expect(botsCrumbs(botsState())).toEqual(['Bots', 'New bot'])
  })

  it('shows an empty roster and a quiet error when the backend rejects', async () => {
    serve(new Error('Unknown method bots.list'), new Error('Unknown method bots.teams.list'))
    render(<BotRoster />)
    expect(await screen.findByText(/No bots yet/)).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('Unknown method bots.list')
    expect(screen.queryByRole('heading', { name: 'Teams' })).toBeNull()
  })

  it('keeps the last roster when a later read fails, and clears the error on recovery', async () => {
    serve([scout], [])
    render(<BotRoster />)
    await screen.findByRole('button', { name: /Scout/ })
    serve(new Error('offline'), [])
    await act(() => refreshBots())
    expect(screen.getByRole('button', { name: /Scout/ })).toBeInTheDocument()
    expect(screen.getByRole('status')).toHaveTextContent('offline')
    serve([scout, forge], [])
    await act(() => refreshBots())
    await waitFor(() => expect(screen.queryByRole('status')).toBeNull())
    expect(screen.getByRole('button', { name: /Forge/ })).toBeInTheDocument()
  })
})
