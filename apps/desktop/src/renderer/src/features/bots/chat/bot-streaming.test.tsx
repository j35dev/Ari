import { StrictMode } from 'react'
import { act, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { Command } from '@ari/contracts/commands'
import type { MessagePart } from '@ari/contracts/message'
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

const turnId = 'turn-stream'

function mount(
  sessionId: string,
  replay?: { events: Record<string, unknown>[]; liveTurnId: string | null },
) {
  const bot = botFixture({ sessionId })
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
            pending: session.pending,
          })}
          running={session.running}
          onSendPending={session.sendPending}
          onEditPending={() => undefined}
          onRemovePending={(message) => void session.removePending(message)}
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
  const stamp = (event: Record<string, unknown>) => ({
    ...event,
    sessionId,
    seq: ++seq,
    at: seq * 10,
  })
  act(() => {
    if (replay) receive({ sessionId, replay: true, events: replay.events.map(stamp) })
    receive({ sessionId, replayDone: true, liveTurnId: replay?.liveTurnId ?? null })
  })
  const journal = (event: Record<string, unknown>) => receive({ sessionId, event: stamp(event) })
  const appendParts = (parts: MessagePart[]) =>
    journal({ type: 'assistant.parts.appended', messageId: 'reply', parts })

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
    append: (text: string) => appendParts([{ type: 'text', text }]),
    appendParts,
    enqueue: (id: string, text: string, delivery: string) =>
      journal({ type: 'message.enqueued', id, text, attachments: [], delivery }),
    deliver: (id: string, text: string, delivery: string) =>
      journal({ type: 'message.dequeued', id, text, attachments: [], delivery }),
    read: (id: string, text: string) =>
      journal({
        type: 'user.message.added',
        message: {
          id,
          role: 'user',
          sessionId,
          turnId,
          createdAt: seq * 10,
          parts: [{ type: 'text', text }],
        },
      }),
    settle: (stopReason: 'completed' | 'interrupted' | 'error' = 'completed') =>
      journal({ type: 'turn.settled', turnId, stopReason }),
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

it('shows a message sent mid-turn as sending until the bot reads it', async () => {
  const sessionId = 'sess_live_send'
  const chat = mount(sessionId)
  act(chat.begin)
  const text = 'Focus on the installer checks.'
  invoke.mockImplementation((_method, { command }: { command: Command }) => {
    if (command.type === 'message.enqueue') chat.enqueue('msg_1', command.text, 'sending')
    return Promise.resolve({ accepted: true })
  })

  const input = await submit(text)
  // The engine decides how it is delivered; the chat only sends it.
  expect(sentCommands()).toEqual([{ type: 'message.enqueue', sessionId, text, attachments: [] }])
  expect(input).toHaveValue('')
  expect(screen.getByText('Sending')).toBeInTheDocument()

  act(() => chat.read('msg_1', text))
  expect(screen.queryByText('Sending')).not.toBeInTheDocument()
  expect(screen.getAllByText(text)).toHaveLength(1)
})

it('offers to send or remove a message the bot never read', async () => {
  const sessionId = 'sess_unread_send'
  const chat = mount(sessionId)
  act(chat.begin)
  invoke.mockResolvedValue({ accepted: true })
  const text = 'Focus on the installer checks.'
  const named = { sessionId, messageId: 'msg_1', text, attachments: [] }

  act(() => chat.enqueue('msg_1', text, 'waiting'))
  expect(screen.getByText('Will run next')).toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()
  act(() => {
    chat.settle('interrupted')
    chat.deliver('msg_1', text, 'stopped')
  })
  expect(screen.getByText('Not sent')).toBeInTheDocument()

  await act(async () => {
    fireEvent.click(screen.getByText('Send', { selector: 'button' }))
  })
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: 'Remove unread message' }))
  })
  expect(sentCommands()).toEqual([
    { type: 'message.steer', ...named },
    { type: 'message.dequeue', ...named },
  ])
})

it('keeps the draft if the message could not be saved', async () => {
  const chat = mount('sess_live_send_failed')
  act(chat.begin)
  invoke.mockResolvedValue({ accepted: false, reason: 'Message could not be saved.' })
  const text = 'Focus on the installer checks.'

  await submit(text)

  expect(sentCommands().map((command) => command.type)).toEqual(['message.enqueue'])
  expect(screen.queryByText('Sending')).not.toBeInTheDocument()
  expect(screen.getByRole('textbox', { name: 'Message Scout' })).toHaveValue(text)
})

it('submits a message sent from an idle chat once', async () => {
  const sessionId = 'sess_idle_bot_send'
  mount(sessionId)
  const text = 'Check the installer.'

  await submit(text)

  expect(sentCommands()).toEqual([{ type: 'message.enqueue', sessionId, text, attachments: [] }])
})

it('keeps a live status after drafts paint and between tools with steps collapsed', () => {
  const chat = mount('sess_stream_deltas')
  const first = 'The installer passed on a clean Windows machine.'
  const second = 'The next draft is ready for review.'
  act(chat.begin)
  const status = screen.getByRole('status', { name: 'Scout is thinking' })
  expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()

  act(() => chat.append(first + '\n\n' + second))
  advance(16)
  advance(600)

  const [firstBubble, secondBubble] = chat.answers()
  expect(firstBubble).toBeVisible()
  expect(firstBubble).toHaveTextContent(first)
  expect(secondBubble).toBeVisible()
  expect(secondBubble).toHaveTextContent(second)
  expect(secondBubble).toHaveAttribute('data-live')
  expect(screen.getByRole('status', { name: 'Scout is working' })).toBe(status)

  act(() =>
    chat.appendParts([{ type: 'tool-call', callId: 'search', name: 'web_search', argsJson: '{}' }]),
  )
  advance(16)
  // While it works, its progress is the status line; the receipt waits for the end.
  expect(screen.queryByRole('button', { name: /step/ })).toBeNull()
  expect(screen.getByRole('status', { name: 'Scout is searching the web' })).toBe(status)
  expect(screen.getByText('Searching the web')).toBeVisible()

  const result = {
    type: 'tool-result',
    callId: 'search',
    resultJson: '"ok"',
    isError: false,
  } as const
  act(() => chat.appendParts([{ ...result, isPartial: true }]))
  advance(16)
  expect(screen.getByRole('status', { name: 'Scout is searching the web' })).toBe(status)

  act(() => chat.appendParts([result]))
  advance(16)
  expect(screen.getByRole('status', { name: 'Scout is working' })).toBe(status)

  const next = 'Rollback also completed successfully.'
  act(() => chat.append(next))
  advance(16)
  advance(600)
  expect(chat.answers()[0]).toBe(firstBubble)
  expect(chat.answers()[1]).toBe(secondBubble)
  expect(chat.answers().at(-1)).toHaveTextContent(next)
  expect(chat.answers().at(-1)).toHaveAttribute('data-live')

  act(chat.settle)
  expect(chat.answers().at(-1)).not.toHaveAttribute('data-live')
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.getByRole('button', { name: /1 step/ })).toHaveAttribute('aria-expanded', 'false')
  expect(screen.getByRole('button', { name: 'Send' })).toBeInTheDocument()
})

it('clears the in-chat status when a stopped turn settles', async () => {
  const sessionId = 'sess_stream_stopped'
  const chat = mount(sessionId)
  act(chat.begin)
  await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Stop' })))
  expect(sentCommands()).toEqual([{ type: 'turn.interrupt', sessionId }])
  expect(screen.getByRole('status', { name: 'Scout is thinking' })).toBeVisible()

  act(() => chat.settle('interrupted'))
  expect(screen.getByText('Stopped')).toBeVisible()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
})

it('clears the in-chat status on failure and keeps the error visible', () => {
  const chat = mount('sess_stream_failed')
  act(chat.begin)
  expect(screen.getByRole('status', { name: 'Scout is thinking' })).toBeVisible()

  act(() => {
    chat.append('⚠ Research provider disconnected.')
    chat.settle('error')
  })
  expect(screen.getByText('Research provider disconnected.')).toBeVisible()
  expect(screen.queryByRole('status')).not.toBeInTheDocument()
  expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
})

it.each([
  { phase: 'busy', liveTurnId: turnId },
  { phase: 'idle', liveTurnId: null },
])('reopens a routine chat $phase according to the runtime', ({ phase, liveTurnId }) => {
  const sessionId = `sess_stream_routine_${phase}`
  const chat = mount(sessionId, {
    liveTurnId,
    events: [
      { type: 'turn.started', turnId: 'earlier' },
      {
        type: 'assistant.parts.appended',
        messageId: 'earlier-reply',
        parts: [{ type: 'tool-call', callId: 'fetch', name: 'WebFetch', argsJson: '{}' }],
      },
      { type: 'turn.settled', turnId: 'earlier', stopReason: 'completed' },
      { type: 'turn.started', turnId },
      {
        type: 'user.message.added',
        message: {
          id: 'routine-prompt',
          role: 'user',
          sessionId,
          turnId,
          createdAt: 40,
          origin: { kind: 'routine', routineId: 'morning' },
          parts: [
            {
              type: 'text',
              text: '[Routine "Morning review": Ari sent this on its schedule]\nReview the drafts.',
            },
          ],
        },
      },
      {
        type: 'assistant.parts.appended',
        messageId: 'reply',
        parts: [{ type: 'text', text: 'Here are the first drafts.' }],
      },
    ],
  })

  expect(screen.getByText('Morning review')).toBeVisible()
  expect(screen.getByText('Here are the first drafts.')).toBeVisible()
  if (liveTurnId === null) {
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Stop' })).not.toBeInTheDocument()
  } else {
    expect(screen.getByRole('status', { name: 'Scout is working' })).toBeVisible()
    expect(screen.getByRole('button', { name: 'Stop' })).toBeEnabled()
    act(chat.settle)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  }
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
  expect(screen.queryByRole('status')).not.toBeInTheDocument()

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
