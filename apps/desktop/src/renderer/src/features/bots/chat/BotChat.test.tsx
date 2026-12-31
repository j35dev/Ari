import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { Message } from '@ari/contracts/message'
import { routineFixture, viewFixture } from '../test-fixtures'
import { resetBotsStore } from '../bots-store'
import { BotChat } from './BotChat'
import type * as ChatItems from './chat-items'

const { subscribe, invoke, passes } = vi.hoisted(() => ({
  subscribe: vi.fn(),
  invoke: vi.fn(),
  passes: { count: 0 },
}))
vi.mock('../../../lib/rpc', () => ({ rpc: { subscribe, invoke } }))
vi.mock('../../composer/SpeechButton', () => ({ SpeechButton: () => null }))
vi.mock('./chat-items', async (original) => {
  const actual = await original<typeof ChatItems>()
  return {
    ...actual,
    chatItems: (...args: Parameters<typeof actual.chatItems>) => {
      passes.count++
      return actual.chatItems(...args)
    },
  }
})

/** Placeholders wait here until a test scrolls one near. */
const observed = new Set<Element>()
let near: (element: Element) => void = () => undefined
class FakeObserver {
  constructor(callback: (entries: Partial<IntersectionObserverEntry>[]) => void) {
    near = (target) => callback([{ target, isIntersecting: true }])
  }
  observe(element: Element): void {
    observed.add(element)
  }
  unobserve(element: Element): void {
    observed.delete(element)
  }
  disconnect(): void {
    observed.clear()
  }
}

let sessions = 0
let sessionId = ''
let receive: (frame: unknown) => void = () => undefined

const TURNS = 60
function saved(): Message[] {
  return Array.from({ length: TURNS }, (_, turn) =>
    (['user', 'assistant'] as const).map((role) => ({
      id: `${role}-${String(turn)}`,
      sessionId,
      turnId: `t${String(turn)}`,
      role,
      parts: [{ type: 'text' as const, text: `${role} ${String(turn)} ${'word '.repeat(150)}` }],
      createdAt: turn * 1000,
    })),
  ).flat()
}

/** The whole chat as main sends it: the saved messages with their turns, then the end. */
function replay(liveTurnId: string | null = null, newestTurns = TURNS): void {
  const controls = Array.from({ length: TURNS }, (_, turn) =>
    [
      { type: 'turn.started' },
      { type: 'turn.settled', stopReason: turn === TURNS - 1 ? 'interrupted' : 'completed' },
    ].map((event, index) => ({
      json: JSON.stringify({
        ...event,
        sessionId,
        turnId: `t${String(turn)}`,
        seq: turn * 4 + index * 3 + 1,
        at: turn * 1000 + index,
      }),
      anchor: null,
    })),
  ).flat()
  act(() => {
    receive({
      sessionId,
      replay: true,
      snapshot: {
        seq: TURNS * 4,
        messages: saved()
          .slice(-2 * newestTurns)
          .map((message) => JSON.stringify(message)),
        controls: [...controls, ...spawned()],
      },
      ...(newestTurns < TURNS ? { earlierFollows: true } : {}),
    })
    receive({ sessionId, replayDone: true, replayOutcome: 'complete', liveTurnId })
  })
}

/** A session the bot started in the chat's third turn. */
const spawned = () => [
  {
    json: JSON.stringify({
      type: 'child.session.spawned',
      sessionId,
      seq: 10,
      at: 2000,
      childSessionId: 'sess_child',
      title: 'Release notes',
    }),
    anchor: JSON.stringify({ messageId: 'assistant-2', parts: 1 }),
  },
]
/** The older messages, which main sends once the newest had time to draw. */
const older = (newestTurns: number) =>
  act(() =>
    receive({
      sessionId,
      replay: true,
      earlierSaved: saved()
        .slice(0, -2 * newestTurns)
        .map((message) => JSON.stringify(message)),
    }),
  )

const chat = (patch: Parameters<typeof viewFixture>[0] = {}) => {
  const view = viewFixture(patch, { sessionId })
  return (
    <BotChat
      view={view}
      // Every poll answers with new objects.
      bots={[view, viewFixture({}, { id: 'bot_other', name: 'Forge', sessionId: 'sess_other' })]}
      panelOpen={false}
      projectNameOf={() => null}
      onOpenSession={() => undefined}
      onOpenProfile={() => undefined}
    />
  )
}
const drawn = (container: HTMLElement) => container.querySelectorAll('[data-from]').length
const settle = () => act(async () => undefined)

beforeEach(() => {
  resetBotsStore()
  sessionId = `sess_open_${String(++sessions)}`
  passes.count = 0
  observed.clear()
  vi.stubGlobal('IntersectionObserver', FakeObserver)
  subscribe.mockReset()
  subscribe.mockImplementation((_name, _params, onEvent: (frame: unknown) => void) => {
    receive = onEvent
    return () => undefined
  })
  invoke.mockReset()
  invoke.mockImplementation((method: string) =>
    Promise.resolve(method === 'bots.routines.list' ? [routineFixture()] : []),
  )
})
afterEach(() => vi.unstubAllGlobals())

describe('opening a long bot chat', () => {
  it('draws the newest messages in one pass, and older ones as the reader nears them', async () => {
    const { container } = render(chat())
    await settle()
    passes.count = 0
    replay()
    expect(passes.count).toBe(1)
    expect(screen.getByText(/^assistant 59 /)).toBeInTheDocument()
    expect(screen.queryByText(/^assistant 0 /)).not.toBeInTheDocument()
    expect(drawn(container)).toBeLessThan(TURNS)

    const oldest = container.querySelector('[data-lazy-row]')!
    expect(observed).toContain(oldest)
    // Its place is held, so the scroll bar and the reader's position stay right.
    expect(parseFloat((oldest as HTMLElement).style.height)).toBeGreaterThan(40)
    act(() => near(oldest))
    expect(screen.getByText(/^user 0 /)).toBeInTheDocument()
  })

  it('shows a chat visited before at once, with how its turns ended', async () => {
    const first = render(chat())
    replay()
    await settle()
    first.unmount()

    const { container } = render(chat())
    expect(screen.getByText(/^assistant 59 /)).toBeInTheDocument()
    expect(screen.getByText('Stopped')).toBeInTheDocument()
    const before = container.querySelector('.bot-chat-thread')!.innerHTML
    replay()
    await settle()
    expect(container.querySelector('.bot-chat-thread')!.innerHTML).toBe(before)
  })

  it('puts older messages above the newest without redrawing or misplacing anything', async () => {
    const { container } = render(chat())
    await settle()
    replay(null, 10)
    const newest = screen.getByText(/^assistant 59 /)
    const rows = () => container.querySelectorAll('.bot-chat-thread > *').length
    expect(rows()).toBe(20)
    // It was started among the messages still to come, so it is not shown at the end.
    expect(screen.queryByText('Release notes')).not.toBeInTheDocument()

    older(10)
    expect(rows()).toBe(2 * TURNS)
    expect(screen.getByText(/^assistant 59 /)).toBe(newest)
    const third = container.querySelectorAll('.bot-chat-thread > *')[5]!
    expect(third).toHaveAttribute('data-lazy-row')
    act(() => near(third))
    expect(container.querySelectorAll('.bot-chat-thread > *')[5]).toHaveTextContent('Release notes')
  })

  it('keeps what was typed and said while the older messages were on their way', async () => {
    render(chat())
    await settle()
    replay(null, 10)
    act(() =>
      receive({
        sessionId,
        event: {
          type: 'assistant.parts.appended',
          sessionId,
          seq: 5000,
          at: 5000,
          messageId: 'fresh',
          parts: [{ type: 'text', text: 'Said meanwhile.' }],
        },
      }),
    )
    older(10)
    expect(screen.getByText('Said meanwhile.')).toBeInTheDocument()
    expect(screen.getAllByText(/^assistant 59 /)).toHaveLength(1)
  })

  it('never shows a remembered chat as running until its own session says so', async () => {
    const first = render(chat())
    replay('t59')
    await settle()
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument()
    first.unmount()

    render(chat())
    expect(screen.queryByRole('button', { name: /stop/i })).not.toBeInTheDocument()
    replay('t59')
    expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument()
  })

  it('does not work the thread out again when a poll brings the same bots', async () => {
    const { rerender } = render(chat())
    replay()
    await settle()
    passes.count = 0
    rerender(chat())
    rerender(chat({ line: 'Something else' }))
    expect(passes.count).toBe(0)
  })

  it('reads the roster again as soon as a run starts or ends in the open chat', async () => {
    render(chat())
    replay()
    await settle()
    const reads = () => invoke.mock.calls.filter(([method]) => method === 'bots.list').length
    const before = reads()
    const live = (seq: number, event: object) =>
      act(async () => receive({ sessionId, event: { sessionId, seq, at: seq, ...event } }))
    await live(1001, { type: 'turn.started', turnId: 'now' })
    expect(reads()).toBe(before + 1)
    await live(1002, { type: 'turn.settled', turnId: 'now', stopReason: 'completed' })
    expect(reads()).toBe(before + 2)
  })

  it('keeps the reader’s place when a reply arrives further down', () => {
    const { container } = render(chat())
    replay()
    const viewport = container.querySelector<HTMLElement>('.bot-chat-viewport')!
    Object.defineProperty(viewport, 'scrollHeight', { value: 9000, configurable: true })
    Object.defineProperty(viewport, 'clientHeight', { value: 600, configurable: true })
    viewport.scrollTop = 8400
    fireEvent.scroll(viewport)
    viewport.scrollTop = 3000
    fireEvent.scroll(viewport)
    act(() =>
      receive({
        sessionId,
        event: {
          type: 'user.message.added',
          sessionId,
          seq: 2000,
          at: 2000,
          message: { ...saved()[0], id: 'late', turnId: 'late' },
        },
      }),
    )
    expect(viewport.scrollTop).toBe(3000)
  })
})
