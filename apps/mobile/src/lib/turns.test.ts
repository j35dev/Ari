import { expect, it } from 'vitest'
import type { Message, MessagePart } from '@ari/contracts/message'
import { activitySteps } from './activity'
import { applyEvents, fromSnapshot, prependPage, type Transcript } from './transcript'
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

it('keeps the blocks of a growing reply that nothing was added to', () => {
  const settled = [text('Looking.'), read('1'), text('Found it. ')]
  const before = presentationOf(reply('a', settled)).blocks
  const after = presentationOf(reply('a', [...settled, text('Now')])).blocks
  expect(after).toHaveLength(3)
  expect(after[0]).toBe(before[0])
  expect(after[1]).toBe(before[1])
  // The last block may still grow, so it is always read again.
  expect(after[2]).toMatchObject({ part: text('Found it. Now') })
  const next = presentationOf(reply('a', [...settled, text('Now'), read('2')])).blocks
  expect(next[1]).toBe(before[1])
  expect(next).toHaveLength(4)
})

/** Every value in it is read-only from here on; writing to one throws. */
function freeze<T>(value: T): T {
  if (typeof value === 'object' && value !== null && !Object.isFrozen(value)) {
    Object.freeze(value)
    Object.values(value).forEach(freeze)
  }
  return value
}

it('shows a reply as a fresh reading does, whatever is written, replaced or read again', () => {
  let seed = 5
  const below = (count: number): number => {
    seed = (Math.imul(seed, 1_103_515_245) + 12_345) & 0x7fffffff
    return seed % count
  }
  const joined: Joined = new Map()
  let seq = 0
  let held = fromSnapshot(
    {
      session: { id: 's' },
      summary: {},
      seq,
      messages: [],
      pendingApprovals: [],
      pendingInputs: [],
    } as unknown as Parameters<typeof fromSnapshot>[0],
    null,
  )
  const shown = (messages: readonly Message[], known: Joined): unknown =>
    joinReplies(messages, known).map((message) => {
      const { blocks, copyText } = presentationOf(message)
      const steps = blocks.map((block) =>
        block.kind === 'activity'
          ? [true, false].map((live) =>
              activitySteps(block.parts, live).map((step) => ({ ...step })),
            )
          : block,
      )
      return { copyText, steps }
    })
  const result = (callId: number): MessagePart => ({
    type: 'tool-result',
    callId: `${callId}`,
    resultJson: `"${seq}"`,
    isError: below(5) === 0,
    ...(below(2) === 0 ? { isPartial: true } : {}),
  })
  const part = (): MessagePart =>
    [
      () => read(`${seq}`),
      // Late, repeated and unknown results replace a part in the middle, or stand alone.
      () => result(below(seq)),
      () => ({ ...read(`${below(seq)}`), argsJson: '{"path":"again.ts"}' }) as MessagePart,
      () => text(`word ${seq} `),
      () => ({ type: 'text' as const, text: 'streamed ', streamId: `${below(4)}` }),
      () => ({ type: 'thinking' as const, text: 'hm ', streamId: 'x', replace: below(3) === 0 }),
    ][below(6)]!()
  for (let step = 0; step < 400; step++) {
    seq += 1
    const event = {
      type: 'assistant.parts.appended',
      messageId: `m${Math.floor(step / 40) - (below(12) === 0 && step > 40 ? 1 : 0)}`,
      at: 1,
      parts: [part()],
    }
    // Whoever changes the transcript works on a frozen one: a part is replaced, never written to.
    held = freeze(applyEvents(held, [freeze({ seq, event })]).transcript)
    if (step % 50 === 25) {
      const { queued: _queued, ...page } = structuredClone(held) as Transcript
      if (step % 100 === 25) page.messages.at(-1)!.parts.push(text('Only the desktop had this. '))
      held = freeze(fromSnapshot({ ...page, earlier: 1 }, held))
      held = freeze(
        prependPage(held, { messages: [reply(`old${step}`, [text('Before.')], 'old')] }),
      )
    }
    expect(shown(held.messages, joined)).toEqual(shown(structuredClone(held.messages), new Map()))
  }
})
