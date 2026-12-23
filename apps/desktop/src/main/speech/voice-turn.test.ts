// @vitest-environment node
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { JournalEvent } from '@ari/contracts/events'
import { ACKNOWLEDGE_AFTER_MS, VoiceTurn } from './voice-turn'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function event(type: string, fields: object = {}): JournalEvent {
  return { type, sessionId: 'aria', seq: 1, at: 0, ...fields } as JournalEvent
}
const request = event('user.message.added', {
  message: {
    turnId: 'turn',
    parts: [{ type: 'text', text: 'Run checks' }],
    origin: { kind: 'human' },
  },
})
const final = event('assistant.parts.appended', {
  messageId: 'reply',
  parts: [
    { type: 'text', text: '<!-- aria:speak {"text":"The checks passed."} -->\nDetails follow.' },
  ],
})
it('speaks an authored final exactly once for the armed voice turn', () => {
  const speak = vi.fn()
  const turn = new VoiceTurn(speak, () => true)
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  turn.observe(final)
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'completed' }))
  expect(speak).toHaveBeenCalledTimes(1)
})
it('waits for a complete spoken line when both words and delimiters arrive in fragments', () => {
  const speak = vi.fn()
  const turn = new VoiceTurn(speak, () => true)
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  const append = (text: string) =>
    turn.observe(
      event('assistant.parts.appended', { messageId: 'reply', parts: [{ type: 'text', text }] }),
    )
  append('<!-- aria:sp')
  append('eak {"text":"The changes are re')
  append('ady for your review.","tone":"warm"} --')
  expect(speak).not.toHaveBeenCalled()
  append('>')
  expect(speak).toHaveBeenCalledExactlyOnceWith(
    '<!-- aria:speak {"text":"The changes are ready for your review.","tone":"warm"} -->',
    false,
  )
  append('\n\nWritten details.')
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'completed' }))
  expect(speak).toHaveBeenCalledTimes(1)
})
it('keeps typed messages progress background turns and interrupted replies quiet', () => {
  const speak = vi.fn()
  const turn = new VoiceTurn(speak, () => true)
  turn.observe(request)
  turn.observe(final)
  expect(speak).not.toHaveBeenCalled()
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  turn.observe(
    event('assistant.parts.appended', { parts: [{ type: 'text', text: 'Running the checks.' }] }),
  )
  expect(speak).not.toHaveBeenCalled()
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'interrupted' }))
  expect(speak).not.toHaveBeenCalled()
})
it('falls back on completion and clears after a new hold or disabling Aria', () => {
  const speak = vi.fn()
  const turn = new VoiceTurn(speak, () => true)
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  turn.observe(
    event('assistant.parts.appended', { parts: [{ type: 'text', text: 'The checks passed.' }] }),
  )
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'completed' }))
  expect(speak).toHaveBeenCalledWith('The checks passed.', false)
  speak.mockClear()
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  turn.clear()
  turn.observe(final)
  expect(speak).not.toHaveBeenCalled()
})
it('says each passage as it ends when she is asked to, queueing the later ones', () => {
  const speak = vi.fn()
  const turn = new VoiceTurn(
    speak,
    () => true,
    () => true,
  )
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  // What she writes before reaching for a tool is said when the tool starts.
  turn.observe(
    event('assistant.parts.appended', {
      messageId: 'progress',
      parts: [{ type: 'text', text: 'Finding the sessions ' }],
    }),
  )
  turn.observe(
    event('assistant.parts.appended', {
      messageId: 'progress',
      parts: [{ type: 'text', text: 'to delete.' }],
    }),
  )
  expect(speak).not.toHaveBeenCalled()
  turn.observe(
    event('assistant.parts.appended', {
      messageId: 'progress',
      parts: [{ type: 'tool-call', toolCallId: 't', toolName: 'shell', input: {} }],
    }),
  )
  expect(speak).toHaveBeenCalledTimes(1)
  expect(speak).toHaveBeenLastCalledWith('Finding the sessions to delete.', false)
  // A tool result carries no words and says nothing.
  turn.observe(
    event('assistant.parts.appended', {
      messageId: 'progress',
      parts: [{ type: 'tool-result', toolCallId: 't', output: 'ok' }],
    }),
  )
  expect(speak).toHaveBeenCalledTimes(1)
  // The next message is said when the turn settles, behind the first.
  turn.observe(
    event('assistant.parts.appended', {
      messageId: 'final',
      parts: [{ type: 'text', text: 'Four sessions are gone.' }],
    }),
  )
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'completed' }))
  expect(speak).toHaveBeenCalledTimes(2)
  expect(speak).toHaveBeenLastCalledWith('Four sessions are gone.', true)
})
const tool = (messageId: string, text: string) =>
  event('assistant.parts.appended', {
    messageId,
    parts: [
      { type: 'text', text },
      { type: 'tool-call', toolCallId: messageId, toolName: 'shell', input: {} },
    ],
  })
function working() {
  const speak = vi.fn()
  const turn = new VoiceTurn(speak, () => true)
  turn.arm('aria', 'Run checks')
  turn.observe(request)
  return { speak, turn }
}
it('goes straight to the answer when the work is quick', () => {
  const { speak, turn } = working()
  turn.observe(tool('progress', "I'll run the checks."))
  vi.advanceTimersByTime(ACKNOWLEDGE_AFTER_MS - 1)
  turn.observe(final)
  vi.advanceTimersByTime(60_000)
  expect(speak).toHaveBeenCalledExactlyOnceWith(
    expect.stringContaining('The checks passed.'),
    false,
  )
})
it('acknowledges slow work once, stays quiet, and then answers', () => {
  const { speak, turn } = working()
  turn.observe(tool('one', "I'll run the checks. Then I'll look at the logs."))
  vi.advanceTimersByTime(ACKNOWLEDGE_AFTER_MS)
  expect(speak).toHaveBeenCalledExactlyOnceWith("I'll run the checks.", false)
  turn.observe(tool('two', 'Two of them failed.'))
  turn.observe(tool('three', 'Reading the logs.'))
  vi.advanceTimersByTime(60_000)
  expect(speak).toHaveBeenCalledTimes(1)
  turn.observe(final)
  turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'completed' }))
  expect(speak).toHaveBeenCalledTimes(2)
  expect(speak).toHaveBeenLastCalledWith(expect.stringContaining('The checks passed.'), true)
})
it('says nothing more once the turn is interrupted or a new request begins', () => {
  for (const stop of [
    (turn: VoiceTurn) =>
      turn.observe(event('turn.settled', { turnId: 'turn', stopReason: 'interrupted' })),
    (turn: VoiceTurn) => turn.clear(),
  ]) {
    const { speak, turn } = working()
    turn.observe(tool('one', "I'll run the checks."))
    stop(turn)
    vi.advanceTimersByTime(60_000)
    expect(speak).not.toHaveBeenCalled()
  }
})
