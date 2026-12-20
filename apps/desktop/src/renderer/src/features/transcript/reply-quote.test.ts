import { describe, expect, it } from 'vitest'
import { splitReplyQuote, unquote, withReplyQuote } from './reply-quote'

describe('reply quotes', () => {
  it('round-trips a quote and the message written under it', () => {
    const sent = withReplyQuote('> Hi! What would\n> you like?', 'Fix the tabs')
    expect(sent).toBe('> Hi! What would\n> you like?\n\nFix the tabs')
    expect(splitReplyQuote(sent)).toEqual({
      quote: 'Hi! What would\nyou like?',
      body: 'Fix the tabs',
    })
  })

  it('leaves messages that do not open with a quote alone', () => {
    expect(splitReplyQuote('plain message')).toBeNull()
    expect(splitReplyQuote('first\n> later quote\n\nbody')).toBeNull()
    // A quote with nothing under it is just a quote.
    expect(splitReplyQuote('> only a quote')).toBeNull()
    expect(splitReplyQuote('> only a quote\n\n  ')).toBeNull()
  })

  it('strips quote marks with or without the space', () => {
    expect(unquote('> a\n>b\n> ')).toBe('a\nb\n')
  })
})
