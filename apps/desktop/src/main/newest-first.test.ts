// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { SessionEventFrame } from '@ari/contracts/rpc'
import { newestFirst, splitNewest } from './newest-first'
import { streamSessionReplay } from './session-replay'

describe('sending the newest messages first', () => {
  const saved = (id: number, role: 'user' | 'assistant', turnId: string, chars: number) =>
    JSON.stringify({
      id: `m${String(id)}`,
      role,
      turnId,
      parts: [{ type: 'text', text: 'x'.repeat(chars) }],
    })
  const long = Array.from({ length: 200 }, (_, index) =>
    saved(
      index,
      index % 2 === 0 ? 'user' : 'assistant',
      `t${String(Math.floor(index / 2))}`,
      10_000,
    ),
  )

  it('cuts a long chat where a turn begins and loses nothing', () => {
    const { earlier, newest } = splitNewest(long)
    expect([...earlier, ...newest]).toEqual(long)
    expect(newest.length).toBeGreaterThanOrEqual(30)
    expect(newest.length).toBeLessThan(60)
    expect(JSON.parse(newest[0]!)).toMatchObject({ role: 'user' })
  })

  it('never cuts between a turn and a message steered into it', () => {
    const steered = long.map((json, index) =>
      saved(
        index,
        index % 2 === 0 ? 'user' : 'assistant',
        `t${String(Math.floor(index / 20))}`,
        10_000,
      ),
    )
    const { earlier, newest } = splitNewest(steered)
    const turnOf = (json: string) => (JSON.parse(json) as { turnId: string }).turnId
    expect(turnOf(newest[0]!)).not.toBe(turnOf(earlier.at(-1)!))
  })

  it('leaves a short chat, and one that is a single turn, whole', () => {
    const short = long.slice(0, 40)
    expect(splitNewest(short)).toEqual({ earlier: [], newest: short })
    const one = long.map((_, index) =>
      saved(index, index === 0 ? 'user' : 'assistant', 't', 10_000),
    )
    expect(splitNewest(one)).toEqual({ earlier: [], newest: one })
  })

  it('ends the replay before the older messages', async () => {
    const sent: SessionEventFrame[] = []
    const snapshot = { seq: 9, messages: long, controls: [] }
    await streamSessionReplay(
      's',
      (_chunk, onSnapshot) => Promise.resolve(onSnapshot(snapshot)),
      newestFirst((frame) => sent.push(frame)),
      () => undefined,
      () => 'live',
    )
    expect(sent).toHaveLength(2)
    expect(sent[0]).toMatchObject({ sessionId: 's', replay: true, earlierFollows: true })
    expect(sent[1]).toMatchObject({ replayDone: true, liveTurnId: 'live' })

    await vi.waitFor(() => expect(sent).toHaveLength(3))
    expect(sent[2]).toMatchObject({ sessionId: 's', replay: true })
    expect([...sent[2]!.earlierSaved!, ...sent[0]!.snapshot!.messages]).toEqual(long)
  })

  it('passes a short chat and live events on as they are', () => {
    const send = vi.fn()
    const frames: SessionEventFrame[] = [
      { sessionId: 's', replay: true, snapshot: { seq: 9, messages: ['{}'], controls: [] } },
      { sessionId: 's', replayDone: true, replayOutcome: 'complete' },
      { sessionId: 's', event: { type: 'turn.started' } },
    ]
    const wrapped = newestFirst(send)
    for (const frame of frames) wrapped(frame)
    expect(send.mock.calls.map(([frame]) => frame as SessionEventFrame)).toEqual(frames)
  })
})
