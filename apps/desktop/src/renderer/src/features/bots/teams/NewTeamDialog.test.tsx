import { act, render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { TEAM_MAX_BOTS, type BotView } from '@ari/contracts/bots'
import { refreshBots, resetBotsStore } from '../bots-store'
import { teamFixture, viewFixture } from '../test-fixtures'
import { NewTeamDialog } from './NewTeamDialog'
import { validateTeam } from './TeamForm'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../../lib/rpc', () => ({ rpc: { invoke } }))

const NAMES = ['Scout', 'Forge', 'Quill', 'Ledger', 'Atlas', 'Pilot', 'Relay']
const roster: BotView[] = NAMES.map((name, index) =>
  viewFixture(
    {},
    {
      id: `bot_${name.toLowerCase()}01`,
      name,
      role: '',
      look: { shape: 'round', style: 'flat', colour: index },
    },
  ),
)

let create: (params: unknown) => unknown
async function open(bots: BotView[] = roster, onCreated = vi.fn(), onClose = vi.fn()) {
  invoke.mockImplementation((method: string, params: unknown) => {
    if (method === 'bots.list') return Promise.resolve(bots)
    if (method === 'bots.teams.list') return Promise.resolve([])
    if (method === 'bots.teams.create') return new Promise((resolve) => resolve(create(params)))
    return Promise.resolve(undefined)
  })
  await act(() => refreshBots())
  render(<NewTeamDialog open onClose={onClose} onCreated={onCreated} />)
  return { onCreated, onClose }
}

const created = (): unknown[] =>
  invoke.mock.calls
    .filter((call) => call[0] === 'bots.teams.create')
    .map((call) => call[1] as unknown)
const bot = (name: string): HTMLElement => screen.getByRole('button', { name })

beforeEach(() => {
  invoke.mockReset()
  resetBotsStore()
  create = () => teamFixture()
})

describe('NewTeamDialog', () => {
  it('renders nothing while closed', () => {
    render(<NewTeamDialog open={false} onClose={() => undefined} />)
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })

  it('asks for a name and at least two bots before it creates anything', async () => {
    await open()
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }))
    expect(screen.getByText('Give the team a name.')).toBeInTheDocument()
    expect(screen.getByText('Pick at least two bots.')).toBeInTheDocument()

    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'launch')
    await userEvent.click(bot('Scout'))
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }))
    expect(screen.queryByText('Give the team a name.')).not.toBeInTheDocument()
    expect(screen.getByText('Pick at least two bots.')).toBeInTheDocument()
    expect(created()).toEqual([])
  })

  it('takes no more than six bots', async () => {
    await open()
    for (const name of NAMES.slice(0, TEAM_MAX_BOTS)) await userEvent.click(bot(name))
    expect(screen.getByText(`${TEAM_MAX_BOTS} of ${TEAM_MAX_BOTS}`)).toBeInTheDocument()
    expect(bot('Relay')).toBeDisabled()
    // A picked bot can still be dropped, which frees the place.
    await userEvent.click(bot('Scout'))
    expect(bot('Relay')).toBeEnabled()
  })

  it('creates the team with its lead, then hands back the new id', async () => {
    const { onCreated, onClose } = await open()
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), ' launch ')
    await userEvent.click(bot('Forge'))
    await userEvent.click(bot('Scout'))
    const lead = screen.getByRole('combobox', { name: /Lead/ })
    expect([...lead.querySelectorAll('option')].map((option) => option.textContent)).toEqual([
      'No lead',
      'Forge',
      'Scout',
    ])
    await userEvent.selectOptions(lead, 'Scout')
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith('team_launch1'))
    expect(created()).toEqual([
      { name: 'launch', botIds: ['bot_forge01', 'bot_scout01'], leadBotId: 'bot_scout01' },
    ])
    expect(onClose).toHaveBeenCalled()
  })

  it('drops a lead that is unpicked again', async () => {
    await open()
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'launch')
    for (const name of ['Forge', 'Scout', 'Quill']) await userEvent.click(bot(name))
    await userEvent.selectOptions(screen.getByRole('combobox', { name: /Lead/ }), 'Quill')
    await userEvent.click(bot('Quill'))
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }))
    await waitFor(() => expect(created()).toHaveLength(1))
    expect(created()[0]).toMatchObject({ botIds: ['bot_forge01', 'bot_scout01'], leadBotId: null })
  })

  it('stays open and says why when the team is refused', async () => {
    create = () => {
      throw new Error('One of those bots no longer exists.')
    }
    const { onCreated, onClose } = await open()
    await userEvent.type(screen.getByRole('textbox', { name: /^Name/ }), 'launch')
    await userEvent.click(bot('Forge'))
    await userEvent.click(bot('Scout'))
    await userEvent.click(screen.getByRole('button', { name: 'Create team' }))
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'One of those bots no longer exists.',
    )
    expect(onCreated).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Create team' })).toBeEnabled()
  })

  it('says a team needs two bots when there are fewer', async () => {
    await open(roster.slice(0, 1))
    expect(
      screen.getByText('A team needs at least two bots. Make another bot first.'),
    ).toBeInTheDocument()
  })
})

describe('validateTeam', () => {
  it('trims the name and refuses too few or too many bots', () => {
    const ids = roster.map((view) => view.bot.id)
    expect(validateTeam({ name: ' launch ', botIds: ids.slice(0, 2), leadBotId: null })).toEqual({
      ok: true,
      team: { name: 'launch', botIds: ids.slice(0, 2), leadBotId: null },
    })
    expect(validateTeam({ name: 'x', botIds: ids, leadBotId: null })).toEqual({
      ok: false,
      errors: { bots: `A team has at most ${TEAM_MAX_BOTS} bots.` },
    })
    expect(validateTeam({ name: ' ', botIds: [], leadBotId: null })).toEqual({
      ok: false,
      errors: { name: 'Give the team a name.', bots: 'Pick at least two bots.' },
    })
  })
})
