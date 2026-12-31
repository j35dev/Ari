import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { ComponentProps } from 'react'
import type { ChiefBrain } from '@ari/contracts/chiefs'
import { ChiefForm, type ChiefProject } from './ChiefForm'
import { resetChiefsStore } from './chiefs-store'
import { chiefViewFixture } from './test-fixtures'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke, subscribe: () => () => undefined } }))
// The picker loads provider catalogs; the form only needs what it says and what it picks.
vi.mock('../session/SessionView', () => ({
  SessionModelPicker: ({
    modelId,
    unchosen,
    onChange,
  }: {
    modelId: string | null
    unchosen?: string
    onChange: (next: Pick<ChiefBrain, 'driverKind' | 'modelId'>) => void
  }) => (
    <button type="button" onClick={() => onChange({ driverKind: 'codex', modelId: 'sol' })}>
      {unchosen ?? modelId}
    </button>
  ),
}))

const ari: ChiefProject = { id: 'proj-ari', name: 'Ari', saved: null, leads: [] }
const other: ChiefProject = { id: 'proj-two', name: 'Garden', saved: null, leads: [] }

function show(patch: Partial<ComponentProps<typeof ChiefForm>> = {}) {
  const on = { saved: vi.fn(), removed: vi.fn(), openChief: vi.fn() }
  render(
    <ChiefForm
      chiefs={[]}
      view={null}
      projects={[ari, other]}
      initialProjectId="proj-ari"
      onOpenProject={() => undefined}
      onOpenChief={on.openChief}
      onSaved={on.saved}
      onRemoved={on.removed}
      onCancel={() => undefined}
      {...patch}
    />,
  )
  return on
}
const field = (name: string) => within(screen.getByRole('group', { name })).getByRole('button')

beforeEach(() => {
  resetChiefsStore()
  invoke.mockReset()
})

describe('ChiefForm', () => {
  it('never fills in a model nobody chose, and creates nothing without one', async () => {
    const on = show()
    const user = userEvent.setup()
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Atlas')
    expect(field('Chief runs on')).toHaveTextContent('Choose a model')
    expect(screen.getByText('Still needs a model.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Create Chief' })).toBeDisabled()

    const created = chiefViewFixture({}, { name: 'Atlas' })
    invoke.mockResolvedValue(created)
    await user.click(screen.getByRole('button', { name: 'hex' }))
    await user.click(screen.getByRole('button', { name: 'Violet' }))
    await user.click(field('Chief runs on'))
    await user.type(screen.getByRole('textbox', { name: 'Always do this' }), 'Run the tests')
    await user.click(screen.getByRole('button', { name: 'Create Chief' }))
    await waitFor(() => expect(on.saved).toHaveBeenCalledWith(created))
    expect(invoke).toHaveBeenCalledWith('chiefs.create', {
      chief: {
        projectId: 'proj-ari',
        name: 'Atlas',
        look: { shape: 'hex', colour: 6 },
        driverKind: 'codex',
        modelId: 'sol',
        effort: null,
        agents: null,
        instructions: 'Run the tests',
      },
    })
  })

  it('starts from the model saved for the project', () => {
    show({
      projects: [{ ...ari, saved: { driverKind: 'claude', modelId: 'opus', effort: null } }],
    })
    expect(field('Chief runs on')).toHaveTextContent('opus')
    expect(field('Its agents run on')).toHaveTextContent('Same as the Chief')
  })

  it('offers to open the Chief a project already has', async () => {
    const rhea = chiefViewFixture()
    const on = show({ chiefs: [rhea] })
    expect(screen.queryByRole('button', { name: 'Create Chief' })).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Open Rhea' }))
    expect(on.openChief).toHaveBeenCalledWith(rhea)
  })

  it('carries on an existing lead session with the model it runs on', async () => {
    const user = userEvent.setup()
    invoke.mockResolvedValue(chiefViewFixture())
    show({
      projects: [
        {
          ...ari,
          leads: [
            {
              id: 'sess_lead',
              title: 'Release work',
              brain: { driverKind: 'claude', modelId: 'opus', effort: 'high' },
            },
          ],
        },
      ],
    })
    await user.type(screen.getByRole('textbox', { name: 'Name' }), 'Rhea')
    await user.click(screen.getByRole('button', { name: 'Chat' }))
    await user.click(await screen.findByRole('option', { name: /Release work/ }))
    await user.click(screen.getByRole('button', { name: 'Create Chief' }))
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      chief: { adoptSessionId: 'sess_lead', modelId: 'opus', effort: 'high' },
    })
  })

  it('keeps what was typed when the Chief could not be created', async () => {
    invoke.mockRejectedValue(new Error('That project folder is missing.'))
    show({ projects: [{ ...ari, saved: { driverKind: 'claude', modelId: null, effort: null } }] })
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Atlas')
    await userEvent.click(screen.getByRole('button', { name: 'Create Chief' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('That project folder is missing.')
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Atlas')
    expect(screen.getByRole('button', { name: 'Create Chief' })).toBeEnabled()
  })

  it('saves only what changed', async () => {
    const view = chiefViewFixture()
    invoke.mockResolvedValue(view)
    const lead = { id: 'sess_lead', title: 'Its own chat', brain: view.chief }
    show({
      view,
      chiefs: [view],
      initialProjectId: view.chief.projectId,
      projects: [{ ...ari, id: view.chief.projectId, leads: [lead] }],
    })
    // It has a chat already, so there is none to pick.
    expect(screen.queryByRole('button', { name: 'Chat' })).toBeNull()
    const name = screen.getByRole('textbox', { name: 'Name' })
    await userEvent.clear(name)
    await userEvent.type(name, 'Mira')
    await userEvent.click(screen.getByRole('button', { name: 'Save' }))
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('chiefs.update', {
        chiefId: view.chief.id,
        patch: { name: 'Mira' },
      }),
    )
  })

  it('says what stays before it removes a Chief', async () => {
    const view = chiefViewFixture()
    const on = show({ view, chiefs: [view] })
    await userEvent.click(screen.getByRole('button', { name: 'Remove Chief' }))
    const dialog = await screen.findByRole('dialog', { name: 'Remove Rhea?' })
    expect(dialog).toHaveTextContent(/chat stays.*agents.*worktrees.*project file/)
    expect(invoke).not.toHaveBeenCalled()
    invoke.mockResolvedValue({ removed: true, sessionId: 'sess_rhea' })
    await userEvent.click(within(dialog).getByRole('button', { name: 'Remove' }))
    await waitFor(() => expect(on.removed).toHaveBeenCalledWith(view, 'sess_rhea'))
  })
})
