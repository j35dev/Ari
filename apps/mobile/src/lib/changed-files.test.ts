import { describe, expect, it } from 'vitest'
import type { Message } from '@ari/contracts/message'
import { changedFiles, changedLine } from './changed-files'

const edit = (callId: string, path: string) => ({
  type: 'tool-call' as const,
  callId,
  name: 'Edit',
  argsJson: JSON.stringify({ file_path: path }),
})
const message = (parts: Message['parts']): Message => ({
  id: 'm',
  sessionId: 's',
  turnId: null,
  role: 'assistant',
  createdAt: 1,
  parts,
})

describe('the files a turn changed', () => {
  it('names each edited file once and leaves out what was only read', () => {
    const files = changedFiles(
      message([
        edit('1', 'src/a.ts'),
        edit('2', 'src/a.ts'),
        edit('3', 'src/b.ts'),
        { type: 'tool-call', callId: '4', name: 'Read', argsJson: '{"path":"src/c.ts"}' },
      ]),
    )
    expect(files).toHaveLength(2)
    expect(changedLine(files)).toBe('a.ts and 1 more')
  })

  it('leaves out an edit that failed', () => {
    const files = changedFiles(
      message([
        edit('1', 'src/a.ts'),
        { type: 'tool-result', callId: '1', resultJson: '"no"', isError: true },
      ]),
    )
    expect(changedLine(files)).toBeNull()
  })
})
