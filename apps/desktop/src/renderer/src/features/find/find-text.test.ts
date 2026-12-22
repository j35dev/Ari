import { describe, expect, it } from 'vitest'
import type { TranscriptRow } from '../transcript/types'
import { findPattern, findRanges, searchableText } from './find-text'

const row = (text: string, role = 'assistant'): TranscriptRow =>
  ({ kind: 'markdown', key: 'k', role, text }) as unknown as TranscriptRow

describe('findPattern', () => {
  it('ignores case, treats the query literally and spans line breaks', () => {
    expect(findPattern('  ')).toBeNull()
    expect('Call FOO(a)'.search(findPattern('foo(a)')!)).toBe(5)
    expect('two\n  words'.search(findPattern('two words')!)).toBe(0)
  })
})

describe('searchableText', () => {
  it('reads what a reply shows rather than its markup', () => {
    const text = searchableText(row('See **bo**ld `code` in [the docs](https://hidden.example)'))
    expect(text).toBe('See bold code in the docs')
  })

  it('keeps a user message as typed and skips folded tool calls', () => {
    expect(searchableText(row('**raw**', 'user'))).toBe('**raw**')
    expect(searchableText({ kind: 'tool-group', key: 't' } as unknown as TranscriptRow)).toBe('')
  })
})

describe('findRanges', () => {
  it('crosses inline markup but not blocks, and skips controls', () => {
    const root = document.createElement('div')
    root.innerHTML =
      '<p>one <b>tw</b>o one</p><p>end</p><p>two</p><pre><button>two</button><code>TWO</code></pre>'
    const found = findRanges(root, findPattern('two')!)
    expect(found.map(String)).toEqual(['two', 'two', 'TWO'])
    expect(findRanges(root, findPattern('end two')!)).toEqual([])
  })
})
