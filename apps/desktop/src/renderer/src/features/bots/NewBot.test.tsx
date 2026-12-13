import { render, screen, waitFor } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { BOT_STARTERS, NewBot } from './NewBot'
import { viewFixture } from './test-fixtures'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
// The brain pickers load provider catalogs; this page only needs their value.
vi.mock('./BotBrain', () => ({
  BrainPickers: ({ brain }: { brain: { permissionMode: string } }) => (
    <span data-testid="brain">{brain.permissionMode}</span>
  ),
}))

beforeEach(() => {
  invoke.mockReset()
  localStorage.clear()
})

describe('NewBot', () => {
  it('offers the six starters spanning life, content, meetings, research and code', () => {
    render(<NewBot onCreated={() => undefined} />)
    expect(BOT_STARTERS.map((starter) => starter.name)).toEqual([
      'Ghostwriter',
      'Scribe',
      'Job Scout',
      'Researcher',
      'Reviewer',
      'Watcher',
    ])
    for (const starter of BOT_STARTERS)
      expect(screen.getByRole('button', { name: new RegExp(starter.name) })).toBeInTheDocument()
    expect(screen.getByText('Say who you need. You can change anything after.')).toBeInTheDocument()
  })

  it('defaults permissions to full access and cannot create an unnamed bot', () => {
    render(<NewBot onCreated={() => undefined} />)
    expect(screen.getByTestId('brain')).toHaveTextContent('full')
    expect(screen.getByRole('button', { name: 'Create bot' })).toBeDisabled()
  })

  it('prefills name, role, instructions and look from a starter, then creates the bot', async () => {
    const created = viewFixture({}, { name: 'Watcher' })
    invoke.mockResolvedValue(created)
    const onCreated = vi.fn()
    render(<NewBot onCreated={onCreated} />)
    const watcher = BOT_STARTERS.find((starter) => starter.name === 'Watcher')!
    await userEvent.click(screen.getByRole('button', { name: /Watcher/ }))
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('Watcher')
    expect(screen.getByRole('textbox', { name: 'Describe the bot' })).toHaveValue(
      watcher.instructions,
    )
    expect(screen.getByRole('button', { name: 'dome' })).toHaveAttribute('aria-pressed', 'true')
    expect(screen.getByRole('button', { name: 'flat' })).toHaveAttribute('aria-pressed', 'true')

    await userEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(onCreated).toHaveBeenCalledWith(created))
    expect(invoke).toHaveBeenCalledWith('bots.create', {
      bot: {
        name: 'Watcher',
        role: watcher.role,
        instructions: watcher.instructions,
        look: watcher.look,
        driverKind: 'claude',
        modelId: null,
        effort: null,
        permissionMode: 'full',
      },
    })
  })

  it('takes the role from the description when the bot is described by hand', async () => {
    invoke.mockResolvedValue(viewFixture())
    render(<NewBot onCreated={() => undefined} />)
    await userEvent.type(screen.getByRole('textbox', { name: 'Name' }), 'Quill')
    await userEvent.type(
      screen.getByRole('textbox', { name: 'Describe the bot' }),
      'Writes notes and docs{Shift>}{Enter}{/Shift}Keep it short.',
    )
    await userEvent.click(screen.getByRole('button', { name: 'pill' }))
    await userEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    await waitFor(() => expect(invoke).toHaveBeenCalled())
    expect(invoke.mock.calls[0]?.[1]).toMatchObject({
      bot: {
        name: 'Quill',
        role: 'Writes notes and docs',
        instructions: 'Writes notes and docs\nKeep it short.',
        look: { shape: 'pill', style: 'soft', colour: 2 },
      },
    })
  })

  it('stays on the page with the reason when the backend rejects', async () => {
    invoke.mockRejectedValue(new Error('Bots are not available yet.'))
    const onCreated = vi.fn()
    render(<NewBot onCreated={onCreated} />)
    await userEvent.click(screen.getByRole('button', { name: /Reviewer/ }))
    await userEvent.click(screen.getByRole('button', { name: 'Create bot' }))
    expect(await screen.findByRole('alert')).toHaveTextContent('Bots are not available yet.')
    expect(onCreated).not.toHaveBeenCalled()
    expect(screen.getByRole('button', { name: 'Create bot' })).toBeEnabled()
  })
})
