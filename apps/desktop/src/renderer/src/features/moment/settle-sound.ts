import { createLogger } from '@ari/shared/logger'
import { dropCueAudio, wakeCueAudio } from '../../lib/cue-audio'

/**
 * Ari's three cues, all from one phrase: the name. Two notes for "A-ri", then
 * a small one for the full stop.
 *
 * Done climbs a fifth and lands its full stop an octave up. Needs you is the
 * same phrase asked as a question: it starts higher, knocks twice and stays
 * open on top. Failed turns the phrase over, down a fifth, short and dull.
 *
 * The voice is a felt mallet on a wooden bar: a soft tap, a sine that rings,
 * overtones that die early, and a little room around it. Everything is
 * synthesized, so there is no file to ship or decode.
 *
 * Chromium blocks this without a user gesture; the main process opts the app
 * out with `--autoplay-policy=no-user-gesture-required` (see src/main/index.ts).
 * Failures are logged and skipped: settling must never break over audio.
 */

const log = createLogger('moment:settle-sound')

export type SettleSoundKind = 'complete' | 'error' | 'attention'

/** Ratio to the note, loudness, and how much of the ring it lasts. */
const OVERTONES = [
  [1, 1, 1],
  [2.01, 0.16, 0.4],
  [3.93, 0.07, 0.16],
] as const

interface Note {
  freq: number
  at: number
  ring: number
  gain: number
}

interface Cue {
  notes: readonly Note[]
  /** Low-pass over the whole cue, in Hz: lower is duller. */
  tone: number
  room: number
}

const G4 = 392
const C4 = 261.63
const D5 = 587.33
const E5 = 659.25
const G5 = 783.99
const A5 = 880

export const CUES: Record<SettleSoundKind, Cue> = {
  complete: {
    tone: 3400,
    room: 0.3,
    notes: [
      { freq: G4, at: 0, ring: 0.7, gain: 0.8 },
      { freq: D5, at: 0.12, ring: 1, gain: 1 },
      { freq: G5, at: 0.3, ring: 0.9, gain: 0.34 },
    ],
  },
  attention: {
    tone: 4200,
    room: 0.24,
    notes: [
      { freq: E5, at: 0, ring: 0.3, gain: 0.8 },
      { freq: E5, at: 0.15, ring: 0.3, gain: 0.8 },
      { freq: A5, at: 0.3, ring: 0.95, gain: 0.85 },
    ],
  },
  error: {
    tone: 1500,
    room: 0.16,
    notes: [
      { freq: G4, at: 0, ring: 0.32, gain: 0.95 },
      { freq: C4, at: 0.15, ring: 0.6, gain: 1.1 },
    ],
  },
}

const LEVEL = 0.15
const ROOM_SECONDS = 0.9

/** The room: noise that fades, softer as it goes. Made once per audio device. */
const rooms = new WeakMap<BaseAudioContext, AudioBuffer>()
function roomOf(ctx: BaseAudioContext): AudioBuffer {
  const made = rooms.get(ctx)
  if (made) return made
  const length = Math.floor(ctx.sampleRate * ROOM_SECONDS)
  const buffer = ctx.createBuffer(2, length, ctx.sampleRate)
  for (let channel = 0; channel < 2; channel++) {
    const data = buffer.getChannelData(channel)
    let soft = 0
    for (let i = 0; i < length; i++) {
      const left = 1 - i / length
      // Each sample leans on the last one, more so later: highs die first.
      const lean = 0.35 + 0.5 * (1 - left)
      soft = soft * lean + (Math.random() * 2 - 1) * (1 - lean)
      data[i] = soft * left ** 3
    }
  }
  rooms.set(ctx, buffer)
  return buffer
}

function strike(ctx: BaseAudioContext, output: AudioNode, start: number, note: Note): void {
  for (const [ratio, amount, share] of OVERTONES) {
    const osc = ctx.createOscillator()
    const gain = ctx.createGain()
    const ring = note.ring * share
    // Seed the frequency too: a mid-quantum start otherwise inherits a phase
    // offset from the default 440 Hz.
    osc.frequency.value = note.freq * ratio
    osc.frequency.setValueAtTime(note.freq * ratio, start)
    gain.gain.setValueAtTime(0, start)
    gain.gain.linearRampToValueAtTime(note.gain * amount, start + 0.006)
    gain.gain.setTargetAtTime(0, start + 0.006, ring / 4.5)
    osc.connect(gain).connect(output)
    osc.start(start)
    osc.stop(start + ring * 1.6)
  }
  // The felt: a breath of low, soft tap under the note's first moment.
  const tap = ctx.createOscillator()
  const tapGain = ctx.createGain()
  tap.type = 'triangle'
  tap.frequency.setValueAtTime(note.freq * 1.5, start)
  tap.frequency.exponentialRampToValueAtTime(note.freq * 0.5, start + 0.03)
  tapGain.gain.setValueAtTime(note.gain * 0.22, start)
  tapGain.gain.exponentialRampToValueAtTime(0.0001, start + 0.035)
  tap.connect(tapGain).connect(output)
  tap.start(start)
  tap.stop(start + 0.04)
}

/** Schedules one cue on any audio context, so it can also be rendered to a file. */
export function scheduleCue(ctx: BaseAudioContext, kind: SettleSoundKind, start: number): void {
  const cue = CUES[kind]
  const voice = ctx.createBiquadFilter()
  voice.type = 'lowpass'
  voice.frequency.value = cue.tone
  voice.Q.value = 0.3
  const dry = ctx.createGain()
  dry.gain.value = LEVEL
  const wet = ctx.createGain()
  wet.gain.value = LEVEL * cue.room
  const room = ctx.createConvolver()
  room.buffer = roomOf(ctx)
  voice.connect(dry).connect(ctx.destination)
  voice.connect(room).connect(wet).connect(ctx.destination)
  for (const note of cue.notes) strike(ctx, voice, start + note.at, note)
}

/** Plays the cue for how a turn settled. */
export function playSettleSound(kind: SettleSoundKind): void {
  let ctx: AudioContext | null
  try {
    ctx = wakeCueAudio((error) => log.warn('settle sound resume failed', { error }))
  } catch (error: unknown) {
    log.warn('settle sound skipped: AudioContext construction failed', { error })
    return
  }
  if (!ctx) {
    log.warn('settle sound skipped: no AudioContext available')
    return
  }
  try {
    scheduleCue(ctx, kind, ctx.currentTime + 0.02)
  } catch (error: unknown) {
    log.warn('settle sound scheduling failed', { error })
    dropCueAudio((error) => log.warn('settle sound close failed', { error }))
  }
}
