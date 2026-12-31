import { act, cleanup, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { pushMessageParts, type Message, type MessagePart } from '@ari/contracts/message'
import { requestFind } from '../find/find-requests'
import { cleanRows, splitQuestions, type CleanInput, type CleanView } from './clean-rows'
import { groupBlocks } from './groupBlocks'
import { splitBlocks } from './splitBlocks'
import { TranscriptView } from './TranscriptView'
import type { TranscriptBlock, TranscriptRow } from './types'
import { stretchSummary } from './work-phrases'
import type * as WorkPhrases from './work-phrases'

vi.mock('./work-phrases', async (importOriginal) => {
  const actual = await importOriginal<typeof WorkPhrases>()
  return { ...actual, stretchSummary: vi.fn(actual.stretchSummary) }
})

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
/** An edit of e.ts. Its last result takes the place of the partial one, wherever the turn is by then. */
const edit = (state: 'partial' | 'done' | 'failed'): MessagePart[] => [
  ...tool('e', 'Edit', { file_path: 'e.ts' }),
  {
    type: 'tool-result',
    callId: 'e',
    resultJson: '"ok"',
    isError: state === 'failed',
    isPartial: state === 'partial',
  },
]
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

  it('gives the time once when a message sent mid-turn split the work', () => {
    const rows = rowsOf([
      ...turn('t1', ...steps, text('Moving on.')),
      message('steered', 'user', 't1', [text('Also this')]),
      message('rest', 'assistant', 't1', [
        ...tool('4', 'Read', { file_path: 'b.ts' }, {}),
        text('Done.'),
      ]),
    ])
    const turnTimes = new Map([['t1', { startedAt: 0, endedAt: 120_000 }]])
    expect(seen(view(rows, { turnTimes }))).toEqual([
      'Ask t1',
      '[3 steps · 1 file changed]',
      'Moving on.',
      'Also this',
      '[Worked for 2m · 1 step]',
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

/**
 * A session as the transcript receives it: each update builds on the view
 * before, and must read the same as one built from nothing.
 */
function session() {
  let blocks: TranscriptBlock[] | undefined
  let grouped: ReturnType<typeof groupBlocks> | undefined
  let last: CleanView | undefined
  return (messages: Message[], input: Partial<CleanInput> = {}) => {
    blocks = splitBlocks(messages, blocks)
    grouped = groupBlocks(blocks, undefined, grouped)
    const rows = splitQuestions(grouped)
    const before = new Set(last?.rows)
    vi.mocked(stretchSummary).mockClear()
    const next = view(rows, { running: true, ...input }, last)
    const summaries = vi.mocked(stretchSummary).mock.calls.length
    const fresh = view(rows, { running: true, ...input })
    expect({ ...next, segments: null }).toEqual({ ...fresh, segments: null })
    last = next
    const lines = next.rows.filter((row) => row.kind === 'work')
    return {
      ...next,
      lines,
      /** How many finished stretches were put into words for this update. */
      summaries,
      /** The lines React has to render again. */
      changed: lines.filter((row) => !before.has(row)).map((row) => row.label),
    }
  }
}

describe('cleanRows while a turn streams', () => {
  const read = (id: string) => tool(id, 'Read', { file_path: `${id}.ts` }, {})

  it('puts only the stretch an update landed in into words again', () => {
    const update = session()
    const done = Array.from({ length: 100 }, (_, i) => [text(`Step ${i}.`), ...read(`${i}`)]).flat()
    update(turn('t1', ...done))
    const left = update(turn('t1', ...done, text('Wri')))
    expect(left).toMatchObject({ summaries: 1, changed: ['Read 99.ts'] })
    const word = update(turn('t1', ...done, text('Writing')))
    expect(word).toMatchObject({ summaries: 0, changed: [] })
    const call = update(turn('t1', ...done, text('Writing'), ...edit('partial')))
    expect(call).toMatchObject({ summaries: 0, changed: [] })
    expect(call.lines).toHaveLength(100)
  })

  it('updates an old line when its call finishes late', () => {
    const update = session()
    const at = (state: 'partial' | 'done') =>
      turn('t1', ...read('a'), text('Go.'), ...edit(state), text('Hm.'), ...read('b'), text('So.'))
    const labels = update(at('partial')).lines.map((row) => row.label)
    expect(labels).toEqual(['Read a.ts', 'Editing e.ts', 'Read b.ts'])
    expect(update(at('done')).changed).toEqual(['Edited e.ts'])
  })

  it('updates the line of a call that fails after the turn moved on', () => {
    const update = session()
    const start = [...read('a'), text('Go.')]
    expect(update(turn('t1', ...start, ...edit('partial'))).live?.label).toBe('Editing e.ts')
    const left = update(turn('t1', ...start, ...edit('partial'), text('Hm.')))
    expect(left.changed).toEqual(['Editing e.ts'])
    const failed = update(turn('t1', ...start, ...edit('failed'), text('Hm.')))
    expect(failed.changed).toEqual(['Tried to edit e.ts'])
  })

  it('leaves the lines around a sub-agent card alone when it reports', () => {
    const update = session()
    const [call, report] = tool('s', 'Agent', { description: 'Look' }, {})
    const parts = [...read('a'), call!, ...read('b'), text('On it.')]
    update(turn('t1', ...parts))
    const reported = update(turn('t1', ...parts, report!))
    expect(reported.rows).toContainEqual(
      expect.objectContaining({ kind: 'subagent', result: expect.anything() }),
    )
    expect(reported).toMatchObject({ summaries: 0, changed: [] })
  })

  it('opens and closes one line without touching the others', () => {
    const update = session()
    const messages = turn('t1', ...read('a'), text('Go.'), ...read('b'), text('Next.'))
    const { key } = update(messages).lines[0]!
    const opened = update(messages, { isOpen: (line) => line === key })
    expect(opened.changed).toEqual(['Read a.ts'])
    expect(opened.rows.map((row) => row.kind).slice(1, 3)).toEqual(['work', 'tool-group'])
    const closed = update(messages)
    expect(closed.changed).toEqual(['Read a.ts'])
    expect(closed.rows.map((row) => row.kind)).not.toContain('tool-group')
  })

  it('folds when the turn ends and starts over when an earlier message is sent again', () => {
    const update = session()
    const first = turn('t1', ...read('a'), text('Go.'), ...read('b'), text('Done.'))
    update(first)
    expect(seen(update(first, { running: false }))).toEqual(['Ask t1', '[2 steps]', 'Done.'])
    update([...first, ...turn('t2', ...read('c'), text('Hm.'))])
    // The same places in the turn, holding other work.
    const again = update(turn('t1', ...read('d'), text('Go.'), ...read('b'), text('Well.')))
    expect(seen(again)).toEqual(['Ask t1', '[Read d.ts]', 'Go.', '[Read b.ts]', 'Well.'])
    // Cut back to a stretch it had left, the turn is on it again.
    const cut = update(turn('t1', ...read('d'), text('Go.'), ...read('b')))
    expect(cut.live?.label).toBe('Reading b.ts')
  })

  // Every `update` compares itself with a view built from nothing.
  it('never shows a stale line, whatever arrives', () => {
    let seed = 7
    const pick = (n: number): number => (seed = (seed * 48271) % 2147483647) % n
    const update = session()
    const open = new Set<string>()
    let past: Message[] = []
    let parts: MessagePart[] = []
    let waiting: string[] = []
    for (let i = 0; i < 500; i++) {
      const id = `c${i}`
      const kind = pick(20)
      if (kind < 6) parts.push(text(`Note ${i}. `))
      else if (kind < 8) parts.push({ type: 'thinking', text: `Thought ${i}. ` })
      else if (kind < 14) {
        const name = ['Read', 'Edit', 'Bash', 'Agent', 'AskUserQuestion'][pick(5)]!
        parts.push(...tool(id, name, { file_path: `${i}.ts`, command: `run ${i}` }))
        if (pick(2) === 0)
          parts.push({
            type: 'tool-result',
            callId: id,
            resultJson: '"so far"',
            isError: false,
            isPartial: true,
          })
        waiting.push(id)
      } else if (kind < 18 && waiting.length > 0) {
        const [callId] = waiting.splice(pick(waiting.length), 1)
        pushMessageParts(parts, tool(callId!, '', {}, { error: pick(3) === 0 }).slice(1))
      } else if (kind === 18) parts = parts.slice(0, pick(parts.length + 1))
      const messages = [...past, ...turn(`t${past.length}`, ...parts)]
      const running = pick(30) > 0
      const now = update(messages, {
        running,
        liveInRows: past.length % 4 === 0,
        isOpen: (key) => open.has(key),
      })
      const line = now.lines[pick(8)]
      if (line && !open.delete(line.key)) open.add(line.key)
      if (running) continue
      past = messages
      parts = []
      waiting = []
    }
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

  it('catches up on a running turn that went on in the other view', () => {
    const at = (chatSteps: 'clean' | 'detailed', ...parts: MessagePart[]) => (
      <TranscriptView
        sessionId="s"
        messages={turn('t1', ...parts)}
        chatSteps={chatSteps}
        running
        working="Busy"
      />
    )
    const start = [...steps, text('Go.')]
    const lines = () => screen.getAllByRole('button').map((button) => button.textContent)
    const { rerender } = render(at('clean', ...start, ...edit('partial'), text('Next.')))
    expect(lines()).toContain('Editing e.ts')
    rerender(at('detailed', ...start, ...edit('done'), text('Next.')))
    rerender(at('clean', ...start, ...edit('done'), text('Next. Then.')))
    const caughtUp = lines()
    expect(caughtUp).toContain('Edited e.ts')
    cleanup()
    render(at('clean', ...start, ...edit('done'), text('Next. Then.')))
    expect(lines()).toEqual(caughtUp)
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
