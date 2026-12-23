import { describe, expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { chatPictures } from './chat-pictures'

const reply = (...parts: MessagePart[]): Message => ({
  id: 'm1',
  sessionId: 's1',
  turnId: 't1',
  role: 'assistant',
  parts,
  createdAt: 1,
})
const text = (value: string): MessagePart => ({ type: 'text', text: value })

describe('the pictures a swipe goes through', () => {
  it('finds a shared picture whose block was streamed in pieces', () => {
    const found = chatPictures([
      reply(text('Here:\n\n``'), text('`ari-file\nske'), text('tch.png\n```')),
    ])
    expect(found.map((picture) => picture.key)).toEqual(['file:sketch.png'])
  })

  it('finds one that opens the words after a step', () => {
    const found = chatPictures([
      reply(
        text('Drawing it now.'),
        { type: 'thinking', text: 'Done.' },
        text('```ari-file\nsketch.png\nnotes.md\n```'),
      ),
    ])
    expect(found.map((picture) => picture.name)).toEqual(['sketch.png'])
  })
})
