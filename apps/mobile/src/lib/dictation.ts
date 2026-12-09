/**
 * Speaking a message instead of typing it, through the browser's own speech
 * recognition (Chrome on Android, Safari on iPhone). The audio is handled by
 * the browser and its speech service; Ari only receives the words, and they
 * land in the composer to be read before anything is sent.
 */

interface RecognitionAlternative {
  transcript: string
}
interface RecognitionResult {
  isFinal: boolean
  0: RecognitionAlternative
}
interface RecognitionEvent {
  resultIndex: number
  results: ArrayLike<RecognitionResult>
}
interface Recognition {
  lang: string
  continuous: boolean
  interimResults: boolean
  onresult: ((event: RecognitionEvent) => void) | null
  onerror: ((event: { error: string }) => void) | null
  onend: (() => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}
type RecognitionConstructor = new () => Recognition

function constructorOf(scope: unknown): RecognitionConstructor | null {
  const host = scope as {
    SpeechRecognition?: RecognitionConstructor
    webkitSpeechRecognition?: RecognitionConstructor
  }
  return host.SpeechRecognition ?? host.webkitSpeechRecognition ?? null
}

export function dictationSupported(scope: unknown = globalThis): boolean {
  return constructorOf(scope) !== null
}

/** Why listening stopped, in words for under the composer. `null` is an ordinary stop. */
export function dictationFailure(error: string): string | null {
  switch (error) {
    case 'no-speech':
    case 'aborted':
      return null
    case 'not-allowed':
    case 'service-not-allowed':
      return 'Allow the microphone for Ari in your browser settings to dictate.'
    case 'audio-capture':
      return 'No microphone was found.'
    case 'network':
      return 'Dictation needs a connection to the speech service.'
    default:
      return 'Dictation stopped unexpectedly.'
  }
}

/** Dictated words joined onto what was already typed, with one space between. */
export function appendDictation(typed: string, spoken: string): string {
  const words = spoken.trim()
  if (words === '') return typed
  return typed === '' || /\s$/.test(typed) ? `${typed}${words}` : `${typed} ${words}`
}

export interface Dictation {
  stop: () => void
}

/**
 * Starts listening. `onText` receives everything heard so far in this run:
 * the settled words and the phrase still being recognised.
 */
export function startDictation(
  handlers: {
    onText: (settled: string, tentative: string) => void
    onEnd: (failure: string | null) => void
  },
  scope: unknown = globalThis,
): Dictation {
  const Constructor = constructorOf(scope)
  if (Constructor === null) throw new Error('This browser cannot dictate.')
  const recognition = new Constructor()
  recognition.lang = (scope as { navigator?: { language?: string } }).navigator?.language ?? 'en-US'
  recognition.continuous = true
  recognition.interimResults = true
  let settled = ''
  let failure: string | null = null
  recognition.onresult = (event) => {
    let tentative = ''
    for (let index = event.resultIndex; index < event.results.length; index++) {
      const result = event.results[index]
      if (result === undefined) continue
      if (result.isFinal) settled = appendDictation(settled, result[0].transcript)
      else tentative += result[0].transcript
    }
    handlers.onText(settled, tentative.trim())
  }
  recognition.onerror = (event) => {
    failure = dictationFailure(event.error)
  }
  recognition.onend = () => handlers.onEnd(failure)
  recognition.start()
  return { stop: () => recognition.stop() }
}
