// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { cloneElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { ChiefCard } from '@ari/contracts/chiefs'
import type { RemoteChief, RemoteChiefDetails, RemoteModelCatalog } from '@ari/contracts/remote'
import { ChiefBoard } from './ChiefBoard'
import { ChiefScreen, type ChiefMode } from './ChiefScreen'
import { ChiefSheet } from './ChiefSheet'

const app = vi.hoisted(() => ({
  connection: 'connected',
  wake: 0,
  origin: 'https://phone.test',
  projects: [
    { id: 'harbor', name: 'Harbor' },
    { id: 'lantern', name: 'Lantern' },
  ],
  sessions: [],
  chiefs: [] as RemoteChief[],
  chiefsOff: false,
  catalog: null as RemoteModelCatalog | null,
  refreshing: false,
  refresh: vi.fn(async () => {}),
  session: {
    usable: true,
    supports: vi.fn((_op: string) => true),
    query: vi.fn<(op: string, params?: unknown) => Promise<unknown>>(),
    send: vi.fn<(command: Record<string, unknown>) => Promise<unknown>>(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))
/** Stands in for the chat: names the session and the Chief, and offers its edit. */
vi.mock('../session/SessionScreen', () => ({
  SessionScreen: ({ sessionId, chief }: { sessionId: string; chief?: ChiefMode }) => (
    <div>
      <p>{`chat ${sessionId} as ${chief?.chief.name ?? 'a session'}`}</p>
      <button type="button" disabled={!chief?.onEdit} onClick={() => chief?.onEdit?.()}>
        edit
      </button>
    </div>
  ),
}))

const atlas: RemoteChief = {
  id: 'chief_atlas1',
  projectId: 'harbor',
  projectName: 'Harbor',
  projectAvailable: true,
  name: 'Atlas',
  look: { shape: 'gem', colour: 2 },
  driverKind: 'claude',
  modelId: 'opus',
  effort: null,
  agents: null,
  sessionId: 'chat-atlas',
  rule: 'enforced',
  status: 'idle',
  line: null,
  lineAt: null,
  counts: { planned: 0, working: 0, 'needs-you': 0, done: 0 },
}
const card = (fields: Partial<ChiefCard>): ChiefCard => ({
  id: 'task_1',
  column: 'working',
  title: 'Speed up search',
  agent: { driverKind: 'claude', modelId: 'opus', effort: null },
  sessionId: 'sess_search',
  state: 'working',
  status: 'Working',
  ...fields,
})
const empty = { planned: [], working: [], 'needs-you': [], done: [] }
const details: RemoteChiefDetails = {
  chief: atlas,
  instructions: 'Run the tests first.',
  board: empty,
}
const catalog: RemoteModelCatalog = {
  providers: [
    {
      driverKind: 'claude',
      available: true,
      defaultModelId: 'opus',
      models: [
        { id: 'opus', label: 'Opus' },
        { id: 'sonnet', label: 'Sonnet' },
      ],
    },
  ],
  defaults: {
    driverKind: 'claude',
    configuredDriverKind: 'claude',
    modelId: 'opus',
    permissionMode: 'ask',
  },
}
const sent = (op: string): Record<string, unknown> | undefined =>
  app.session.send.mock.calls.map(([command]) => command).find((command) => command['op'] === op)

beforeEach(() => {
  app.connection = 'connected'
  app.chiefs = [atlas]
  app.catalog = catalog
  app.session.supports.mockImplementation(() => true)
  app.session.query.mockResolvedValue(details)
  app.session.send.mockResolvedValue({ ok: true, result: { chief: atlas } })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('a Chief on the phone', () => {
  const open = (onBack = vi.fn()): ReturnType<typeof vi.fn> => {
    render(<ChiefScreen chiefId="chief_atlas1" onBack={onBack} onOpenSession={vi.fn()} />)
    return onBack
  }

  it('opens its chat at once under its own name, without changing anything', async () => {
    open()
    expect(screen.getByText('chat chat-atlas as Atlas')).toBeTruthy()
    await waitFor(() =>
      expect(app.session.query).toHaveBeenCalledWith('chiefs.get', { chiefId: 'chief_atlas1' }),
    )
    expect(app.session.send).not.toHaveBeenCalled()
  })

  it('brings back a chat that was deleted, asking once', async () => {
    app.chiefs = [{ ...atlas, sessionId: null }]
    app.session.query.mockResolvedValue({ ...details, chief: { ...atlas, sessionId: null } })
    app.session.send.mockImplementation(async () => {
      app.session.query.mockResolvedValue(details)
      return { ok: true }
    })
    open()
    expect(await screen.findByText('chat chat-atlas as Atlas')).toBeTruthy()
    expect(app.session.send.mock.calls).toEqual([[{ op: 'chiefs.open', chiefId: 'chief_atlas1' }]])
  })

  it('leaves a chat put away while it shows, until it is asked for', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true })
    try {
      open()
      await waitFor(() => expect(app.session.query).toHaveBeenCalled())
      app.session.query.mockResolvedValue({ ...details, chief: { ...atlas, sessionId: null } })
      await vi.advanceTimersByTimeAsync(5000)
      const again = await screen.findByRole('button', { name: 'Open the chat' })
      expect(app.session.send).not.toHaveBeenCalled()
      fireEvent.click(again)
      await waitFor(() =>
        expect(sent('chiefs.open')).toEqual({ op: 'chiefs.open', chiefId: 'chief_atlas1' }),
      )
    } finally {
      vi.useRealTimers()
    }
  })

  it('says so when the Chief is gone', async () => {
    app.chiefs = []
    app.session.query.mockResolvedValue(null)
    open()
    expect(await screen.findByText('This Chief is no longer on your computer.')).toBeTruthy()
  })

  it('closes when Chiefs are turned off on the computer', async () => {
    const onBack = vi.fn()
    const chief = <ChiefScreen chiefId="chief_atlas1" onBack={onBack} onOpenSession={vi.fn()} />
    const { rerender } = render(chief)
    await screen.findByText('chat chat-atlas as Atlas')
    expect(onBack).not.toHaveBeenCalled()
    app.chiefsOff = true
    rerender(cloneElement(chief))
    expect(onBack).toHaveBeenCalledTimes(1)
    app.chiefsOff = false
  })

  it('is removed only after the consequences were read, and leaves the screen', async () => {
    const onBack = open()
    const edit = screen.getByRole<HTMLButtonElement>('button', { name: 'edit' })
    await waitFor(() => expect(edit.disabled).toBe(false))
    fireEvent.click(edit)
    fireEvent.click(screen.getByRole('button', { name: 'Remove Chief' }))
    const dialog = screen.getByRole('dialog', { name: 'Remove Atlas?' })
    expect(dialog.textContent).toContain('Harbor will have no Chief. The chat stays')
    expect(sent('chiefs.remove')).toBeUndefined()
    fireEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(onBack).toHaveBeenCalled())
    expect(sent('chiefs.remove')).toEqual({ op: 'chiefs.remove', chiefId: 'chief_atlas1' })
  })

  it('saves only what was changed', async () => {
    open()
    const edit = screen.getByRole<HTMLButtonElement>('button', { name: 'edit' })
    await waitFor(() => expect(edit.disabled).toBe(false))
    fireEvent.click(edit)
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: ' Rhea ' } })
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(sent('chiefs.update')).toEqual({
        op: 'chiefs.update',
        chiefId: 'chief_atlas1',
        patch: { name: 'Rhea' },
      }),
    )
  })

  it('does not undo what the computer changed while the form was open', async () => {
    const form = (given: RemoteChiefDetails): React.ReactNode => (
      <ChiefSheet details={given} onClose={vi.fn()} onSaved={vi.fn()} />
    )
    const { rerender } = render(form(details))
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Rhea' } })
    rerender(
      form({ ...details, chief: { ...atlas, modelId: 'sonnet' }, instructions: 'Changed there.' }),
    )
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() => expect(sent('chiefs.update')).toMatchObject({ patch: { name: 'Rhea' } }))
    expect(Object.keys(sent('chiefs.update')?.['patch'] as object)).toEqual(['name'])
  })
})

describe('setting up a Chief', () => {
  const choose = (field: RegExp, option: string): void => {
    fireEvent.click(screen.getByRole('button', { name: field }))
    fireEvent.click(screen.getByRole('button', { name: option }))
  }

  it('picks no model by itself, and creates only once one is chosen', async () => {
    app.chiefs = []
    const onSaved = vi.fn()
    render(<ChiefSheet onClose={vi.fn()} onSaved={onSaved} />)
    expect(screen.getByText('Still needs a name, a project and a model.')).toBeTruthy()
    fireEvent.change(screen.getByLabelText('Name'), { target: { value: 'Atlas' } })
    choose(/^Project/, 'Harbor')
    const create = screen.getByRole<HTMLButtonElement>('button', { name: 'Create Chief' })
    expect(create.disabled).toBe(true)
    fireEvent.click(screen.getByRole('button', { name: /Chief runs on/ }))
    // The computer's default is there to choose, and is not marked as chosen.
    expect(
      screen
        .getAllByRole('button', { name: 'Opus' })
        .map((row) => row.getAttribute('aria-pressed')),
    ).toEqual(['false'])
    fireEvent.click(screen.getByRole('button', { name: 'Sonnet' }))
    fireEvent.click(
      within(screen.getByRole('dialog', { name: 'Agent and model' })).getByRole('button', {
        name: 'Close panel',
      }),
    )
    fireEvent.click(create)
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith(atlas))
    expect(sent('chiefs.create')).toMatchObject({
      projectId: 'harbor',
      chief: {
        name: 'Atlas',
        driverKind: 'claude',
        modelId: 'sonnet',
        effort: null,
        agents: null,
        instructions: '',
      },
    })
  })

  it('points to the Chief a project already has instead of making a second', () => {
    const onOpenChief = vi.fn()
    render(<ChiefSheet onClose={vi.fn()} onSaved={vi.fn()} onOpenChief={onOpenChief} />)
    fireEvent.click(screen.getByRole('button', { name: /^Project/ }))
    fireEvent.click(screen.getByRole('button', { name: /Atlas is its Chief/ }))
    expect(screen.getByText('Atlas is already the Chief of Harbor.')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Create Chief' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open' }))
    expect(onOpenChief).toHaveBeenCalledWith('chief_atlas1')
  })
})

describe('the board', () => {
  it('groups the jobs, opens one that has a chat, and leads a question back to the chat', () => {
    const onOpen = vi.fn()
    const onAnswer = vi.fn()
    render(
      <ChiefBoard
        chief={{ ...atlas, status: 'needs-you', line: 'Which port should it use?' }}
        board={{
          ...empty,
          working: [card({})],
          planned: [
            card({ id: 'task_2', column: 'planned', title: 'Write docs', sessionId: null }),
          ],
        }}
        failed={false}
        onOpen={onOpen}
        onAnswer={onAnswer}
      />,
    )
    expect(
      screen.getAllByRole('region').map((region) => region.getAttribute('aria-label')),
    ).toEqual(['Needs you', 'Working', 'Planned'])
    fireEvent.click(screen.getByRole('button', { name: /Which port/ }))
    expect(onAnswer).toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: /Speed up search/ }))
    expect(onOpen).toHaveBeenCalledWith('sess_search')
    expect(screen.queryByRole('button', { name: /Write docs/ })).toBeNull()
  })

  it('says it cannot be read instead of waiting forever', () => {
    render(<ChiefBoard chief={atlas} board={null} failed onOpen={vi.fn()} onAnswer={vi.fn()} />)
    expect(screen.getByRole('alert').textContent).toContain('could not read this board')
    expect(screen.queryByText('Reading from your computer')).toBeNull()
  })

  it('says plainly where a provider cannot be stopped from editing', () => {
    render(
      <ChiefBoard
        chief={{ ...atlas, rule: 'instructions' }}
        board={empty}
        failed={false}
        onOpen={vi.fn()}
        onAnswer={vi.fn()}
      />,
    )
    expect(screen.getByText('Jobs Atlas hands out appear here.')).toBeTruthy()
    expect(screen.getByText(/told not to edit files, but Ari can’t block it/)).toBeTruthy()
  })
})
