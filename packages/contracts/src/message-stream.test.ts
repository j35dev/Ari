import { describe, expect, it } from 'vitest'
import { pushMessageParts, transcriptMark, type Message, type MessagePart } from './message'

describe('message stream folding', () => {
  it('keeps channel identities separate and applies an authoritative replacement in place', () => {
    const parts: MessagePart[] = []
    pushMessageParts(parts, [
      { type: 'text', text: 'sub', streamId: 'reply' },
      { type: 'thinking', text: 'opaque', streamId: 'private' },
      { type: 'text', text: 'scription', streamId: 'reply' },
      { type: 'text', text: 'subscription.', streamId: 'reply', replace: true },
    ])
    expect(parts.map((part) => part.type)).toEqual(['text', 'thinking'])
    expect(parts[0]).toMatchObject({ text: 'subscription.' })
    expect(parts[1]).toMatchObject({ text: 'opaque' })
  })
  it('replaces partial output and never downgrades a final result to a late preview', () => {
    const parts: MessagePart[] = []
    pushMessageParts(parts, [
      { type: 'tool-result', callId: 't', resultJson: 'running', isError: false, isPartial: true },
      { type: 'tool-result', callId: 't', resultJson: 'complete', isError: false },
      {
        type: 'tool-result',
        callId: 't',
        resultJson: 'late preview',
        isError: false,
        isPartial: true,
      },
    ])
    expect(parts).toEqual([
      { type: 'tool-result', callId: 't', resultJson: 'complete', isError: false },
    ])
  })
})

describe('the mark two copies of a conversation are compared by', () => {
  const message = (id: string, ...parts: MessagePart[]): Message => ({
    id,
    sessionId: 's',
    turnId: null,
    role: 'assistant',
    parts,
    createdAt: 1,
  })
  const call: MessagePart = { type: 'tool-call', callId: 'c', name: 'Read', argsJson: '{}' }
  const said: MessagePart = { type: 'text', text: 'Hello' }
  const mark = transcriptMark([message('a', call, said)])

  it('is the same whatever order the fields were written in', () => {
    const { id, ...rest } = message(
      'a',
      { argsJson: '{}', name: 'Read', callId: 'c', type: call.type },
      said,
    )
    expect(transcriptMark([{ ...rest, id }])).toBe(mark)
  })

  it.each([
    ['a longer text', [message('a', call, { ...said, text: 'Hello.' })]],
    ['a missing part', [message('a', call)]],
    ['another order', [message('a', said, call)]],
    ['a turn', [{ ...message('a', call, said), turnId: 't' }]],
    ['another message', [message('b', call, said)]],
    ['an earlier message', [message('z'), message('a', call, said)]],
  ])('differs for %s', (_what, messages) => {
    expect(transcriptMark(messages)).not.toBe(mark)
  })

  it('covers the newest messages, and counts the ones a page left out', () => {
    const all = Array.from({ length: 90 }, (_, index) => message(`m${index}`, said))
    expect(transcriptMark(all.slice(50), 50)).toBe(transcriptMark(all))
    expect(transcriptMark(all.slice(50), 49)).not.toBe(transcriptMark(all))
  })
})
