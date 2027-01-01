import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefMark } from '@ari/contracts/chiefs'
import { ChiefsSection } from './ChiefsSection'
import { openChiefsPage, resetChiefsStore, useChiefs } from './chiefs-store'
import { chiefViewFixture } from './test-fixtures'

const { invoke, frames } = vi.hoisted(() => ({
  invoke: vi.fn(),
  frames: new Set<(payload: unknown) => void>(),
}))
vi.mock('../../lib/rpc', () => ({
  rpc: {
    invoke,
    subscribe: (_name: string, _params: unknown, onEvent: (payload: unknown) => void) => {
      frames.add(onEvent)
      return () => frames.delete(onEvent)
    },
  },
}))

const rhea = chiefViewFixture({ status: 'needs-you' })
const otto = chiefViewFixture(
  { projectName: 'Recipe Box', status: 'working' },
  { id: 'chief_otto01', name: 'Otto', projectId: 'proj-recipes', sessionId: 'sess_otto' },
)

beforeEach(() => {
  resetChiefsStore()
  frames.clear()
  invoke.mockReset()
  localStorage.clear()
})

const NO_CHATS = new Map<string, ChiefMark>()
function show(
  query = '',
  activeSessionId: string | null = null,
  onOpen = vi.fn(),
  chats: ReadonlyMap<string, ChiefMark> = NO_CHATS,
) {
  render(
    <ChiefsSection activeSessionId={activeSessionId} query={query} chats={chats} onOpen={onOpen} />,
  )
  return onOpen
}

function PageProbe() {
  return <output>{JSON.stringify(useChiefs().page)}</output>
}

describe('ChiefsSection', () => {
  it('shows each Chief with its status, and opens the one that is clicked', async () => {
    invoke.mockResolvedValue([rhea, otto])
    const onOpen = show('', 'sess_otto')
    const first = await screen.findByRole('button', {
      name: 'Rhea, Chief of Ari: Needs your answer',
    })
    expect(first.querySelector('svg')).toHaveAttribute('data-mood', 'need')
    expect(first.querySelector('[data-dot]')).toHaveAttribute('data-dot', 'warning')
    expect(first).not.toHaveAttribute('aria-current')
    expect(
      screen.getByRole('button', { name: 'Otto, Chief of Recipe Box: Working' }),
    ).toHaveAttribute('aria-current', 'page')
    await userEvent.click(first)
    expect(onOpen).toHaveBeenCalledWith(rhea)
  })

  it('has its tiles from the chats alone, and keeps them when the Chiefs cannot be read', async () => {
    let fail: (error: Error) => void = () => undefined
    invoke.mockReturnValue(new Promise((_resolve, reject) => (fail = reject)))
    const { id, name, look, createdAt } = rhea.chief
    const onOpen = show('', null, vi.fn(), new Map([['sess_rhea', { id, name, look, createdAt }]]))
    const tile = screen.getByRole('button', { name: 'Rhea, Chief' })
    expect(tile.querySelector('[data-dot]')).toBeNull()
    await act(async () => fail(new Error('unreadable')))
    await userEvent.click(screen.getByRole('button', { name: 'Rhea, Chief' }))
    expect(onOpen).toHaveBeenCalledWith({
      chief: { id, name, look, createdAt, sessionId: 'sess_rhea' },
    })
  })

  it('offers to set one up when there is none', async () => {
    invoke.mockResolvedValue([])
    render(<PageProbe />)
    show()
    await userEvent.click(await screen.findByRole('button', { name: 'Put a Chief on a project' }))
    expect(screen.getByRole('status')).toHaveTextContent('{"kind":"new"}')
  })

  it('reads the Chiefs once for a burst of changes', async () => {
    invoke.mockResolvedValue([rhea])
    show()
    await screen.findByRole('button', { name: /Needs your answer/ })
    invoke.mockClear()
    invoke.mockResolvedValue([{ ...rhea, status: 'idle', counts: { ...rhea.counts, done: 2 } }])
    act(() => {
      for (let i = 0; i < 5; i++)
        for (const frame of frames) frame({ chiefId: rhea.chief.id, reason: 'activity' })
    })
    expect(await screen.findByRole('button', { name: /All done/ })).toBeInTheDocument()
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('narrows to what a search finds, by name or project, and steps aside otherwise', async () => {
    invoke.mockResolvedValue([rhea, otto])
    const { rerender } = render(
      <ChiefsSection
        activeSessionId={null}
        query="recipe"
        chats={NO_CHATS}
        onOpen={() => undefined}
      />,
    )
    const section = await screen.findByRole('region', { name: 'Chiefs' })
    expect(within(section).queryByRole('button', { name: /Rhea/ })).toBeNull()
    expect(within(section).getByRole('button', { name: /Otto/ })).toBeInTheDocument()
    rerender(
      <ChiefsSection
        activeSessionId={null}
        query="nobody"
        chats={NO_CHATS}
        onOpen={() => undefined}
      />,
    )
    expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull()
  })

  it('marks no Chief as open while a Chief page has the stage', async () => {
    invoke.mockResolvedValue([rhea])
    show('', 'sess_rhea')
    const tile = await screen.findByRole('button', { name: /Rhea/ })
    expect(tile).toHaveAttribute('aria-current', 'page')
    act(() => openChiefsPage({ kind: 'new' }))
    expect(tile).not.toHaveAttribute('aria-current')
  })
})
