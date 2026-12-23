export interface VoiceAudio {
  id?: number
  generation: number
  stop?: boolean
  audio?: Uint8Array
  /** Silence between the clip before and this one, in seconds. */
  rest?: number
  volume?: number
}

/** The rate Aria's voices speak at. The same rate here means clips join without resampling. */
const SAMPLE_RATE = 24_000
/** Time to set up the first clip, so its start is not already past when it plays. */
const LEAD_SECONDS = 0.03
/** Speech that is stopped fades this fast; a hard cut would click. */
const FADE_SECONDS = 0.012

/** Decode in arrival order and schedule ready clips on the audio clock. */
export class VoicePlayback {
  private context: AudioContext | null = null
  private sources = new Map<AudioBufferSourceNode, GainNode>()
  private ready = Promise.resolve()
  private nextStart = 0
  private abort = new AbortController()
  private generation = -1
  constructor(
    private readonly acknowledge: (id: number, generation: number, error?: string) => void,
    private readonly create = () => new AudioContext({ sampleRate: SAMPLE_RATE }),
  ) {}
  stop(): void {
    // Invalidate pending decode/resume work immediately, before the main IPC stop returns.
    this.generation++
    this.halt()
  }
  private halt(): void {
    this.abort.abort()
    this.abort = new AbortController()
    this.ready = Promise.resolve()
    this.nextStart = 0
    const now = this.context?.currentTime ?? 0
    for (const [source, gain] of this.sources) {
      gain.gain.setValueAtTime(gain.gain.value, now)
      gain.gain.linearRampToValueAtTime(0, now + FADE_SECONDS)
      source.stop(now + FADE_SECONDS)
    }
    this.sources.clear()
  }
  async observe(frame: VoiceAudio): Promise<void> {
    if (frame.generation < this.generation) return
    if (frame.generation > this.generation || frame.stop) {
      this.halt()
      this.generation = frame.generation
    }
    const { audio, generation, id, volume, rest } = frame
    if (frame.stop || !audio || id === undefined) return
    const signal = this.abort.signal
    this.ready = this.ready.then(() =>
      this.schedule(id, generation, audio, volume ?? 1, rest ?? 0, signal),
    )
    await this.ready
  }
  private async schedule(
    id: number,
    generation: number,
    audio: Uint8Array,
    volume: number,
    rest: number,
    signal: AbortSignal,
  ): Promise<void> {
    if (signal.aborted) return
    try {
      const context = (this.context ??= this.create())
      const buffer = await context.decodeAudioData(new Uint8Array(audio).buffer)
      if (signal.aborted) return
      if (context.state !== 'running') await context.resume()
      if (signal.aborted) return
      const source = context.createBufferSource()
      source.buffer = buffer
      const gain = context.createGain()
      gain.gain.value = volume
      source.connect(gain)
      gain.connect(context.destination)
      const disconnect = () => {
        source.disconnect()
        gain.disconnect()
      }
      const { currentTime } = context
      const start =
        this.nextStart + rest > currentTime ? this.nextStart + rest : currentTime + LEAD_SECONDS
      try {
        source.start(start)
      } catch (error) {
        disconnect()
        throw error
      }
      this.sources.set(source, gain)
      this.nextStart = start + buffer.duration
      source.onended = () => {
        disconnect()
        this.sources.delete(source)
        if (!signal.aborted) this.acknowledge(id, generation)
      }
    } catch {
      if (!signal.aborted) this.acknowledge(id, generation, 'Playback failed')
    }
  }
  dispose(): void {
    this.stop()
    void this.context?.close()
  }
}
