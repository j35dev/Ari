import { render, screen, waitFor, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  REMOTE_PROJECT_OPERATIONS,
  type FoundRepositories,
  type ProjectClone,
  type RemoteCommand,
  type RemoteQuery,
} from '@ari/contracts/remote'
import type { MachineView } from '@ari/contracts/machines'
import { desktopMachineFixture } from '../machines/fixtures.test-support'
import { PAUSES_MS } from '../machines/machine-projects'
import { NewProjectPopup } from './NewProjectPopup'

const invoke = vi.hoisted(() => vi.fn())
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const view = (fields: Partial<MachineView> = {}): MachineView => {
  const fixture = desktopMachineFixture('host-a') as MachineView
  return {
    ...fixture,
    identity: {
      ...fixture.identity!,
      projectsExtension: { version: 1, operations: [...REMOTE_PROJECT_OPERATIONS] },
    },
    ...fields,
  }
}
const clone = (fields: Partial<ProjectClone> = {}): ProjectClone => ({
  cloneId: 'clone-id',
  name: 'sample',
  status: 'running',
  stage: 'downloading',
  percent: 42,
  projectId: null,
  existing: false,
  error: null,
  ...fields,
})
let connected: MachineView
let found: FoundRepositories | null
let state: ProjectClone
let commands: RemoteCommand[]

beforeEach(() => {
  Object.assign(PAUSES_MS, { ask: [10, 10, 10, 10], poll: 20 })
  connected = view()
  found = {
    repositories: [
      { token: 'token-1', name: 'lying-around', branch: 'main', repository: 'team/lying-around' },
    ],
    truncated: false,
  }
  state = clone()
  commands = []
  invoke.mockReset()
  invoke.mockImplementation(
    async (method: string, params: { query?: RemoteQuery; command?: RemoteCommand }) => {
      if (method === 'project.discover') return { projects: [], truncated: false, warnings: [] }
      if (method === 'project.place')
        return { parent: '/projects', path: '/projects/x', folder: 'x', taken: null }
      if (method === 'machines.list') return [view({ status: 'offline' })]
      if (method === 'machines.connect') return connected
      if (method === 'project.clone' || method === 'project.clone.get') return state
      if (method === 'project.clone.cancel') return { cancelled: true }
      if (params.command) {
        commands.push(params.command)
        return {
          ok: true,
          result:
            params.command.op === 'project.clone'
              ? state
              : params.command.op === 'project.clone.cancel'
                ? { cancelled: true }
                : { projectId: 'there', name: 'there' },
        }
      }
      return { ok: true, result: params.query?.op === 'project.found' ? found : state }
    },
  )
})

function open(machines = [{ id: 'host-a', name: 'Sandbox' }]) {
  const props = { onClose: vi.fn(), onReady: vi.fn(), onCloned: vi.fn() }
  const shown = render(<NewProjectPopup open knownPaths={[]} machines={machines} {...props} />)
  return { ...props, ...shown }
}
const chooseSandbox = async (user: ReturnType<typeof userEvent.setup>) => {
  await user.click(screen.getByRole('button', { name: 'Machine' }))
  await user.click(await screen.findByRole('option', { name: 'Sandbox' }))
}

const arrange = {
  'needs an update': (): void => {
    connected = view({ identity: { ...view().identity!, projectsExtension: undefined } })
  },
  'limits this PC': (): void => {
    found = null
  },
  'does not answer': (): void => {
    connected = view({ status: 'offline', error: 'SSH could not connect.' })
  },
}

describe('a project on another machine', () => {
  it('offers no machine when none is paired, and starts on This PC when one is', async () => {
    const { unmount } = open([])
    expect(screen.queryByRole('button', { name: 'Machine' })).toBeNull()
    unmount()
    open()
    expect(screen.getByRole('button', { name: 'Machine' })).toHaveTextContent('This PC')
    expect(screen.getByText('Choose a folder…')).toBeInTheDocument()
    expect(invoke.mock.calls.some(([method]) => method === 'machines.connect')).toBe(false)
  })

  it('creates an empty one by keyboard, without a folder to choose', async () => {
    const user = userEvent.setup()
    const { onReady } = open()
    await chooseSandbox(user)
    await screen.findByText('Found on Sandbox')
    expect(screen.queryByText('Choose a folder…')).toBeNull()
    expect(screen.queryByRole('button', { name: 'Change' })).toBeNull()
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveFocus()
    await user.keyboard('Space game{Enter}')
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('there', true, 'host-a'))
    expect(commands).toMatchObject([{ op: 'project.new', name: 'Space game' }])
  })

  it.each(['/home/dev/x.git', '~/work/x', 'team/x', 'work\\x'])(
    'offers no project for the path %s, and says what to type',
    async (path) => {
      const user = userEvent.setup()
      open()
      await chooseSandbox(user)
      await screen.findByText('Found on Sandbox')
      await user.click(screen.getByRole('textbox', { name: 'Project name' }))
      await user.paste(path)
      expect(screen.getByText(/Type a plain name, or a full Git URL/)).toBeInTheDocument()
      expect(screen.queryByText(/^Create “/)).toBeNull()
      await user.keyboard('{Enter}')
      expect(commands).toEqual([])
      await user.clear(screen.getByRole('textbox', { name: 'Project name' }))
      await user.paste('Space game')
      expect(screen.queryByText(/Type a plain name/)).toBeNull()
      expect(screen.getByText('Create “Space game”')).toBeInTheDocument()
    },
  )

  it('adds a repository found there with the arrow keys', async () => {
    const user = userEvent.setup()
    const { onReady } = open()
    await chooseSandbox(user)
    const row = await screen.findByRole('option', { name: /lying-around/ })
    expect(within(row).getByText('team/lying-around')).toBeInTheDocument()
    await user.keyboard('{ArrowDown}{Enter}')
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('there', false, 'host-a'))
    expect(commands).toMatchObject([{ op: 'project.found.add', token: 'token-1' }])
  })

  it('clones a pasted address there, with progress', async () => {
    const user = userEvent.setup()
    const { onReady } = open()
    await chooseSandbox(user)
    await screen.findByText('Found on Sandbox')
    await user.paste('https://github.com/team/sample.git')
    expect(screen.getByText('Clone “sample”')).toBeInTheDocument()
    await user.keyboard('{Enter}')
    expect(await screen.findByText('Downloading 42%')).toBeInTheDocument()
    state = clone({ status: 'done', projectId: 'there' })
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('there', false, 'host-a'))
    expect(commands).toMatchObject([
      { op: 'project.clone', url: 'https://github.com/team/sample.git' },
    ])
  })

  it.each([
    ['needs an update', /Update Ari on this machine/],
    ['limits this PC', /only some of its projects/],
    ['does not answer', /SSH could not connect/],
  ] as const)('says so when the machine %s, and Enter does nothing', async (state, text) => {
    arrange[state]()
    const user = userEvent.setup()
    open()
    await chooseSandbox(user)
    expect(await screen.findByText(text)).toBeInTheDocument()
    await user.keyboard('Name{Enter}')
    expect(commands).toEqual([])
    expect(screen.queryByRole('button', { name: 'Try again' }) !== null).toBe(
      state === 'does not answer',
    )
  })

  it('closes the machine list on Escape before it closes itself', async () => {
    const user = userEvent.setup()
    const { onClose } = open()
    await user.click(screen.getByRole('button', { name: 'Machine' }))
    const option = await screen.findByRole('option', { name: 'Sandbox' })
    // Outside the popup's own layer it would open behind it, out of the mouse's reach.
    expect(screen.getByRole('dialog', { name: 'New project' }).parentElement).toContainElement(
      option,
    )
    await user.keyboard('{Escape}')
    await waitFor(() => expect(screen.queryByRole('option', { name: 'Sandbox' })).toBeNull())
    expect(onClose).not.toHaveBeenCalled()
    await user.keyboard('{Escape}')
    expect(onClose).toHaveBeenCalledOnce()
  })
})

describe('a clone on this PC', () => {
  it('needs no machine, and opens the project when it is done', async () => {
    const user = userEvent.setup()
    const { onReady } = open([])
    await user.paste('git@github.com:team/sample.git')
    await user.keyboard('{Enter}')
    await screen.findByText('Downloading 42%')
    state = clone({ status: 'done', projectId: 'here' })
    await waitFor(() => expect(onReady).toHaveBeenCalledWith('here', false))
    expect(invoke).toHaveBeenCalledWith(
      'project.clone',
      expect.objectContaining({ url: 'git@github.com:team/sample.git' }),
    )
    expect(invoke.mock.calls.some(([method]) => method === 'project.create')).toBe(false)
  })

  it('refuses an address with a sign-in and asks nobody to clone it', async () => {
    const user = userEvent.setup()
    open([])
    await user.paste('https://me:hunter2@github.com/team/sample.git')
    await user.keyboard('{Enter}')
    expect(screen.getByRole('alert')).toHaveTextContent(/Take the sign-in part out/)
    expect(screen.getByRole('alert')).not.toHaveTextContent('hunter2')
    expect(invoke.mock.calls.some(([method]) => method === 'project.clone')).toBe(false)
  })

  it('can be cancelled, and shows why it failed', async () => {
    const user = userEvent.setup()
    const { onReady } = open([])
    await user.paste('https://github.com/team/sample.git')
    await user.keyboard('{Enter}')
    await user.click(await screen.findByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.getByText('Clone “sample”')).toBeInTheDocument())
    expect(invoke).toHaveBeenCalledWith('project.clone.cancel', expect.anything())
    expect(screen.queryByRole('alert')).toBeNull()
    state = clone({
      status: 'failed',
      error: { code: 'disk', message: 'There is not enough space.' },
    })
    await user.keyboard('{Enter}')
    expect(await screen.findByRole('alert')).toHaveTextContent('There is not enough space.')
    expect(onReady).not.toHaveBeenCalled()
  })

  it('goes on after the popup is closed, and tells how it ended', async () => {
    const user = userEvent.setup()
    const { onReady, onCloned, unmount } = open([])
    await user.paste('https://github.com/team/sample.git')
    await user.keyboard('{Enter}')
    await screen.findByText('Downloading 42%')
    unmount()
    state = clone({ status: 'done', projectId: 'here' })
    await waitFor(() =>
      expect(onCloned).toHaveBeenCalledWith({ name: 'sample', hostName: 'This PC', error: null }),
    )
    expect(onReady).not.toHaveBeenCalled()
    expect(invoke.mock.calls.some(([method]) => method === 'project.clone.cancel')).toBe(false)
  })
})
