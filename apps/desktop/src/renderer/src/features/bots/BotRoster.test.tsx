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

const quill = viewFixture(
  { status: 'idle', line: null, lineAt: null },
  { id: 'bot_quill01', name: 'Quill' },
)

beforeEach(() => {
  invoke.mockReset()
  resetBotsStore()
  localStorage.clear()
  vi.restoreAllMocks()
})

const order = (): (string | null)[] =>
  within(screen.getByRole('list', { name: 'Bots' }))
    .getAllByRole('listitem')
    .map((row) => row.getAttribute('data-ari-bot-row'))

/** jsdom lays nothing out: each bot row is 44px tall, stacked in DOM order. */
function stubRowGeometry(): void {
  const ROW = 44
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement,
  ) {
    let top = 0
    let height = 1000
    if (this.hasAttribute('data-ari-bot-row')) {
      const rows = [...(this.parentElement?.children ?? [])]
      const offset = parseFloat(/translateY\(([^)]+)\)/.exec(this.style.transform)?.[1] ?? '0')
      top = rows.indexOf(this) * ROW + offset
      height = ROW
    }
    return {
      top,
      bottom: top + height,
      left: 0,
      right: 260,
      width: 260,
      height,
      x: 0,
      y: top,
      toJSON: () => ({}),
    } as DOMRect
  })
}

const pointer = (type: string, target: EventTarget, y: number, buttons: number): void => {
  act(() => {
    target.dispatchEvent(
      new window.PointerEvent(type, {
        bubbles: true,
        clientX: 100,
        clientY: y,
        button: 0,
        buttons,
        pointerId: 1,
      }),
    )
  })
}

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

  it('drags a bot to a new place and keeps that order', async () => {
    serve([scout, forge, quill], [])
    const { unmount } = render(<BotRoster />)
    await screen.findByRole('button', { name: /Quill/ })
    expect(order()).toEqual(['bot_scout01', 'bot_forge01', 'bot_quill01'])
    stubRowGeometry()

    // Scout (0–44) is lifted past Quill's midpoint (110) and let go.
    pointer('pointerdown', screen.getByRole('button', { name: /Scout/ }), 20, 1)
    for (const y of [40, 80, 120]) pointer('pointermove', window, y, 1)
    pointer('pointerup', window, 120, 0)

    expect(order()).toEqual(['bot_forge01', 'bot_quill01', 'bot_scout01'])
    // A drag never also opens the chat it started on.
    expect(botsState().route).toEqual({ kind: 'home' })
    unmount()

    // The order is a saved preference: the roster comes back in it.
    resetBotsStore()
    render(<BotRoster />)
    await screen.findByRole('button', { name: /Quill/ })
    expect(order()).toEqual(['bot_forge01', 'bot_quill01', 'bot_scout01'])
  })

  it('moves the focused bot with Alt+Arrow keys and keeps focus on it', async () => {
    serve([scout, forge, quill], [])
    render(<BotRoster />)
    const forgeRow = await screen.findByRole('button', { name: /Forge/ })
    forgeRow.focus()
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(order()).toEqual(['bot_forge01', 'bot_scout01', 'bot_quill01'])
    expect(screen.getByRole('button', { name: /Forge/ })).toHaveFocus()
    await userEvent.keyboard('{Alt>}{ArrowDown}{ArrowDown}{/Alt}')
    expect(order()).toEqual(['bot_scout01', 'bot_quill01', 'bot_forge01'])
    // Already last: nothing moves.
    await userEvent.keyboard('{Alt>}{ArrowDown}{/Alt}')
    expect(order()).toEqual(['bot_scout01', 'bot_quill01', 'bot_forge01'])
    expect(botsState().route).toEqual({ kind: 'home' })
  })

  it('offers the filter once a roster is long, and does not reorder while it is used', async () => {
    const more = ['Ada', 'Bix', 'Cid', 'Dax', 'Eli'].map((name) =>
      viewFixture({}, { id: `bot_${name.toLowerCase()}0001`, name, role: 'Helps' }),
    )
    serve([scout, forge, quill, ...more], [])
    render(<BotRoster />)
    await userEvent.type(await screen.findByRole('searchbox', { name: 'Filter bots' }), 'o')
    const forgeRow = screen.getByRole('button', { name: /Forge/ })
    expect(forgeRow).not.toHaveAttribute('aria-keyshortcuts')
    forgeRow.focus()
    await userEvent.keyboard('{Alt>}{ArrowUp}{/Alt}')
    expect(order()).toEqual(['bot_scout01', 'bot_forge01'])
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
