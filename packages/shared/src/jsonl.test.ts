import { describe, expect, it } from 'vitest'
import { parseJsonLines } from './jsonl'

describe('jsonl', () => {
  it('skips blank lines but preserves numbering', () => {
    const parsed = parseJsonLines('{"a":1}\n\n   \n{"b":2}')
    expect(parsed).toEqual([
      { kind: 'value', line: 1, value: { a: 1 }, raw: '{"a":1}' },
      { kind: 'value', line: 4, value: { b: 2 }, raw: '{"b":2}' },
    ])
  })

  it('reports corrupt lines without aborting the rest', () => {
    const input = '{"good":1}\n{oops\n{"good":2}'
    const parsed = parseJsonLines(input)
    expect(parsed[0]).toEqual({ kind: 'value', line: 1, value: { good: 1 }, raw: '{"good":1}' })
    expect(parsed[1]?.kind).toBe('error')
    if (parsed[1]?.kind === 'error') {
      expect(parsed[1].line).toBe(2)
      expect(parsed[1].message.length).toBeGreaterThan(0)
      expect(parsed[1].raw).toBe('{oops')
    }
    expect(parsed[2]).toEqual({ kind: 'value', line: 3, value: { good: 2 }, raw: '{"good":2}' })
  })
})
