import type { WidgetState } from '../../main/aria-widget/model'
import type { RecordingEvents } from '../src/features/speech/recorder'
import { followRecording, type Listen } from '../src/features/speech/live-transcript'

export interface Recording {
  stop(): Promise<Float32Array>
  cancel(): void
  level(): number
  peek?(fromSeconds: number): Float32Array
}

export interface RecordingDeps {
  record(events?: RecordingEvents): Promise<Recording>
  invoke(method: string, params?: unknown): Promise<unknown>
}

export function hasSpeech(pcm: Float32Array): boolean {
  if (pcm.length < 160) return false
  let energy = 0
  for (const sample of pcm) energy += sample * sample
  return energy / pcm.length > 0.000001
}

/** Recording acquisition may outlive a quick release or cancellation. */
export class RecordingFlow {
  private state: WidgetState | null = null
  private recording: Promise<Recording> | null = null
  private meter: Recording | null = null
  /** Ends handing the running recording to the engine. */
  private unfollow: (() => void) | null = null
  private readonly run = crypto.randomUUID()
  private stopped = false
  private disposed = false

  constructor(private readonly deps: RecordingDeps) {}

  observe(state: WidgetState): void {
    if (this.disposed) return
    const previous = this.state
    this.state = state
    if (previous?.id !== state.id) this.cancel()
    if (state.phase === 'listening' && !this.recording) {
      this.stopped = false
      this.recording = this.begin(state.id)
      void this.recording.catch(() => undefined)
    } else if (state.phase === 'transcribing' && !this.stopped) {
      this.stopped = true
      void this.release(state.id)
    } else if (!['listening', 'transcribing'].includes(state.phase)) this.cancel()
  }

  level(): number {
    return this.meter?.level() ?? 0
  }

  private active(id: number): boolean {
    return (
      !this.disposed &&
      this.state?.id === id &&
      (this.state.phase === 'listening' || this.state.phase === 'transcribing')
    )
  }

  /** The engine reads along while the key is held, so letting go is answered sooner. */
  private follow(id: number, recording: Recording): void {
    this.unfollow = followRecording({
      listening: this.name(id),
      peek: (from) => recording.peek!(from),
      listen: (clip) =>
        this.deps
          .invoke('speech.listen', { ...clip, shown: false })
          .catch(() => null) as ReturnType<Listen>,
    })
  }

  private name(id: number): string {
    return `${this.run}:${id}`
  }

  private async begin(id: number): Promise<Recording> {
    // Loading the model takes seconds; the key being pressed is the time to start.
    void this.deps
      .invoke('speech.listen', {
        listening: 'warm',
        from: 0,
        pcm: new Float32Array(0),
        shown: false,
      })
      .catch(() => undefined)
    try {
      const recording = await this.deps.record({
        onReady: () => {
          if (!this.disposed && this.state?.id === id && this.state.phase === 'listening')
            void this.deps.invoke('ariaWidget.capture', { id, active: true }).catch(() => undefined)
        },
        onStopped: () => {
          void this.deps.invoke('ariaWidget.capture', { id, active: false }).catch(() => undefined)
        },
        onError: (error) => {
          if (this.active(id))
            void this.deps
              .invoke('ariaWidget.error', { id, text: error.message, setup: false })
              .catch(() => undefined)
        },
      })
      if (!this.active(id)) recording.cancel()
      else {
        this.meter = recording
        if (recording.peek && !this.stopped) this.follow(id, recording)
      }
      return recording
    } catch (error) {
      if (this.active(id)) {
        const text = error instanceof Error ? error.message : 'Could not access the microphone.'
        await this.deps.invoke('ariaWidget.error', {
          id,
          text,
          setup: false,
        })
      }
      throw error
    }
  }

  private async release(id: number): Promise<void> {
    try {
      const recording = await this.recording
      if (!this.active(id)) return
      if (!recording) {
        await this.deps.invoke('ariaWidget.complete', { id, text: '' })
        return
      }
      this.unfollow?.()
      const pcm = await recording.stop()
      this.meter = null
      if (!this.active(id)) return
      if (!hasSpeech(pcm)) {
        await this.deps.invoke('ariaWidget.complete', { id, text: '' })
        return
      }
      const result = (await this.deps.invoke('speech.transcribe', {
        pcm,
        listening: this.name(id),
      })) as { text: string }
      if (this.active(id)) await this.deps.invoke('ariaWidget.complete', { id, text: result.text })
    } catch (error) {
      if (this.active(id)) {
        const status = (await this.deps.invoke('speech.status').catch(() => ({ ready: true }))) as {
          ready: boolean
        }
        if (!this.active(id)) return
        await this.deps.invoke('ariaWidget.error', {
          id,
          text: !status.ready
            ? 'Set up speech to text in Settings'
            : error instanceof Error
              ? error.message
              : 'Could not transcribe speech.',
          setup: !status.ready,
        })
      }
    }
  }

  private cancel(): void {
    const pending = this.recording
    this.recording = null
    this.meter = null
    this.unfollow?.()
    this.unfollow = null
    void pending?.then(
      (recording) => recording.cancel(),
      () => undefined,
    )
  }

  dispose(): void {
    this.disposed = true
    this.cancel()
  }
}
