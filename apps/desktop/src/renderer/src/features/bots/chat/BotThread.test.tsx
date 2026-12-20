import { StrictMode } from 'react'
import { act, render, screen, within } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { describe, expect, it, vi } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { botFixture } from '../test-fixtures'
import { BotThread } from './BotThread'
import { chatItems } from './chat-items'

const text = (value: string): MessagePart => ({ type: 'text', text: value })
const call = (callId: string, name: string, args: object): MessagePart => ({
  type: 'tool-call',
  callId,
  name,
  argsJson: JSON.stringify(args),
})
const result = (callId: string): MessagePart => ({
  type: 'tool-result',
  callId,
  resultJson: '"ok"',
  isError: false,
})
let at = 0
const message = (role: Message['role'], turnId: string, parts: MessagePart[]): Message => ({
  id: `m${++at}`,
  sessionId: 's',
  turnId,
  role,
  parts,
  createdAt: at,
})

const bot = botFixture()
const messages = [
  message('user', 't1', [text('Fix the typecheck on 609.')]),
  message('assistant', 't1', [
    text('On it.'),
    call('c1', 'Bash', { command: 'pnpm typecheck' }),
    result('c1'),
    call('c2', 'Bash', { command: 'git push' }),
    result('c2'),
    text('Fixed and pushed.'),
  ]),
]

describe('BotThread', () => {
  it('draws the user right and the bot’s words left without a face beside each message', () => {
    const items = chatItems(messages, { botName: 'Scout', running: false })
    const { container } = render(
      <BotThread bot={bot} items={items} onOpenSession={() => undefined} />,
    )
    const mine = container.querySelector('[data-from="me"]')
    expect(mine).toHaveTextContent('Fix the typecheck on 609.')
    const groups = container.querySelectorAll('[data-from="bot"]')
    expect(groups).toHaveLength(1)
    expect(groups[0]?.querySelectorAll('svg.bot-face')).toHaveLength(0)
    // "On it." announced the work that followed, so it folds away.
    expect(within(groups[0] as HTMLElement).queryByText('On it.')).toBeNull()
    expect(within(groups[0] as HTMLElement).getByText('Fixed and pushed.')).toBeInTheDocument()
  })

  it.each([
    { phase: 'during a live turn', settles: false },
    { phase: 'after an immediate settle', settles: true },
  ])('keeps the first words paced $phase under StrictMode', ({ settles }) => {
    vi.useFakeTimers({ toFake: ['requestAnimationFrame', 'cancelAnimationFrame', 'performance'] })
    vi.stubGlobal('matchMedia', () => ({ matches: false }))
    try {
      const sent = message('user', 't1', [text('Status?')])
      const reply = message('assistant', 't1', [call('read', 'Read', { file_path: 'checks.txt' })])
      const renderThread = (messages: Message[], running = true) => (
        <StrictMode>
          <BotThread
            bot={bot}
            items={chatItems(messages, { botName: 'Scout', running })}
            onOpenSession={() => undefined}
          />
        </StrictMode>
      )
      const { container, rerender } = render(renderThread([sent]))
      const presence = screen.getByRole('status', { name: 'Scout is thinking' })
      expect(presence).toHaveAttribute('aria-live', 'polite')
      expect(presence.querySelector('svg.bot-face')).toHaveAttribute('data-mood', 'think')

      rerender(renderThread([sent, reply]))
      expect(screen.getByRole('status', { name: 'Scout is reading a file' })).toBe(presence)
      expect(presence.querySelector('svg.bot-face')).toHaveAttribute('data-mood', 'work')

      const answer = 'All checks passed. The build and the migration are ready for review.'
      const received = [sent, { ...reply, parts: [...reply.parts, result('read'), text(answer)] }]
      rerender(renderThread(received))
      if (settles) rerender(renderThread(received, false))
      expect(container.querySelector('[data-bot-answer]')).not.toBeInTheDocument()

      act(() => vi.advanceTimersByTime(32))
      const rendered = container.querySelector('[data-bot-answer]')
      expect(rendered).toBeVisible()
      expect(rendered).toHaveTextContent(/^All/)
      expect(rendered).not.toHaveTextContent(answer)
      if (settles) expect(screen.queryByRole('status')).not.toBeInTheDocument()
      else expect(screen.getByRole('status', { name: 'Scout is working' })).toBe(presence)

      act(() => vi.advanceTimersByTime(600))
      expect(rendered).toHaveTextContent(answer)
    } finally {
      vi.useRealTimers()
      vi.unstubAllGlobals()
    }
  })

  it('waits with a working state while the running turn only runs tools', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Fix it.')]),
        message('assistant', 't1', [
          call('c1', 'Bash', { command: 'pnpm typecheck' }),
          result('c1'),
        ]),
      ],
      { botName: 'Scout', running: true },
    )
    const { container } = render(
      <BotThread bot={bot} items={items} onOpenSession={() => undefined} />,
    )
    expect(screen.getByRole('status', { name: 'Scout is working' })).toHaveTextContent('Working')
    expect(container.querySelectorAll('svg.bot-face')).toHaveLength(1)
  })

  it('shows no running clock while the bot works', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Fix it.')]),
        message('assistant', 't1', [
          call('c1', 'Bash', { command: 'pnpm typecheck' }),
          result('c1'),
        ]),
      ],
      {
        botName: 'Scout',
        running: true,
        turns: new Map([['t1', { startedAt: Date.now() - 95_000, endedAt: null }]]),
      },
    )
    render(<BotThread bot={bot} items={items} onOpenSession={() => undefined} />)
    const presence = screen.getByRole('status', { name: 'Scout is working' })
    expect(presence).not.toHaveTextContent(/\d+:\d\d/)
    expect(presence.querySelector('.bot-chat-presence-state')).toHaveClass('ari-shimmer')
  })

  it('keeps timestamps with the copy action on settled replies', async () => {
    const first = message('assistant', 't1', [text('I’m here.')])
    const second = message('assistant', 't2', [text('Hey!')])
    const items = chatItems([first, message('user', 't2', [text('hey')]), second], {
      botName: 'Scout',
      running: false,
    })
    const user = userEvent.setup()
    const { container } = render(
      <BotThread bot={bot} items={items} onOpenSession={() => undefined} />,
    )

    const replies = container.querySelectorAll<HTMLElement>('[data-from="bot"]')
    expect(replies).toHaveLength(2)
    expect(replies[0]).not.toHaveAttribute('data-latest')
    expect(replies[1]).toHaveAttribute('data-latest')
    expect(replies[1]?.querySelector('time')).toHaveAttribute(
      'datetime',
      new Date(second.createdAt).toISOString(),
    )
    await user.click(within(replies[1]!).getByRole('button', { name: 'Copy' }))
    expect(await navigator.clipboard.readText()).toBe('Hey!')
  })

  it('collapses the bot’s tool work to one line that opens to the step list', async () => {
    const items = chatItems(messages, {
      botName: 'Scout',
      running: false,
      turns: new Map([['t1', { startedAt: 0, endedAt: 124_000 }]]),
    })
    render(<BotThread bot={bot} items={items} onOpenSession={() => undefined} />)
    const line = screen.getByRole('button', { name: '2 steps · 2m 04s' })
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/pnpm typecheck/)).toBeNull()
    await userEvent.click(line)
    expect(line).toHaveAttribute('aria-expanded', 'true')
    // Its own account of the work first, the raw steps one more click away.
    expect(screen.getByText('On it.')).toBeInTheDocument()
    expect(screen.queryByText(/pnpm typecheck/)).toBeNull()
    await userEvent.click(screen.getByRole('button', { name: 'Show all 2 steps' }))
    expect(screen.getAllByText(/pnpm typecheck/).length).toBeGreaterThan(0)
  })

  it('shows a started session as a card whose Open button jumps to it', async () => {
    const onOpen = vi.fn()
    const items = chatItems(messages, {
      botName: 'Scout',
      running: false,
      spawns: [
        { sessionId: 'child1', title: 'Fix typecheck in remote.ts', at: 1, afterMessageId: 'm2' },
      ],
    })
    render(
      <BotThread
        bot={bot}
        items={items}
        working={new Map([['child1', { projectName: 'Ari' }]])}
        onOpenSession={onOpen}
      />,
    )
    expect(screen.getByText('Session in Ari, working')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Open Fix typecheck in remote.ts' }))
    expect(onOpen).toHaveBeenCalledWith('child1')
  })

  it('offers a question’s choices as quick replies', async () => {
    const onAnswer = vi.fn()
    render(
      <BotThread
        bot={bot}
        items={[]}
        question={{
          inputId: 'q1',
          prompt: 'Merge it or hold it?',
          choicesJson: JSON.stringify(['Merge it', 'Hold it']),
        }}
        onAnswer={onAnswer}
        onOpenSession={() => undefined}
      />,
    )
    expect(screen.getByText('Merge it or hold it?')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Hold it' }))
    expect(onAnswer).toHaveBeenCalledWith('Hold it')
  })

  it('puts an approval request in the flow as a card', async () => {
    const onRespond = vi.fn()
    const items = chatItems(messages, { botName: 'Scout', running: true })
    render(
      <BotThread
        bot={bot}
        items={items}
        approvals={[
          {
            approvalId: 'a1',
            toolName: 'Bash',
            summaryJson: JSON.stringify({ command: 'git push --force' }),
            options: [],
          },
        ]}
        onRespondApproval={onRespond}
        onOpenSession={() => undefined}
      />,
    )
    // The approval card keeps its content in a shadow root, out of reach of theme CSS.
    const root = document.querySelector('[data-approval-id] [data-ari-shield]')?.shadowRoot
    const card = within(root as unknown as HTMLElement)
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    expect(card.getAllByText(/git push --force/).length).toBeGreaterThan(0)
    await userEvent.click(card.getByRole('button', { name: /^Allow$/ }))
    expect(onRespond).toHaveBeenCalledWith('a1', { decision: 'allow' })
  })

  it('renders routine messages as their own event row', () => {
    render(
      <BotThread
        bot={bot}
        items={[
          { kind: 'event', key: 'e1', icon: 'routine', text: 'Morning PR sweep, today 09:00' },
        ]}
        onOpenSession={() => undefined}
      />,
    )
    expect(
      screen.getByText('Morning PR sweep, today 09:00').closest('[data-from="system"]'),
    ).toHaveClass('bot-chat-event')
  })

  it('takes over the waiting row when the bot asks a question', () => {
    const items = chatItems([message('user', 't1', [text('Proceed?')])], {
      botName: 'Scout',
      running: true,
    })
    render(
      <BotThread
        bot={bot}
        items={items}
        question={{ inputId: 'q1', prompt: 'Which branch?', choicesJson: null }}
        onOpenSession={() => undefined}
      />,
    )
    expect(screen.getByRole('region', { name: 'Needs your input' })).toHaveTextContent(
      'Which branch?',
    )
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
  })

  it('marks only the bubble the running reply is writing as live', () => {
    const items = chatItems(
      [
        message('user', 't1', [text('Status?')]),
        message('assistant', 't1', [text('Checking.')]),
        message('assistant', 't1', [text('All green.')]),
      ],
      { botName: 'Scout', running: true },
    )
    const { container } = render(
      <BotThread bot={bot} items={items} onOpenSession={() => undefined} />,
    )
    const live = [...container.querySelectorAll('.bot-chat-answer[data-live]')]
    expect(live).toHaveLength(1)
    expect(live[0]).toHaveTextContent('All green.')
  })
})
