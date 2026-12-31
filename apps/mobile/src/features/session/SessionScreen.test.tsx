// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { RemoteModelCatalog } from '@ari/contracts/remote'
import { SessionScreen } from './SessionScreen'

/** A request takes no answer in the moment it appears. */
const arm = async (): Promise<void> => {
  await act(() => new Promise((resolve) => setTimeout(resolve, 480)))
}

const snapshot = {
  session: {
    id: 'sess_1',
    projectId: 'proj_1',
    title: 'Fix pairing',
    driverKind: 'codex',
    modelId: 'gpt',
    permissionMode: 'ask',
    effort: null as string | null,
    status: 'idle',
    createdAt: 1,
    updatedAt: 1,
  },
  summary: { id: 'sess_1', projectId: 'proj_1', title: 'Fix pairing', updatedAt: 1 },
  seq: 0,
  messages: [],
  pendingApprovals: [] as unknown[],
  pendingInputs: [] as unknown[],
}
const catalog: RemoteModelCatalog = {
  providers: [
    {
      driverKind: 'codex',
      available: true,
      models: [{ id: 'gpt', label: 'GPT' }],
      efforts: [
        { id: 'low', label: 'Low' },
        { id: 'high', label: 'High', current: true },
      ],
      modes: [],
    },
  ],
}
const app = vi.hoisted(() => ({
  origin: 'https://phone.test',
  connection: 'connected',
  projects: [{ id: 'proj_1', name: 'Ari' }],
  sessions: [] as { id: string; title: string }[],
  catalog: null as RemoteModelCatalog | null,
  managedComputerId: null,
  refresh: vi.fn(async () => {}),
  reconnect: vi.fn(async () => {}),
  session: {
    deviceId: 'phone',
    usable: true,
    supports: vi.fn((op: string) => op !== 'events.subscribe' && op !== 'models.efforts'),
    query: vi.fn<(op: string, params: unknown) => Promise<unknown>>(),
    send: vi.fn<(command: unknown) => Promise<unknown>>(),
  },
}))
vi.mock('../../lib/app-state', () => ({ useApp: () => app }))

beforeEach(() => {
  // jsdom lays nothing out, so it has no element scrolling to call.
  Element.prototype.scrollTo = vi.fn()
  sessionStorage.clear()
  app.catalog = catalog
  snapshot.session.status = 'idle'
  snapshot.pendingApprovals = []
  snapshot.pendingInputs = []
  app.session.query.mockResolvedValue(snapshot)
  app.session.send.mockResolvedValue({ ok: true })
})
afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

describe('session controls in the composer', () => {
  it('sets the effort the user picks on this session', async () => {
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Model: GPT, effort: High' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'Home' })
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'session.update',
        sessionId: 'sess_1',
        effort: 'low',
      }),
    )
  })

  it('sets the permission mode the user picks, even while the agent is working', async () => {
    snapshot.session.status = 'running'
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Permissions: Ask' }))
    fireEvent.click(screen.getByRole('button', { name: /^Full access/ }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'session.update',
        sessionId: 'sess_1',
        permissionMode: 'full',
      }),
    )
  })

  it('keeps the model locked while the agent is working', async () => {
    snapshot.session.status = 'running'
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Model: GPT/ }))
    expect(screen.getByText(/once this turn is done/)).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'GPT' })).toBeNull()
  })

  it('reports a refused change instead of pretending it applied', async () => {
    app.session.send.mockRejectedValue(new Error('this provider does not offer that effort level'))
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Model: GPT, effort: High' }))
    fireEvent.keyDown(screen.getByRole('slider', { name: 'Effort' }), { key: 'Home' })
    expect((await screen.findByRole('alert')).textContent).toContain('does not offer that effort')
  })
})

describe('Send on a message nothing will send by itself', () => {
  const ops = () =>
    app.session.send.mock.calls.map(([command]) => {
      const { op, text } = command as { op: string; text?: string }
      return [op, text]
    })
  const left = (extra: object) =>
    app.session.query.mockResolvedValue({
      ...snapshot,
      ...extra,
    })

  it('sends it anew on an older desktop, which cannot start what it queued', async () => {
    left({ queuedMessages: [{ text: 'left over', attachments: [] }] })
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    await waitFor(() =>
      expect(ops()).toEqual([
        ['session.dequeue', 'left over'],
        ['session.prompt', 'left over'],
      ]),
    )
  })

  it('leaves it to a desktop that knows it was not sent', async () => {
    left({
      queuedMessages: [],
      unsentMessages: [{ id: 'msg_1', text: 'unread', attachments: [], delivery: 'stopped' }],
    })
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Send' }))
    await waitFor(() => expect(ops()).toEqual([['session.steer.attachments', 'unread']]))
  })
})

describe('when the agent is waiting on the user', () => {
  const approval = {
    approvalId: 'ap_1',
    toolName: 'Bash',
    summaryJson: JSON.stringify({ command: 'pnpm verify' }),
    options: [
      { optionId: 'once', name: 'Allow once', kind: 'allow_once' },
      { optionId: 'no', name: 'Deny', kind: 'reject_once' },
    ],
  }

  it('puts the request where the composer was, and sends back the choice', async () => {
    snapshot.session.status = 'waiting-approval'
    snapshot.pendingApprovals = [approval]
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Run this command?' })).toBeTruthy()
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull()
    await arm()
    fireEvent.click(screen.getByRole('button', { name: 'Allow once' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'approval.respond',
        sessionId: 'sess_1',
        approvalId: 'ap_1',
        optionId: 'once',
      }),
    )
  })

  it('sends back the answer to a question', async () => {
    snapshot.pendingInputs = [{ inputId: 'in_1', prompt: 'Which branch?', choicesJson: null }]
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.change(await screen.findByRole('textbox', { name: 'Your answer' }), {
      target: { value: 'main' },
    })
    await arm()
    fireEvent.click(screen.getByRole('button', { name: 'Send answer' }))
    await waitFor(() =>
      expect(app.session.send).toHaveBeenCalledWith({
        op: 'input.respond',
        sessionId: 'sess_1',
        inputId: 'in_1',
        value: 'main',
      }),
    )
  })
})

describe('the session header', () => {
  const views = (): Promise<HTMLElement> =>
    screen.findByRole('navigation', { name: 'Session views' })
  const view = async (name: string): Promise<HTMLElement> =>
    within(await views()).getByRole('button', { name })
  const words = async (): Promise<(string | null)[]> =>
    within(await views())
      .getAllByRole('button')
      .map((button) => button.textContent)

  it('keeps changes, files and the terminal one tap from the chat, and the rest in one menu', async () => {
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Fix pairing' })).toBeTruthy()
    expect(await words()).toEqual(['Chat', 'Changes', 'Files', 'Terminal'])
    fireEvent.click(await view('Changes'))
    expect((await view('Changes')).getAttribute('aria-pressed')).toBe('true')
    expect(screen.queryByRole('textbox', { name: 'Message the agent' })).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: 'Back to chat' }))
    expect(screen.getByRole('textbox', { name: 'Message the agent' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'More' }))
    expect(screen.getByRole('textbox', { name: 'Session name' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Archive' })).toBeTruthy()
  })

  it('leaves out what the computer cannot show', async () => {
    app.session.supports.mockImplementation((op) => op === 'session.prompt')
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    expect(await words()).toEqual(['Chat'])
    app.session.supports.mockImplementation(
      (op) => op !== 'events.subscribe' && op !== 'models.efforts',
    )
  })

  it('gives its rows to the conversation while reading down, and returns on the way up', async () => {
    const { container } = render(
      <SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />,
    )
    const list = (await view('Chat')).closest('nav')!
    const scroller = list.nextElementSibling as HTMLElement
    Object.defineProperties(scroller, {
      scrollHeight: { value: 4000 },
      clientHeight: { value: 600 },
    })
    const scrollTo = (top: number): void => {
      scroller.scrollTop = top
      fireEvent.scroll(scroller)
    }
    scrollTo(200)
    scrollTo(400)
    scrollTo(700)
    expect(container.querySelector('.is-reading')).toBeTruthy()
    expect(list.hasAttribute('inert')).toBe(true)
    scrollTo(500)
    expect(container.querySelector('.is-reading')).toBeNull()
  })

  it('leaves the page to a finger while a reply is written, until the end is reached again', async () => {
    let resized = (): void => undefined
    vi.stubGlobal(
      'ResizeObserver',
      class {
        constructor(told: () => void) {
          resized = told
        }
        observe(): void {}
        disconnect(): void {}
      },
    )
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    const scroller = (await view('Chat')).closest('nav')!.nextElementSibling as HTMLElement
    await screen.findByRole('heading', { name: 'What should we work on?' })
    let height = 4000
    Object.defineProperties(scroller, {
      scrollHeight: { get: () => height },
      clientHeight: { value: 600 },
    })
    const grow = (): void => {
      height += 80
      act(() => resized())
    }
    const dragTo = (top: number): void => {
      fireEvent.touchMove(scroller, { changedTouches: [{ identifier: 1 }] })
      scroller.scrollTop = top
      fireEvent.scroll(scroller)
    }
    grow()
    expect(scroller.scrollTop).toBe(height)
    scroller.scrollTop = height - 600
    fireEvent.scroll(scroller)
    const start = scroller.scrollTop
    fireEvent.touchStart(scroller, {
      touches: [{ identifier: 1 }],
      changedTouches: [{ identifier: 1 }],
    })
    // Slowly: never far from the end in one step, which is what used to pull the page back.
    for (let step = 1; step <= 5; step++) {
      dragTo(start - step * 8)
      grow()
      expect(scroller.scrollTop).toBe(start - step * 8)
    }
    fireEvent.touchEnd(scroller, { changedTouches: [{ identifier: 1 }] })
    expect(screen.getByRole('button', { name: 'Jump to latest messages' })).toBeTruthy()
    dragTo(height - 600)
    expect(screen.queryByRole('button', { name: 'Jump to latest messages' })).toBeNull()
    vi.unstubAllGlobals()
  })

  it('returns to where the chat was being read after a look at the changes', async () => {
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    const scroller = (await view('Chat')).closest('nav')!.nextElementSibling as HTMLElement
    await screen.findByRole('heading', { name: 'What should we work on?' })
    Object.defineProperties(scroller, {
      scrollHeight: { value: 4000 },
      clientHeight: { value: 600 },
    })
    for (const top of [3400, 1200]) {
      scroller.scrollTop = top
      fireEvent.scroll(scroller)
    }
    fireEvent.click(await view('Changes'))
    expect(scroller.scrollTop).toBe(0)
    fireEvent.click(await view('Chat'))
    expect(scroller.scrollTop).toBe(1200)
  })

  it('leaves the session from the chat', async () => {
    const onBack = vi.fn()
    render(<SessionScreen sessionId="sess_1" onBack={onBack} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: 'Back' }))
    expect(onBack).toHaveBeenCalledOnce()
  })
})

describe('computer ownership of an open workspace', () => {
  it('drops the old conversation and restores only the new computer’s draft with matching session IDs', async () => {
    const original = app.origin
    const next = 'https://second.tailnet.ts.net'
    sessionStorage.setItem(`ari.draft:${original}:phone:sess_1`, 'First computer draft')
    sessionStorage.setItem(`ari.draft:${next}:phone:sess_1`, 'Second computer draft')
    const { rerender } = render(
      <SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />,
    )
    expect(
      (await screen.findByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' }))
        .value,
    ).toBe('First computer draft')
    const query = app.session.query
    app.origin = next
    app.session.query = vi.fn().mockResolvedValue({
      ...snapshot,
      summary: { ...snapshot.summary, title: 'Second computer session' },
    })
    rerender(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    expect(await screen.findByRole('heading', { name: 'Second computer session' })).toBeTruthy()
    expect(
      screen.getByRole<HTMLTextAreaElement>('textbox', { name: 'Message the agent' }).value,
    ).toBe('Second computer draft')
    expect(sessionStorage.getItem(`ari.draft:${original}:phone:sess_1`)).toBe(
      'First computer draft',
    )
    app.origin = original
    app.session.query = query
  })
})

describe('delegated agents', () => {
  const task = (sessionId: string, title: string, fields: Record<string, unknown> = {}) => ({
    sessionId,
    parentSessionId: 'sess_1',
    title,
    role: 'research',
    driverKind: 'claude',
    modelId: null,
    workState: 'working',
    blockedOn: null,
    queuedMessages: 0,
    usage: { inputTokens: 0, outputTokens: 0, costUsd: null },
    latestTurn: null,
    report: null,
    reportTruncated: false,
    delivered: false,
    workspaceKind: 'project',
    branch: null,
    ...fields,
  })
  const done = task('child_done', 'Parser', {
    workState: 'result_available',
    latestTurn: { turnId: 't', stopReason: 'completed', settledAt: 1 },
    report: 'Parser fixed and tested.',
  })

  it('says how the delegated work is going and opens an agent from the sheet', async () => {
    app.session.query.mockResolvedValue({
      ...snapshot,
      tasks: [
        done,
        task('child_busy', 'Docs'),
        task('child_ask', 'Tests', { workState: 'blocked_on_user' }),
      ],
    })
    const onOpen = vi.fn()
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={onOpen} />)

    fireEvent.click(
      await screen.findByRole('button', {
        name: 'Delegated agents: 3 agents · 1 needs you · 1 working · 1 result ready',
      }),
    )
    // Its own turn is over, but the work is not: the header must not say "ready".
    expect(screen.getByText('Ari, 1 agent needs you')).toBeTruthy()
    expect(screen.getByText('Parser fixed and tested.')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Open Tests: Needs you' }))
    expect(onOpen).toHaveBeenCalledWith('child_ask')
  })

  /** A computer from before `session.stopChildren`. */
  const olderOps = (op: string): boolean =>
    !['events.subscribe', 'models.efforts', 'session.stopChildren'].includes(op)
  const onlyInterrupts = (): void => {
    app.session.supports.mockImplementation(olderOps)
  }
  afterEach(() => {
    app.session.supports.mockImplementation(
      (op) => op !== 'events.subscribe' && op !== 'models.efforts',
    )
  })

  it('stops every running agent in turn on an older desktop, and only those', async () => {
    onlyInterrupts()
    app.session.query.mockResolvedValue({
      ...snapshot,
      tasks: [
        done,
        task('child_busy', 'Docs'),
        task('child_ask', 'Tests', { workState: 'blocked_on_user' }),
      ],
    })
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    fireEvent.click(await screen.findByRole('button', { name: /^Delegated agents:/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Stop all agents' }))
    await waitFor(() =>
      expect(app.session.send.mock.calls.map(([command]) => command)).toEqual([
        { op: 'session.interrupt', sessionId: 'child_busy' },
        { op: 'session.interrupt', sessionId: 'child_ask' },
      ]),
    )
  })

  describe('sub-agents that outlive the reply', () => {
    const workers = [{ id: 'w1', label: 'Check every link' }]
    const openTray = async (): Promise<void> => {
      fireEvent.click(await screen.findByRole('button', { name: /^Delegated agents:/ }))
    }

    it('lists them, and stops them with everything else below the chat', async () => {
      app.session.query.mockResolvedValue({
        ...snapshot,
        tasks: [task('child_busy', 'Docs')],
        workers,
      })
      render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
      await openTray()
      expect(screen.getByText('Check every link')).toBeTruthy()
      expect(screen.getByText('Ari, 2 agents working')).toBeTruthy()
      fireEvent.click(screen.getByRole('button', { name: 'Stop all agents' }))
      await waitFor(() =>
        expect(app.session.send.mock.calls.map(([command]) => command)).toEqual([
          { op: 'session.stopChildren', sessionId: 'sess_1' },
        ]),
      )
    })

    it('leaves the reply’s own Stop first while one runs', async () => {
      app.session.query.mockResolvedValue({
        ...snapshot,
        session: { ...snapshot.session, status: 'running' },
        workers,
      })
      render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
      await openTray()
      expect(screen.getByText('Check every link')).toBeTruthy()
      expect(screen.queryByRole('button', { name: 'Stop all agents' })).toBeNull()
      expect(screen.getByText(/once the reply is done or stopped/)).toBeTruthy()
    })

    it('shows them without a Stop where the computer has none to offer', async () => {
      app.session.query.mockResolvedValue({ ...snapshot, workers })
      onlyInterrupts()
      render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
      await openTray()
      expect(screen.queryByRole('button', { name: 'Stop all agents' })).toBeNull()
    })
  })

  it('shows nothing extra for a session that delegated nothing, including on an older desktop', async () => {
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={vi.fn()} />)
    await screen.findByRole('heading', { name: 'Fix pairing' })
    expect(screen.queryByRole('button', { name: /^Delegated agents:/ })).toBeNull()
    expect(screen.queryByRole('button', { name: /^Open parent session/ })).toBeNull()
    expect(screen.getByText('Ari, Ready')).toBeTruthy()
  })

  it('links a delegated agent back to the session it works for', async () => {
    app.session.query.mockResolvedValue({
      ...snapshot,
      parent: { id: 'sess_lead', title: 'Ship settings' },
    })
    const onOpen = vi.fn()
    render(<SessionScreen sessionId="sess_1" onBack={vi.fn()} onForked={onOpen} />)
    fireEvent.click(
      await screen.findByRole('button', { name: 'Open parent session: Ship settings' }),
    )
    expect(onOpen).toHaveBeenCalledWith('sess_lead')
  })
})
