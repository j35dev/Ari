import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { requestFind } from '../find/find-requests'
import { cleanRows, splitQuestions, type CleanInput, type CleanView } from './clean-rows'
import { groupBlocks } from './groupBlocks'
import { splitBlocks } from './splitBlocks'
import { TranscriptView } from './TranscriptView'
import type { TranscriptRow } from './types'

Element.prototype.scrollTo ??= () => {}
Element.prototype.scrollIntoView ??= () => {}
afterEach(cleanup)

const text = (value: string): MessagePart => ({ type: 'text', text: value })
function tool(callId: string, name: string, args: unknown, result?: { error?: boolean }) {
  const parts: MessagePart[] = [{ type: 'tool-call', callId, name, argsJson: JSON.stringify(args) }]
  if (result)
    parts.push({ type: 'tool-result', callId, resultJson: '"ok"', isError: result.error === true })
  return parts
}
function message(id: string, role: 'user' | 'assistant', turnId: string, parts: MessagePart[]) {
  return { id, sessionId: 's', turnId, role, parts, createdAt: 1 } satisfies Message
}
const turn = (id: string, ...parts: MessagePart[]): Message[] => [
  message(`${id}-ask`, 'user', id, [text(`Ask ${id}`)]),
  message(id, 'assistant', id, parts),
]
const rowsOf = (messages: Message[]): TranscriptRow[] =>
  splitQuestions(groupBlocks(splitBlocks(messages)))
function view(rows: TranscriptRow[], input: Partial<CleanInput> = {}, previous?: CleanView) {
  return cleanRows(
    rows,
    {
      running: false,
      activeRow: rows.at(-1),
      isOpen: () => false,
      liveInRows: false,
      ...input,
    },
    previous,
  )
}
/** Rows as a reader sees them: a line's words, a message's text, or the row's kind. */
const seen = (result: CleanView): string[] =>
  result.rows.map((row) =>
    row.kind === 'work' ? `[${row.label}]` : 'text' in row ? (row.text ?? '') : row.kind,
  )

const steps = [
  text('Looking.'),
  ...tool('1', 'Read', { file_path: 'a.ts' }, {}),
  ...tool('2', 'Bash', { command: 'npx vitest' }, { error: true }),
  text('Fixing.'),
  ...tool('3', 'Edit', { file_path: 'a.ts' }, {}),
]

describe('cleanRows', () => {
  it('folds a finished turn into one line and leaves its answer open', () => {
    const rows = rowsOf(turn('t1', ...steps, text('Done.')))
    const turnTimes = new Map([['t1', { startedAt: 0, endedAt: 120_000 }]])
    expect(seen(view(rows, { turnTimes }))).toEqual([
      'Ask t1',
      '[Worked for 2m · 3 steps · 1 file changed]',
      'Done.',
    ])
  })

  it('puts every detailed row back when the line is open', () => {
    const rows = rowsOf(turn('t1', ...steps, text('Done.')))
    const opened = view(rows, { isOpen: () => true })
    expect(opened.rows.filter((row) => row.kind !== 'work')).toEqual(rows)
  })

  it('keeps narration while a turn runs and hands its newest stretch to the indicator', () => {
    const rows = rowsOf(turn('t1', ...steps))
    const running = view(rows, { running: true })
    expect(seen(running)).toEqual(['Ask t1', 'Looking.', '[Ran tests, read a.ts]', 'Fixing.'])
    expect(running.live?.label).toBe('Editing a.ts')
    const own = view(rows, { running: true, liveInRows: true })
    expect(seen(own).at(-1)).toBe('[Editing a.ts]')
  })

  it('never folds what must be seen without opening anything', () => {
    const chart = 'Here it is.\n\n```ari-viz\n{}\n```'
    const file = '```ari-file\n["report.pdf"]\n```'
    const image: MessagePart = {
      type: 'image',
      attachmentId: 'i',
      name: 'i.png',
      mimeType: 'image/png',
      size: 1,
    }
    const messages = turn(
      't1',
      ...tool('1', 'Read', { file_path: 'a.ts' }, {}),
      text(chart),
      ...tool('2', 'Read', { file_path: 'b.ts' }, {}),
      text(file),
      ...tool('3', 'Agent', { description: 'Look' }, {}),
      image,
      text('Which one?'),
      ...tool('4', 'AskUserQuestion', { question: 'Which?' }, {}),
      text('⚠ It broke'),
      ...tool('5', 'Read', { file_path: 'c.ts' }, {}),
      text('Done.'),
    )
    const rows = groupBlocks(splitBlocks(messages), { t1: 'diff --git a/a b/a' })
    expect(seen(view(splitQuestions(rows)))).toEqual([
      'Ask t1',
      expect.stringContaining('steps'),
      chart,
      file,
      'subagent',
      'image',
      'Which one?',
      'tool-group',
      'It broke',
      'Done.',
      'turn-diff',
    ])
  })

  it('keeps a long answer that a short sign-off followed', () => {
    const answer = 'A real answer. '.repeat(40)
    const rows = rowsOf(
      turn(
        't1',
        ...tool('1', 'Read', { file_path: 'a.ts' }, {}),
        text(answer),
        ...tool('2', 'Edit', { file_path: 'notes.md' }, {}),
        text('Saved.'),
      ),
    )
    expect(seen(view(rows))).toEqual(['Ask t1', '[2 steps · 1 file changed]', answer, 'Saved.'])
  })

  it('reuses finished turns while a later one streams', () => {
    const past = turn('t1', ...steps, text('Done.'))
    const first = groupBlocks(splitBlocks([...past, ...turn('t2', text('Wri'))]))
    const second = groupBlocks(
      splitBlocks([...past, ...turn('t2', text('Writing'))]),
      undefined,
      first,
    )
    const before = view(first, { running: true })
    const after = view(second, { running: true }, before)
    expect(after.rows[1]).toBe(before.rows[1])
    expect(before.rows[1]?.kind).toBe('work')
  })
})

describe('TranscriptView with clean steps', () => {
  const messages = turn('t1', ...steps, text('All fixed.'))

  it('opens and closes the finished line from the keyboard, with no failure showing', async () => {
    const user = userEvent.setup()
    const { container } = render(
      <TranscriptView sessionId="s" messages={messages} chatSteps="clean" />,
    )
    const line = screen.getByRole('button', { name: '3 steps · 1 file changed' })
    expect(line).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText('All fixed.')).toBeInTheDocument()
    expect(screen.queryByText('Fixing.')).toBeNull()
    expect(container.querySelector('[data-status="error"]')).toBeNull()
    line.focus()
    await user.keyboard('{Enter}')
    expect(line).toHaveAttribute('aria-expanded', 'true')
    expect(screen.getByText('Fixing.')).toBeInTheDocument()
    expect(container.querySelector('[data-status="error"]')).not.toBeNull()
    await user.keyboard('{Enter}')
    expect(screen.queryByText('Fixing.')).toBeNull()
  })

  it('folds in place when the turn settles, unless its steps were opened', async () => {
    const user = userEvent.setup()
    const running = (
      <TranscriptView sessionId="s" messages={messages} chatSteps="clean" running working="Busy" />
    )
    const settled = <TranscriptView sessionId="s" messages={messages} chatSteps="clean" />
    const { rerender } = render(running)
    expect(screen.getByText('Fixing.')).toBeInTheDocument()
    rerender(settled)
    expect(screen.queryByText('Fixing.')).toBeNull()
    cleanup()

    const again = render(running)
    await user.click(screen.getByRole('button', { name: 'Edited a.ts' }))
    again.rerender(settled)
    expect(screen.getByText('Fixing.')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /3 steps/ })).toHaveAttribute('aria-expanded', 'true')
  })

  it('finds words folded behind a line and opens it there', async () => {
    const user = userEvent.setup()
    render(<TranscriptView sessionId="s" messages={messages} chatSteps="clean" />)
    act(() => void requestFind('s'))
    await user.type(screen.getByRole('textbox'), 'Looking')
    expect(screen.getByText('1 of 1')).toBeInTheDocument()
    expect(screen.getByText('Looking.')).toBeInTheDocument()
  })

  it('switches an open chat between the views at once', () => {
    const { rerender } = render(
      <TranscriptView sessionId="s" messages={messages} chatSteps="clean" />,
    )
    expect(screen.queryByText('Fixing.')).toBeNull()
    rerender(<TranscriptView sessionId="s" messages={messages} chatSteps="detailed" />)
    expect(screen.getByText('Fixing.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /3 steps/ })).toBeNull()
  })

  it('opens the running step beside the working indicator', async () => {
    const user = userEvent.setup()
    render(
      <TranscriptView
        sessionId="s"
        messages={turn('t1', ...steps)}
        chatSteps="clean"
        running
        working={<span>Busy</span>}
      />,
    )
    const line = screen.getByRole('button', { name: 'Editing a.ts, show steps' })
    await user.click(line)
    expect(screen.getByRole('button', { name: 'Editing a.ts, hide steps' })).toHaveAttribute(
      'aria-expanded',
      'true',
    )
    expect(document.querySelector('[data-activity="working"]')).not.toBeNull()
  })
})
