/** One look at the recording: what the model heard, and when each word was said. */
export interface Heard {
  text: string
  words: readonly { text: string; t0Ms: number; t1Ms: number }[]
}

/** What is on screen while someone speaks. */
export interface LiveText {
  /** Words that have held still for two looks running. */
  settled: string
  /** The newest words, which the next look may still change. */
  fresh: string
}

const RATE = 16_000
/** Below this there is not enough sound to name a word. */
const MIN_SECONDS = 0.6
/** Past this the finished part is set aside, so a look costs the same all day. */
const CUT_SECONDS = 9
/** The model's own limit for one look. */
const MAX_SECONDS = 28
/** The end of the clip is where a look is wrong; a cut stays clear of it. */
const CUT_MARGIN_MS = 2_000

function join(...parts: string[]): string {
  return parts.filter(Boolean).join(' ')
}

/** The word to cut after: the last sentence end, else the longest pause. */
export function cutAfter(words: Heard['words'], clipMs: number): number {
  let best = -1
  let bestGap = -1
  for (let i = 0; i < words.length - 1; i++) {
    const word = words[i]!
    if (word.t1Ms > clipMs - CUT_MARGIN_MS) break
    if (/[.!?…]["')\]]*$/.test(word.text.trim())) {
      best = i
      bestGap = Number.POSITIVE_INFINITY
      continue
    }
    const gap = words[i + 1]!.t0Ms - word.t1Ms
    if (gap >= bestGap && bestGap !== Number.POSITIVE_INFINITY) {
      best = i
      bestGap = gap
    }
  }
  return best
}

/** Splits `next` where it stops agreeing, word for word, with the look before it. */
export function settle(previous: string, next: string): LiveText {
  const before = previous.split(/\s+/)
  const parts = next.split(/(\s+)/)
  let agreed = 0
  while (agreed * 2 < parts.length && parts[agreed * 2] === before[agreed]) agreed++
  return {
    settled: parts
      .slice(0, agreed * 2)
      .join('')
      .trimEnd(),
    fresh: parts.slice(agreed * 2).join(''),
  }
}

function hasSound(pcm: Float32Array): boolean {
  let peak = 0
  for (let i = 0; i < pcm.length; i += 4) peak = Math.max(peak, Math.abs(pcm[i]!))
  return peak > 0.012
}

/**
 * Follows a running recording and reports the words as they are spoken. Every
 * look re-reads the last few seconds with the model that will transcribe the
 * whole recording, so nothing extra is downloaded and nothing leaves the PC.
 * It never decides the result: the finished recording is transcribed in full.
 */
export function followRecording({
  peek,
  look,
  onText,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
}: {
  peek: (fromSeconds: number) => Float32Array
  /** Null means not now: the model is loading, busy, or missing. */
  look: (pcm: Float32Array) => Promise<Heard | null>
  onText: (text: LiveText) => void
  wait?: (ms: number) => Promise<void>
}): () => void {
  let stopped = false
  let from = 0
  let kept = ''
  let previous = ''
  let slow = 0

  const run = async (): Promise<void> => {
    while (!stopped) {
      const pcm = peek(from)
      const seconds = pcm.length / RATE
      if (seconds < MIN_SECONDS || !hasSound(pcm)) {
        // A long silence is not worth reading again later.
        if (seconds > CUT_SECONDS) from += seconds - 1
        await wait(200)
        continue
      }
      const started = performance.now()
      const heard = await look(seconds > MAX_SECONDS ? pcm.slice(0, MAX_SECONDS * RATE) : pcm)
      if (stopped) return
      if (!heard) {
        await wait(200)
        continue
      }
      const took = performance.now() - started
      const text = heard.text.replace(/\s+/g, ' ').trim()
      const split = settle(previous, text)
      // The model ends every clip like a sentence. Mid-speech that full stop is a
      // guess, and showing it would make it blink as the next words arrive.
      onText({ settled: join(kept, split.settled), fresh: split.fresh.replace(/[.。]$/, '') })
      previous = text

      if (seconds > CUT_SECONDS) {
        const cut = cutAfter(heard.words, seconds * 1000)
        if (cut >= 0) {
          const spaced = text.includes(' ')
          const words = heard.words.map((word) => word.text.trim())
          kept = join(kept, words.slice(0, cut + 1).join(spaced ? ' ' : ''))
          previous = words.slice(cut + 1).join(spaced ? ' ' : '')
          from += (heard.words[cut]!.t1Ms + heard.words[cut + 1]!.t0Ms) / 2000
        } else if (seconds > MAX_SECONDS - 4) {
          // A model that gives no word times: keep it all and start over.
          kept = join(kept, text)
          previous = ''
          from += seconds
        }
      }
      // A model this PC cannot run in time would only delay the real result.
      slow = took > 4_000 ? slow + 1 : 0
      if (slow >= 3) return
      await wait(Math.max(300, took * 0.5))
    }
  }
  void run().catch(() => undefined)
  return () => {
    stopped = true
  }
}
