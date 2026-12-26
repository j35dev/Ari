import { describe, expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { pendingToolCallIds, splitBlocks } from './splitBlocks'

function msg(id: string, parts: MessagePart[], role: Message['role'] = 'assistant'): Message {
  return { id, sessionId: 's1', turnId: 't1', role, parts, createdAt: 1 }
}

describe('splitBlocks', () => {
  it('does not split a word into separate rows when private deltas interleave', () => {
    const blocks = splitBlocks([
      msg('qoder', [
        { type: 'text', text: 'sub' },
        { type: 'thinking', text: 'opaque fixture' },
        { type: 'text', text: 'scription' },
        { type: 'thinking', text: ' more' },
      ]),
    ])
    expect(blocks.map((block) => block.kind)).toEqual(['markdown', 'thinking'])
    expect(blocks[0]).toMatchObject({ key: 'qoder#0', text: 'subscription', isLastOfMessage: true })
    expect(blocks[1]?.text).toBe('opaque fixture more')
  })
  it('drops reasoning blocks that have no text', () => {
    const blocks = splitBlocks([
      msg('empty-thought', [
        { type: 'thinking', text: '' },
        { type: 'thinking', text: '  \n' },
        { type: 'tool-call', callId: 'c1', name: 'bash', argsJson: '"ls"' },
        { type: 'thinking', text: '' },
        { type: 'text', text: 'done' },
      ]),
    ])
    expect(blocks.map((block) => block.kind)).toEqual(['tool-call', 'markdown'])
    expect(blocks[1]).toMatchObject({ text: 'done', isLastOfMessage: true })
  })
  it('keeps partial results pending until authoritative completion', () => {
    const blocks = splitBlocks([
      msg('pi', [
        { type: 'tool-call', callId: 't', name: 'Bash', argsJson: '{}' },
        {
          type: 'tool-result',
          callId: 't',
          resultJson: 'running',
          isError: false,
          isPartial: true,
        },
      ]),
    ])
    expect(pendingToolCallIds(blocks)).toEqual(new Set(['t']))
  })
  it('maps each part to a block with a stable msgId#partIndex key', () => {
    const blocks = splitBlocks([
      msg('m1', [
        { type: 'text', text: 'hello' },
        { type: 'thinking', text: 'hmm' },
        { type: 'tool-call', callId: 'c1', name: 'bash', argsJson: '"ls"' },
        { type: 'tool-result', callId: 'c1', resultJson: '"ok"', isError: false },
      ]),
    ])

    expect(blocks.map((b) => b.key)).toEqual(['m1#0', 'm1#1', 'm1#2', 'm1#3'])
    expect(blocks.map((b) => b.kind)).toEqual(['markdown', 'thinking', 'tool-call', 'tool-result'])
    expect(blocks[2]).toMatchObject({ callId: 'c1', name: 'bash', argsJson: '"ls"' })
    expect(blocks[3]).toMatchObject({ callId: 'c1', resultJson: '"ok"', isError: false })
  })

  it('returns the same block objects for everything a streaming flush left alone', () => {
    const user = msg('u1', [{ type: 'text', text: 'question' }], 'user')
    const call: MessagePart = { type: 'tool-call', callId: 'c1', name: 'bash', argsJson: '"ls"' }
    const before = splitBlocks([user, msg('a1', [{ type: 'text', text: 'intro' }, call])])
    // The flush replaces the streaming message with a longer copy.
    const after = splitBlocks(
      [user, msg('a1', [{ type: 'text', text: 'intro' }, call, { type: 'text', text: 'more' }])],
      before,
    )

    expect(after).toHaveLength(4)
    expect(after.slice(0, 3)).toEqual(before)
    after.slice(0, 3).forEach((block, index) => expect(block).toBe(before[index]))
  })

  it('rebuilds only the block whose text grew', () => {
    const thought: MessagePart = { type: 'thinking', text: 'hmm' }
    const before = splitBlocks([msg('a1', [thought, { type: 'text', text: 'par' }])])
    const after = splitBlocks(
      [msg('a1', [thought, { type: 'text', text: 'par' }, { type: 'text', text: 'agraph' }])],
      before,
    )

    expect(after[0]).toBe(before[0])
    expect(after[1]).not.toBe(before[1])
    expect(after[1]?.text).toBe('paragraph')
    expect(before[1]?.text).toBe('par')
  })

  it('computes pending tool calls as called-but-unanswered ids', () => {
    const blocks = splitBlocks([
      msg('m1', [
        { type: 'tool-call', callId: 'c1', name: 'bash', argsJson: '{}' },
        { type: 'tool-result', callId: 'c1', resultJson: '{}', isError: false },
        { type: 'tool-call', callId: 'c2', name: 'read', argsJson: '{}' },
      ]),
    ])
    expect(pendingToolCallIds(blocks)).toEqual(new Set(['c2']))
  })

  it('turns the engine-injected ⚠ failure text into an error-note block', () => {
    const blocks = splitBlocks([
      msg('m1', [
        { type: 'text', text: 'partial answer' },
        { type: 'text', text: '\n\n⚠ claude exited with code 1' },
      ]),
    ])
    expect(blocks.map((b) => b.kind)).toEqual(['markdown', 'error-note'])
    expect(blocks[1]).toMatchObject({ text: 'claude exited with code 1' })
    // The failure note trails the message, so the footer lands on it.
    expect(blocks[1]?.isLastOfMessage).toBe(true)
  })

  it('does not error-note user messages or assistant prose containing ⚠ mid-text', () => {
    const blocks = splitBlocks([
      msg('u1', [{ type: 'text', text: '⚠ fix this' }], 'user'),
      msg('a1', [{ type: 'text', text: 'about ⚠ symbols' }]),
    ])
    expect(blocks.map((b) => b.kind)).toEqual(['markdown', 'markdown'])
  })

  it('keeps a notice apart from both the reply and a failure', () => {
    const blocks = splitBlocks([
      msg('u1', [{ type: 'text', text: 'ℹ fyi' }], 'user'),
      msg('m1', [
        { type: 'text', text: 'Reading the file.' },
        { type: 'text', text: '\n\nℹ Always allow now covers every tool in this session.' },
        { type: 'text', text: 'Carrying on.' },
      ]),
    ])
    expect(blocks.map((b) => b.kind)).toEqual(['markdown', 'markdown', 'notice', 'markdown'])
    expect(blocks[2]).toMatchObject({
      text: 'Always allow now covers every tool in this session.',
    })
    expect(blocks[3]).toMatchObject({ text: 'Carrying on.' })
  })

  it('groups a message image run into one strip ahead of the text', () => {
    const blocks = splitBlocks([
      msg(
        'u1',
        [
          { type: 'image', attachmentId: 'att_1', name: 'a.png', mimeType: 'image/png', size: 1 },
          { type: 'image', attachmentId: 'att_2', name: 'b.png', mimeType: 'image/png', size: 2 },
          { type: 'text', text: 'look' },
        ],
        'user',
      ),
    ])
    expect(blocks.map((b) => b.kind)).toEqual(['image', 'markdown'])
    expect(blocks[0]).toMatchObject({
      key: 'u1#img0',
      role: 'user',
      images: [
        { attachmentId: 'att_1', name: 'a.png', mimeType: 'image/png', size: 1 },
        { attachmentId: 'att_2', name: 'b.png', mimeType: 'image/png', size: 2 },
      ],
    })
    expect(blocks[1]).toMatchObject({ text: 'look' })
  })

  it('keeps provider images left-aligned as assistant output', () => {
    const blocks = splitBlocks([
      msg('a1', [
        {
          type: 'image',
          attachmentId: 'att_generated',
          name: 'generated.png',
          mimeType: 'image/png',
          size: 2,
        },
      ]),
    ])
    expect(blocks[0]).toMatchObject({
      kind: 'image',
      role: 'assistant',
      images: [{ attachmentId: 'att_generated', name: 'generated.png' }],
    })
  })
})
