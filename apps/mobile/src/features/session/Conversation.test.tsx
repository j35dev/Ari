// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { Conversation } from './Conversation'
import { BotCardsProvider } from '../bots/BotCard'

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

let next = 0
function message(role: Message['role'], parts: MessagePart[], createdAt = 1): Message {
  next += 1
  return { id: `message-${next}`, sessionId: 'session-1', turnId: null, role, createdAt, parts }
}
const text = (value: string): MessagePart => ({ type: 'text', text: value })
const call = (callId: string, name: string, args: unknown): MessagePart => ({
  type: 'tool-call',
  callId,
  name,
  argsJson: JSON.stringify(args),
})
const result = (callId: string, value: string, isError = false): MessagePart => ({
  type: 'tool-result',
  callId,
  resultJson: JSON.stringify(value),
  isError,
})
const show = (messages: Message[], running = false): ReturnType<typeof render> =>
  render(<Conversation messages={messages} sessionId="session-1" running={running} />)

it('renders streamed words as one paragraph and keeps a split code fence intact', () => {
  const { container } = show([
    message(
      'assistant',
      ['This ', 'is ', 'one ', 'paragraph.', '\n\n```ts\nconst ', 'value = 1', '\n```'].map(text),
    ),
  ])
  expect(screen.getByText('This is one paragraph.')).toBeTruthy()
  expect(container.querySelectorAll('.markdown')).toHaveLength(1)
  expect(container.querySelectorAll('.markdown p')).toHaveLength(1)
  expect(container.querySelector('pre code')?.textContent).toBe('const value = 1\n')
})

it('says what each step did, with its detail one tap away', () => {
  show([
    message('assistant', [
      call('1', 'Read', { file_path: 'apps/mobile/src/App.tsx' }),
      result('1', 'export function App() {}'),
      text('The change is ready.'),
    ]),
  ])
  const step = screen.getByRole('button', { name: 'Read src/App.tsx' })
  expect(step.getAttribute('aria-expanded')).toBe('false')
  expect(screen.queryByText('export function App() {}')).toBeNull()
  fireEvent.click(step)
  expect(screen.getByText('export function App() {}')).toBeTruthy()
  expect(screen.getByText('The change is ready.')).toBeTruthy()
})

it('folds a finished run into one line that says what it did and that a step failed', () => {
  show([
    message('assistant', [
      call('1', 'Read', { path: 'a.ts' }),
      result('1', 'a'),
      call('2', 'Bash', { command: 'pnpm verify' }),
      result('2', 'exit 1', true),
      call('3', 'Edit', { path: 'c.ts' }),
      result('3', 'ok'),
      text('Fixed.'),
    ]),
  ])
  expect(screen.queryByRole('button', { name: 'Ran pnpm verify, failed' })).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Edited a file, ran a command, 1 failed' }))
  expect(screen.getByRole('button', { name: 'Read a.ts' })).toBeTruthy()
  expect(screen.getByRole('button', { name: 'Ran pnpm verify, failed' })).toBeTruthy()
})

it.each([5, 200])('reads none of the %i calls before it again when more words arrive', (calls) => {
  const done = message(
    'assistant',
    Array.from({ length: calls }, (_, index) => [
      call(`${index}`, 'Read', { path: `${index}.ts` }),
      result(`${index}`, 'contents'),
    ]).flat(),
  )
  const written = (words: string) => (
    <Conversation
      messages={[{ ...done, parts: [...done.parts, text(words)] }]}
      sessionId="session-1"
      running
    />
  )
  const { rerender } = render(written('Almost'))
  const parse = vi.spyOn(JSON, 'parse')
  rerender(written('Almost there'))
  expect(screen.getByText('Almost there')).toBeTruthy()
  expect(parse).not.toHaveBeenCalled()
  parse.mockRestore()
})

it('says only what the agent is doing now while it works, with every step one tap away', () => {
  show(
    [
      message('assistant', [
        call('1', 'Read', { path: 'a.ts' }),
        result('1', 'a'),
        call('2', 'Bash', { command: 'pnpm verify' }),
      ]),
    ],
    true,
  )
  const now = screen.getByRole('button', { name: 'Running pnpm verify' })
  expect(screen.queryByRole('button', { name: 'Read a.ts' })).toBeNull()
  // The line is the sign of work; there is not a second one.
  expect(screen.getAllByRole('status', { name: 'Working' })).toHaveLength(1)
  fireEvent.click(now)
  expect(screen.getByRole('button', { name: 'Read a.ts' })).toBeTruthy()
})

const longTurn = (): Message[] => [
  message('assistant', [
    text('Looking first.'),
    call('1', 'Read', { path: 'a.ts' }),
    result('1', 'a'),
  ]),
  message('assistant', [call('2', 'Read', { path: 'b.ts' }), result('2', 'b')]),
  message('assistant', [text('The answer.')]),
]

it('opens a finished turn on its answer, with the work behind one line', () => {
  show(longTurn())
  expect(screen.getByText('The answer.')).toBeTruthy()
  expect(screen.queryByText('Looking first.')).toBeNull()
  fireEvent.click(screen.getByRole('button', { name: 'Read 2 files' }))
  expect(screen.getByText('Looking first.')).toBeTruthy()
})

it.each([true, false])(
  'folds a turn as it ends only for someone following it (%s)',
  (following) => {
    const messages = longTurn()
    const view = (running: boolean) => (
      <Conversation
        messages={messages}
        sessionId="session-1"
        running={running}
        following={() => following}
      />
    )
    const { rerender } = render(view(true))
    expect(screen.getByText('Looking first.')).toBeTruthy()
    rerender(view(false))
    expect(screen.queryByText('Looking first.') === null).toBe(following)
  },
)

it('marks the time only where the conversation paused', () => {
  const start = new Date(2026, 9, 5, 9, 0).getTime()
  const { container } = show([
    message('user', [text('First')], start),
    message('assistant', [text('Reply')], start + 60_000),
    message('user', [text('Later')], start + 45 * 60_000),
  ])
  expect(container.querySelectorAll('time')).toHaveLength(2)
})

it('copies a code block from its own button', async () => {
  const writeText = vi.fn(async () => {})
  vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } })
  const { container } = show([message('assistant', [text('```sh\npnpm verify\n```')])])
  const block = container.querySelector<HTMLElement>('.code-block')
  if (block === null) throw new Error('expected a code block')
  fireEvent.click(within(block).getByRole('button', { name: 'Copy' }))
  expect(writeText).toHaveBeenCalledWith('pnpm verify\n')
  expect(await within(block).findByRole('button', { name: 'Copied' })).toBeTruthy()
})

it('offers to copy a reply that has words, and not one that is only steps', () => {
  show([
    message('assistant', [text('Here is the answer.')]),
    message('assistant', [call('1', 'Read', { path: 'a.ts' })]),
  ])
  expect(screen.getAllByRole('button', { name: 'Copy reply' })).toHaveLength(1)
})

it('names the session a relayed message came from, and opens it', () => {
  const onOpenSession = vi.fn()
  const relayed: Message = {
    ...message('user', [text('Use SettingsStore.')]),
    origin: { kind: 'session', sessionId: 'p' },
  }
  const { unmount } = render(
    <Conversation
      messages={[relayed]}
      sessionId="session-1"
      titleOf={(id) => (id === 'p' ? 'Ship settings' : undefined)}
      onOpenSession={onOpenSession}
    />,
  )
  fireEvent.click(screen.getByRole('button', { name: 'From Ship settings' }))
  expect(onOpenSession).toHaveBeenCalledWith('p')
  unmount()

  // Without a title to give, it still says the message was not typed here.
  show([relayed])
  expect(screen.getByText('From a linked session')).toBeTruthy()
})

it('keeps a delegation wake out of the conversation', () => {
  const update: Message = {
    ...message('user', [
      text(
        '[Ari delegation update: added automatically by Ari, not written by the user.]\n\nParser (c) finished its turn.\nReport:\nFixed the parser.',
      ),
    ]),
    origin: { kind: 'completion', sessionIds: ['c'] },
  }
  const typed = message('user', [text('Ship the parser.')])
  const coordination: Message = {
    ...update,
    id: 'coordination',
    origin: { kind: 'coordination', deliveryId: 'wake', messageIds: ['inbox'] },
    parts: [text('Ari coordination inbox notice')],
  }
  const { container } = render(
    <Conversation messages={[typed, update, coordination]} sessionId="session-1" />,
  )
  expect(screen.getByText('Ship the parser.')).toBeTruthy()
  expect(screen.queryByText(/Fixed the parser/)).toBeNull()
  expect(screen.queryByText(/Delegation update/)).toBeNull()
  expect(screen.queryByText(/coordination inbox notice/)).toBeNull()
  expect(container.querySelectorAll('.message-bubble')).toHaveLength(1)
})

it('renders a sent slash command as a chip and a command’s report as a folded notice', () => {
  const report = Array.from({ length: 12 }, (_, i) => `line ${i}`).join('\n')
  const { container } = show([
    message('user', [text('/goal ship the beta')]),
    message('assistant', [text(`\n\nℹ ${report}`)]),
  ])
  const chip = container.querySelector('[data-slash-command="goal"]')
  expect(chip?.textContent).toBe('/goal ship the beta')
  const note = screen.getByRole('note')
  expect(note.textContent).toContain('line 5')
  expect(note.textContent).not.toContain('line 11')
  fireEvent.click(within(note).getByRole('button', { name: 'Show all' }))
  expect(note.textContent).toContain('line 11')
})

it('draws the work a bot hands over as cards, and saves what the user does with them', () => {
  const set = vi.fn()
  const open = vi.fn()
  vi.stubGlobal('open', open)
  render(
    <BotCardsProvider value={{ platform: null, get: () => undefined, set }}>
      <Conversation
        sessionId="session-1"
        messages={[
          message('assistant', [
            text(
              'Here is today’s post.\n\n```ari-card\n{"type":"post","platform":"x","text":"Ari bots now live on your phone."}\n```\n\nAnd the steps:\n\n```ari-card\n{"type":"checklist","title":"Launch","items":["Record demo","Post it"]}\n```',
            ),
          ]),
        ]}
      />
    </BotCardsProvider>,
  )
  const post = screen.getByRole('article', { name: 'X post' })
  expect(within(post).getByText('Ari bots now live on your phone.')).toBeTruthy()
  fireEvent.click(within(post).getByRole('button', { name: /Post on X/ }))
  expect(open).toHaveBeenCalledWith(
    expect.stringContaining('https://x.com/intent/post?text=Ari%20bots'),
    '_blank',
    'noopener,noreferrer',
  )
  const postId = set.mock.calls[0]?.[0] as string
  expect(set).toHaveBeenCalledWith(postId, { status: 'done' })
  const list = screen.getByRole('article', { name: 'Checklist' })
  fireEvent.click(within(list).getByRole('checkbox', { name: 'Record demo' }))
  expect(set).toHaveBeenLastCalledWith(expect.stringMatching(/^d/), { checked: [0] })
  expect(screen.getByText('Here is today’s post.')).toBeTruthy()
})

it('leaves an ari-card fence as code outside a bot’s chat', () => {
  show([message('assistant', [text('```ari-card\n{"type":"text","text":"Hi"}\n```')])])
  expect(screen.queryByRole('article')).toBeNull()
})

it('shows messages the agent has not read, with only the choices each one leaves', () => {
  const onSend = vi.fn()
  const onRemove = vi.fn()
  const waiting = (id: string, delivery: 'sending' | 'waiting' | 'stopped' | 'uncertain') => ({
    id,
    text: id,
    attachments: [],
    delivery,
  })
  const view = (running: boolean, pending: ReturnType<typeof waiting>[]) => (
    <Conversation
      messages={[message('user', [text('Go')])]}
      sessionId="session-1"
      running={running}
      pending={pending}
      onPending={{ onSend, onEdit: vi.fn(), onRemove }}
    />
  )
  const { rerender } = render(view(true, [waiting('one', 'sending'), waiting('two', 'waiting')]))
  expect(screen.getByText('Sending')).toBeTruthy()
  expect(screen.getByText('Will run next')).toBeTruthy()
  expect(screen.queryByRole('button', { name: 'Send' })).toBeNull()

  rerender(view(false, [waiting('one', 'stopped'), waiting('two', 'uncertain')]))
  expect(screen.getByText('Not sent')).toBeTruthy()
  fireEvent.click(screen.getByRole('button', { name: 'Send again' }))
  expect(onSend).toHaveBeenCalledWith(waiting('two', 'uncertain'))
  fireEvent.click(screen.getAllByRole('button', { name: 'Remove' })[0]!)
  expect(onRemove).toHaveBeenCalledWith(waiting('one', 'stopped'))
})
