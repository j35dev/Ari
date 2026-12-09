import { render, screen, within } from '@testing-library/react'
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
  it('draws the user right, the bot left with one face per group', () => {
    const items = chatItems(messages, { botName: 'Scout', running: false })
    const { container } = render(
      <BotThread bot={bot} mood="idle" items={items} onOpenSession={() => undefined} />,
    )
    const mine = container.querySelector('[data-from="me"]')
    expect(mine).toHaveTextContent('Fix the typecheck on 609.')
    const groups = container.querySelectorAll('[data-from="bot"]')
    expect(groups).toHaveLength(1)
    expect(groups[0]?.querySelectorAll('svg.bot-face')).toHaveLength(1)
    expect(within(groups[0] as HTMLElement).getByText('On it.')).toBeInTheDocument()
    expect(within(groups[0] as HTMLElement).getByText('Fixed and pushed.')).toBeInTheDocument()
  })

  it('collapses the bot’s tool work to one line that opens to the step list', async () => {
    const items = chatItems(messages, {
      botName: 'Scout',
      running: false,
      turns: new Map([['t1', { startedAt: 0, endedAt: 124_000 }]]),
    })
    render(<BotThread bot={bot} mood="idle" items={items} onOpenSession={() => undefined} />)
    const line = screen.getByRole('button', { name: '2 steps, 2m 04s' })
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(screen.queryByText(/pnpm typecheck/)).toBeNull()
    await userEvent.click(line)
    expect(line).toHaveAttribute('aria-expanded', 'true')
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
        mood="work"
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
        mood="need"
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
    render(
      <BotThread
        bot={bot}
        mood="need"
        items={[]}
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
    expect(card.getAllByText(/git push --force/).length).toBeGreaterThan(0)
    await userEvent.click(card.getByRole('button', { name: /^Allow$/ }))
    expect(onRespond).toHaveBeenCalledWith('a1', { decision: 'allow' })
  })

  it('shows event lines centred between messages', () => {
    render(
      <BotThread
        bot={bot}
        mood="idle"
        items={[
          { kind: 'event', key: 'e1', icon: 'routine', text: 'Morning PR sweep, today 09:00' },
        ]}
        onOpenSession={() => undefined}
      />,
    )
    expect(screen.getByText('Morning PR sweep, today 09:00')).toHaveClass('self-center')
  })
})
