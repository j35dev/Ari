// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { RemoteError } from '../../lib/gateway-client'
import { resetOutboxes } from '../../lib/outbox'
import { heldPictures, holdPictures } from '../../lib/new-pictures'
import { NewChatScreen } from './NewChatScreen'

const app = vi.hoisted(() => ({
  origin: 'https://computer.example',
  connection: 'connected',
  projects: [
    { id: 'ari', name: 'Ari', sessionCount: 1 },
    { id: 'site', name: 'Website', sessionCount: 0 },
  ],
  sessions: [] as { id: string; projectId: string; updatedAt: number }[],
  catalog: null as RemoteModelCatalog | null,
  refresh: vi.fn(async () => {}),
  session: {
    deviceId: 'phone-1',
    looseChats: false,
    supports: vi.fn((op: string) => op !== 'models.efforts'),
    send: vi.fn<(command: { op: string }, key?: string) => Promise<unknown>>(),
    query: vi.fn(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))

const created = { ok: true, result: { sessionId: 'new-1' } }
const handlers = { onBack: vi.fn(), onOpen: vi.fn() }
beforeEach(() => {
  sessionStorage.clear()
  resetOutboxes()
  app.sessions = []
  app.session.looseChats = false
  app.projects = [
    { id: 'ari', name: 'Ari', sessionCount: 1 },
    { id: 'site', name: 'Website', sessionCount: 0 },
  ]
  app.catalog = {
    defaults: {
      driverKind: 'codex',
      modelId: null,
      configuredDriverKind: 'codex',
      permissionMode: 'ask',
    },
    providers: [
      {
        driverKind: 'codex',
        available: true,
        models: [],
        efforts: [
          { id: 'low', label: 'Low' },
          { id: 'high', label: 'High', current: true },
        ],
        modes: [],
      },
    ],
  }
  app.refresh.mockResolvedValue(undefined)
  app.session.query.mockReset().mockResolvedValue(created)
  app.session.send.mockImplementation(async (command) =>
    command.op === 'session.create' ? created : { ok: true },
  )
})
afterEach(() => {
  cleanup()
  vi.useRealTimers()
  vi.clearAllMocks()
})

const write = (text: string): void => {
  fireEvent.change(screen.getByRole('textbox', { name: 'Describe a task' }), {
    target: { value: text },
  })
}
const sent = (): unknown[] => app.session.send.mock.calls.map(([command]) => command)

describe('starting a new chat', () => {
  it('creates the session, sends the first message, and opens it', async () => {
    render(<NewChatScreen {...handlers} />)
    expect(screen.getByRole<HTMLButtonElement>('button', { name: 'Send' }).disabled).toBe(true)
    write('Fix the flaky test')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(sent()).toEqual([
      { op: 'session.create', projectId: 'ari' },
      { op: 'session.prompt', sessionId: 'new-1', text: 'Fix the flaky test' },
    ])
    expect(sessionStorage.length).toBe(0)
  })

  it('starts it in the project, effort and permission mode the user chose', async () => {
    render(<NewChatScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Project: Ari' }))
    fireEvent.click(screen.getByRole('button', { name: /^Website/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Permissions: Ask' }))
    fireEvent.click(screen.getByRole('button', { name: /^Full access/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Model: Codex, effort: High' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'Home' })
    fireEvent.click(screen.getByRole('button', { name: 'Close panel' }))
    write('Ship it')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalled())
    expect(sent()[0]).toEqual({
      op: 'session.create',
      projectId: 'site',
      permissionMode: 'full',
      effort: 'low',
    })
  })

  const attach = async (...names: string[]): Promise<void> => {
    fireEvent.change(screen.getByLabelText('Attach image'), {
      target: { files: names.map((name) => new File(['x'], name, { type: 'image/png' })) },
    })
    await screen.findByRole('button', { name: `Remove ${names.at(-1)}` })
  }
  const staging = (stage: () => Promise<unknown>): void => {
    app.session.send.mockImplementation(async (command) =>
      command.op === 'session.create'
        ? created
        : command.op === 'attachments.stage'
          ? stage()
          : { ok: true },
    )
  }

  it('sends pictures with the first message, once the chat they belong to exists', async () => {
    let count = 0
    staging(async () => ({ result: { attachments: [{ id: `pic-${++count}`, name: 'p' }] } }))
    render(<NewChatScreen {...handlers} />)
    await attach('one.png', 'two.png', 'three.png')
    fireEvent.click(screen.getByRole('button', { name: 'Remove two.png' }))
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(sent()).toMatchObject([
      { op: 'session.create' },
      { op: 'attachments.stage', sessionId: 'new-1', files: [{ name: 'one.png' }] },
      { op: 'attachments.stage', sessionId: 'new-1', files: [{ name: 'three.png' }] },
      { op: 'session.prompt', text: '', attachmentIds: ['pic-1', 'pic-2'] },
    ])
    expect(heldPictures(app.origin, 'phone-1', '$new')).toEqual([])
  })

  it('leaves words and pictures in the chat’s composer when a picture does not arrive', async () => {
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    staging(async () => {
      throw new Error('too large')
    })
    render(<NewChatScreen {...handlers} />)
    await attach('one.png')
    write('What is this?')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(sent()).not.toContainEqual(expect.objectContaining({ op: 'session.prompt' }))
    expect(sessionStorage.getItem('ari.draft:https://computer.example:phone-1:new-1')).toBe(
      'What is this?',
    )
    expect(heldPictures(app.origin, 'phone-1', 'new-1').map((file) => file.name)).toEqual([
      'one.png',
    ])
    holdPictures(app.origin, 'phone-1', 'new-1', [])
    warning.mockRestore()
  })

  it('opens in the project it was started from', () => {
    render(<NewChatScreen {...handlers} projectId="site" />)
    expect(screen.getByRole('button', { name: 'Project: Website' })).toBeTruthy()
  })

  it('starts in the project worked in last, not the first in the list', () => {
    app.sessions = [
      { id: 'old', projectId: 'ari', updatedAt: 1 },
      { id: 'new', projectId: 'site', updatedAt: 2 },
    ]
    render(<NewChatScreen {...handlers} />)
    expect(screen.getByRole('button', { name: 'Project: Website' })).toBeTruthy()
  })

  it('starts a chat outside every project, when the computer allows it', async () => {
    const { unmount } = render(<NewChatScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Project: Ari' }))
    expect(screen.queryByRole('button', { name: /^No project/ })).toBeNull()
    unmount()
    app.session.looseChats = true
    render(<NewChatScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Project: Ari' }))
    fireEvent.click(screen.getByRole('button', { name: /^No project/ }))
    write('Name my cat')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalled())
    expect(sent()[0]).toEqual({ op: 'session.create', projectId: LOOSE_PROJECT_ID })
  })

  it('finds a chat whose answer was lost and goes on, without starting it twice', async () => {
    app.session.send.mockRejectedValueOnce(new RemoteError('unreachable', 'lost'))
    render(<NewChatScreen {...handlers} />)
    write('Build this task')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(app.session.query).toHaveBeenCalledExactlyOnceWith('command.status', {
      idempotencyKey: app.session.send.mock.calls[0]?.[1],
    })
    expect(sent().map((command) => (command as { op: string }).op)).toEqual([
      'session.create',
      'session.prompt',
    ])
  })

  it.each([null, { ok: true, result: {} }, new RemoteError('not_found', 'History absent')])(
    'never starts a chat again by itself when nobody can say: %j',
    async (outcome) => {
      vi.useFakeTimers()
      app.session.send.mockRejectedValueOnce(new RemoteError('unreachable', 'lost'))
      if (outcome instanceof Error) app.session.query.mockRejectedValue(outcome)
      else app.session.query.mockResolvedValue(outcome)
      render(<NewChatScreen {...handlers} />)
      write('Run this once')
      fireEvent.click(screen.getByRole('button', { name: 'Send' }))
      await act(async () => {
        await vi.advanceTimersByTimeAsync(5000)
      })
      expect(screen.queryByRole('alert')).toBeNull()
      await act(async () => {
        await vi.advanceTimersByTimeAsync(25_000)
      })
      expect(screen.getByRole('alert').textContent).toContain('Couldn’t confirm')
      expect(app.session.send).toHaveBeenCalledOnce()
      expect(sessionStorage.getItem('ari.creation:https://computer.example:phone-1')).not.toBeNull()
      expect(handlers.onOpen).not.toHaveBeenCalled()
      expect(
        screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Describe a task' }).value,
      ).toBe('Run this once')
    },
  )

  it('gives a chat its first words even when the user left before it was started', async () => {
    let resolve!: (outcome: unknown) => void
    app.session.send.mockImplementationOnce(
      () =>
        new Promise((done) => {
          resolve = done
        }),
    )
    const view = render(<NewChatScreen {...handlers} />)
    write('Keep on this computer')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    view.unmount()
    // Coming back looks for the same chat; only one of the two may send the message.
    render(<NewChatScreen {...handlers} />)
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    await act(async () => resolve(created))
    expect(sent().map((command) => (command as { op: string }).op)).toEqual([
      'session.create',
      'session.prompt',
    ])
    expect(sessionStorage.getItem('ari.creation:https://computer.example:phone-1')).toBeNull()
  })

  it('restores an unsent new-chat draft only for the same origin and device', () => {
    const view = render(<NewChatScreen {...handlers} />)
    write('Studio draft')
    view.unmount()
    app.session.deviceId = 'phone-2'
    const second = render(<NewChatScreen {...handlers} />)
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Describe a task' }).value,
    ).toBe('')
    second.unmount()
    app.session.deviceId = 'phone-1'
    render(<NewChatScreen {...handlers} />)
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Describe a task' }).value,
    ).toBe('Studio draft')
    expect(app.session.send).not.toHaveBeenCalled()
  })

  it('brings an unsent draft back with the choice of no project', () => {
    app.session.looseChats = true
    const first = render(<NewChatScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Project: Ari' }))
    fireEvent.click(screen.getByRole('button', { name: /^No project/ }))
    write('Just a thought')
    first.unmount()

    render(<NewChatScreen {...handlers} />)
    expect(screen.getByRole<HTMLTextAreaElement>('textbox').value).toBe('Just a thought')
    expect(screen.getByRole('button', { name: 'Project: No project' })).toBeDefined()
  })

  it('opens the session with the message kept for a retry when sending it is uncertain', async () => {
    app.session.send.mockImplementation(async (command) => {
      if (command.op === 'session.create') return created
      throw new RemoteError('unreachable', 'lost acknowledgement')
    })
    render(<NewChatScreen {...handlers} />)
    write('Fix the flaky test')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(sessionStorage.getItem('ari.pending:https://computer.example:phone-1:new-1')).toContain(
      'Fix the flaky test',
    )
  })

  it('opens the session with the message as a draft when the computer refuses it', async () => {
    app.session.send.mockImplementation(async (command) => {
      if (command.op === 'session.create') return created
      throw new RemoteError('unsupported_capability', 'this provider is signed out')
    })
    render(<NewChatScreen {...handlers} />)
    write('Fix the flaky test')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    expect(sessionStorage.getItem('ari.draft:https://computer.example:phone-1:new-1')).toBe(
      'Fix the flaky test',
    )
    expect(sessionStorage.getItem('ari.pending:https://computer.example:phone-1:new-1')).toBeNull()
  })

  it('opens a confirmed session even if refreshing the list fails', async () => {
    app.refresh.mockRejectedValue(new Error('offline list'))
    const warning = vi.spyOn(console, 'warn').mockImplementation(() => undefined)
    render(<NewChatScreen {...handlers} />)
    write('Go')
    fireEvent.click(screen.getByRole('button', { name: 'Send' }))
    await waitFor(() => expect(handlers.onOpen).toHaveBeenCalledWith('new-1'))
    warning.mockRestore()
  })

  it('says what to do when no project is shared with this phone', () => {
    app.projects = []
    render(<NewChatScreen {...handlers} />)
    expect(screen.getByText('Add a project first')).toBeTruthy()
    expect(screen.queryByRole('textbox')).toBeNull()
  })

  it('goes back without creating anything', () => {
    render(<NewChatScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    expect(handlers.onBack).toHaveBeenCalledOnce()
    expect(app.session.send).not.toHaveBeenCalled()
  })
})
