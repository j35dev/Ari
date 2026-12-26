import { describe, expect, it } from 'vitest'
import type { MessagePart } from '@ari/contracts/message'
import { conversationBlocks, conversationParts } from './conversation-parts'

const text = (value: string): MessagePart => ({ type: 'text', text: value })
const thinking = (value: string): MessagePart => ({ type: 'thinking', text: value })
const call: MessagePart = {
  type: 'tool-call',
  callId: 'call_1',
  name: 'read_file',
  argsJson: '{"path":"src/app.ts"}',
}
const result: MessagePart = {
  type: 'tool-result',
  callId: 'call_1',
  resultJson: '"File loaded"',
  isError: false,
}
const image: MessagePart = {
  type: 'image',
  attachmentId: 'image_1',
  name: 'preview.png',
  mimeType: 'image/png',
  size: 128,
}

describe('conversationParts', () => {
  it('preserves recorded spacing, paragraphs, tabs, and line endings exactly', () => {
    const chunks = ['  Heading\r', '\n\r\n', '\tIndented', '  text', '\n', '\nTrailing  ']
    const presentation = conversationParts(chunks.map(text))
    expect(presentation.copyText).toBe(chunks.join(''))
    expect(presentation.parts[0]?.part).toEqual(text(chunks.join('')))
  })

  it('keeps text before and after tool calls and results in separate ordered runs', () => {
    const presentation = conversationParts([
      text('Reading'),
      text(' file.\n'),
      call,
      result,
      text('\nFound'),
      text(' the bug.'),
    ])
    expect(presentation.parts).toEqual([
      { sourceIndex: 0, part: text('Reading file.\n') },
      { sourceIndex: 2, part: call },
      { sourceIndex: 3, part: result },
      { sourceIndex: 4, part: text('\nFound the bug.') },
    ])
    expect(presentation.copyText).toBe('Reading file.\n\nFound the bug.')
  })

  it('coalesces thinking separately and keeps text and reasoning boundaries', () => {
    const presentation = conversationParts([
      thinking('Check '),
      thinking('the state.'),
      text('I '),
      text('found it.'),
      thinking(' Verify.'),
      text(' Fixed.'),
    ])
    expect(presentation.parts).toEqual([
      { sourceIndex: 0, part: thinking('Check the state.') },
      { sourceIndex: 2, part: text('I found it.') },
      { sourceIndex: 4, part: thinking(' Verify.') },
      { sourceIndex: 5, part: text(' Fixed.') },
    ])
    expect(presentation.copyText).toBe('I found it. Fixed.')
  })

  it('retains each image and prevents text or reasoning from merging across it', () => {
    const presentation = conversationParts([
      text('Preview:'),
      image,
      image,
      text('Looks '),
      text('correct.'),
      thinking('One'),
      image,
      thinking('two'),
    ])
    expect(presentation.parts.map(({ part }) => part.type)).toEqual([
      'text',
      'image',
      'image',
      'text',
      'thinking',
      'image',
      'thinking',
    ])
    expect(presentation.parts[3]).toEqual({ sourceIndex: 3, part: text('Looks correct.') })
    expect(presentation.copyText).toBe('Preview:Looks correct.')
  })

  it('keeps empty chunks without inserting blank paragraphs between deltas', () => {
    expect(conversationParts([text(''), text('hello'), text('')])).toEqual({
      parts: [{ sourceIndex: 0, part: text('hello') }],
      copyText: 'hello',
    })
  })

  it('does not mutate frozen journal parts when building the presentation', () => {
    const source = Object.freeze([
      Object.freeze(text('Hel')),
      Object.freeze(text('lo')),
      Object.freeze(call),
    ])
    expect(conversationParts(source).parts[0]?.part).toEqual(text('Hello'))
    expect(source).toEqual([text('Hel'), text('lo'), call])
  })
})

describe('conversationBlocks', () => {
  it('groups ordered activity runs without crossing text or image boundaries', () => {
    const presentation = conversationParts([
      text('Before'),
      thinking('Look'),
      thinking(' now'),
      call,
      result,
      text('After'),
      image,
      call,
      result,
      text('End'),
    ])
    expect(conversationBlocks(presentation.parts)).toEqual([
      { kind: 'content', sourceIndex: 0, part: text('Before') },
      {
        kind: 'activity',
        sourceIndex: 1,
        parts: [
          { sourceIndex: 1, part: thinking('Look now') },
          { sourceIndex: 3, part: call },
          { sourceIndex: 4, part: result },
        ],
      },
      { kind: 'content', sourceIndex: 5, part: text('After') },
      { kind: 'content', sourceIndex: 6, part: image },
      {
        kind: 'activity',
        sourceIndex: 7,
        parts: [
          { sourceIndex: 7, part: call },
          { sourceIndex: 8, part: result },
        ],
      },
      { kind: 'content', sourceIndex: 9, part: text('End') },
    ])
    expect(presentation.copyText).toBe('BeforeAfterEnd')
  })

  it('honors empty text parts as explicit boundaries', () => {
    expect(
      conversationBlocks(conversationParts([call, text(''), result]).parts).map(({ kind }) => kind),
    ).toEqual(['activity', 'content', 'activity'])
  })
})
