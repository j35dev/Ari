import { expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { answerAt, joinReplies, presentationOf, type Joined } from './turns'

const text = (value: string): MessagePart => ({ type: 'text', text: value })
const read = (callId: string): MessagePart => ({
  type: 'tool-call',
  callId,
  name: 'Read',
  argsJson: '{}',
})
const reply = (id: string, parts: MessagePart[], turnId: string | null = null): Message => ({
  id,
  sessionId: 's',
  turnId,
  role: 'assistant',
  createdAt: 1,
  parts,
})
const foldsAt = (parts: MessagePart[]): number => answerAt(presentationOf(reply('x', parts)).blocks)

it('joins the messages of one turn, keeping their words apart', () => {
  const joined: Joined = new Map()
  const messages = [reply('a', [text('One.')]), reply('b', [text('Two.')])]
  const [first, ...rest] = joinReplies(messages, joined)
  expect(rest).toEqual([])
  expect(first?.parts).toEqual([text('One.'), text('\n\n'), text('Two.')])
  // Unchanged messages keep the reply they made, so it is not drawn again.
  expect(joinReplies([...messages], joined)[0]).toBe(first)
  expect(joinReplies([messages[0]!, reply('b', [text('Two!')])], joined)[0]).not.toBe(first)
})

it('keeps separate turns separate', () => {
  const messages = [reply('a', [text('One.')], 't1'), reply('b', [text('Two.')], 't2')]
  expect(joinReplies(messages, new Map())).toEqual(messages)
})

it('folds the work before an answer, and nothing that was handed over in it', () => {
  expect(foldsAt([text('Looking.'), read('1'), text('Done.')])).toBe(2)
  expect(foldsAt([read('1'), text('Done.')])).toBe(0)
  expect(foldsAt([text('Looking.'), read('1')])).toBe(0)
  expect(foldsAt([text('```ari-viz\n{}\n```'), read('1'), text('Done.')])).toBe(0)
  expect(foldsAt([text('ℹ Usage limit reached'), read('1'), text('Done.')])).toBe(0)
})
