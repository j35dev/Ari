import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Command } from '@ari/contracts/commands'
import { botFixture } from '../test-fixtures'
import { BotComposer } from './BotComposer'
import { BotThread } from './BotThread'
import { chatItems } from './chat-items'
import { useBotSession } from './use-bot-session'

const { subscribe, invoke } = vi.hoisted(() => ({ subscribe: vi.fn(), invoke: vi.fn() }))
vi.mock('../../../lib/rpc', () => ({ rpc: { subscribe, invoke } }))
vi.mock('../../composer/SpeechButton', () => ({ SpeechButton: () => null }))

beforeEach(() => {
  invoke.mockReset()
  invoke.mockResolvedValue({ accepted: true })
  vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
  vi.stubGlobal('matchMedia', () => ({ matches: false }))
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

function advance(ms: number): void {
  act(() => vi.advanceTimersByTime(ms))
}

function mount(sessionId: string) {
  const bot = botFixture({ sessionId })
  const turnId = 'turn-stream'
  let receive: (frame: unknown) => void = () => {
    throw new Error('The bot is not subscribed.')
  }
  let seq = 0
  subscribe.mockImplementation((_name, _params, onEvent: (frame: unknown) => void) => {
    receive = onEvent
    return () => undefined
  })

  function Thread() {
    const session = useBotSession(sessionId)
    return session.ready ? (
      <>
        <BotThread
          bot={bot}
          items={chatItems(session.messages, {
            botName: bot.name,
            running: session.running,
            turns: session.turns,
            queued: session.queued,
          })}
          onOpenSession={() => undefined}
        />
        <BotComposer
          placeholder={`Message ${bot.name}`}
          running={session.running}
          onSend={(text, { images }) => session.send(text, images)}
          onStop={session.stop}
        />
      </>
    ) : null
  }

  const { container } = render(
    <StrictMode>
      <Thread />
    </StrictMode>,
  )
  act(() => receive({ sessionId, replayDone: true, liveTurnId: null }))

  const journal = (event: Record<string, unknown>) =>
    receive({ sessionId, event: { ...event, sessionId, seq: ++seq, at: seq * 10 } })

  return {
    begin: () => {
      journal({ type: 'turn.started', turnId })
      journal({
        type: 'user.message.added',
        message: {
          id: 'prompt',
          role: 'user',
          sessionId,
          turnId,
          createdAt: 10,
          parts: [{ type: 'text', text: 'What is ready?' }],
        },
      })
    },
    append: (text: string) => {
      journal({
        type: 'assistant.parts.appended',
        messageId: 'reply',
        parts: [{ type: 'text', text }],
      })
    },
    enqueue: (text: string) => journal({ type: 'message.enqueued', text, attachments: [] }),
    acceptSteer: (text: string) => {
      journal({ type: 'message.dequeued', text, attachments: [] })
      journal({
        type: 'user.message.added',
        message: {
          id: 'steered-' + String(seq),
          role: 'user',
          sessionId,
          turnId,
          createdAt: seq * 10,
          parts: [{ type: 'text', text }],
        },
      })
    },
    settle: () => journal({ type: 'turn.settled', turnId, stopReason: 'completed' }),
    answers: () => [...container.querySelectorAll('[data-bot-answer]')],
  }
}

async function submit(value: string): Promise<HTMLElement> {
  const input = screen.getByRole('textbox', { name: 'Message Scout' })
  fireEvent.change(input, { target: { value } })
  await act(async () => {
    fireEvent.keyDown(input, { key: 'Enter' })
  })
  return input
}

function sentCommands(): Command[] {
  return invoke.mock.calls
    .filter(([method]) => method === 'command.dispatch')
    .map(([, input]) => (input as { command: Command }).command)
}

it('automatically steers a saved follow-up into a live bot turn', async () => {
  const sessionId = 'sess_live_steer'
  const chat = mount(sessionId)
  act(chat.begin)
  const text = 'Focus on the installer checks.'
  let acknowledgeSave = (): void => {
    throw new Error('The message has not been queued.')
  }
  invoke.mockImplementation((_method, { command }: { command: Command }) => {
    if (command.type === 'message.enqueue') {
      chat.enqueue(command.text)
      return new Promise((resolve) => {
        acknowledgeSave = () => resolve({ accepted: true })
      })
    }
    if (command.type === 'message.steer') chat.acceptSteer(command.text)
    return Promise.resolve({ accepted: true })
  })

  const input = await submit(text)
  expect(sentCommands()).toEqual([{ type: 'message.enqueue', sessionId, text, attachments: [] }])
  expect(screen.getByText('Queued')).toBeInTheDocument()

  await act(async () => acknowledgeSave())

  expect(sentCommands()).toEqual([
    { type: 'message.enqueue', sessionId, text, attachments: [] },
    { type: 'message.steer', sessionId, text, attachments: [] },
  ])
  expect(screen.queryByText('Queued')).not.toBeInTheDocument()
  expect(screen.getAllByText(text)).toHaveLength(1)
  expect(input).toHaveValue('')
})

it('leaves one queued follow-up when live steering is refused', async () => {
  const chat = mount('sess_live_steer_refused')
  act(chat.begin)
  const text = 'Focus on the installer checks.'
  invoke.mockImplementation((_method, { command }: { command: Command }) => {
    if (command.type === 'message.enqueue') {
      chat.enqueue(command.text)
      return Promise.resolve({ accepted: true })
    }
    return Promise.resolve({ accepted: false, reason: 'Live steering unavailable.' })
  })

  await submit(text)

  expect(sentCommands().map((command) => command.type)).toEqual([
    'message.enqueue',
    'message.steer',
  ])
  expect(screen.getByText('Queued')).toBeInTheDocument()
  expect(screen.getAllByText(text)).toHaveLength(1)
  expect(screen.getByRole('textbox', { name: 'Message Scout' })).toHaveValue('')
})

it('keeps the draft and skips steering if the message could not be saved', async () => {
  const chat = mount('sess_live_steer_enqueue_failed')
  act(chat.begin)
  invoke.mockResolvedValue({ accepted: false, reason: 'Message could not be saved.' })
  const text = 'Focus on the installer checks.'

  await submit(text)

  expect(sentCommands().map((command) => command.type)).toEqual(['message.enqueue'])
  expect(screen.queryByText('Queued')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message Scout' })).toHaveValue(text)
})

it('submits a message sent from an idle chat once', async () => {
  const sessionId = 'sess_idle_bot_send'
  mount(sessionId)
  const text = 'Check the installer.'

  await submit(text)

  expect(sentCommands()).toEqual([{ type: 'message.enqueue', sessionId, text, attachments: [] }])
})

it('shows text from live journal frames before the turn settles', () => {
  const chat = mount('sess_stream_deltas')
  const first = 'The installer passed on a clean Windows machine.'
  act(chat.begin)
  expect(screen.getByRole('status', { name: 'Scout is thinking' })).toBeInTheDocument()

  act(() => chat.append(first))
  advance(16)
  advance(600)

  const [bubble] = chat.answers()
  expect(bubble).toBeVisible()
  expect(bubble).toHaveTextContent(first)
  expect(bubble).toHaveAttribute('data-live')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()

  const next = ' Rollback also completed successfully.'
  act(() => chat.append(next))
  advance(16)
  advance(600)
  expect(chat.answers()[0]).toBe(bubble)
  expect(bubble).toHaveTextContent(first + next)
  expect(bubble).toHaveAttribute('data-live')

  act(chat.settle)
  expect(bubble).not.toHaveAttribute('data-live')
})

it('reveals paragraphs in order when the reply and settlement arrive in one batch', () => {
  const chat = mount('sess_stream_burst')
  const first =
    'Preflight finished. ' +
    'The installer and rollback checks for the upcoming release completed successfully. '
      .repeat(38)
      .trimEnd()
  const second = 'Rollback is ready for the final review before the Thursday production release.'
  act(() => {
    chat.begin()
    chat.append(first + '\n\n' + second)
    chat.settle()
  })

  expect(chat.answers()).toHaveLength(0)
  expect(screen.getByRole('status', { name: 'Scout is thinking' })).toBeInTheDocument()

  advance(32)
  const [bubble] = chat.answers()
  expect(chat.answers()).toHaveLength(1)
  expect(bubble).toBeVisible()
  expect(bubble).toHaveTextContent(/^Preflight/)
  expect(bubble).not.toHaveTextContent(first)
  expect(bubble).toHaveAttribute('data-live')

  advance(700)
  expect(chat.answers()).toHaveLength(2)
  expect(chat.answers()[0]).toBe(bubble)
  expect(bubble).toHaveTextContent(first)
  expect(chat.answers()[1]).toHaveTextContent(second)
  expect(chat.answers()[1]).not.toHaveAttribute('data-live')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
})
