import type { ReactNode } from 'react'
import type { OnboardingWorkspaceProps } from './features/onboarding/OnboardingGate'
import { HELM_PROJECT_ID } from '@ari/contracts/helm'
import type { BrowserTabState, ProviderAccountRow, SessionSummary } from '@ari/contracts/rpc'
import { act, cleanup, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Mock } from 'vitest'
import { fireEvent } from '@testing-library/react'
import { defaultSettings, settingsSchema } from '@ari/contracts/settings'
import { useEngineSettings } from './features/settings/useEngineSettings'
import { AppProviders, App } from './App'
import { ParentSessionLink } from './features/session/ParentSessionLink'
import { splitLayoutActions, splitLayoutSnapshot } from './features/split/use-split-layout'
import { MAX_PANES, paneCount } from './features/split/split-layout'
import { Composer } from './features/composer/Composer'
import {
  dropDraftIntentMemory,
  readSessionDraftIntent,
  RECOVERY_STORAGE_KEY,
} from './features/composer/draft-recovery-store'
import { dropDraftTextMemory, DRAFTS_STORAGE_KEY } from './features/composer/use-drafts'
import { rememberProjectModel } from './features/composer/project-models'
import {
  openTerminalTab,
  resetTerminalDock,
  terminalDockState,
} from './features/terminal/terminal-dock'
import { localSnapshotFixture } from './features/machines/fixtures.test-support'
import { botsState, resetBotsStore } from './features/bots/bots-store'
import { resetChiefsStore } from './features/chiefs/chiefs-store'
import { cardFixture, chiefViewFixture } from './features/chiefs/test-fixtures'
import { viewFixture } from './features/bots/test-fixtures'
import { sidebarView } from './shell/use-sidebar-view'

describe('AppProviders', () => {
  beforeEach(() => {
    invokeMock.mockImplementation(async (method) =>
      method === 'settings.get' ? settingsSchema.parse({ version: 1 }) : undefined,
    )
  })

  it('applies the persisted motion preference and updates it without reloading', async () => {
    const user = userEvent.setup()
    const settings = settingsSchema.parse({ version: 1, appearance: { reducedMotion: true } })
    invokeMock.mockImplementation(async (method) => {
      if (method === 'settings.get') return settings
      if (method === 'settings.update')
        return { ...settings, appearance: { ...settings.appearance, reducedMotion: false } }
      return undefined
    })
    function MotionProbe() {
      const { update } = useEngineSettings()
      return (
        <button
          onClick={() => {
            void update({ appearance: { reducedMotion: false } })
          }}
        >
          Enable motion
        </button>
      )
    }
    render(
      <AppProviders>
        <MotionProbe />
      </AppProviders>,
    )
    await vi.waitFor(() =>
      expect(document.documentElement).toHaveAttribute('data-ari-reduced-motion'),
    )
    await user.click(screen.getByRole('button', { name: 'Enable motion' }))
    await vi.waitFor(() =>
      expect(document.documentElement).not.toHaveAttribute('data-ari-reduced-motion'),
    )
  })
})

const rpcMocks = vi.hoisted(() => ({
  invoke: vi.fn(),
  subscribe: vi.fn(() => () => undefined),
}))

vi.mock('./lib/rpc', () => ({
  rpc: {
    ...rpcMocks,
    invoke: (...args: [string, unknown?]) => {
      const [method] = args
      if (method === 'machines.list') return Promise.resolve([])
      if (method === 'machines.preferences')
        return Promise.resolve({ autoEnabled: false, hostTiers: {}, projectHosts: {} })
      if (method === 'machines.localSnapshot') return Promise.resolve(appSnapshot())
      return rpcMocks.invoke(...args)
    },
  },
}))
function appSnapshot() {
  const snapshot = localSnapshotFixture()
  snapshot.models.providers = (['ari-core', 'claude', 'codex'] as const).map((driverKind) => ({
    driverKind,
    available: true,
    models: ['default', 'opus', 'kept-model', 'gpt-6.1-sol'].map((id) => ({
      id,
      label: id,
      efforts: ['low', 'medium', 'high', 'xhigh'].map((id) => ({ id, label: id })),
    })),
    modes: (['ask', 'allow-edits', 'full'] as const).map((ariMode) => ({
      id: ariMode,
      label: ariMode,
      ariMode,
    })),
  }))
  return snapshot
}
async function sendProjectDraft() {
  await screen.findByRole('button', { name: 'Execution machine' })
  await vi.waitFor(() =>
    expect(screen.queryByText('This agent is unavailable on the selected machine.')).toBeNull(),
  )
  fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
    target: { value: 'Test draft first prompt' },
  })
  fireEvent.click(screen.getByRole('button', { name: 'Send' }))
}
// These suites exercise the established workspace. Real startup/setup is covered in App.onboarding.
vi.mock('./features/onboarding/OnboardingGate', () => ({
  OnboardingGate: ({ children }: { children: (props: OnboardingWorkspaceProps) => ReactNode }) =>
    children({
      onOpenSetup: () => undefined,
      setupCovered: false,
      onboardingOutcome: null,
      onLanded: () => undefined,
    }),
}))

// The pane-hosted terminals in the split suites mount a real TerminalPane; the
// xterm grid needs a canvas jsdom cannot give it, so the pane is a stand-in and
// the pty traffic is what those tests assert on.
vi.mock('@xterm/xterm', () => ({
  Terminal: class {
    options: Record<string, unknown>
    cols = 80
    rows = 24
    constructor(options: Record<string, unknown>) {
      this.options = { ...options }
    }
    loadAddon(): void {}
    open(): void {}
    write(): void {}
    writeln(): void {}
    reset(): void {}
    focus(): void {}
    dispose(): void {}
    getSelection(): string {
      return ''
    }
    paste(): void {}
    input(): void {}
    attachCustomKeyEventHandler(): void {}
    onSelectionChange(): { dispose: () => void } {
      return { dispose: () => undefined }
    }
    onData(): { dispose: () => void } {
      return { dispose: () => undefined }
    }
  },
}))
vi.mock('@xterm/addon-fit', () => ({
  FitAddon: class {
    fit(): void {}
    dispose(): void {}
  },
}))

const invokeMock = rpcMocks.invoke as unknown as Mock<
  (method: string, params?: unknown) => Promise<unknown>
>

describe('ParentSessionLink', () => {
  it('opens the session that delegated this one', async () => {
    const user = userEvent.setup()
    const onOpenSession = vi.fn()
    render(
      <ParentSessionLink
        parentSession={{ id: 'sess_parent', title: 'Plan the release' }}
        onOpenSession={onOpenSession}
      />,
    )
    await user.click(screen.getByRole('button', { name: 'Open parent session: Plan the release' }))
    expect(onOpenSession).toHaveBeenCalledWith('sess_parent')
  })
})

describe('Shell session navigation keys', () => {
  const NOW = Date.now()
  beforeEach(() => {
    dropDraftIntentMemory()
    dropDraftTextMemory()
    localStorage.clear()
    splitLayoutActions.reset()
    invokeMock.mockReset()
    rpcMocks.subscribe.mockClear()
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'adhoc',
              title: 'Alpha',
              updatedAt: NOW - 60_000,
              messageCount: 1,
            },
            {
              id: 'sess_beta',
              projectId: 'adhoc',
              title: 'Beta',
              updatedAt: NOW - 120_000,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
          return []
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  it('opens the Aria chat identified by a desktop notification click', async () => {
    const base = invokeMock.getMockImplementation()!
    const ariaChat = {
      id: 'sess_aria',
      projectId: HELM_PROJECT_ID,
      title: 'Anime Battlegrounds',
      updatedAt: NOW,
      messageCount: 1,
    }
    const settings = settingsSchema.parse({ version: 1, experimental: { ariaEnabled: true } })
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'settings.get') return settings
      if (method === 'session.list') {
        const sessions = (await base(method, params)) as object[]
        return [...sessions, ariaChat]
      }
      if (method === 'aria.status') return { state: 'idle' }
      return base(method, params)
    })

    render(<App />)
    const aria = await screen.findByRole('button', { name: 'Open Aria' })
    await screen.findByRole('button', { name: 'Session actions for Alpha' })
    act(() => splitLayoutActions.assign(splitLayoutSnapshot().focusedPaneId, 'sess_alpha'))
    expect(aria).not.toHaveAttribute('aria-current')
    const subscriptions = rpcMocks.subscribe.mock.calls as unknown as Array<
      [string, Record<string, unknown>, (payload: unknown) => void]
    >
    const navigate = subscriptions.find(
      ([name, params]) => name === 'app.navigate' && Object.keys(params).length === 0,
    )
    expect(navigate).toBeDefined()
    act(() => navigate![2]({ sessionId: ariaChat.id }))
    await vi.waitFor(() => expect(aria).toHaveAttribute('aria-current', 'page'))
  })

  it('refreshes sidebar projects when main creates a project', async () => {
    const start = rpcMocks.subscribe.mock.calls.length
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })
    const subscriptions = rpcMocks.subscribe.mock.calls.slice(start) as unknown as Array<
      [string, unknown, (payload: unknown) => void]
    >
    const changed = subscriptions.find(([name]) => name === 'projects.changed')
    expect(changed).toBeDefined()
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) =>
      method === 'project.list'
        ? [
            {
              id: 'garden',
              name: 'Garden planner',
              path: 'D:/Projects/garden',
              status: 'ok',
              open: true,
            },
          ]
        : base(method, params),
    )
    act(() => changed![2]({}))
    expect(await screen.findByText('Garden planner')).toBeInTheDocument()
  })

  it('opens the Bots space on the bot when a bot’s notification is clicked', async () => {
    resetBotsStore()
    const start = rpcMocks.subscribe.mock.calls.length
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) =>
      method === 'bots.list'
        ? [viewFixture()]
        : method === 'bots.teams.list'
          ? []
          : base(method, params),
    )
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })
    const subscriptions = rpcMocks.subscribe.mock.calls.slice(start) as unknown as Array<
      [string, Record<string, unknown>, (payload: unknown) => void]
    >
    const navigate = subscriptions.find(
      ([name, params]) => name === 'app.navigate' && !('navigationConsumerId' in params),
    )
    act(() => navigate![2]({ botId: 'bot_scout01' }))
    expect(await screen.findByRole('region', { name: 'Chat with Scout' })).toBeInTheDocument()
    expect(sidebarView()).toBe('bots')
    expect(botsState().route).toEqual({ kind: 'chat', botId: 'bot_scout01' })
    // The bot's own session never lands in a pane, where a session view would open it.
    expect(JSON.stringify(splitLayoutSnapshot())).not.toContain('sess_scout')

    // The panel beside the chat closes from its own header, and comes back from the title bar.
    const panel = (): HTMLElement | null =>
      screen.queryByRole('complementary', { name: 'Scout details' })
    fireEvent.click(within(panel()!).getByRole('button', { name: 'Close details' }))
    expect(panel()).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Open panel' }))
    expect(panel()).toBeInTheDocument()
    // The keyboard does the same, from the message box too.
    const box = screen.getByRole('textbox', { name: /Message Scout/ })
    fireEvent.keyDown(box, { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true })
    expect(panel()).toBeNull()
    fireEvent.keyDown(box, { key: 'b', code: 'KeyB', ctrlKey: true, altKey: true })
    expect(panel()).toBeInTheDocument()
    resetBotsStore()
  })

  it('gives a Chief’s chat a tile and a board instead of a row', async () => {
    resetChiefsStore()
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'settings.get') return defaultSettings
      if (method === 'chiefs.list')
        return [chiefViewFixture({ status: 'working' }, { sessionId: 'sess_alpha' })]
      if (method === 'chiefs.board')
        return {
          planned: [],
          working: [cardFixture({ sessionId: 'sess_beta' })],
          'needs-you': [],
          done: [],
        }
      return base(method, params)
    })
    const user = userEvent.setup()
    render(<App />)
    const tile = await screen.findByRole('button', { name: 'Rhea, Chief of Ari: Working' })
    const list = screen.getByRole('navigation', { name: 'Sessions' })
    expect(await within(list).findByText('Beta')).toBeInTheDocument()
    expect(within(list).queryByText('Alpha')).toBeNull()

    await user.click(tile)
    const board = await screen.findByRole('complementary', { name: 'Board' })
    expect(tile).toHaveAttribute('aria-current', 'page')
    // Put away, it stays away when the chat is opened again.
    await user.click(within(board).getByRole('button', { name: 'Close inspector' }))
    await user.click(within(list).getByText('Beta'))
    await user.click(tile)
    expect(screen.queryByRole('complementary', { name: 'Board' })).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Chief of Ari' }))
    const again = await screen.findByRole('complementary', { name: 'Board' })

    // A job opens the agent doing it, and the board leaves with its Chief.
    await user.click(await within(again).findByRole('button', { name: /Speed up search/ }))
    await vi.waitFor(() =>
      expect(screen.queryByRole('complementary', { name: 'Board' })).toBeNull(),
    )
    expect(JSON.stringify(splitLayoutSnapshot())).toContain('sess_beta')
    resetChiefsStore()
  })

  it('never lists a Chief’s chat as a session while the Chiefs are still being read', async () => {
    resetChiefsStore()
    const base = invokeMock.getMockImplementation()!
    let answer: (chiefs: unknown[]) => void = () => undefined
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'settings.get') return defaultSettings
      if (method === 'chiefs.list')
        return new Promise((resolve) => {
          answer = resolve
        })
      if (method === 'chiefs.board') return { planned: [], working: [], 'needs-you': [], done: [] }
      const result = await base(method, params)
      if (method !== 'session.list') return result
      const look = { shape: 'round', colour: 7 }
      const rows = (result as SessionSummary[]).map((row) =>
        row.id === 'sess_alpha'
          ? {
              ...row,
              title: 'Rhea',
              chief: { id: 'chief_rhea01', name: 'Rhea', look, createdAt: 2 },
            }
          : row,
      )
      const older = { id: 'chief_otto01', name: 'Otto', look, createdAt: 1 }
      return [...rows, { ...rows[1], id: 'sess_otto', title: 'Otto', chief: older }]
    })
    // Ari was closed with the Chief on the stage.
    splitLayoutActions.assign(splitLayoutSnapshot().focusedPaneId, 'sess_alpha')
    render(<App />)
    const list = await screen.findByRole('navigation', { name: 'Sessions' })
    expect(await within(list).findByText('Beta')).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledWith('chiefs.list')
    expect(within(list).queryByText('Rhea')).toBeNull()
    const tiles = screen.getByRole('region', { name: 'Chiefs' })
    expect(within(tiles).getByRole('button', { name: 'Rhea, Chief' })).toBeInTheDocument()
    // In the order they keep: the oldest first, however recent its chat is.
    expect(tiles.textContent).toMatch(/Otto.*Rhea/)
    // The chat is already the Chief's: its name, its face and its board.
    expect(await screen.findByPlaceholderText('Message Rhea')).toBeInTheDocument()
    expect(await screen.findByRole('complementary', { name: 'Board' })).toBeInTheDocument()
    await act(async () =>
      answer([chiefViewFixture({ status: 'working' }, { sessionId: 'sess_alpha' })]),
    )
    expect(
      within(tiles).getByRole('button', { name: 'Rhea, Chief of Ari: Working' }),
    ).toHaveAttribute('aria-current', 'page')
    expect(screen.getByRole('complementary', { name: 'Board' })).toBeInTheDocument()
    resetChiefsStore()
  })

  it('keeps a Chief’s chat out of the list when the Chiefs cannot be read', async () => {
    resetChiefsStore()
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'settings.get') return defaultSettings
      if (method === 'chiefs.list') throw new Error('unreadable')
      const result = await base(method, params)
      if (method !== 'session.list') return result
      const look = { shape: 'round', colour: 7 }
      return (result as SessionSummary[]).map((row) =>
        row.id === 'sess_alpha'
          ? {
              ...row,
              title: 'Rhea',
              chief: { id: 'chief_rhea01', name: 'Rhea', look, createdAt: 2 },
            }
          : row,
      )
    })
    const user = userEvent.setup()
    render(<App />)
    const list = await screen.findByRole('navigation', { name: 'Sessions' })
    expect(await within(list).findByText('Beta')).toBeInTheDocument()
    expect(within(list).queryByText('Rhea')).toBeNull()
    await user.click(screen.getByRole('button', { name: 'Rhea, Chief' }))
    expect(JSON.stringify(splitLayoutSnapshot())).toContain('sess_alpha')
    resetChiefsStore()
  })

  describe('with Chiefs turned off', () => {
    let settings = defaultSettings
    const chief = {
      id: 'chief_rhea01',
      name: 'Rhea',
      look: { shape: 'round', colour: 7 },
      createdAt: 2,
    }
    const calls = (method: string) => invokeMock.mock.calls.filter(([name]) => name === method)
    beforeEach(() => {
      resetChiefsStore()
      settings = defaultSettings
      const base = invokeMock.getMockImplementation()!
      invokeMock.mockImplementation(async (method, params) => {
        if (method === 'settings.get') return settings
        if (method === 'settings.update') {
          settings = settingsSchema.parse({ ...settings, ...(params as object) })
          return settings
        }
        if (method === 'chiefs.list')
          return [chiefViewFixture({ status: 'idle' }, { sessionId: 'sess_alpha' })]
        if (method === 'chiefs.board')
          return { planned: [], working: [], 'needs-you': [], done: [] }
        const result = await base(method, params)
        if (method !== 'session.list') return result
        return (result as SessionSummary[]).map((row) =>
          row.id === 'sess_alpha'
            ? { ...row, title: 'Rhea', lead: true, chief }
            : { ...row, parentSessionId: 'sess_alpha' },
        )
      })
      splitLayoutActions.assign(splitLayoutSnapshot().focusedPaneId, 'sess_alpha')
    })
    afterEach(() => resetChiefsStore())

    it('hides them at once, keeps their agents listed, and brings them back as they were', async () => {
      const user = userEvent.setup()
      render(<App />)
      await screen.findByRole('button', { name: 'Rhea, Chief of Ari: Ready' })
      expect(await screen.findByPlaceholderText('Message Rhea')).toBeInTheDocument()

      await user.click(screen.getByRole('button', { name: 'Settings' }))
      const sections = await screen.findByRole('navigation', { name: 'Settings sections' })
      await user.click(within(sections).getByRole('button', { name: 'Chiefs' }))
      const choice = await screen.findByRole('switch', { name: 'Turn on Chiefs' })
      expect(choice).toBeChecked()
      await user.click(choice)
      expect(calls('settings.update')).toContainEqual([
        'settings.update',
        { chiefs: { enabled: false } },
      ])

      await vi.waitFor(() => expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull())
      expect(screen.queryByText('Rhea')).toBeNull()
      expect(screen.queryByRole('complementary', { name: 'Board' })).toBeNull()
      // Settings stays open over the start page that took the chat's place.
      expect(choice).toBeInTheDocument()
      expect(JSON.stringify(splitLayoutSnapshot())).not.toContain('sess_alpha')
      expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument()
      const list = screen.getByRole('navigation', { name: 'Sessions' })
      expect(within(list).getByText('Beta')).toBeInTheDocument()
      for (const method of ['chiefs.remove', 'chiefs.update', 'session.update', 'session.destroy'])
        expect(calls(method)).toEqual([])

      await user.click(choice)
      const tile = await screen.findByRole('button', { name: 'Rhea, Chief of Ari: Ready' })
      fireEvent.click(tile)
      expect(JSON.stringify(splitLayoutSnapshot())).toContain('sess_alpha')
    })

    it('never shows one at startup, before or after the setting is read', async () => {
      settings = { ...defaultSettings, chiefs: { enabled: false } }
      const seen: string[] = []
      const watch = new MutationObserver(() => {
        if (document.body.innerHTML.includes('Rhea')) seen.push(document.body.textContent)
      })
      watch.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        characterData: true,
      })
      const base = invokeMock.getMockImplementation()!
      let read: () => void = () => undefined
      const held = new Promise<void>((resolve) => (read = resolve))
      invokeMock.mockImplementation(async (method, params) => {
        if (method === 'settings.get') await held
        return base(method, params)
      })
      render(<App />)
      const list = await screen.findByRole('navigation', { name: 'Sessions' })
      expect(await within(list).findByText('Beta')).toBeInTheDocument()
      await act(async () => read())
      expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument()
      watch.disconnect()
      expect(seen).toEqual([])
      expect(calls('chiefs.list')).toEqual([])
    })

    it('still leads to a hidden chat that waits for an answer', async () => {
      settings = { ...defaultSettings, chiefs: { enabled: false } }
      splitLayoutActions.reset()
      const feeds: ((payload: unknown) => void)[] = []
      ;(rpcMocks.subscribe as Mock).mockImplementation(
        (channel: string, _params: unknown, callback: (payload: unknown) => void) => {
          if (channel === 'session.events') feeds.push(callback)
          return () => undefined
        },
      )
      const send = (event: object) =>
        act(async () => {
          for (const feed of feeds) feed({ sessionId: 'sess_alpha', event })
        })
      const user = userEvent.setup()
      render(<App />)
      const list = await screen.findByRole('navigation', { name: 'Sessions' })
      expect(await within(list).findByText('Beta')).toBeInTheDocument()
      await send({
        type: 'approval.requested',
        approvalId: 'ask',
        toolName: 'Bash',
        summaryJson: '{}',
        options: [],
      })
      await user.click(await screen.findByRole('button', { name: 'Rhea needs your answer' }))
      expect(JSON.stringify(splitLayoutSnapshot())).toContain('sess_alpha')
      // It opens as a plain chat: no tile, no board, and still no row.
      expect(await screen.findByRole('textbox', { name: 'Message' })).toBeInTheDocument()
      expect(screen.queryByPlaceholderText('Message Rhea')).toBeNull()
      expect(screen.queryByRole('region', { name: 'Chiefs' })).toBeNull()
      expect(within(list).queryByText('Rhea')).toBeNull()
      await send({ type: 'approval.responded', approvalId: 'ask', optionId: 'once' })
      await vi.waitFor(() =>
        expect(screen.queryByRole('button', { name: 'Rhea needs your answer' })).toBeNull(),
      )
      // Once left, it is hidden again.
      await user.click(within(list).getByText('Beta'))
      await vi.waitFor(() =>
        expect(JSON.stringify(splitLayoutSnapshot())).not.toContain('sess_alpha'),
      )
      ;(rpcMocks.subscribe as Mock).mockImplementation(() => () => undefined)
    })
  })

  it('cleans durable draft entries only after confirmed session deletion', async () => {
    const user = userEvent.setup()
    const first = render(<Composer sessionId="sess_alpha" onSend={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'delete my draft' },
    })
    fireEvent.paste(screen.getByRole('textbox', { name: 'Message' }), {
      clipboardData: { files: [new File(['image'], 'delete.png', { type: 'image/png' })] },
    })
    first.unmount()
    const second = render(<Composer sessionId="sess_beta" onSend={vi.fn()} />)
    fireEvent.change(screen.getByRole('textbox', { name: 'Message' }), {
      target: { value: 'keep the other draft' },
    })
    second.unmount()
    let finish!: () => void
    const pending = new Promise<void>((resolve) => {
      finish = resolve
    })
    const original = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) =>
      method === 'session.destroy' ? pending : original(method, params),
    )
    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Session actions for Alpha' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete session' }))
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect(readSessionDraftIntent('sess_alpha').images).toHaveLength(1)
    await act(async () => finish())
    await vi.waitFor(() => expect(readSessionDraftIntent('sess_alpha').images).toHaveLength(0))
    expect(JSON.parse(localStorage.getItem(DRAFTS_STORAGE_KEY) ?? '{}')).toEqual({
      sess_beta: 'keep the other draft',
    })
    expect(
      JSON.parse(localStorage.getItem(RECOVERY_STORAGE_KEY) ?? '{}').sessions['sess_alpha'],
    ).toBeUndefined()
    cleanup()
    dropDraftIntentMemory()
    dropDraftTextMemory()
    render(<Composer sessionId="sess_alpha" onSend={vi.fn()} />)
    expect(screen.getByRole('textbox', { name: 'Message' })).toHaveValue('')
    expect(screen.queryByRole('img', { name: 'delete.png' })).not.toBeInTheDocument()
  })

  it('empties the archive immediately and reconciles kept sessions before reloading', async () => {
    const user = userEvent.setup()
    const base = invokeMock.getMockImplementation()!
    const rows = ((await base('session.list')) as SessionSummary[]).map((row) => ({
      ...row,
      archived: true,
    }))
    let finish!: (result: { deletedIds: string[] }) => void
    const deletion = new Promise<{ deletedIds: string[] }>((resolve) => {
      finish = resolve
    })
    const pendingLists: Array<(rows: SessionSummary[]) => void> = []
    let deleting = false
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'session.emptyArchive') {
        deleting = true
        return deletion
      }
      if (method === 'session.list') {
        if (deleting) return new Promise((resolve) => pendingLists.push(resolve))
        return rows
      }
      return base(method, params)
    })

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Archived' }))
    expect(screen.getByText('Alpha')).toBeInTheDocument()
    await user.click(screen.getByRole('button', { name: 'Archived session actions' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Empty archive' }))
    await user.click(screen.getByRole('button', { name: 'Confirm empty archive' }))
    expect(invokeMock).toHaveBeenCalledWith('session.emptyArchive', {
      sessionIds: ['sess_alpha', 'sess_beta'],
    })
    expect(screen.queryByRole('button', { name: 'Archived' })).not.toBeInTheDocument()

    const subscriptions = rpcMocks.subscribe.mock.calls as unknown as Array<
      [string, Record<string, unknown>, (payload: unknown) => void]
    >
    const sessionEvents = subscriptions.filter(
      ([name, params]) => name === 'session.events' && Object.keys(params).length === 0,
    )
    act(() => {
      for (const [, , onEvent] of sessionEvents)
        onEvent({ sessionId: 'sess_beta', event: { type: 'session.updated' } })
    })
    await vi.waitFor(() => expect(pendingLists).toHaveLength(1))

    await act(async () => finish({ deletedIds: ['sess_alpha'] }))
    await vi.waitFor(() => expect(pendingLists).toHaveLength(2))
    await act(async () => pendingLists[0]!(rows))
    await user.click(screen.getByRole('button', { name: 'Archived' }))
    expect(screen.getByText('Beta')).toBeInTheDocument()
    expect(screen.queryByText('Alpha')).not.toBeInTheDocument()
    await act(async () => pendingLists[1]!(rows.filter(({ id }) => id === 'sess_beta')))
  })

  it('hides a single archived session immediately and restores it if deletion fails', async () => {
    const user = userEvent.setup()
    const base = invokeMock.getMockImplementation()!
    const rows = ((await base('session.list')) as SessionSummary[]).map((row) => ({
      ...row,
      archived: row.id === 'sess_alpha',
    }))
    let fail!: (error: Error) => void
    const deletion = new Promise<never>((_resolve, reject) => {
      fail = reject
    })
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'session.list') return rows
      if (method === 'session.destroy') return deletion
      return base(method, params)
    })

    render(<App />)
    await user.click(await screen.findByRole('button', { name: 'Archived' }))
    await user.click(screen.getByRole('button', { name: 'Session actions for Alpha' }))
    await user.click(await screen.findByRole('menuitem', { name: 'Delete session' }))
    await user.click(screen.getByRole('button', { name: 'Confirm delete' }))
    expect(screen.queryByRole('button', { name: 'Archived' })).not.toBeInTheDocument()
    expect(screen.getByText('Beta')).toBeInTheDocument()

    await act(async () => fail(new Error('Database is locked')))
    await user.click(await screen.findByRole('button', { name: 'Archived' }))
    expect(screen.getByText('Alpha')).toBeInTheDocument()
  })

  async function browserReveal(): Promise<(sessionId?: string) => void> {
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'browser.open')
        return {
          id: (params as { id: string }).id,
          url: 'https://example.com/',
          title: 'Example',
          canGoBack: false,
          canGoForward: false,
          loading: false,
          error: null,
        } satisfies BrowserTabState
      if (method === 'browser.capture') return { dataUrl: null }
      if (method.startsWith('browser.')) return true
      return base(method, params)
    })
    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_alpha' }),
    )
    const subscription = (
      rpcMocks.subscribe.mock.calls as unknown as Array<
        [string, { id?: string }, (payload: BrowserTabState) => void]
      >
    ).findLast(([name, params]) => name === 'browser.updated' && params.id === undefined)
    if (!subscription) throw new Error('no browser reveal subscription')
    return (sessionId = 'sess_alpha') => {
      act(() =>
        subscription[2]({
          id: `agent:${sessionId}`,
          url: 'https://example.com/next',
          title: 'Next page',
          canGoBack: true,
          canGoForward: false,
          loading: false,
          error: null,
          reveal: true,
        }),
      )
    }
  }

  it.each(['Close inspector', 'Close panel'])(
    'respects %s during later agent navigation and lets the user reopen Browser',
    async (closeButton) => {
      render(<App />)
      await screen.findByText('Alpha')
      const reveal = await browserReveal()
      reveal('sess_beta')
      expect(screen.queryByRole('textbox', { name: 'Address' })).not.toBeInTheDocument()
      reveal()
      expect(await screen.findByRole('textbox', { name: 'Address' })).toBeInTheDocument()

      fireEvent.click(screen.getByRole('button', { name: closeButton }))
      reveal()
      expect(screen.queryByRole('textbox', { name: 'Address' })).not.toBeInTheDocument()
      expect(localStorage.getItem('ari.browser.autoReveal')).toBe('0')

      fireEvent.keyDown(window, { key: '2', ctrlKey: true })
      await vi.waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_beta' }),
      )
      reveal('sess_beta')
      expect(screen.queryByRole('textbox', { name: 'Address' })).not.toBeInTheDocument()
      fireEvent.click(screen.getByRole('button', { name: 'Open panel' }))
      expect(await screen.findByRole('textbox', { name: 'Address' })).toBeInTheDocument()
      expect(localStorage.getItem('ari.browser.autoReveal')).toBe('1')
    },
  )

  it('keeps the selected panel tab when the agent navigates again', async () => {
    render(<App />)
    await screen.findByText('Alpha')
    const reveal = await browserReveal()
    reveal()
    await screen.findByRole('textbox', { name: 'Address' })
    fireEvent.click(screen.getByRole('tab', { name: 'Files' }))
    reveal()
    expect(screen.getByRole('tab', { name: 'Files' })).toHaveAttribute('aria-selected', 'true')
    fireEvent.click(screen.getByRole('tab', { name: 'Browser' }))
    expect(await screen.findByRole('textbox', { name: 'Address' })).toBeInTheDocument()
    expect(localStorage.getItem('ari.browser.autoReveal')).toBe('1')
  })

  it('remembers a closed browser across app mounts and supports reopening from the palette', async () => {
    const first = render(<App />)
    await screen.findByText('Alpha')
    const reveal = await browserReveal()
    reveal()
    await screen.findByRole('textbox', { name: 'Address' })
    fireEvent.click(screen.getByRole('button', { name: 'Close inspector' }))
    first.unmount()

    render(<App />)
    await screen.findByRole('button', { name: 'Collapse sidebar' })
    const afterRestart = await browserReveal()
    afterRestart()
    expect(screen.queryByRole('textbox', { name: 'Address' })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.click(await screen.findByRole('option', { name: 'Go to Browser' }))
    expect(await screen.findByRole('textbox', { name: 'Address' })).toBeInTheDocument()
    expect(localStorage.getItem('ari.browser.autoReveal')).toBe('1')
  })

  it('tells an older Aria chat apart by its date in the palette', async () => {
    const base = invokeMock.getMockImplementation()!
    const settings = settingsSchema.parse({ version: 1, experimental: { ariaEnabled: true } })
    const chat = { projectId: HELM_PROJECT_ID, title: 'Aria', messageCount: 1 }
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'settings.get') return settings
      if (method === 'session.list')
        return [
          ...((await base(method, params)) as object[]),
          { ...chat, id: 'sess_aria', updatedAt: NOW },
          { ...chat, id: 'sess_aria_old', updatedAt: new Date(2026, 2, 9, 12).getTime() },
        ]
      if (method === 'aria.status') return { state: 'idle' }
      return base(method, params)
    })
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })
    // The palette leaves out the chat already on screen.
    fireEvent.click(screen.getByText('Alpha'))
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.change(await screen.findByRole('textbox', { name: 'Search commands' }), {
      target: { value: 'aria' },
    })
    const names = (await screen.findAllByRole('option')).map((option) => option.textContent)
    const date = new Date(2026, 2, 9).toLocaleDateString(undefined, { dateStyle: 'medium' })
    expect(names).toContain('Aria')
    expect(names).toContain(`Aria, ${date}`)
  })

  it('returns to a recent session without reloading or resubscribing it', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })
    const loadsOf = (sessionId: string) =>
      invokeMock.mock.calls.filter(
        ([method, params]) =>
          method === 'session.load' && (params as { sessionId?: string }).sessionId === sessionId,
      ).length
    const subscriptionsOf = (sessionId: string) =>
      rpcMocks.subscribe.mock.calls.filter(
        (call) =>
          (call as unknown[])[0] === 'session.events' &&
          ((call as unknown[])[1] as { sessionId?: string }).sessionId === sessionId,
      ).length

    fireEvent.keyDown(window, { key: '1', ctrlKey: true })
    await vi.waitFor(() => expect(loadsOf('sess_alpha')).toBe(1), { timeout: 10_000 })
    fireEvent.keyDown(window, { key: '2', ctrlKey: true })
    await vi.waitFor(() => expect(loadsOf('sess_beta')).toBe(1), { timeout: 10_000 })
    fireEvent.keyDown(window, { key: '1', ctrlKey: true })

    await vi.waitFor(() =>
      expect(screen.getByRole('log', { name: 'Conversation transcript' })).toHaveAttribute(
        'data-session',
        'sess_alpha',
      ),
    )
    expect(loadsOf('sess_alpha')).toBe(1)
    expect(subscriptionsOf('sess_alpha')).toBe(1)
  })

  it('Ctrl+Tab cycles forward through sessions and wraps', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    await vi.waitFor(
      () => {
        expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_alpha' })
      },
      { timeout: 10_000 },
    )

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true })
    await vi.waitFor(
      () => {
        expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_beta' })
      },
      { timeout: 10_000 },
    )
  })

  it('Ctrl+Shift+Tab cycles backward', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 'Tab', ctrlKey: true, shiftKey: true })
    // Wraps from "nothing active" to the last row.
    await vi.waitFor(
      () => {
        expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_beta' })
      },
      { timeout: 10_000 },
    )
  })

  it.each(['No project', 'Ari'])(
    'keeps unsent text for a new session in: %s',
    async (place) => {
      const open = async () => {
        fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
        const menu = await screen.findByRole('dialog', { name: 'New session' }, { timeout: 10_000 })
        fireEvent.click(within(menu).getByRole('option', { name: place }))
        await vi.waitFor(() =>
          expect(screen.queryByRole('dialog', { name: 'New session' })).toBeNull(),
        )
      }
      const app = render(<App />)
      await screen.findByText('Alpha', {}, { timeout: 10_000 })
      await open()
      fireEvent.change(await screen.findByRole('textbox', { name: 'Message' }), {
        target: { value: 'half a thought' },
      })
      // Off to another chat and back.
      fireEvent.keyDown(window, { key: '1', ctrlKey: true })
      await vi.waitFor(() => expect(JSON.stringify(splitLayoutSnapshot())).toContain('sess_alpha'))
      await open()
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
      // And after Ari restarts.
      app.unmount()
      dropDraftTextMemory()
      dropDraftIntentMemory()
      render(<App />)
      await screen.findByText('Alpha', {}, { timeout: 10_000 })
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
      await open()
      expect(await screen.findByRole('textbox', { name: 'Message' })).toHaveValue('half a thought')
    },
    30_000,
  )
})

describe('Shell split panes', () => {
  const NOW = Date.now()

  /** Alpha on the left, Beta on the right — the split focuses the new pane. */
  const openTwoPanes = (): void => {
    const first = splitLayoutSnapshot().focusedPaneId
    splitLayoutActions.assign(first, 'sess_alpha')
    splitLayoutActions.split(first, 'right')
    splitLayoutActions.assign(splitLayoutSnapshot().focusedPaneId, 'sess_beta')
  }

  /** Parks overlapping `session.list` calls so tests can resolve them out of order. */
  const overlappingLists = (): {
    lists: Array<{ resolve: (rows: unknown) => void; reject: (error: unknown) => void }>
    feeds: Array<(payload: unknown) => void>
    alpha: { id: string; projectId: string; title: string; updatedAt: number; messageCount: number }
    beta: { id: string; projectId: string; title: string; updatedAt: number; messageCount: number }
  } => {
    const base = invokeMock.getMockImplementation()
    const lists: Array<{ resolve: (rows: unknown) => void; reject: (error: unknown) => void }> = []
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'session.list') {
        return new Promise((resolve, reject) => lists.push({ resolve, reject }))
      }
      if (base === undefined) throw new Error('no base implementation')
      return base(method, params)
    })
    const feeds: Array<(payload: unknown) => void> = []
    const subscribeMock = rpcMocks.subscribe as unknown as Mock<
      (channel: string, params: unknown, callback: (payload: unknown) => void) => () => void
    >
    subscribeMock.mockImplementation((channel, _params, callback) => {
      if (channel === 'session.events') feeds.push(callback)
      return () => undefined
    })
    return {
      lists,
      feeds,
      alpha: {
        id: 'sess_alpha',
        projectId: 'adhoc',
        title: 'Alpha',
        updatedAt: NOW - 60_000,
        messageCount: 1,
      },
      beta: {
        id: 'sess_beta',
        projectId: 'adhoc',
        title: 'Beta',
        updatedAt: NOW - 120_000,
        messageCount: 1,
      },
    }
  }

  const sidebar = (): HTMLElement => screen.getByRole('navigation', { name: 'Sessions' })
  const row = (title: string): HTMLElement => {
    const found = within(sidebar()).getByText(title).closest('button')
    if (found === null) throw new Error(`no sidebar row for ${title}`)
    return found
  }

  beforeEach(() => {
    splitLayoutActions.reset()
    resetTerminalDock()
    invokeMock.mockReset()
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'adhoc',
              title: 'Alpha',
              updatedAt: NOW - 60_000,
              messageCount: 1,
            },
            {
              id: 'sess_beta',
              projectId: 'adhoc',
              title: 'Beta',
              updatedAt: NOW - 120_000,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
          return []
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        // Saving the theme must succeed: a failed save raises the "Theme recovery"
        // <aside>, a second complementary landmark beside the sidebar.
        case 'settings.update':
          return undefined
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  it("prefixes each pane header with the session's project title", async () => {
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'proj-ari',
              title: 'New session',
              updatedAt: NOW - 60_000,
              messageCount: 1,
            },
            {
              id: 'sess_beta',
              projectId: 'proj-docs',
              title: 'Draft notes',
              updatedAt: NOW - 120_000,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [
            { id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true },
            { id: 'proj-docs', name: 'Docs', path: '/projects/docs', status: 'ok', open: true },
          ]
        case 'providers.detect':
          return []
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })

    openTwoPanes()
    render(<App />)

    expect(
      await screen.findByRole('region', { name: 'Ari - New session' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Docs - Draft notes' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Close Ari - New session' })).toBeInTheDocument()
  })

  it('keeps the newest session list when an older one answers last', async () => {
    // Lists overlap at boot and on the event feed, so answers can arrive out of
    // order. A stale one — started before Beta existed — would prune Beta's pane.
    const { lists, feeds, alpha, beta } = overlappingLists()

    openTwoPanes()
    render(<App />)
    await vi.waitFor(() => {
      expect(lists).toHaveLength(1)
    })

    // A journal event schedules the second list, so both are now in flight.
    for (const feed of feeds) feed({ event: { type: 'session.created' } })
    await vi.waitFor(
      () => {
        expect(lists).toHaveLength(2)
      },
      { timeout: 5_000 },
    )

    // The newer answer lands first — Beta's pane fills — and the boot list
    // answers after it with a world that never had Beta in it.
    await act(async () => {
      lists[1]!.resolve([alpha, beta])
    })
    expect(
      await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
    await act(async () => {
      lists[0]!.resolve([alpha])
    })
    expect(screen.getByRole('region', { name: 'Beta' })).toBeInTheDocument()
  })

  it('keeps an older successful list when a newer list fails', async () => {
    const { lists, feeds, alpha, beta } = overlappingLists()

    openTwoPanes()
    render(<App />)
    await vi.waitFor(() => {
      expect(lists).toHaveLength(1)
    })

    for (const feed of feeds) feed({ event: { type: 'session.created' } })
    await vi.waitFor(
      () => {
        expect(lists).toHaveLength(2)
      },
      { timeout: 5_000 },
    )

    await act(async () => {
      lists[1]!.reject(new Error('session.list failed'))
    })
    await act(async () => {
      lists[0]!.resolve([alpha, beta])
    })
    expect(
      await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
  })

  it('marks the focused pane, and moves the sidebar highlight with it', async () => {
    openTwoPanes()
    render(<App />)

    const beta = await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })
    expect(beta).toHaveAttribute('data-focused', 'true')
    expect(screen.getByRole('region', { name: 'Alpha' })).toHaveAttribute('data-focused', 'false')
    expect(row('Beta')).toHaveClass('bg-fg/9')
    expect(row('Alpha')).not.toHaveClass('bg-fg/9')

    fireEvent.pointerDown(screen.getByRole('region', { name: 'Alpha' }))

    await vi.waitFor(() => {
      expect(screen.getByRole('region', { name: 'Alpha' })).toHaveAttribute('data-focused', 'true')
    })
    expect(row('Alpha')).toHaveClass('bg-fg/9')
    expect(row('Beta')).not.toHaveClass('bg-fg/9')
  })

  it('splits from a right-click on the one-pane view, which has no frame', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })
    fireEvent.keyDown(window, { key: '2', ctrlKey: true })
    const pane = await screen.findByRole(
      'log',
      { name: 'Conversation transcript' },
      { timeout: 10_000 },
    )
    expect(pane).toHaveAttribute('data-session', 'sess_beta')

    fireEvent.contextMenu(pane, { clientX: 60, clientY: 60 })
    expect(screen.getByRole('menu')).toHaveAccessibleName('Beta pane')
    // Nothing to close beside or zoom away from while it is the only pane.
    expect(screen.queryByRole('menuitem', { name: 'Close pane' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('menuitem', { name: 'Split down' }))

    // The split leaves the new pane blank for a session to be dragged into.
    expect(screen.getAllByRole('region', { name: 'Empty pane' })).toHaveLength(1)
    expect(screen.getByRole('separator', { name: 'Resize Beta and Empty pane' })).toHaveAttribute(
      'aria-orientation',
      'horizontal',
    )
  })

  it('splits the pane the user is in from the keyboard', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })

    // The focused pane splits; its new neighbour is blank until something is
    // dropped in it, and it is the vertical divider that separates them.
    expect(screen.getByRole('region', { name: 'Empty pane' })).toHaveAttribute(
      'data-focused',
      'true',
    )
    expect(screen.getByRole('separator', { name: 'Resize Beta and Empty pane' })).toHaveAttribute(
      'aria-orientation',
      'vertical',
    )
  })

  it('splits down with the shifted chord, the other axis', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })

    // Shift+backslash is `|` on the layouts most people have.
    fireEvent.keyDown(window, { key: '|', ctrlKey: true, shiftKey: true })

    expect(screen.getByRole('separator', { name: 'Resize Beta and Empty pane' })).toHaveAttribute(
      'aria-orientation',
      'horizontal',
    )
  })

  it('moves focus to the pane the arrow points at', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })
    expect(row('Beta')).toHaveClass('bg-fg/9')

    fireEvent.keyDown(window, { key: 'ArrowLeft', ctrlKey: true, shiftKey: true })

    expect(row('Alpha')).toHaveClass('bg-fg/9')
    expect(row('Beta')).not.toHaveClass('bg-fg/9')
  })

  it('says why a chord did nothing when the layout is already full', async () => {
    openTwoPanes()
    while (paneCount(splitLayoutSnapshot()) < MAX_PANES) {
      splitLayoutActions.split(splitLayoutSnapshot().focusedPaneId, 'right')
    }
    render(<App />)
    await screen.findByRole('region', { name: 'Alpha' }, { timeout: 10_000 })

    // The splits that filled the layout left four panes empty, which is what
    // the refused chord must leave alone.
    const blanks = MAX_PANES - 2
    expect(screen.getAllByRole('region', { name: 'Empty pane' })).toHaveLength(blanks)

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })

    expect(
      await screen.findByText(`A layout holds at most ${String(MAX_PANES)} panes`),
    ).toBeInTheDocument()
    expect(screen.getAllByRole('region', { name: 'Empty pane' })).toHaveLength(blanks)
  })

  it('opens a terminal in a blank split pane, in the space active session workspace', async () => {
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'proj-ari',
              title: 'Alpha',
              updatedAt: NOW - 60_000,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        case 'session.workspace':
          return { path: '/worktrees/ari' }
        case 'terminal.create':
          return { created: true }
        case 'terminal.resize':
          return { resized: true }
        case 'terminal.write':
          return { written: true }
        case 'settings.update':
          return undefined
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })

    // One session, split right: the new pane is blank and focused, so it
    // borrows Alpha as the space's active session for its terminal.
    const first = splitLayoutSnapshot().focusedPaneId
    splitLayoutActions.assign(first, 'sess_alpha')
    splitLayoutActions.split(first, 'right')
    render(<App />)

    const pane = await screen.findByRole('region', { name: 'Empty pane' }, { timeout: 10_000 })
    const button = within(pane).getByRole('button', { name: 'Open terminal' })
    expect(button).toBeEnabled()
    fireEvent.click(button)

    await vi.waitFor(
      () => {
        expect(invokeMock).toHaveBeenCalledWith(
          'terminal.create',
          expect.objectContaining({ cwd: '/worktrees/ari' }),
        )
      },
      { timeout: 10_000 },
    )
  })

  it('opens multiple terminals in an empty split without starting a chat', async () => {
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'session.list') return []
      if (method === 'terminal.create') return { created: true }
      if (method === 'terminal.resize') return { resized: true }
      return base(method, params)
    })
    splitLayoutActions.split(splitLayoutSnapshot().focusedPaneId, 'right')
    render(<App />)

    const buttons = await screen.findAllByRole('button', { name: 'Open terminal' })
    expect(buttons).toHaveLength(2)
    await vi.waitFor(() => buttons.forEach((button) => expect(button).toBeEnabled()))
    for (const button of buttons) fireEvent.click(button)

    await vi.waitFor(() => {
      const creates = invokeMock.mock.calls.filter(([method]) => method === 'terminal.create')
      expect(creates).toHaveLength(2)
      for (const [, params] of creates) expect(params).toMatchObject({ cwd: '/projects/ari' })
      expect(creates[0]?.[1]).not.toEqual(creates[1]?.[1])
    })
    expect(invokeMock.mock.calls.some(([method]) => method === 'session.workspace')).toBe(false)
  })

  it('splits a terminal directly in the source worktree', async () => {
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'terminal.create') return { created: true }
      if (method === 'terminal.resize') return { resized: true }
      return base(method, params)
    })
    const source = openTerminalTab({ title: 'Worktree shell', cwd: '/worktrees/source' })
    splitLayoutActions.assignTerminal(splitLayoutSnapshot().focusedPaneId, source)
    render(<App />)

    const pane = await screen.findByRole('region', { name: 'Worktree shell' })
    fireEvent.click(within(pane).getByRole('button', { name: 'Terminal pane actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Split terminal down' }))

    const child = await screen.findByRole('region', { name: 'Ari Terminal' })
    expect(child).toHaveAttribute('data-focused', 'true')
    expect(screen.queryByRole('region', { name: 'Empty pane' })).not.toBeInTheDocument()
    const tab = terminalDockState().tabs.find((entry) => entry.id !== source)!
    expect(invokeMock).toHaveBeenCalledWith('terminal.create', {
      id: tab.id,
      cwd: '/worktrees/source',
    })
    expect(invokeMock).not.toHaveBeenCalledWith('session.workspace', expect.anything())
  })

  it('leaves the pane chords alone while another view has the screen', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    // Settings stands in for the pane area, so neither the chord nor the palette
    // may split a layout the user cannot see — the blank pane would only turn up
    // on the way back.
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.click(await screen.findByRole('option', { name: /Go to Settings/ }))
    const back = await screen.findByRole('button', { name: 'Close settings' }, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    expect(await screen.findByRole('option', { name: /Go to Sessions/ })).toBeInTheDocument()
    expect(screen.queryByRole('option', { name: /Split pane right/ })).not.toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })

    fireEvent.click(back)
    await vi.waitFor(() => {
      expect(screen.queryByRole('button', { name: 'Close settings' })).not.toBeInTheDocument()
    })
    expect(screen.queryByRole('region', { name: 'Empty pane' })).not.toBeInTheDocument()
  })

  it('lets a session shortcut stand the GitHub hub down instead of firing behind it', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.click(await screen.findByRole('option', { name: /Go to PRs & issues/ }))
    await screen.findByRole('navigation', { name: 'Projects' }, { timeout: 10_000 })

    // The hub takes the whole window, so a jump to a session has to close it —
    // otherwise the session loads behind a view the user is still looking at.
    fireEvent.keyDown(window, { key: '2', ctrlKey: true })

    await vi.waitFor(
      () => {
        expect(screen.queryByRole('navigation', { name: 'Projects' })).not.toBeInTheDocument()
      },
      { timeout: 10_000 },
    )
    expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_beta' })
  })

  it('keeps the workspace mounted under the GitHub hub, so leaving it replays nothing', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Alpha' }, { timeout: 10_000 })
    const loads = () => invokeMock.mock.calls.filter(([method]) => method === 'session.load').length
    await vi.waitFor(() => expect(loads()).toBe(2), { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    fireEvent.click(await screen.findByRole('option', { name: /Go to PRs & issues/ }))
    await screen.findByRole('navigation', { name: 'Projects' }, { timeout: 10_000 })
    // Covered, not torn down: out of reach while the hub is up.
    expect(screen.queryByRole('region', { name: 'Alpha' })).not.toBeInTheDocument()

    fireEvent.keyDown(window, { key: 'Escape' })

    expect(await screen.findByRole('region', { name: 'Alpha' })).toBeVisible()
    expect(screen.queryByRole('navigation', { name: 'Projects' })).not.toBeInTheDocument()
    expect(loads()).toBe(2)
  })

  it('leaves the pane chords to a field that has the keyboard', async () => {
    render(<App />)
    const search = await screen.findByRole('searchbox', {}, { timeout: 10_000 })

    fireEvent.keyDown(search, { key: '\\', ctrlKey: true })

    expect(screen.queryByRole('region', { name: 'Empty pane' })).not.toBeInTheDocument()
  })
})

describe('Shell optimistic sidebar changes', () => {
  let answerUpdate: (result: { accepted: boolean; reason?: string }) => void = () => undefined

  beforeEach(() => {
    splitLayoutActions.reset()
    invokeMock.mockReset()
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'proj-ari',
              title: 'Alpha',
              updatedAt: 0,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
        case 'providers.models':
        case 'endpoints.list':
          return []
        case 'command.dispatch':
          return new Promise((resolve) => {
            answerUpdate = resolve
          })
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  const openRowMenu = async (): Promise<void> => {
    fireEvent.click(
      await screen.findByRole('button', { name: 'Session actions for Alpha' }, { timeout: 10_000 }),
    )
  }

  it('pins the row at once, and takes it back with a toast when the engine refuses', async () => {
    render(<App />)
    await openRowMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Pin to top' }))

    await openRowMenu()
    expect(await screen.findByRole('menuitem', { name: 'Unpin' })).toBeInTheDocument()
    fireEvent.keyDown(window, { key: 'Escape' })

    await act(async () => {
      answerUpdate({ accepted: false, reason: 'Session is gone.' })
      await Promise.resolve()
    })

    expect(await screen.findByText('Couldn’t update the session')).toBeInTheDocument()
    await openRowMenu()
    expect(await screen.findByRole('menuitem', { name: 'Pin to top' })).toBeInTheDocument()
  })
})

describe('Shell spaces', () => {
  const NOW = Date.now()

  const openTwoPanes = (): void => {
    const first = splitLayoutSnapshot().focusedPaneId
    splitLayoutActions.assign(first, 'sess_alpha')
    splitLayoutActions.split(first, 'right')
    splitLayoutActions.assign(splitLayoutSnapshot().focusedPaneId, 'sess_beta')
  }

  beforeEach(() => {
    splitLayoutActions.reset()
    invokeMock.mockReset()
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return [
            {
              id: 'sess_alpha',
              projectId: 'adhoc',
              title: 'Alpha',
              updatedAt: NOW - 60_000,
              messageCount: 1,
            },
            {
              id: 'sess_beta',
              projectId: 'adhoc',
              title: 'Beta',
              updatedAt: NOW - 120_000,
              messageCount: 1,
            },
          ]
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
          return []
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  it('keeps a separate pane tree per space and switches between them', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })

    fireEvent.click(screen.getByRole('button', { name: 'New space' }))
    // The new tab opens on a composer, not the old space's panes.
    expect(
      await screen.findByRole(
        'heading',
        { name: 'What should we build in Ari?' },
        { timeout: 10_000 },
      ),
    ).toBeInTheDocument()
    expect(screen.queryByRole('region', { name: 'Beta' })).not.toBeInTheDocument()

    fireEvent.click(screen.getByRole('tab', { name: /Space 1$/ }))
    expect(
      await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 }),
    ).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Alpha' })).toBeInTheDocument()
  })

  it('returns to a space with its sessions as they were, without reloading them', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })
    const loads = () => invokeMock.mock.calls.filter(([method]) => method === 'session.load').length
    await vi.waitFor(() => expect(loads()).toBe(2), { timeout: 10_000 })

    fireEvent.click(screen.getByRole('button', { name: 'New space' }))
    await screen.findByRole(
      'heading',
      { name: 'What should we build in Ari?' },
      { timeout: 10_000 },
    )
    fireEvent.click(screen.getByRole('tab', { name: /Space 1$/ }))

    expect(await screen.findByRole('region', { name: 'Beta' })).toBeVisible()
    // The space left behind stays mounted too, out of sight.
    expect(screen.getByText('What should we build in')).not.toBeVisible()
    expect(loads()).toBe(2)
  })

  it('ignores the close chord on the last space, keeping its panes', async () => {
    openTwoPanes()
    render(<App />)
    await screen.findByRole('region', { name: 'Beta' }, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true, altKey: true })

    expect(screen.getByRole('region', { name: 'Alpha' })).toBeInTheDocument()
    expect(screen.getByRole('region', { name: 'Beta' })).toBeInTheDocument()
  })

  it('matches the space chords on the physical key, as macOS Option rewrites the character', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: '†', code: 'KeyT', metaKey: true, altKey: true })

    expect(await screen.findByRole('tab', { name: /Space 2$/ })).toBeInTheDocument()
  })

  it('creates, cycles and closes spaces from the keyboard', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: 't', ctrlKey: true, altKey: true })
    expect(screen.getByRole('tab', { name: /Space 2$/ })).toHaveAttribute('aria-selected', 'true')
    expect(screen.getByRole('tab', { name: /Space 1$/ })).toHaveAttribute('aria-selected', 'false')

    fireEvent.keyDown(window, { key: 'PageUp', ctrlKey: true })
    expect(screen.getByRole('tab', { name: /Space 1$/ })).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(window, { key: 'PageDown', ctrlKey: true })
    expect(screen.getByRole('tab', { name: /Space 2$/ })).toHaveAttribute('aria-selected', 'true')

    fireEvent.keyDown(window, { key: 'w', ctrlKey: true, altKey: true })
    await vi.waitFor(() => {
      expect(screen.queryByRole('tab', { name: /Space 2$/ })).not.toBeInTheDocument()
    })
    // One space needs no strip.
    expect(screen.queryByRole('tab', { name: /Space 1$/ })).not.toBeInTheDocument()
  })

  it('switches spaces on a two-finger trackpad swipe', async () => {
    render(<App />)
    await screen.findByText('Alpha', {}, { timeout: 10_000 })

    fireEvent.click(screen.getByRole('button', { name: 'New space' }))
    expect(screen.getByRole('tab', { name: /Space 2$/ })).toHaveAttribute('aria-selected', 'true')

    // A leftward scroll is the previous tab, the browser reading of the gesture.
    fireEvent.wheel(window, { deltaX: -200, deltaY: 0 })
    await vi.waitFor(() => {
      expect(screen.getByRole('tab', { name: /Space 1$/ })).toHaveAttribute('aria-selected', 'true')
    })
  })
})

describe('Starting a session with no project yet', () => {
  beforeEach(() => {
    splitLayoutActions.reset()
    resetTerminalDock()
    invokeMock.mockReset()
    rpcMocks.subscribe.mockReset()
    rpcMocks.subscribe.mockImplementation(() => () => undefined)
    localStorage.clear()
    let opened = false
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          return []
        case 'project.list':
          return opened
            ? [{ id: 'proj-new', name: 'Ari', path: 'C:\\work\\ari', open: true, status: 'ok' }]
            : []
        case 'dialog.pickFolder':
          return { path: 'C:\\work\\ari' }
        case 'project.discover':
          return { projects: [], truncated: false, warnings: [] }
        case 'project.place':
          return { parent: 'C:\\work', path: 'C:\\work\\ari', folder: 'ari', taken: null }
        case 'project.create':
          opened = true
          return { projectId: 'proj-new', name: 'Ari', path: 'C:\\work\\ari', created: true }
        case 'project.open':
          opened = true
          return { id: 'proj-new', name: 'Ari', path: 'C:\\work\\ari' }
        case 'session.create':
          return { sessionId: 'sess_new' }
        case 'providers.detect':
        case 'providers.models':
        case 'endpoints.list':
          return []
        case 'files.index':
          return { paths: [] }
        case 'session.load':
          return { session: null, activeTurnId: null }
        case 'terminal.kill':
          return { killed: true }
        case 'terminal.create':
          return { created: true }
        case 'terminal.resize':
          return { resized: true }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('lands on the start page of a folder added from the New project popup', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'Execution machine' }, { timeout: 10_000 })

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const popup = await screen.findByRole('dialog', { name: 'New project' })
    fireEvent.click(within(popup).getByRole('option', { name: 'Choose a folder…' }))
    expect(await screen.findByTitle('Change project', {}, { timeout: 10_000 })).toHaveTextContent(
      'Ari?',
    )
    await sendProjectDraft()

    await vi.waitFor(
      () => {
        expect(invokeMock).toHaveBeenCalledWith('project.open', { path: 'C:\\work\\ari' })
        expect(invokeMock).toHaveBeenCalledWith(
          'session.create',
          expect.objectContaining({ projectId: 'proj-new' }),
        )
      },
      { timeout: 10_000 },
    )
  })

  it('stays in the New project popup when the folder picker is cancelled', async () => {
    const base = invokeMock.getMockImplementation()!
    invokeMock.mockImplementation(async (method, params) =>
      method === 'dialog.pickFolder' ? { path: null } : base(method, params),
    )
    render(<App />)
    await screen.findByRole('button', { name: 'Execution machine' }, { timeout: 10_000 })

    fireEvent.click(screen.getByRole('button', { name: 'New project' }))
    const popup = await screen.findByRole('dialog', { name: 'New project' })
    fireEvent.click(within(popup).getByRole('option', { name: 'Choose a folder…' }))
    await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('dialog.pickFolder', {}))
    expect(popup).toBeInTheDocument()
    expect(invokeMock.mock.calls.some(([method]) => method === 'project.open')).toBe(false)
  })

  it('opens separate terminals from an empty split with no session or project', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'Execution machine' }, { timeout: 10_000 })

    // The first pane has the composer; the two beside it are empty.
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    fireEvent.keyDown(window, { key: '\\', ctrlKey: true })
    const [first, second] = screen.getAllByRole('region', { name: 'Empty pane' })
    const open = within(first!).getByRole('button', { name: 'Open terminal' })
    await vi.waitFor(() => expect(open).toBeEnabled())
    fireEvent.click(open)
    fireEvent.contextMenu(second!, { clientX: 60, clientY: 60 })
    fireEvent.click(screen.getByRole('menuitem', { name: 'Open terminal' }))

    await vi.waitFor(() => {
      const creates = invokeMock.mock.calls.filter(([method]) => method === 'terminal.create')
      expect(creates).toHaveLength(2)
      for (const [, params] of creates) expect(params).toMatchObject({ cwd: null })
      expect(creates[0]?.[1]).not.toEqual(creates[1]?.[1])
    })
    expect(invokeMock).not.toHaveBeenCalledWith('session.create', expect.anything())
    expect(invokeMock).not.toHaveBeenCalledWith('session.workspace', expect.anything())
  })

  it('moves a shell to the terminal dock and keeps its identity', async () => {
    const id = openTerminalTab({ title: 'Park this shell', cwd: null })
    splitLayoutActions.assignTerminal(splitLayoutSnapshot().focusedPaneId, id)
    render(<App />)

    const pane = await screen.findByRole('region', { name: 'Park this shell' })
    fireEvent.click(within(pane).getByRole('button', { name: 'Terminal pane actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Move to dock' }))

    const dock = await screen.findByRole('complementary', { name: 'Terminal' })
    expect(within(dock).getByRole('button', { name: 'Park this shell' })).toHaveAttribute(
      'aria-pressed',
      'true',
    )
    expect(screen.queryByRole('region', { name: 'Park this shell' })).not.toBeInTheDocument()
    expect(terminalDockState().tabs.map((tab) => tab.id)).toEqual([id])
    expect(invokeMock).not.toHaveBeenCalledWith('terminal.kill', expect.anything())
  })

  it('restarts an exited shell in place after shutdown and terminates its replacement', async () => {
    const id = openTerminalTab({ title: 'Test shell', cwd: null })
    const paneId = splitLayoutSnapshot().focusedPaneId
    splitLayoutActions.assignTerminal(paneId, id)
    const base = invokeMock.getMockImplementation()!
    let finishKill!: () => void
    const shutdown = new Promise<void>((resolve) => {
      finishKill = resolve
    })
    invokeMock.mockImplementation(async (method, params) => {
      if (method === 'terminal.kill' && (params as { id: string }).id === id) await shutdown
      return base(method, params)
    })
    render(<App />)
    await screen.findByRole('region', { name: 'Test shell' })
    const subscriptions = rpcMocks.subscribe.mock.calls as unknown as [
      string,
      { id?: string },
      (event: unknown) => void,
    ][]
    const subscription = await vi.waitFor(() => {
      const active = subscriptions.find(
        ([name, params]) => name === 'terminal.data' && params.id === id,
      )
      expect(active).toBeDefined()
      return active!
    })
    act(() => subscription[2]({ id, data: '', exited: true }))
    expect(await screen.findByText('Shell exited.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Restart terminal' }))
    expect(invokeMock).toHaveBeenCalledWith('terminal.kill', { id })
    expect(screen.getByRole('button', { name: 'Restart terminal' })).toBeDisabled()
    expect(terminalDockState().tabs.map((tab) => tab.id)).toEqual([id])

    await act(async () => finishKill())
    const replacement = terminalDockState().tabs[0]!.id
    expect(replacement).not.toBe(id)
    expect(invokeMock).toHaveBeenCalledWith('terminal.create', { id: replacement, cwd: null })
    expect(splitLayoutSnapshot().focusedPaneId).toBe(paneId)
    expect(screen.queryByText('Shell exited.')).not.toBeInTheDocument()

    const restartedPane = screen.getByRole('region', { name: 'Test shell' })
    fireEvent.click(within(restartedPane).getByRole('button', { name: 'Terminal pane actions' }))
    fireEvent.click(screen.getByRole('menuitem', { name: 'Terminate terminal' }))
    expect(
      await screen.findByRole('button', { name: /^(Start a new session|Execution machine)$/ }),
    ).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledWith('terminal.kill', { id: replacement })
    expect(terminalDockState().tabs).toHaveLength(0)
  })

  it('lets the user clear a pane whose saved terminal is missing', async () => {
    splitLayoutActions.assignTerminal(splitLayoutSnapshot().focusedPaneId, 'term_missing')
    render(<App />)

    expect(await screen.findByText('This terminal is no longer available.')).toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Clear pane' }))
    expect(
      await screen.findByRole('button', { name: /^(Start a new session|Execution machine)$/ }),
    ).toBeInTheDocument()
    expect(invokeMock).not.toHaveBeenCalledWith('terminal.create', expect.anything())
  })

  it('opens the terminal dock when no project is registered', async () => {
    render(<App />)
    await screen.findByRole('button', { name: 'Execution machine' }, { timeout: 10_000 })

    fireEvent.keyDown(window, { key: '`', ctrlKey: true })

    const rail = await screen.findByRole('complementary', { name: 'Terminal' })
    expect(await within(rail).findByRole('button', { name: 'Ari Terminal' })).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledWith(
      'terminal.create',
      expect.objectContaining({ cwd: null }),
    )
  })

  it('opens an added account’s sign-in terminal with no registered project', async () => {
    const user = userEvent.setup()
    const base = invokeMock.getMockImplementation()!
    const defaultAccount: ProviderAccountRow = {
      id: 'default',
      label: 'Default',
      active: true,
      isDefault: true,
      identity: { signedIn: true, email: null, plan: null },
    }
    const work: ProviderAccountRow = {
      id: 'work',
      label: 'Work',
      active: false,
      isDefault: false,
      identity: { signedIn: false, email: null, plan: null },
    }
    const terminalId = 'setup_work'
    invokeMock.mockImplementation(async (method, params) => {
      switch (method) {
        case 'settings.get':
          return settingsSchema.parse({ version: 1 })
        case 'providers.detect':
          return [
            {
              kind: 'claude',
              enabled: true,
              installed: true,
              binaryPath: 'C:\\cli\\claude.exe',
              version: '2.1.0',
              authStatus: 'authenticated',
            },
          ]
        case 'providers.accounts':
          return { supported: true, accounts: [defaultAccount] }
        case 'providers.accounts.add':
          return { supported: true, accounts: [defaultAccount, work] }
        case 'providers.accounts.signIn':
          return { ok: true, id: terminalId, title: 'Work sign-in', cwd: 'C:\\Users\\tester' }
        case 'terminal.resize':
          return { resized: true }
        default:
          return base(method, params)
      }
    })

    render(<App />)
    await screen.findByRole('button', { name: 'Execution machine' }, { timeout: 10_000 })
    fireEvent.keyDown(window, { key: 'k', ctrlKey: true })
    await user.click(await screen.findByRole('option', { name: /Go to Settings/ }))
    const sections = await screen.findByRole('navigation', { name: 'Settings sections' })
    await user.click(within(sections).getByRole('button', { name: 'Providers' }))
    await user.click(await screen.findByRole('button', { name: /^Claude,/ }))
    await user.click(await screen.findByRole('button', { name: 'Add account' }))
    await user.type(screen.getByLabelText('Account name'), 'Work{Enter}')

    const rail = await screen.findByRole('complementary', { name: 'Terminal' })
    expect(await within(rail).findByRole('button', { name: 'Work sign-in' })).toBeInTheDocument()
    expect(invokeMock).toHaveBeenCalledWith('providers.accounts.signIn', {
      kind: 'claude',
      id: 'work',
    })
    expect(rpcMocks.subscribe).toHaveBeenCalledWith(
      'terminal.data',
      { id: terminalId },
      expect.any(Function),
    )
    expect(invokeMock).not.toHaveBeenCalledWith('terminal.create', expect.anything())
    expect(invokeMock).not.toHaveBeenCalledWith('terminal.write', expect.anything())
  })
})

describe('Project session import flow', () => {
  beforeEach(() => {
    splitLayoutActions.reset()
    invokeMock.mockReset()
    rpcMocks.subscribe.mockReset()
    rpcMocks.subscribe.mockImplementation(() => () => undefined)
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: '/Users/tester' }
        case 'session.list':
          return []
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
        case 'providers.models':
        case 'endpoints.list':
          return []
        case 'files.index':
          return { paths: [] }
        case 'sessions.importable':
          return [
            {
              kind: 'pi',
              id: 'pi-1',
              candidateId: 'candidate-one',
              cwd: '/projects/ari',
              title: 'Imported chat',
              startedAt: 1,
              updatedAt: 2,
              messageCount: 1,
              imported: false,
            },
          ]
        case 'sessions.import':
          return { ok: true, sessionId: 'sess_imported', title: 'Imported chat', messageCount: 1 }
        case 'session.load':
          return { session: null, activeTurnId: null }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  it('opens the project import modal and selects the imported Ari chat', async () => {
    const user = userEvent.setup()
    render(<App />)
    const project = await screen.findByRole('button', { name: 'Ari0' }, { timeout: 10_000 })

    await user.pointer({ keys: '[MouseRight]', target: project })
    await user.click(screen.getByRole('menuitem', { name: 'Import' }))
    await user.click(screen.getByRole('button', { name: /Pi/ }))
    await user.click(await screen.findByRole('button', { name: 'Import Imported chat' }))

    await vi.waitFor(() => {
      expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_imported' })
    })
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument()
  })
})

describe('Shell live sidebar feed', () => {
  const NOW = Date.now()
  let listCalls: number

  /** Callbacks the Shell (and any child) registered for session.events. */
  const sessionFeedHandlers = (): Array<(payload: unknown) => void> =>
    (
      rpcMocks.subscribe.mock.calls as unknown as Array<
        [string, Record<string, unknown>, (payload: unknown) => void]
      >
    )
      .filter(([name]) => name === 'session.events')
      .map(([, , onEvent]) => onEvent)

  beforeEach(() => {
    splitLayoutActions.reset()
    invokeMock.mockReset()
    rpcMocks.subscribe.mockReset()
    rpcMocks.subscribe.mockImplementation(() => () => undefined)
    listCalls = 0
    invokeMock.mockImplementation(async (method) => {
      switch (method) {
        case 'ping':
          return 'pong'
        case 'app.info':
          return { homeDir: 'C:\\Users\\tester' }
        case 'session.list':
          listCalls++
          return listCalls === 1
            ? [
                {
                  id: 'sess_alpha',
                  projectId: 'proj-ari',
                  title: 'New session',
                  updatedAt: NOW - 60_000,
                  messageCount: 0,
                },
              ]
            : [
                {
                  id: 'sess_alpha',
                  projectId: 'proj-ari',
                  title: 'Fixed the build',
                  updatedAt: NOW - 1_000,
                  messageCount: 2,
                },
              ]
        case 'session.create':
          return { sessionId: 'sess_new' }
        case 'command.dispatch':
          return { accepted: true }
        case 'project.list':
          return [{ id: 'proj-ari', name: 'Ari', path: '/projects/ari', status: 'ok', open: true }]
        case 'providers.detect':
          return []
        case 'providers.models':
          return []
        case 'files.index':
          return { paths: [] }
        case 'endpoints.list':
          return []
        case 'session.load':
          return { session: null, activeTurnId: null }
        default:
          throw new Error(`unexpected method: ${String(method)}`)
      }
    })
  })

  afterEach(() => {
    vi.clearAllMocks()
  })

  it('refetches the list when a user message lands', async () => {
    render(<App />)
    await vi.waitFor(() => expect(sessionFeedHandlers()).not.toHaveLength(0))

    for (const onEvent of sessionFeedHandlers()) {
      onEvent({
        sessionId: 'sess_alpha',
        event: {
          seq: 2,
          at: Date.now(),
          sessionId: 'sess_alpha',
          type: 'user.message.added',
          message: { id: 'msg_1' },
        },
      })
    }
    // Wait for the refetch to be *committed*, not merely requested. The
    // second summary carries the new title, so its row proves the commit.
    await vi.waitFor(() => expect(screen.getAllByText('Fixed the build')).not.toHaveLength(0), {
      timeout: 3_000,
    })
    expect(listCalls).toBeGreaterThanOrEqual(2)
  })

  it('starts a new session on the model and level last used for its project', async () => {
    localStorage.setItem(
      'ari.composer.last-pick',
      JSON.stringify({ driverKind: 'codex', modelId: 'gpt-6.1-sol', effort: 'low' }),
    )
    const projectId = 'checkout:["local","proj-ari"]'
    rememberProjectModel(
      projectId,
      { driverKind: 'claude', modelId: 'opus', effort: 'xhigh' },
      undefined,
      true,
    )
    rememberProjectModel(
      'another-project',
      { driverKind: 'claude', modelId: 'kept-model', effort: 'low' },
      undefined,
      true,
    )
    listCalls = 1 // skip the pristine row so the click has to create
    try {
      render(<App />)
      await vi.waitFor(() => expect(screen.getAllByText('Fixed the build')).not.toHaveLength(0))
      fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
      const menu = await screen.findByRole('dialog', { name: 'New session' })
      fireEvent.click(within(menu).getByRole('option', { name: 'Ari' }))
      await sendProjectDraft()
      await vi.waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith(
          'session.create',
          expect.objectContaining({ driverKind: 'claude', modelId: 'opus', effort: 'xhigh' }),
        ),
      )
    } finally {
      localStorage.removeItem('ari.composer.last-pick')
      localStorage.removeItem(`ari.composer.project-models:${projectId}`)
      localStorage.removeItem('ari.composer.project-models:another-project')
    }
  })

  it('starts a fresh lead session on request even when an empty chat exists', async () => {
    render(<App />)
    // The first list call carries an older empty session.
    await vi.waitFor(() => expect(screen.getAllByText('New session')).not.toHaveLength(0))
    // The sidebar's own "New session" button satisfies the wait above before
    // `project.list` lands, and Mod+N with no projects opens the folder picker
    // instead of the menu.
    await act(async () => {
      await Promise.allSettled(invokeMock.mock.results.map((result) => result.value as unknown))
    })

    fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
    const menu = await screen.findByRole('dialog', { name: 'New session' })
    fireEvent.click(
      within(within(menu).getByRole('option', { name: 'Ari' })).getByRole('button', {
        name: 'Lead session in Ari',
      }),
    )
    await sendProjectDraft()

    await vi.waitFor(() =>
      expect(invokeMock).toHaveBeenCalledWith(
        'session.create',
        expect.objectContaining({ projectId: 'proj-ari', lead: true }),
      ),
    )
    expect(
      invokeMock.mock.calls.some(
        ([method, params]) =>
          method === 'command.dispatch' &&
          (params as { command?: { type?: string } })?.command?.type === 'session.update',
      ),
    ).toBe(false)
  })

  describe('with fresh default permissions', () => {
    beforeEach(() => {
      const base = invokeMock.getMockImplementation()
      invokeMock.mockImplementation(async (method, params) => {
        if (method === 'settings.get') return settingsSchema.parse({ version: 1 })
        if (method === 'command.dispatch') return { accepted: true }
        if (method === 'session.workspace') return { path: '/projects/ari' }
        return base?.(method, params)
      })
    })

    /** Several hooks load settings; every one of them must have landed. */
    const settingsLoaded = async (): Promise<void> => {
      await vi.waitFor(() => expect(invokeMock).toHaveBeenCalledWith('settings.get'))
      await act(async () => {
        await Promise.allSettled(
          invokeMock.mock.results.map((result) => result.value as Promise<unknown>),
        )
      })
    }

    const startSessionInAri = async (): Promise<void> => {
      fireEvent.keyDown(window, { key: 'n', ctrlKey: true })
      const menu = await screen.findByRole('dialog', { name: 'New session' })
      fireEvent.click(within(menu).getByRole('option', { name: 'Ari' }))
      await sendProjectDraft()
    }

    it('applies that mode to a fresh session while leaving the older empty session alone', async () => {
      render(<App />)
      await vi.waitFor(() => expect(screen.getAllByText('New session')).not.toHaveLength(0))
      await settingsLoaded()

      await startSessionInAri()

      await vi.waitFor(() => {
        expect(invokeMock).toHaveBeenCalledWith(
          'session.create',
          expect.objectContaining({ projectId: 'proj-ari', permissionMode: 'full' }),
        )
        expect(invokeMock).toHaveBeenCalledWith('command.dispatch', {
          command: {
            type: 'turn.start',
            sessionId: 'sess_new',
            text: 'Test draft first prompt',
            attachments: [],
          },
        })
      })
      expect(
        invokeMock.mock.calls.some(
          ([method, params]) =>
            method === 'command.dispatch' &&
            (params as { command?: { type?: string } })?.command?.type === 'session.update',
        ),
      ).toBe(false)
      await vi.waitFor(() =>
        expect(invokeMock).toHaveBeenCalledWith('session.load', { sessionId: 'sess_new' }),
      )
      const created = invokeMock.mock.calls.findIndex(([method]) => method === 'session.create')
      const sent = invokeMock.mock.calls.findIndex(([method]) => method === 'command.dispatch')
      const loaded = invokeMock.mock.calls.findIndex(
        ([method, params]) =>
          method === 'session.load' && (params as { sessionId?: string })?.sessionId === 'sess_new',
      )
      expect(created).toBeLessThan(sent)
      expect(sent).toBeLessThan(loaded)
    })
  })

  it('does not refetch on streaming deltas', async () => {
    render(<App />)
    await vi.waitFor(() => expect(sessionFeedHandlers()).not.toHaveLength(0))
    await vi.waitFor(() => expect(listCalls).toBe(1))

    for (const onEvent of sessionFeedHandlers()) {
      onEvent({
        sessionId: 'sess_alpha',
        event: {
          seq: 4,
          at: Date.now(),
          sessionId: 'sess_alpha',
          type: 'assistant.parts.appended',
          parts: [],
        },
      })
    }
    await new Promise((resolve) => setTimeout(resolve, 350))

    expect(listCalls).toBe(1)
  })
})
