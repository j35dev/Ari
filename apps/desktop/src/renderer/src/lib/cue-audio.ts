/**
 * The one audio context behind the app's short sounds.
 *
 * Opening a context asks the operating system for its audio device and holds
 * the window still for up to 300 ms, so a context per sound froze the app at
 * the end of every turn. This one is opened once and sleeps between sounds,
 * which releases the device without closing it.
 */

type AudioContextCtor = new () => AudioContext

/** Longer than the longest cue. */
const REST_AFTER_MS = 2_600

let shared: AudioContext | null = null
let restTimer: ReturnType<typeof setTimeout> | undefined

function constructorOf(): AudioContextCtor | null {
  const w = window as unknown as {
    AudioContext?: AudioContextCtor
    webkitAudioContext?: AudioContextCtor
  }
  return w.AudioContext ?? w.webkitAudioContext ?? null
}

/** The context, awake for the length of one cue. Null when there is no Web Audio; throws when the device refuses. */
export function wakeCueAudio(onError: (error: unknown) => void): AudioContext | null {
  if (!shared || shared.state === 'closed') {
    const Ctor = constructorOf()
    if (!Ctor) return null
    shared = new Ctor()
  }
  const context = shared
  clearTimeout(restTimer)
  restTimer = setTimeout(() => void context.suspend().catch(onError), REST_AFTER_MS)
  // A context can start suspended even with the autoplay opt-out; without this
  // the scheduled tones never advance and the cue is silent.
  try {
    void context.resume().catch(onError)
  } catch (error: unknown) {
    onError(error)
  }
  return context
}

/** Gives up on the context, so the next cue opens a new one. */
export function dropCueAudio(onError: (error: unknown) => void): void {
  clearTimeout(restTimer)
  const context = shared
  shared = null
  void context?.close().catch(onError)
}

/** Opens the context while nothing is moving, so the first cue does not have to. */
export function warmCueAudio(): void {
  setTimeout(
    () =>
      requestIdleCallback(() => {
        try {
          wakeCueAudio(() => {})
        } catch {
          // The first cue tries again and logs the reason.
        }
      }),
    4000,
  )
}
