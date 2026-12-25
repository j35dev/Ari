import { describe, expect, it } from 'vitest'
import { liveWorkLabel, stretchSummary, turnSummary } from './work-phrases'
import type { TranscriptBlock } from './types'

let next = 0
function call(name: string, args: unknown): TranscriptBlock {
  const id = `call-${next++}`
  return { key: id, kind: 'tool-call', callId: id, name, argsJson: JSON.stringify(args) }
}
const live = (...blocks: TranscriptBlock[]): string => liveWorkLabel(blocks, () => false)

describe('liveWorkLabel', () => {
  it.each([
    ['Edit', { file_path: 'src/ui/App.tsx' }, 'Editing App.tsx'],
    ['Read', { file_path: 'C:\\app\\store.ts' }, 'Reading store.ts'],
    ['Grep', { pattern: 'turn\\.settled|x', path: 'src' }, 'Searching the project'],
    ['WebSearch', { query: 'weather' }, 'Searching the web'],
    ['WebFetch', { url: 'https://www.example.com/a' }, 'Reading example.com'],
    ['mcp__claude_ai_Gmail__create_draft', { to: 'a' }, 'Using Gmail'],
    ['TodoWrite', { todos: [] }, 'Updating the plan'],
    ['Bash', { command: 'cd /d/app && CI=1 npx vitest run a.test.ts' }, 'Running tests'],
    ['Bash', { command: 'pnpm --filter @ari/desktop exec vitest run' }, 'Running tests'],
    ['Bash', { command: 'pnpm vitest run list' }, 'Running tests'],
    ['Bash', { command: 'pnpm run lint:fix' }, 'Checking the code'],
    ['Bash', { command: 'git -C /d/app commit -m "x"' }, 'Saving changes'],
    ['Bash', { command: 'rg vitest src | head' }, 'Looking through the project'],
    ['Bash', { command: 'xyzzy --all', description: 'Count the rows' }, 'Count the rows'],
    ['Bash', { command: 'xyzzy --all', description: 'xyzzy --all | cat' }, 'Running a command'],
    ['Bash', { command: 'xyzzy --all' }, 'Running a command'],
  ])('%s %j reads "%s"', (name, args, label) => {
    expect(live(call(name, args))).toBe(label)
  })

  it('counts a run of reads and says when it is thinking', () => {
    const reads = ['a.ts', 'b.ts', 'c.ts'].map((file_path) => call('Read', { file_path }))
    expect(live(...reads)).toBe('Reading 3 files')
    const thought: TranscriptBlock = { key: 't', kind: 'thinking', text: 'Hm' }
    expect(liveWorkLabel([...reads, thought], () => true)).toBe('Thinking')
  })

  it('stays on a long step while quicker ones finish beside it', () => {
    const tests = call('Bash', { command: 'npx vitest' })
    const read = call('Read', { file_path: 'a.ts' })
    expect(liveWorkLabel([tests, read], (id) => id === read.callId)).toBe('Running tests')
  })
})

describe('summaries', () => {
  it('never says a step that failed worked', () => {
    const all = (): boolean => true
    expect(stretchSummary([call('Bash', { command: 'git fetch' })], all)).toBe(
      'Tried to get the latest code',
    )
    // The tests did run, whatever they said.
    expect(stretchSummary([call('Bash', { command: 'npx vitest' })], all)).toBe('Ran tests')
    const edits = [call('Edit', { file_path: 'a.ts' }), call('Edit', { file_path: 'b.ts' })]
    expect(stretchSummary(edits, all)).toBe('Tried to edit files')
    expect(stretchSummary(edits, (id) => id === edits[0]!.callId)).toBe('Edited 1 file')
    expect(turnSummary(edits, 4000, false, all)).toBe('Worked for 4s · 2 steps')
  })

  const calls = [
    call('Edit', { file_path: 'src/App.tsx' }),
    call('Edit', { file_path: 'src/App.tsx' }),
    call('Bash', { command: 'npx vitest' }),
    call('Read', { file_path: 'a.ts' }),
  ]
  it('names what one stretch did', () => {
    expect(stretchSummary(calls)).toBe('Edited App.tsx, ran tests')
    expect(stretchSummary([])).toBe('Thought')
  })
  it('sums up a finished turn', () => {
    expect(turnSummary(calls, 124_000, false)).toBe('Worked for 2m 4s · 4 steps · 1 file changed')
    expect(turnSummary(calls, null, false)).toBe('4 steps · 1 file changed')
    expect(turnSummary(calls.slice(3), 12_000, true)).toBe('Stopped after 12s · 1 step')
    expect(turnSummary([], 8_000, false)).toBe('Thought for 8s')
  })
})
