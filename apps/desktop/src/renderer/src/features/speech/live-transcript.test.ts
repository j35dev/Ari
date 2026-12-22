import { describe, expect, it, vi } from 'vitest'
import { cutAfter, followRecording, settle, type Heard } from './live-transcript'

const word = (text: string, t0Ms: number, t1Ms: number) => ({ text, t0Ms, t1Ms })
const sound = (seconds: number): Float32Array => new Float32Array(seconds * 16_000).fill(0.5)
const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

describe('settle', () => {
  it('keeps the words two looks agree on and marks the rest as fresh', () => {
    expect(settle('The car total', 'The cart total looks')).toEqual({
      settled: 'The',
      fresh: 'cart total looks',
    })
    expect(settle('The cart total', 'The cart total looks')).toEqual({
      settled: 'The cart total',
      fresh: 'looks',
    })
  })
})

describe('cutAfter', () => {
  it('prefers the last finished sentence, clear of the end of the clip', () => {
    const words = [word('One.', 0, 500), word('Two', 600, 900), word('three.', 1000, 1400)]
    expect(cutAfter([...words, word('Four', 9000, 9400)], 10_000)).toBe(2)
    expect(cutAfter(words, 3_000)).toBe(0)
  })

  it('falls back to the longest pause', () => {
    const words = [
      word('a', 0, 100),
      word('b', 150, 300),
      word('c', 1500, 1600),
      word('d', 1700, 1800),
    ]
    expect(cutAfter(words, 10_000)).toBe(1)
  })
})

describe('followRecording', () => {
  it('reports words as they are heard, without the guessed full stop', async () => {
    const answers: (Heard | null)[] = [
      null,
      { text: 'The cart.', words: [] },
      { text: 'The cart total.', words: [] },
    ]
    const onText = vi.fn()
    const stop = followRecording({
      peek: () => sound(2),
      look: async () =>
        answers.length > 0 ? answers.shift()! : { text: 'The cart total.', words: [] },
      onText,
      wait: tick,
    })
    await vi.waitFor(() => expect(onText.mock.calls.length).toBeGreaterThanOrEqual(3))
    stop()
    expect(onText.mock.calls[0]![0]).toEqual({ settled: '', fresh: 'The cart' })
    expect(onText.mock.calls[1]![0]).toEqual({ settled: 'The', fresh: 'cart total' })
    expect(onText.mock.calls[2]![0]).toEqual({ settled: 'The cart total.', fresh: '' })
  })

  it('never asks about silence, and says nothing once stopped', async () => {
    const look = vi.fn(async () => ({ text: 'late', words: [] }))
    const onText = vi.fn()
    let heard = false
    const stop = followRecording({
      peek: () => (heard ? sound(2) : new Float32Array(32_000)),
      look,
      onText,
      wait: tick,
    })
    await tick()
    await tick()
    expect(look).not.toHaveBeenCalled()
    heard = true
    await vi.waitFor(() => expect(look).toHaveBeenCalled())
    stop()
    const said = onText.mock.calls.length
    await tick()
    expect(onText.mock.calls.length).toBeLessThanOrEqual(said + 1)
  })

  it('sets finished sentences aside so a long recording is not read again', async () => {
    const asked: number[] = []
    const stop = followRecording({
      peek: (from) => {
        asked.push(from)
        return sound(12)
      },
      look: async () => ({
        text: 'First part. Second',
        words: [word('First', 0, 400), word('part.', 500, 900), word('Second', 3100, 3600)],
      }),
      onText: () => undefined,
      wait: tick,
    })
    await vi.waitFor(() => expect(asked.length).toBeGreaterThanOrEqual(2))
    stop()
    expect(asked[0]).toBe(0)
    expect(asked[1]).toBeCloseTo(2, 1)
  })
})
