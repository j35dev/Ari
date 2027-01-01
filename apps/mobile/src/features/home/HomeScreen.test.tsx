// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionSummary } from '@ari/contracts/rpc'
import type { RemoteBot, RemoteChief } from '@ari/contracts/remote'
import { forgetFinished, noteList } from '../../lib/finished'
import { HomeScreen } from './HomeScreen'

function summary(id: string, fields: Partial<SessionSummary> = {}): SessionSummary {
  return { id, projectId: 'ari', title: id, updatedAt: Date.now(), messageCount: 1, ...fields }
}
const app = vi.hoisted(() => ({
  origin: 'https://studio.tailnet.ts.net',
  connection: 'connected',
  projects: [
    { id: 'ari', name: 'Ari', sessionCount: 2 },
    { id: 'site', name: 'Website', sessionCount: 1 },
  ],
  sessions: [] as SessionSummary[],
  bots: [] as RemoteBot[],
  botsOffered: false,
  chiefs: [] as RemoteChief[],
  lastSyncedAt: null as number | null,
  chiefsOffered: false,
  chiefsOff: false,
  error: null as string | null,
  refreshing: false,
  refresh: vi.fn(async () => {}),
  showingHome: vi.fn(),
  reconnect: vi.fn(async () => {}),
  session: {
    usable: true,
    supports: vi.fn((_op: string) => true),
    query: vi.fn<(op: string, params: unknown) => Promise<unknown>>(),
    send: vi.fn<(command: unknown) => Promise<unknown>>(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))

const handlers = {
  onOpen: vi.fn(),
  onOpenChief: vi.fn(),
  onNewSession: vi.fn(),
  onSearch: vi.fn(),
  onSettings: vi.fn(),
  onArchived: vi.fn(),
}
beforeEach(() => {
  app.lastSyncedAt = 1
  app.connection = 'connected'
  app.error = null
  app.bots = []
  app.botsOffered = false
  app.chiefs = []
  app.chiefsOffered = false
  app.chiefsOff = false
  app.sessions = [
    summary('Fix pairing', { status: 'waiting-approval' }),
    summary('Refactor shell', { status: 'running' }),
    summary('Landing page', { projectId: 'site' }),
    summary('Old spike', { archived: true }),
  ]
  app.session.supports.mockImplementation(() => true)
  app.session.send.mockResolvedValue({ ok: true })
  app.session.query.mockResolvedValue({
    items: [
      {
        sessionId: 'Fix pairing',
        projectId: 'ari',
        title: 'Fix pairing',
        status: 'waiting-approval',
        updatedAt: Date.now(),
        seq: 1,
        pendingApprovals: [{ approvalId: 'a', toolName: 'Bash', summaryJson: '{}', options: [] }],
        pendingInputs: [],
        error: null,
      },
    ],
    nextCursor: null,
  })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})
/** A card takes no answer in the moment it appears. */
const arm = async (): Promise<void> => {
  await act(() => new Promise((resolve) => setTimeout(resolve, 480)))
}
const waitingOn = (pendingApprovals: unknown[], pendingInputs: unknown[] = []): object => ({
  items: [
    {
      sessionId: 'Fix pairing',
      projectId: 'ari',
      title: 'Fix pairing',
      status: 'waiting-approval',
      updatedAt: Date.now(),
      seq: 1,
      pendingApprovals,
      pendingInputs,
      error: null,
    },
  ],
  nextCursor: null,
})
const approval = (approvalId: string, command: string): object => ({
  approvalId,
  toolName: 'Bash',
  summaryJson: JSON.stringify({ command }),
  options: [
    { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
    { optionId: 'always', name: 'Always allow', kind: 'allow_always' },
    { optionId: 'no', name: 'Deny', kind: 'reject_once' },
  ],
})
const shelf = (name: string): HTMLElement => screen.getByRole('region', { name })

const chiefRow = (index: number, fields: Partial<RemoteChief> = {}): RemoteChief => ({
  id: `chief_tile0${index}`,
  projectId: `project-${index}`,
  projectName: `Harbor ${index}`,
  projectAvailable: true,
  name: `Chief ${index}`,
  look: { shape: 'gem', colour: index % 8 },
  driverKind: 'claude',
  modelId: 'model-a',
  effort: null,
  agents: null,
  sessionId: `chat-${index}`,
  rule: 'enforced',
  status: 'idle',
  line: null,
  lineAt: null,
  counts: { planned: 0, working: 0, 'needs-you': 0, done: 0 },
  ...fields,
})

describe('Chiefs on home', () => {
  it('gives each a tile above the chats, and its chat no row of its own', async () => {
    app.chiefsOffered = true
    app.chiefs = [chiefRow(1, { status: 'working', sessionId: 'Refactor shell' })]
    render(<HomeScreen {...handlers} />)
    await screen.findByRole('region', { name: 'Needs you' })
    fireEvent.click(
      within(shelf('Chiefs')).getByRole('button', {
        name: 'Chief 1, Chief of Harbor 1: Working',
      }),
    )
    expect(handlers.onOpenChief).toHaveBeenCalledWith('chief_tile01')
    expect(screen.queryByText('Refactor shell')).toBeNull()
    // What it does is still work going on.
    expect(screen.getByRole('heading', { name: '1 needs you, 1 working' })).toBeTruthy()
  })

  it('gives a Chief’s chat no row while the Chiefs are still being read', async () => {
    app.sessions = app.sessions.map((session) =>
      session.id === 'Refactor shell'
        ? {
            ...session,
            chief: {
              id: 'chief_tile01',
              name: 'Chief 1',
              look: { shape: 'gem', colour: 1 },
              createdAt: 1,
            },
          }
        : session,
    )
    render(<HomeScreen {...handlers} />)
    await screen.findByRole('region', { name: 'Needs you' })
    expect(screen.getByText('Landing page')).toBeTruthy()
    expect(screen.queryByText('Refactor shell')).toBeNull()
  })

  it('shows nothing of a Chief that is turned off but the card of what it asks', async () => {
    app.chiefsOff = true
    app.sessions = [
      summary('Fix pairing', {
        status: 'running',
        chief: {
          id: 'chief_1',
          name: 'Chief 1',
          look: { shape: 'gem', colour: 1 },
          createdAt: 1,
          waiting: true,
        },
      }),
      summary('Speed up search', { parentSessionId: 'Fix pairing' }),
    ]
    render(<HomeScreen {...handlers} />)
    expect(await screen.findByRole('heading', { name: '1 needs you' })).toBeTruthy()
    // The card names it; there is no row. Its agent is a session like any other.
    expect(screen.getAllByText('Fix pairing')).toHaveLength(1)
    expect(screen.getByText('Speed up search')).toBeTruthy()
    expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull()
  })

  it('keeps many to two rows and says when a hidden one needs the user', () => {
    app.chiefsOffered = true
    app.chiefs = Array.from({ length: 11 }, (_, index) =>
      chiefRow(index, index === 9 ? { status: 'needs-you' } : {}),
    )
    render(<HomeScreen {...handlers} />)
    const tiles = (): number => within(shelf('Chiefs')).getAllByRole('listitem').length
    expect(tiles()).toBe(6)
    fireEvent.click(screen.getByRole('button', { name: '5 more, 1 needs you' }))
    expect(tiles()).toBe(11)
    fireEvent.click(screen.getByRole('button', { name: 'Show fewer' }))
    expect(tiles()).toBe(6)
  })

  it('offers a first Chief, but not to a computer without Chiefs or one not read yet', () => {
    app.chiefsOffered = true
    const { rerender } = render(<HomeScreen {...handlers} />)
    expect(screen.getByRole('button', { name: 'Put a Chief on a project' })).toBeTruthy()
    app.lastSyncedAt = null
    rerender(<HomeScreen {...handlers} />)
    expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull()
    app.lastSyncedAt = 1
    app.chiefsOffered = false
    rerender(<HomeScreen {...handlers} />)
    expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull()
  })
})

describe('home', () => {
  it('opens on what needs the user, then what is working, then the rest', async () => {
    render(<HomeScreen {...handlers} />)
    const needsYou = await screen.findByRole('region', { name: 'Needs you' })
    expect(screen.getByRole('heading', { name: '1 needs you, 1 working' })).toBeTruthy()
    expect(within(shelf('Working')).getByText('Refactor shell')).toBeTruthy()
    expect(within(shelf('Today')).getByText('Landing page')).toBeTruthy()
    expect(screen.queryByText('Old spike')).toBeNull()
    fireEvent.click(within(needsYou).getByRole('button', { name: 'Open Fix pairing' }))
    expect(handlers.onOpen).toHaveBeenCalledWith('Fix pairing')
  })

  it('puts the newest activity first, and marks a chat that finished since it was opened', () => {
    const now = Date.now()
    app.sessions = [
      summary('Older', { updatedAt: now - 2 }),
      summary('Newer', { updatedAt: now - 1 }),
    ]
    const names = (): (string | null)[] =>
      within(shelf('Today'))
        .getAllByRole('button')
        .map((row) => row.getAttribute('aria-label'))
    const home = render(<HomeScreen {...handlers} />)
    expect(names()).toEqual(['Open Newer', 'Open Older'])
    act(() => {
      noteList(app.origin, [{ id: 'Older', status: 'running' }])
      noteList(app.origin, [{ id: 'Older', status: 'idle' }])
    })
    app.sessions = [summary('Newer', { updatedAt: now - 1 }), summary('Older', { updatedAt: now })]
    home.rerender(<HomeScreen {...handlers} />)
    expect(names()).toEqual(['Open Older, finished', 'Open Newer'])
    forgetFinished(app.origin)
  })

  it('says when it is on screen, so the list is kept fresh only then', () => {
    const home = render(<HomeScreen {...handlers} active />)
    expect(app.showingHome).toHaveBeenLastCalledWith(true)
    home.rerender(<HomeScreen {...handlers} active={false} />)
    expect(app.showingHome).toHaveBeenLastCalledWith(false)
  })

  it('names the computer and its connection, and leads to settings', () => {
    render(<HomeScreen {...handlers} />)
    expect(screen.getByRole('status', { name: 'studio, Connected' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Settings' }))
    expect(handlers.onSettings).toHaveBeenCalledOnce()
  })

  it('leads to search', () => {
    render(<HomeScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search' }))
    expect(handlers.onSearch).toHaveBeenCalledOnce()
  })

  it('says so when it cannot check what needs the user', async () => {
    app.session.query.mockRejectedValue(new Error('The computer did not answer.'))
    render(<HomeScreen {...handlers} />)
    expect((await screen.findByRole('alert')).textContent).toContain('did not answer')
  })

  it('invites a first session when there are none', () => {
    app.sessions = []
    app.session.query.mockResolvedValue({ items: [], nextCursor: null })
    render(<HomeScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Start something' }))
    expect(handlers.onNewSession).toHaveBeenCalledOnce()
  })

  it('offers reconnecting while the computer is out of reach', () => {
    app.connection = 'unreachable'
    render(<HomeScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: /^(Retry|Try again)$/ }))
    expect(app.reconnect).toHaveBeenCalledOnce()
  })

  it('leads to the archived chats from the end of the list', () => {
    render(<HomeScreen {...handlers} />)
    fireEvent.click(screen.getByRole('button', { name: 'Archived chats, 1' }))
    expect(handlers.onArchived).toHaveBeenCalledOnce()
  })

  it('pins, renames and archives from a press-and-hold menu', async () => {
    render(<HomeScreen {...handlers} />)
    const hold = (): void => {
      fireEvent.contextMenu(screen.getByRole('button', { name: 'Open Landing page' }))
    }
    hold()
    fireEvent.click(screen.getByRole('button', { name: 'Pin' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'session.update',
        sessionId: 'Landing page',
        pinned: true,
      }),
    )
    hold()
    fireEvent.change(screen.getByRole('textbox', { name: 'Session name' }), {
      target: { value: 'Launch page' },
    })
    fireEvent.click(screen.getByRole('button', { name: 'Rename' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'session.update',
        sessionId: 'Landing page',
        title: 'Launch page',
      }),
    )
    hold()
    fireEvent.click(screen.getByRole('button', { name: 'Archive' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'session.archive',
        sessionId: 'Landing page',
      }),
    )
    // Once after each action.
    expect(app.refresh).toHaveBeenCalledTimes(3)
  })

  it('refreshes when the list is pulled down from its top', () => {
    render(<HomeScreen {...handlers} />)
    const list = screen.getByTestId('home-scroll')
    fireEvent.touchStart(list, { touches: [{ clientY: 10 }] })
    fireEvent.touchMove(list, { touches: [{ clientY: 210 }] })
    fireEvent.touchEnd(list)
    expect(app.refresh).toHaveBeenCalledOnce()
  })

  it('shows a dead turn as not responding and says what a running agent is doing', () => {
    app.sessions = [
      summary('Orphaned', { status: 'running', live: false } as Partial<SessionSummary>),
      summary('Busy', {
        status: 'running',
        live: true,
        lastMessagePreview: 'Reading the gateway tests',
      } as Partial<SessionSummary>),
    ]
    app.session.query.mockResolvedValue({ items: [], nextCursor: null })
    render(<HomeScreen {...handlers} />)
    expect(within(shelf('Working')).getByText('Reading the gateway tests')).toBeTruthy()
    expect(within(shelf('Working')).queryByText('Orphaned')).toBeNull()
    expect(within(shelf('Today')).getByText(/Not responding/)).toBeTruthy()
  })

  it('keeps a chat in the list while its request is on a card', async () => {
    app.sessions = [summary('Fix pairing', { status: 'waiting-approval' })]
    render(<HomeScreen {...handlers} />)
    await screen.findByRole('region', { name: 'Needs you' })
    expect(within(shelf('Waiting')).getByText('Fix pairing')).toBeTruthy()
    expect(screen.getByRole('heading', { name: /^1 needs you/ })).toBeTruthy()
  })

  it('answers a request from its card with the provider’s own option', async () => {
    app.session.query.mockResolvedValue(waitingOn([approval('a', 'pnpm test')]))
    render(<HomeScreen {...handlers} />)
    const needsYou = await screen.findByRole('region', { name: 'Needs you' })
    expect(within(needsYou).getByText('pnpm test')).toBeTruthy()
    // A standing grant is never one tap away: it is read in the session.
    expect(within(needsYou).queryByRole('button', { name: /Always allow/ })).toBeNull()
    // A tap already on its way when the card appeared answers nothing.
    fireEvent.click(within(needsYou).getByRole('button', { name: 'Allow once: Fix pairing' }))
    expect(app.session.send).not.toHaveBeenCalled()
    await arm()
    fireEvent.click(within(needsYou).getByRole('button', { name: 'Deny: Fix pairing' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledExactlyOnceWith({
        op: 'approval.respond',
        sessionId: 'Fix pairing',
        approvalId: 'a',
        optionId: 'no',
      }),
    )
    await waitFor(() => expect(screen.queryByRole('region', { name: 'Needs you' })).toBeNull())
    expect(handlers.onOpen).not.toHaveBeenCalled()
  })

  it('takes several requests one at a time, and answers only the one in front', async () => {
    app.session.query.mockResolvedValue(
      waitingOn(
        [approval('a', 'pnpm test'), approval('b', 'git push')],
        [{ inputId: 'in', prompt: 'Which branch?', choicesJson: null }],
      ),
    )
    render(<HomeScreen {...handlers} />)
    const needsYou = await screen.findByRole('region', { name: 'Needs you' })
    expect(screen.getByRole('heading', { name: /^3 need you/ })).toBeTruthy()
    expect(within(needsYou).getByText('pnpm test')).toBeTruthy()
    expect(within(needsYou).queryByText('git push')).toBeNull()
    // Putting it off shows the next; nothing has been answered.
    fireEvent.click(within(needsYou).getByRole('button', { name: /^Show next/ }))
    expect(app.session.send).not.toHaveBeenCalled()
    expect(within(needsYou).getByText('git push')).toBeTruthy()
    await arm()
    fireEvent.click(within(needsYou).getByRole('button', { name: 'Allow once: Fix pairing' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledExactlyOnceWith(
        expect.objectContaining({ approvalId: 'b', optionId: 'once' }),
      ),
    )
    // The one behind it comes forward, a question answered with words.
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your answer' }), {
      target: { value: 'main' },
    })
    await arm()
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenLastCalledWith({
        op: 'input.respond',
        sessionId: 'Fix pairing',
        inputId: 'in',
        value: 'main',
      }),
    )
  })

  it('hands a card back with the reason when the answer did not go through', async () => {
    app.session.query.mockResolvedValue(waitingOn([approval('a', 'pnpm test')]))
    app.session.send.mockRejectedValue(new Error('That request is no longer waiting.'))
    render(<HomeScreen {...handlers} />)
    const allow = await screen.findByRole('button', { name: 'Allow once: Fix pairing' })
    await arm()
    fireEvent.click(allow)
    expect((await screen.findByRole('alert')).textContent).toBe(
      'That request is no longer waiting.',
    )
    expect((allow as HTMLButtonElement).disabled).toBe(false)
  })

  it('takes no answer while the computer is out of reach', async () => {
    const view = render(<HomeScreen {...handlers} />)
    app.session.query.mockResolvedValue(waitingOn([approval('a', 'pnpm test')]))
    app.sessions = [summary('Fix pairing', { status: 'waiting-approval', updatedAt: 5 })]
    app.connection = 'reconnecting'
    view.rerender(<HomeScreen {...handlers} />)
    const allow = await screen.findByRole('button', { name: 'Allow once: Fix pairing' })
    expect((allow as HTMLButtonElement).disabled).toBe(true)
  })

  it('does not claim anything is working while the computer is out of reach', () => {
    app.connection = 'reconnecting'
    render(<HomeScreen {...handlers} />)
    expect(within(shelf('Working')).getByText('Was working when last seen')).toBeTruthy()
  })
})
