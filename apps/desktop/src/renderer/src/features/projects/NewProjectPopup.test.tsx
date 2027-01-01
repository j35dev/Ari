import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { searchEmoji, EMOJI } from './emoji-set'
import { NewProjectPopup } from './NewProjectPopup'
import { RenameProjectPopup } from './RenameProjectPopup'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const found = (name: string, branch: string | null = 'main') => ({
  path: `C:\\code\\${name}`,
  name,
  sources: ['claude'],
  lastUsedAt: 1,
  branch,
})
const slug = (name: string): string =>
  name
    .replace(/[^a-z ]/gi, '')
    .trim()
    .toLowerCase()
    .replaceAll(' ', '-')

beforeEach(() => {
  invoke.mockReset()
  invoke.mockImplementation((method: string, params: { name: string; parent?: string }) => {
    if (method === 'project.discover')
      return Promise.resolve({
        projects: [found('blog'), found('scratch', null), found('known')],
        truncated: false,
        warnings: [],
      })
    if (method === 'project.place') {
      const parent = params.parent ?? 'C:\\Projects'
      const folder = slug(params.name)
      return Promise.resolve({ parent, path: `${parent}\\${folder}`, folder, taken: null })
    }
    if (method === 'project.create') return Promise.resolve({ projectId: 'proj-made' })
    if (method === 'project.open') return Promise.resolve({ id: 'proj-opened' })
    if (method === 'project.rename') return Promise.resolve(null)
    if (method === 'dialog.pickFolder') return Promise.resolve({ path: 'D:\\Elsewhere' })
    return Promise.reject(new Error(`unexpected ${method}`))
  })
})

function open(initialName?: string) {
  const onClose = vi.fn()
  const onReady = vi.fn()
  render(
    <NewProjectPopup
      open
      initialName={initialName}
      knownPaths={['c:\\code\\known']}
      onClose={onClose}
      onReady={onReady}
    />,
  )
  return { onClose, onReady, name: screen.getByRole('textbox', { name: 'Project name' }) }
}

describe('NewProjectPopup', () => {
  it('starts in the name, says where the folder goes, and makes it on Enter', async () => {
    const user = userEvent.setup()
    const { onReady, name } = open()
    expect(name).toHaveFocus()
    await user.keyboard('Space game')
    expect(await screen.findByText('C:\\Projects\\space-game')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('proj-made', true))
    expect(invoke).toHaveBeenCalledWith('project.create', { name: 'Space game', parent: undefined })
  })

  it('makes no project from a folder path, but still from a name with a slash in it', async () => {
    const user = userEvent.setup()
    const { onReady, name } = open()
    for (const path of ['C:\\work\\x', '/srv/x', '~/work/x', './x']) {
      await user.clear(name)
      await user.paste(path)
      expect(screen.getByText(/use “Choose a folder”/)).toBeInTheDocument()
      await user.keyboard('{Enter}')
    }
    expect(invoke.mock.calls.some(([method]) => method === 'project.create')).toBe(false)
    await user.clear(name)
    await user.paste('Design / Print')
    expect(screen.queryByText(/use “Choose a folder”/)).toBeNull()
    await user.keyboard('{Enter}')
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('proj-made', true))
  })

  it('takes an emoji typed in front of the name, and gives it back to Backspace', async () => {
    const user = userEvent.setup()
    const { name } = open()
    await user.type(name, '🚀')
    expect(name).toHaveValue('')
    expect(screen.getByRole('button', { name: 'Change the emoji' })).toHaveTextContent('🚀')
    // An emoji alone is not a name.
    await user.keyboard('{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent('Give the project a name first.')
    await user.keyboard('Space{Enter}')
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('project.create', {
        name: '🚀 Space',
        parent: undefined,
      }),
    )
    await user.clear(name)
    await user.keyboard('{Backspace}')
    expect(screen.getByRole('button', { name: 'Add an emoji' })).toBeInTheDocument()
  })

  it('keeps asking for a name when the folder lookup finishes afterwards', async () => {
    const answer = invoke.getMockImplementation()!
    let finish = (): void => undefined
    invoke.mockImplementation((method: string, params: { name: string }) =>
      method === 'project.place'
        ? new Promise((resolve) => (finish = () => resolve(answer(method, params))))
        : answer(method, params),
    )
    const user = userEvent.setup()
    open()
    await waitFor(() => expect(invoke).toHaveBeenCalledWith('project.place', expect.anything()))
    await user.keyboard('{Enter}')
    finish()
    expect(await screen.findByText('C:\\Projects')).toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Give the project a name first.')
  })

  it('finds an emoji by word with the keyboard, and Escape only closes the list', async () => {
    const user = userEvent.setup()
    const { onClose, name } = open('Garden')
    await user.click(screen.getByRole('button', { name: 'Add an emoji' }))
    await user.keyboard('{Escape}')
    expect(screen.queryByRole('listbox', { name: 'Emoji' })).toBeNull()
    expect(onClose).not.toHaveBeenCalled()
    await user.click(screen.getByRole('button', { name: 'Add an emoji' }))
    await user.keyboard('seed{Enter}')
    expect(screen.getByRole('button', { name: 'Change the emoji' })).toHaveTextContent('🌱')
    expect(name).toHaveFocus()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })

  it('puts the folder somewhere else with Change', async () => {
    const user = userEvent.setup()
    open('Blog')
    await user.click(await screen.findByRole('button', { name: 'Change' }))
    expect(await screen.findByText('D:\\Elsewhere\\blog')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    await waitFor(() =>
      expect(invoke).toHaveBeenCalledWith('project.create', {
        name: 'Blog',
        parent: 'D:\\Elsewhere',
      }),
    )
  })

  it('names the real folder when the plain one is in use', async () => {
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation((method: string, params: never) =>
      method === 'project.place'
        ? Promise.resolve({
            parent: 'C:\\Projects',
            path: 'C:\\Projects\\blog-2',
            folder: 'blog-2',
            taken: 'blog',
          })
        : base(method, params),
    )
    open('Blog')
    expect(await screen.findByText(/already a “blog” folder/)).toHaveTextContent('“blog-2”')
  })

  it('says why a folder could not be made, and lets the user try again', async () => {
    const user = userEvent.setup()
    const base = invoke.getMockImplementation()!
    invoke.mockImplementation((method: string, params: never) =>
      method === 'project.create'
        ? Promise.reject(
            new Error('Ari is not allowed to save in C:\\Projects. Choose another location.'),
          )
        : base(method, params),
    )
    const { onReady, onClose } = open('Blog')
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('Choose another location.')
    expect(onReady).not.toHaveBeenCalled()
    expect(onClose).not.toHaveBeenCalled()
  })

  it('offers folders used with an agent, but not ones Ari has or that are not projects', async () => {
    const user = userEvent.setup()
    const { onReady } = open()
    const list = screen.getByRole('listbox', { name: 'New project' })
    await within(list).findByText('blog')
    expect(within(list).queryByText('known')).toBeNull()
    expect(within(list).queryByText('scratch')).toBeNull()
    await user.keyboard('{ArrowUp}{Enter}')
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('proj-opened', false))
    expect(invoke).toHaveBeenCalledWith('project.open', { path: 'C:\\code\\blog' })
  })
})

describe('RenameProjectPopup', () => {
  it('changes the name and the emoji together', async () => {
    const user = userEvent.setup()
    const onRenamed = vi.fn()
    render(
      <RenameProjectPopup
        project={{ id: 'p1', name: '🚀 Space game' }}
        onClose={vi.fn()}
        onRenamed={onRenamed}
      />,
    )
    const name = screen.getByRole('textbox', { name: 'Project name' })
    expect(name).toHaveValue('Space game')
    await user.click(screen.getByRole('button', { name: 'Change the emoji' }))
    await user.keyboard('puzzle{Enter}')
    await user.clear(name)
    await user.type(name, 'Puzzler{Enter}')
    await waitFor(() => expect(onRenamed).toHaveBeenCalledOnce())
    expect(invoke).toHaveBeenCalledWith('project.rename', { id: 'p1', name: '🧩 Puzzler' })
  })
})

describe('the emoji set', () => {
  it('has no repeats and matches the start of any word', () => {
    expect(new Set(EMOJI.map((choice) => choice.emoji)).size).toBe(EMOJI.length)
    expect(searchEmoji('coff').map((choice) => choice.emoji)).toEqual(['☕'])
    expect(searchEmoji('offee')).toEqual([])
    expect(searchEmoji('  ')).toBe(EMOJI)
  })
})
