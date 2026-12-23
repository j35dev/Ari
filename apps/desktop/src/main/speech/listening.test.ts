// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import {
  Listening,
  Streaming,
  cutAfter,
  joinText,
  settle,
  withoutGuessedStop,
  type EngineStream,
  type Heard,
} from './listening'
import { findPause, findVoice } from './sound'

const RATE = 16_000
const never = new AbortController().signal
const word = (text: string, t0Ms: number, t1Ms: number) => ({ text, t0Ms, t1Ms })
/** Speech and silence by turns, in seconds: `sound(1, 0.5, 2)` speaks, pauses, speaks. */
function sound(...seconds: number[]): Float32Array {
  const pcm = new Float32Array(Math.round(seconds.reduce((sum, part) => sum + part, 0) * RATE))
  let at = 0
  seconds.forEach((part, i) => {
    const end = Math.round(at + part * RATE)
    for (; at < end; at++) pcm[at] = Math.sin(at) * (i % 2 ? 0.0002 : 0.3)
  })
  return pcm
}

describe('sound', () => {
  it('finds speech between silences, and none in a quiet room', () => {
    const { from, to } = findVoice(sound(0, 1, 2, 1))
    expect(from / RATE).toBeCloseTo(1, 1)
    expect(to / RATE).toBeCloseTo(3, 1)
    expect(findVoice(sound(0, 3))).toMatchObject({ from: 0, to: 0 })
  })
  it('cuts in the middle of the longest pause', () => {
    const pcm = sound(1, 0.4, 1, 0.8, 1)
    expect(findPause(pcm, 0, 4)! / RATE).toBeCloseTo(2.8, 1)
    expect(findPause(sound(4), 0, 4)).toBeNull()
    expect(findPause(sound(4), 1, 3, true)).not.toBeNull()
  })
})

describe('text', () => {
  it('keeps the words two looks agree on and marks the rest as fresh', () => {
    expect(settle('The car total', 'The cart total looks')).toEqual({
      settled: 'The',
      fresh: 'cart total looks',
    })
  })
  it('cuts after the last finished sentence, clear of the end, else after a pause', () => {
    const words = [word('One.', 0, 500), word('Two', 600, 900), word('three.', 1500, 1700)]
    expect(cutAfter([...words, word('Four', 9000, 9400)], 10_000)).toBe(2)
    expect(cutAfter(words, 3_000)).toBe(0)
    expect(cutAfter(words.slice(1), 10_000)).toBe(0)
    expect(cutAfter(words.slice(1), 10_000, false)).toBe(-1)
  })
  it('starts a piece after a finished sentence like a sentence', () => {
    expect(joinText('Done.', 'stuff it in')).toBe('Done. Stuff it in')
    expect(joinText('and', 'then')).toBe('and then')
    expect(joinText('Done.', 'useSpeech is fine')).toBe('Done. useSpeech is fine')
  })
  it('drops a full stop the longer look did not hear', () => {
    expect(withoutGuessedStop('I went home.', 'I went home and slept.')).toBe('I went home')
    expect(withoutGuessedStop('I went home.', 'I went home. Then I slept.')).toBe('I went home.')
  })
})

describe('Listening', () => {
  it('has nothing left to read when the last look heard everything', async () => {
    const read = vi.fn(async (): Promise<Heard> => ({ text: 'The cart total.', words: [] }))
    const listening = new Listening()
    listening.add(sound(2, 0.6))
    expect(await listening.look(read, never)).toEqual({ settled: '', fresh: 'The cart total' })
    expect(await listening.look(read, never)).toBeNull()
    expect(await listening.finish(sound(2, 1.5), read, never)).toMatchObject({
      text: 'The cart total.',
    })
    expect(read).toHaveBeenCalledOnce()
  })

  it('reads the end again when more was said, and never the finished sentences', async () => {
    const heard: Heard[] = [
      {
        text: 'First part. second',
        words: [word('First', 0, 400), word('part.', 500, 900), word('second', 3100, 3600)],
      },
      { text: 'second part,', words: [word('second', 1000, 1500), word('part,', 1600, 2000)] },
    ]
    const lengths: number[] = []
    const read = async (pcm: Float32Array): Promise<Heard> => {
      lengths.push(pcm.length / RATE)
      return heard.shift()!
    }
    const listening = new Listening()
    listening.add(sound(12))
    await listening.look(read, never)
    const all = await listening.finish(sound(14), read, never)
    expect(all.text).toBe('First part. Second part.')
    expect(lengths[0]).toBeCloseTo(12, 1)
    expect(lengths[1]).toBeCloseTo(12, 1)
    // Times count from the start of the recording again.
    expect(all.words.map((entry) => Math.round(entry.t0Ms / 100) / 10)).toEqual([0, 0.5, 3, 3.6])
  })

  it('never asks about silence', async () => {
    const read = vi.fn()
    const listening = new Listening()
    listening.add(sound(0, 12))
    expect(await listening.look(read, never)).toBeNull()
    expect(await listening.finish(sound(0, 13), read, never)).toEqual({ text: '', words: [] })
    expect(read).not.toHaveBeenCalled()
  })

  it('waits for a running look only when it hears everything that was said', async () => {
    let finish!: (heard: Heard) => void
    const read = (): Promise<Heard> =>
      new Promise((resolve) => {
        finish = resolve
      })
    const listening = new Listening()
    listening.add(sound(2, 0.6))
    const look = listening.look(read, never)
    expect(listening.stopping(sound(2, 1))).toBe(true)
    expect(listening.stopping(sound(4))).toBe(false)
    finish({ text: 'All of it.', words: [] })
    await look
    expect((await listening.finish(sound(2, 1), read, never)).text).toBe('All of it.')
  })

  it('cuts at a pause and reads the piece once when the model gives no times', async () => {
    const texts = ['I went home and slept.', 'I went home.', 'and slept.']
    const read = vi.fn(async (): Promise<Heard> => ({ text: texts.shift()!, words: [] }))
    const listening = new Listening()
    listening.add(sound(6, 0.6, 5))
    await listening.look(read, never)
    expect(read).toHaveBeenCalledTimes(2)
    expect((await listening.finish(sound(6, 0.6, 5), read, never)).text).toBe(
      'I went home and slept.',
    )
  })
})

describe('Streaming', () => {
  function stream(text: string): EngineStream & { fed: number[]; finalized: boolean } {
    return {
      fed: [] as number[],
      finalized: false,
      async feed(pcm: Float32Array) {
        this.fed.push(pcm.length / RATE)
      },
      async finalize() {
        this.finalized = true
      },
      get text() {
        return { full: text, committed: text, tentative: '' }
      },
      get snapshot() {
        return { text, language: '', words: [word(text, 0, 500)] }
      },
      reset: vi.fn(),
    }
  }

  it('hears every part once and gives the engine back at the end', async () => {
    const one = stream('Hello there.')
    const reader = new Streaming(async () => one)
    reader.add(sound(1))
    expect(await reader.look()).toEqual({ settled: 'Hello there.', fresh: '' })
    expect((await reader.finish(sound(3))).text).toBe('Hello there.')
    expect(one.fed).toEqual([1, 2])
    expect(one.finalized).toBe(true)
    expect(one.reset).toHaveBeenCalled()
  })

  it('goes on in a new stream at a pause before the limit of one is reached', async () => {
    const open = [stream('One.'), stream('two.')]
    const [first, second] = open
    const reader = new Streaming(async () => open.shift()!, 10_000)
    reader.add(sound(6))
    reader.add(sound(1, 0.6, 1))
    await reader.look()
    const all = await reader.finish(sound(8.6))
    expect(all.text).toBe('One. Two.')
    expect(first!.fed.reduce((sum, part) => sum + part, 0)).toBeCloseTo(7.3, 1)
    expect(second!.fed.reduce((sum, part) => sum + part, 0)).toBeCloseTo(1.3, 1)
    expect(all.words[1]!.t0Ms / 1000).toBeCloseTo(7.3, 1)
  })
})
