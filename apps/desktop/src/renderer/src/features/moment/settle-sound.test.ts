import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { dropCueAudio } from '../../lib/cue-audio'
import { CUES, playSettleSound } from './settle-sound'

const logs = vi.hoisted(() => ({ warn: vi.fn() }))
vi.mock('@ari/shared/logger', () => ({ createLogger: () => logs }))

/**
 * Minimal Web Audio stubs: nodes record their scheduling calls so tests can
 * assert on frequencies and envelopes without a real audio device.
 */
function makeFakeParam() {
  return {
    value: 0,
    setValueAtTime: vi.fn(),
    linearRampToValueAtTime: vi.fn(),
    exponentialRampToValueAtTime: vi.fn(),
    setTargetAtTime: vi.fn(),
  }
}

interface FakeOscillator {
  type: string
  frequency: ReturnType<typeof makeFakeParam>
  connect: ReturnType<typeof vi.fn>
  start: ReturnType<typeof vi.fn>
  stop: ReturnType<typeof vi.fn>
}

interface FakeGain {
  gain: ReturnType<typeof makeFakeParam>
  connect: ReturnType<typeof vi.fn>
}

/** `connect` answers with its target, as the real one does. */
const connect = () => vi.fn((target: unknown) => target)

class FakeAudioContext {
  static instances: FakeAudioContext[] = []
  static ctorError: Error | null = null
  static resumeError: Error | null = null
  static resumeThrows = false
  static closeError: Error | null = null
  static scheduleError: Error | null = null

  currentTime = 100
  sampleRate = 100
  destination = { toString: () => 'destination' }
  oscillators: FakeOscillator[] = []
  gains: FakeGain[] = []
  state = 'running'
  suspend = vi.fn(() => Promise.resolve())
  resume = vi.fn(() => {
    if (FakeAudioContext.resumeThrows) throw new Error('resume failed')
    if (FakeAudioContext.resumeError) return Promise.reject(FakeAudioContext.resumeError)
    return Promise.resolve()
  })

  constructor() {
    if (FakeAudioContext.ctorError) throw FakeAudioContext.ctorError
    FakeAudioContext.instances.push(this)
  }

  createOscillator(): FakeOscillator {
    if (FakeAudioContext.scheduleError && this.oscillators.length === 1) {
      throw FakeAudioContext.scheduleError
    }
    const osc: FakeOscillator = {
      type: 'sine',
      frequency: makeFakeParam(),
      connect: connect(),
      start: vi.fn(),
      stop: vi.fn(),
    }
    this.oscillators.push(osc)
    return osc
  }

  createGain(): FakeGain {
    const gain = { gain: makeFakeParam(), connect: connect() }
    this.gains.push(gain)
    return gain
  }

  createBuffer(_channels: number, length: number) {
    const data = new Float32Array(length)
    return { getChannelData: () => data }
  }

  createBiquadFilter() {
    return { type: '', frequency: makeFakeParam(), Q: makeFakeParam(), connect: connect() }
  }

  createConvolver() {
    return { buffer: null, connect: connect() }
  }

  close = vi.fn(() => {
    this.state = 'closed'
    if (FakeAudioContext.closeError) return Promise.reject(FakeAudioContext.closeError)
    return Promise.resolve()
  })
}

/** How long the shared context stays awake after a cue (cue-audio.ts). */
const REST_MS = 2_600

/** Frequencies (Hz) each cue schedules, in oscillator order. */
function scheduledFreqs(ctx: FakeAudioContext): number[] {
  return ctx.oscillators.map((osc) => osc.frequency.setValueAtTime.mock.calls[0]?.[0] as number)
}

/** The one context a play call should have created. */
function soleContext(): FakeAudioContext {
  const ctx = FakeAudioContext.instances[0]
  if (ctx === undefined) throw new Error('playSettleSound created no AudioContext')
  return ctx
}

describe('playSettleSound', () => {
  beforeEach(() => {
    dropCueAudio(() => {})
    vi.useFakeTimers()
    vi.clearAllMocks()
    FakeAudioContext.instances = []
    FakeAudioContext.ctorError = null
    FakeAudioContext.resumeError = null
    FakeAudioContext.resumeThrows = false
    FakeAudioContext.closeError = null
    FakeAudioContext.scheduleError = null
    vi.stubGlobal('AudioContext', FakeAudioContext)
    vi.stubGlobal('webkitAudioContext', undefined)
  })

  afterEach(() => {
    vi.clearAllTimers()
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it.each(['complete', 'attention', 'error'] as const)(
    'plays each note of the %s cue: three overtones and the tap under them',
    (kind) => {
      playSettleSound(kind)
      const ctx = soleContext()
      const { notes } = CUES[kind]
      const start = 100.02
      expect(scheduledFreqs(ctx)).toEqual(
        notes.flatMap(({ freq }) => [freq, freq * 2.01, freq * 3.93, freq * 1.5]),
      )
      notes.forEach((note, index) => {
        for (const osc of ctx.oscillators.slice(index * 4, index * 4 + 4)) {
          expect(osc.start).toHaveBeenCalledWith(start + note.at)
          expect(osc.stop.mock.calls[0]?.[0]).toBeGreaterThan(start + note.at)
        }
      })
      // The device rests only once the last note has rung out.
      const last = Math.max(...ctx.oscillators.map((osc) => osc.stop.mock.calls[0]?.[0] as number))
      vi.advanceTimersByTime((last - start) * 1000)
      expect(ctx.suspend).not.toHaveBeenCalled()
      vi.advanceTimersByTime(REST_MS)
      expect(ctx.suspend).toHaveBeenCalledTimes(1)
    },
  )

  it('tells the three cues apart by direction: up, open, and down', () => {
    const freqs = (kind: keyof typeof CUES) => CUES[kind].notes.map((note) => note.freq)
    const rises = (list: number[]) => list.at(-1)! > list[0]!
    expect(rises(freqs('complete'))).toBe(true)
    expect(rises(freqs('attention'))).toBe(true)
    expect(rises(freqs('error'))).toBe(false)
  })

  it('resumes the context so a suspended start still sounds', () => {
    playSettleSound('complete')
    expect(soleContext().resume).toHaveBeenCalledTimes(1)
  })

  it('uses the vendor AudioContext fallback', () => {
    vi.stubGlobal('AudioContext', undefined)
    vi.stubGlobal('webkitAudioContext', FakeAudioContext)
    playSettleSound('complete')
    expect(soleContext().oscillators).toHaveLength(12)
  })

  it('logs a missing AudioContext without throwing', () => {
    vi.stubGlobal('AudioContext', undefined)
    expect(() => playSettleSound('complete')).not.toThrow()
    expect(FakeAudioContext.instances).toHaveLength(0)
    expect(logs.warn).toHaveBeenCalledWith('settle sound skipped: no AudioContext available')
  })

  it('logs a constructor failure without throwing', () => {
    const error = new Error('audio device gone')
    FakeAudioContext.ctorError = error
    expect(() => playSettleSound('error')).not.toThrow()
    expect(FakeAudioContext.instances).toHaveLength(0)
    expect(logs.warn).toHaveBeenCalledWith(
      'settle sound skipped: AudioContext construction failed',
      { error },
    )
  })

  it('logs a synchronous resume failure and still puts the context to rest', () => {
    FakeAudioContext.resumeThrows = true
    expect(() => playSettleSound('attention')).not.toThrow()
    expect(logs.warn).toHaveBeenCalledWith('settle sound resume failed', {
      error: new Error('resume failed'),
    })
    vi.advanceTimersByTime(REST_MS)
    expect(soleContext().suspend).toHaveBeenCalledTimes(1)
  })

  it('logs a rejected resume and still puts the context to rest', async () => {
    const error = new Error('resume rejected')
    FakeAudioContext.resumeError = error
    playSettleSound('complete')
    await vi.advanceTimersByTimeAsync(REST_MS)
    expect(logs.warn).toHaveBeenCalledWith('settle sound resume failed', { error })
    expect(soleContext().suspend).toHaveBeenCalledTimes(1)
  })

  it('closes immediately if scheduling fails after a partial has started', () => {
    const error = new Error('oscillator failed')
    FakeAudioContext.scheduleError = error
    expect(() => playSettleSound('complete')).not.toThrow()
    expect(soleContext().oscillators).toHaveLength(1)
    expect(soleContext().oscillators[0]?.start).toHaveBeenCalledTimes(1)
    expect(soleContext().close).toHaveBeenCalledTimes(1)
    expect(logs.warn).toHaveBeenCalledWith('settle sound scheduling failed', { error })
    expect(vi.getTimerCount()).toBe(0)
  })

  it('logs a rejected close without an unhandled rejection', async () => {
    const error = new Error('close rejected')
    FakeAudioContext.closeError = error
    FakeAudioContext.scheduleError = new Error('oscillator failed')
    playSettleSound('error')
    await vi.advanceTimersByTimeAsync(REST_MS)
    expect(logs.warn).toHaveBeenCalledWith('settle sound close failed', { error })
  })

  it('plays every cue on one context and rests it only after the last', () => {
    playSettleSound('complete')
    vi.advanceTimersByTime(REST_MS - 100)
    playSettleSound('error')
    expect(FakeAudioContext.instances).toHaveLength(1)
    vi.advanceTimersByTime(REST_MS - 100)
    expect(soleContext().suspend).not.toHaveBeenCalled()
    vi.advanceTimersByTime(100)
    expect(soleContext().suspend).toHaveBeenCalledTimes(1)
  })

  it('opens a new context after a failed cue closed the last one', () => {
    FakeAudioContext.scheduleError = new Error('oscillator failed')
    playSettleSound('complete')
    FakeAudioContext.scheduleError = null
    playSettleSound('complete')
    expect(FakeAudioContext.instances).toHaveLength(2)
    expect(FakeAudioContext.instances[1]?.oscillators).toHaveLength(12)
  })
})
