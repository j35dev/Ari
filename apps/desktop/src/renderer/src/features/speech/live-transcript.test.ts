import { describe, expect, it, vi } from 'vitest'
import { followRecording, type Listen } from './live-transcript'

const RATE = 16_000
const tick = (): Promise<void> => new Promise((done) => setTimeout(done, 0))

describe('followRecording', () => {
  it('hands over what is new, again after a refusal, and reports the words', async () => {
    const seconds = 2
    const sent: [number, number][] = []
    const answers = [
      null,
      { received: 2 * RATE, text: { settled: '', fresh: 'The cart' } },
      { received: 4 * RATE, text: null },
    ]
    const onText = vi.fn()
    const listen: Listen = async ({ from, pcm }) => {
      sent.push([from / RATE, pcm.length / RATE])
      return answers.length > 0 ? answers.shift()! : { received: from + pcm.length, text: null }
    }
    const stop = followRecording({
      listening: 'one',
      peek: () => new Float32Array(seconds * RATE),
      listen,
      onText,
      wait: tick,
    })
    await vi.waitFor(() => expect(sent.length).toBeGreaterThanOrEqual(4))
    stop()
    expect(sent.slice(0, 4)).toEqual([
      [0, 2],
      [0, 2],
      [2, 2],
      [4, 2],
    ])
    expect(onText).toHaveBeenCalledExactlyOnceWith({ settled: '', fresh: 'The cart' })
  })

  it('starts over when the engine did, and says nothing once stopped', async () => {
    const from: number[] = []
    let finish!: (heard: Awaited<ReturnType<Listen>>) => void
    const onText = vi.fn()
    const stop = followRecording({
      listening: 'one',
      peek: () => new Float32Array(40 * RATE),
      listen: (clip) => {
        from.push(clip.from)
        expect(clip.pcm.length).toBeLessThanOrEqual(28 * RATE)
        if (from.length === 1) return Promise.resolve({ received: 28 * RATE, text: null })
        if (from.length === 2) return Promise.resolve({ received: 0, text: null })
        return new Promise((resolve) => {
          finish = resolve
        })
      },
      onText,
      wait: tick,
    })
    await vi.waitFor(() => expect(from).toEqual([0, 28 * RATE, 0]))
    stop()
    finish({ received: 1, text: { settled: 'late', fresh: '' } })
    await tick()
    expect(onText).not.toHaveBeenCalled()
  })

  it('waits for enough sound', async () => {
    const listen = vi.fn(async () => null)
    const stop = followRecording({
      listening: 'one',
      peek: () => new Float32Array(100),
      listen,
      wait: tick,
    })
    await tick()
    await tick()
    stop()
    expect(listen).not.toHaveBeenCalled()
  })
})
