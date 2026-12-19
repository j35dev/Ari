import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { beforeEach, expect, it, vi } from 'vitest'
import type { RoomView } from '@ari/contracts/rooms'
import type { RpcResults } from '@ari/contracts/rpc'
import { RoomsWorkspace } from './RoomsWorkspace'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))
beforeEach(() => {
  invoke.mockReset()
  sessionStorage.removeItem('ari.rooms.selected')
})

it('joins from an invite and exposes the room conversation and tasks in the desktop workspace', async () => {
  const head = 'a'.repeat(40)
  const view: RoomView = {
    link: {
      id: 'room',
      title: 'Release room',
      projectId: 'demo',
      memberId: 'guest',
      role: 'member',
    },
    room: {
      id: 'room',
      title: 'Release room',
      project: 'Demo',
      base: head,
      head,
      sequence: 1,
      members: [
        { id: 'host', name: 'Host', role: 'host', left: false },
        { id: 'guest', name: 'Tess', role: 'member', left: false },
      ],
      messages: [],
      drafts: [],
      tasks: [
        {
          id: 'task',
          title: 'Review release',
          brief: '',
          status: 'open',
          memberId: null,
          driver: null,
        },
      ],
    },
    agents: [],
    localHead: head,
    error: null,
  }
  invoke.mockImplementation(async (method) => {
    if (method === 'rooms.list' || method === 'providers.detect') return []
    if (method === 'rooms.join' || method === 'rooms.view') return view
    if (method === 'rooms.command')
      return {
        ...view,
        room: {
          ...view.room,
          sequence: 2,
          tasks: [{ ...view.room!.tasks[0], status: 'claimed', memberId: 'guest' }],
        },
      }
    throw new Error(String(method))
  })
  const user = userEvent.setup()
  const projects = [{ id: 'demo', name: 'Demo', status: 'ok' }] as RpcResults['project.list']
  render(
    <RoomsWorkspace
      projects={projects}
      onClose={() => undefined}
      onOpenSession={() => undefined}
      onOpenSettings={() => undefined}
    />,
  )
  await user.click(await screen.findByRole('button', { name: 'Join a room' }))
  await user.type(screen.getByLabelText('Display name'), 'Tess')
  await user.type(screen.getByLabelText('Room invite'), 'https://host.example.ts.net/#invite')
  await user.click(screen.getByRole('button', { name: 'Join room' }))
  expect(await screen.findByRole('heading', { name: 'Release room' })).toBeVisible()
  expect(invoke).toHaveBeenCalledWith('rooms.join', {
    projectId: 'demo',
    invite: 'https://host.example.ts.net/#invite',
    name: 'Tess',
  })
  expect(screen.getByText('Synced')).toBeVisible()
  expect(screen.getByLabelText('Room message')).toBeVisible()
  await user.click(screen.getByRole('button', { name: /Tasks/ }))
  await user.click(screen.getByRole('button', { name: 'Claim' }))
  expect(await screen.findByRole('button', { name: 'Choose agent' })).toBeVisible()
  expect(invoke).toHaveBeenCalledWith('rooms.command', {
    roomId: 'room',
    action: { op: 'task.claim', taskId: 'task', requestId: expect.any(String) },
  })
})

it('joins without an existing checkout', async () => {
  invoke.mockImplementation(async (method) => {
    if (method === 'rooms.list') return []
    throw new Error('That room is unavailable.')
  })
  const user = userEvent.setup()
  render(
    <RoomsWorkspace
      projects={[]}
      onClose={() => undefined}
      onOpenSession={() => undefined}
      onOpenSettings={() => undefined}
    />,
  )
  await user.click(await screen.findByRole('button', { name: 'Join a room' }))
  expect(screen.getByLabelText('Local project')).toHaveValue('download')
  await user.type(screen.getByLabelText('Display name'), 'Tess')
  await user.type(screen.getByLabelText('Room invite'), 'https://host.example.ts.net/#invite')
  await user.click(screen.getByRole('button', { name: 'Join room' }))
  expect(await screen.findByRole('alert')).toHaveTextContent('That room is unavailable.')
  expect(invoke).toHaveBeenCalledWith('rooms.join', {
    invite: 'https://host.example.ts.net/#invite',
    name: 'Tess',
  })
})

it('sends review feedback against the selected draft and shows the returned decision', async () => {
  const head = 'a'.repeat(40)
  const link = {
    id: 'room',
    title: 'Release room',
    projectId: 'demo',
    memberId: 'host',
    role: 'host',
  } as const
  const draft = {
    id: 'draft',
    taskId: 'task',
    memberId: 'guest',
    title: 'Room draft',
    base: head,
    commit: 'b'.repeat(40),
    at: 1,
    accepted: false,
  }
  const sample: RoomView = {
    link,
    room: {
      id: 'room',
      title: link.title,
      project: 'Demo',
      base: head,
      head,
      sequence: 1,
      tasks: [],
      messages: [],
      drafts: [draft],
      members: [
        { id: 'host', name: 'Tess', role: 'host', left: false },
        { id: 'guest', name: 'Ari', role: 'member', left: false },
      ],
    },
    agents: [],
    localHead: head,
    error: null,
  }
  invoke.mockImplementation(async (method) => {
    if (method === 'rooms.list') return [link]
    if (method === 'rooms.view') return sample
    if (method === 'rooms.draft.review')
      return { head, base: head, diff: '', includes: [], conflicts: false, truncated: false }
    if (method === 'rooms.command')
      return {
        ...sample,
        room: {
          ...sample.room,
          sequence: 2,
          drafts: [
            {
              ...draft,
              state: 'changes_requested',
              feedback: { text: 'Check the mobile layout', memberId: 'host', at: 2 },
            },
          ],
        },
      }
    throw new Error(String(method))
  })
  const user = userEvent.setup()
  render(
    <RoomsWorkspace
      projects={[]}
      onClose={() => undefined}
      onOpenSession={() => undefined}
      onOpenSettings={() => undefined}
    />,
  )
  await user.click(await screen.findByRole('button', { name: /Review 1/ }))
  await user.click(screen.getByRole('button', { name: /Room draft/ }))
  await user.click(await screen.findByRole('button', { name: 'Request changes' }))
  await user.type(screen.getByLabelText('What needs to change?'), 'Check the mobile layout')
  await user.click(screen.getByRole('button', { name: 'Send feedback' }))
  expect(await screen.findByText('Check the mobile layout')).toBeVisible()
  expect(screen.queryByRole('button', { name: 'Accept draft' })).toBeNull()
  expect(invoke).toHaveBeenCalledWith('rooms.command', {
    roomId: 'room',
    action: {
      op: 'draft.requestChanges',
      draftId: 'draft',
      text: 'Check the mobile layout',
      requestId: expect.any(String),
    },
  })
})
