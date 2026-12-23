// @vitest-environment node
import { describe, expect, it } from 'vitest'
import { pcmWav } from './groq'
import { canStart, readWav, Trim } from './voice-sound'

const RATE = 1000
const tone = (seconds: number) =>
  Float32Array.from({ length: seconds * RATE }, (_, at) => (at % 2 ? 0.3 : -0.3))
const silence = (seconds: number) => new Float32Array(seconds * RATE)
const seconds = (parts: Float32Array[]) =>
  parts.reduce((total, part) => total + part.length, 0) / RATE

describe('the silence around and inside a piece', () => {
  it('comes off both ends, whatever sizes the sound arrives in', () => {
    const sound = [silence(0.5), tone(1), silence(0.8)].flatMap((part) => [...part])
    for (const size of [7, 80, 2300]) {
      const trim = new Trim(RATE)
      const out: Float32Array[] = []
      for (let at = 0; at < sound.length; at += size)
        out.push(trim.push(Float32Array.from(sound.slice(at, at + size))))
      out.push(trim.end())
      expect(seconds(out)).toBeCloseTo(1.1, 1)
    }
  })
  it('stays as it is for a short rest and is shortened when a sentence would sound broken', () => {
    const between = (rest: number) => {
      const trim = new Trim(RATE)
      return seconds([trim.push(tone(1)), trim.push(silence(rest)), trim.push(tone(1)), trim.end()])
    }
    expect(between(0.2)).toBeCloseTo(2.2, 1)
    expect(between(2)).toBeCloseTo(2.45, 1)
  })
})

it('starts at once on a fast computer and saves up on a slow one', () => {
  expect(canStart({ made: 0.08, pace: 0.4, expected: 8 })).toBe(false)
  expect(canStart({ made: 0.24, pace: 0.4, expected: 8 })).toBe(true)
  expect(canStart({ made: 0.24, pace: 1.5, expected: 8 })).toBe(false)
  expect(canStart({ made: 4, pace: 1.5, expected: 8 })).toBe(true)
  // Longer than guessed: nothing left to wait for.
  expect(canStart({ made: 9, pace: 3, expected: 8 })).toBe(true)
})

it('reads the sound back out of a WAV file and leaves other files alone', () => {
  const wav = pcmWav(Float32Array.of(0, 0.5, -0.5), 24000)
  const read = readWav(wav)!
  expect(read.sampleRate).toBe(24000)
  expect([...read.samples].map((sample) => Math.round(sample * 10) / 10)).toEqual([0, 0.5, -0.5])
  // A streamed file does not know its own length.
  new DataView(wav.buffer).setUint32(40, 0xffffffff, true)
  expect(readWav(wav)!.samples).toHaveLength(3)
  expect(readWav(new TextEncoder().encode('OggS'))).toBeNull()
})
