/** Shapes speech between the voice that makes it and the player: edges, rests and head start. */
import type { SpokenPause } from '@ari/contracts/aria-voice'

/** How long to rest after a piece, in seconds at normal speed. */
export const PAUSE_SECONDS: Record<SpokenPause, number> = {
  none: 0,
  clause: 0.08,
  sentence: 0.28,
  item: 0.32,
  paragraph: 0.55,
}

/** The longest silence a voice may leave inside a sentence before it sounds broken off. */
const LONGEST_REST = 0.45
/** Below this loudness a block is silence. Voices leave hiss and breath well under it. */
const QUIET = 0.004
const BLOCK_SECONDS = 0.01
/** Kept around the words, so a soft first or last consonant survives. */
const LEAD_IN = 0.03
const LEAD_OUT = 0.07

const joined = (parts: Float32Array[]): Float32Array => {
  const out = new Float32Array(parts.reduce((total, part) => total + part.length, 0))
  let at = 0
  for (const part of parts) {
    out.set(part, at)
    at += part.length
  }
  return out
}

/**
 * Takes the silence a voice puts around what it says off both ends, so the
 * rests between pieces are ours and always the same. Works on sound that is
 * still arriving: silence is held back until it is known what follows it.
 */
export class Trim {
  private readonly block: number
  private rest = new Float32Array()
  private quiet: Float32Array[] = []
  private started = false

  constructor(private readonly rate: number) {
    this.block = Math.max(1, Math.round(rate * BLOCK_SECONDS))
  }

  push(samples: Float32Array): Float32Array {
    const sound = this.rest.length ? joined([this.rest, samples]) : samples
    const out: Float32Array[] = []
    let at = 0
    for (; at + this.block <= sound.length; at += this.block) {
      const block = sound.slice(at, at + this.block)
      let power = 0
      for (const sample of block) power += sample * sample
      if (Math.sqrt(power / block.length) < QUIET) {
        this.quiet.push(block)
        continue
      }
      const held = joined(this.quiet)
      this.quiet = []
      const keep = Math.round(this.rate * (this.started ? LONGEST_REST : LEAD_IN))
      if (held.length <= keep) out.push(held)
      else if (!this.started) out.push(fade(held.slice(-keep), 'in'))
      // Cut from the middle of the silence, where there is nothing to hear.
      else out.push(held.slice(0, keep / 2), held.slice(held.length - keep / 2))
      this.started = true
      out.push(block)
    }
    this.rest = sound.slice(at)
    return joined(out)
  }

  /** What is left when the voice has finished: a short tail that fades out. */
  end(): Float32Array {
    const held = this.started ? joined([...this.quiet, this.rest]) : new Float32Array()
    this.quiet = []
    this.rest = new Float32Array()
    this.started = false
    return fade(held.slice(0, Math.round(this.rate * LEAD_OUT)), 'out')
  }
}

function fade(sound: Float32Array, way: 'in' | 'out'): Float32Array {
  return sound.map((sample, at) => {
    const share = (at + 1) / sound.length
    return sample * (way === 'in' ? share : 1 - share)
  })
}

/** The least sound worth starting on, so a hiccup right after it is not heard. */
const HEAD_START = 0.24

/**
 * Whether playback can start now without running dry before the piece ends.
 * On a computer that speaks faster than real time that is almost at once; on a
 * slower one enough is made first.
 */
export function canStart(progress: {
  /** Seconds of sound made so far. */
  made: number
  /** Seconds of work each second of sound takes. */
  pace: number
  /** Roughly how long the whole piece will be, in seconds. */
  expected: number
}): boolean {
  const left = Math.max(0, progress.expected - progress.made)
  return progress.made >= HEAD_START && progress.made >= left * (progress.pace * 1.2 - 1)
}

/** About how long a piece takes to say. */
export const expectedSeconds = (text: string, speed: number): number => text.length / 14 / speed

/** The sound in a plain 16-bit mono WAV file, or null for anything else. */
export function readWav(data: Uint8Array): { samples: Float32Array; sampleRate: number } | null {
  const view = new DataView(data.buffer, data.byteOffset, data.byteLength)
  const label = (at: number): string => String.fromCharCode(...data.subarray(at, at + 4))
  if (data.length < 44 || label(0) !== 'RIFF' || label(8) !== 'WAVE') return null
  let sampleRate = 0
  for (let at = 12; at + 8 <= data.length;) {
    // A streamed file can carry a size that runs past its end.
    const size = Math.min(view.getUint32(at + 4, true), data.length - at - 8)
    if (label(at) === 'fmt ') {
      if (
        view.getUint16(at + 8, true) !== 1 ||
        view.getUint16(at + 10, true) !== 1 ||
        view.getUint16(at + 22, true) !== 16
      )
        return null
      sampleRate = view.getUint32(at + 12, true)
    } else if (label(at) === 'data' && sampleRate) {
      const samples = new Float32Array(Math.floor(size / 2))
      for (let i = 0; i < samples.length; i++)
        samples[i] = view.getInt16(at + 8 + i * 2, true) / 32768
      return { samples, sampleRate }
    }
    at += 8 + size + (size % 2)
  }
  return null
}
