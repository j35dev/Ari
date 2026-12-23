/** What the speech service asks of its worker process. */
export interface SpeechRequest {
  id: number
  /**
   * `listen` adds sound to a recording that is still running and says what was
   * heard so far; `transcribe` gives the whole recording and wants all of it.
   */
  kind: 'load' | 'transcribe' | 'listen' | 'unload'
  path?: string
  pcm?: Float32Array
  language?: string
  formatText?: boolean
  /** Which running recording this belongs to. */
  listening?: string
  /** Where `pcm` starts in that recording, in samples. */
  from?: number
}
