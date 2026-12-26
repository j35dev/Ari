import { describe, expect, it } from 'vitest'
import { formatUnknownError } from './result'

describe('result', () => {
  it('formats unknown thrown values stably', () => {
    expect(formatUnknownError(new TypeError('nope'))).toBe('TypeError: nope')
    expect(formatUnknownError('plain')).toBe('plain')
    expect(formatUnknownError({ a: 1 })).toBe('{"a":1}')
    const cyclic: Record<string, unknown> = {}
    cyclic['self'] = cyclic
    expect(formatUnknownError(cyclic)).toBe('[object Object]')
  })
})
