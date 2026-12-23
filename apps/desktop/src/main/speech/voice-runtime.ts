import type { LocalVoice } from '@ari/contracts/aria-voices'

export interface VoiceListener {
  /** Takes the next bit of sound. */
  sound(samples: Float32Array): void
  /** One sentence is over and another follows in the same piece. */
  sentenceEnd(): void
  /** Whether nobody is waiting for this any more. */
  stopped(): boolean
}

/** A loaded voice model. */
export interface VoiceRuntime {
  readonly sampleRate: number
  /** Says one piece of text, handing over sound as it is made. */
  speak(text: string, voice: LocalVoice, speed: number, listener: VoiceListener): Promise<void>
}
