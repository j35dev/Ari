import type { DictationWord } from '../../shared/dictation-format'
import { findPause, findVoice } from './sound'

/** What a model made of one clip. Times are from the start of the clip. */
export interface Heard {
  text: string
  language?: string
  words: DictationWord[]
  /** Longer stretches, for models that do not time single words. */
  segments?: DictationWord[]
}

/** What is on screen while someone speaks. */
export interface LiveText {
  /** Words that have held still for two looks running. */
  settled: string
  /** The newest words, which the next look may still change. */
  fresh: string
}

export type Read = (pcm: Float32Array, signal: AbortSignal) => Promise<Heard>

const RATE = 16_000
/** Below this there is not enough sound to name a word. */
const MIN_SECONDS = 0.6
/** The end of a clip is where a model is wrong; a cut stays clear of it. */
const CUT_MARGIN_MS = 2_000
/** Past this a cut is made at a pause, even without a finished sentence. */
const LONGEST_FACTOR = 2
/** Room left around speech, so a soft first or last sound is not clipped. */
const PADDING = Math.round(0.25 * RATE)

/** Joins pieces that were read apart; one after a finished sentence starts like one. */
export function joinText(...parts: string[]): string {
  return parts.filter(Boolean).reduce((text, part) => {
    if (!text) return part
    const next = /[.!?…]["')\]]*$/.test(text)
      ? part.replace(/^\p{Ll}(?=[\p{Ll}']*(?:[\s,.!?;:]|$))/u, (letter) => letter.toUpperCase())
      : part
    return `${text} ${next}`
  }, '')
}

/** The entry to cut after: the last sentence end, else (`anywhere`) the longest pause. */
export function cutAfter(words: readonly DictationWord[], clipMs: number, anywhere = true): number {
  let sentence = -1
  let pause = -1
  let longest = -1
  for (let i = 0; i < words.length - 1; i++) {
    const word = words[i]!
    if (word.t1Ms > clipMs - CUT_MARGIN_MS) break
    if (/[.!?…。！？]["')\]]*$/.test(word.text.trim())) sentence = i
    const gap = words[i + 1]!.t0Ms - word.t1Ms
    if (gap >= longest) {
      pause = i
      longest = gap
    }
  }
  return sentence >= 0 || !anywhere ? sentence : pause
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

/**
 * A piece read on its own ends like a sentence. When the look that ran past its
 * end heard the sentence go on, the full stop goes.
 */
export function withoutGuessedStop(piece: string, look: string): string {
  const bare = /^(.*[^.。])[.。]$/s.exec(piece.trim())
  if (!bare) return piece.trim()
  const last = bare[1]!.split(/\s+/).slice(-2).join(' ')
  const at = look.toLowerCase().indexOf(last.toLowerCase())
  if (at < 0) return piece.trim()
  return /^[.!?…。]/.test(look.slice(at + last.length)) ? piece.trim() : bare[1]!
}

/**
 * Reads a recording while it is still running, so that little is left to do
 * when it stops. Every look reads the unfinished end again; finished sentences
 * are set aside for good, with sound on both sides of the cut when they were
 * read. Stopping then reads only the end, or nothing at all when the last look
 * already heard everything.
 */
export class Listening {
  /** Samples received. */
  received = 0
  #pcm = new Float32Array(0)
  /** Where the unfinished end starts, in samples from the start of the recording. */
  #from = 0
  #text = ''
  #words: DictationWord[] = []
  #language: string | undefined
  #previous = ''
  #last: { from: number; to: number; level: number; heard: Heard } | null = null
  /** Up to where the look that is running now will have heard. */
  #reading = 0
  #stopping = false
  readonly #cutSeconds: number

  constructor(cutSeconds = 9) {
    this.#cutSeconds = cutSeconds
  }

  /** Adds sound that follows what is already here. */
  add(pcm: Float32Array): void {
    const next = new Float32Array(this.#pcm.length + pcm.length)
    next.set(this.#pcm)
    next.set(pcm, this.#pcm.length)
    this.#pcm = next
    this.received += pcm.length
  }

  /** Reads the unfinished end; null when there is nothing new to hear in it. */
  async look(read: Read, signal: AbortSignal): Promise<LiveText | null> {
    const pcm = this.#pcm
    const voice = findVoice(pcm)
    const seconds = pcm.length / RATE
    if (voice.to - voice.from < MIN_SECONDS * RATE) {
      // A long silence is not worth reading again later.
      if (!voice.to && seconds > this.#cutSeconds) this.#drop(pcm.length - RATE)
      return null
    }
    if (this.#last?.from === this.#from && this.#from + voice.to <= this.#last.to) return null
    const start = Math.max(0, voice.from - PADDING)
    const end = Math.min(pcm.length, voice.to + PADDING)
    this.#reading = this.#from + end
    const heard = shift(
      await read(pcm.subarray(start, end), signal).finally(() => {
        this.#reading = 0
      }),
      (start / RATE) * 1000,
    )
    this.#language = heard.language ?? this.#language
    this.#last = { from: this.#from, to: this.#from + end, level: voice.level, heard }
    const text = heard.text.replace(/\s+/g, ' ').trim()
    const split = settle(this.#previous, text)
    this.#previous = text
    const shown = {
      settled: joinText(this.#text, split.settled),
      // The model ends every clip like a sentence. Mid-speech that full stop is a
      // guess, and showing it would make it blink as the next words arrive.
      fresh: split.fresh.replace(/[.。]$/, ''),
    }
    if (seconds > this.#cutSeconds && !this.#stopping)
      await this.#setAside(heard, text, end, read, signal)
    return shown
  }

  async #setAside(
    heard: Heard,
    text: string,
    end: number,
    read: Read,
    signal: AbortSignal,
  ): Promise<void> {
    const long = end / RATE > this.#cutSeconds * LONGEST_FACTOR
    const units = heard.words.length ? heard.words : (heard.segments ?? [])
    const cut = cutAfter(units, (end / RATE) * 1000, long)
    if (cut >= 0) {
      const spaced = text.includes(' ')
      const say = (part: DictationWord[]): string =>
        part.map((word) => word.text.trim()).join(spaced ? ' ' : '')
      const timed = heard.words.length > 0
      const rest = units.slice(cut + 1)
      const at = Math.round(((units[cut]!.t1Ms + rest[0]!.t0Ms) / 2000) * RATE)
      const level = this.#last!.level
      this.#keep(say(units.slice(0, cut + 1)), timed ? units.slice(0, cut + 1) : [])
      this.#previous = say(rest)
      this.#drop(at)
      // The rest was heard as well, and may turn out to be all there was.
      this.#last = {
        from: this.#from,
        to: this.#from - at + end,
        level,
        heard: shift({ text: this.#previous, words: timed ? rest : [] }, (-at / RATE) * 1000),
      }
      return
    }
    if (units.length > 1) return
    // No times at all: cut at a pause and read the finished piece once by itself.
    const seconds = end / RATE
    const pause = findPause(this.#pcm, this.#cutSeconds / 2, seconds - CUT_MARGIN_MS / 1000, long)
    if (pause === null) return
    const piece = await read(this.#pcm.subarray(0, pause), signal)
    this.#keep(withoutGuessedStop(piece.text, text), [])
    this.#previous = ''
    this.#drop(pause)
  }

  #keep(text: string, words: DictationWord[]): void {
    this.#text = joinText(this.#text, text)
    this.#words.push(...shift({ text, words }, (this.#from / RATE) * 1000).words)
  }

  #drop(samples: number): void {
    this.#pcm = this.#pcm.slice(samples)
    this.#from += samples
    this.#last = null
  }

  /** Whether a look that heard everything up to `to` leaves no speech unheard. */
  #covers(recording: Float32Array, to: number): boolean {
    if (!to) return false
    const rest = recording.subarray(Math.max(0, Math.min(recording.length, to) - PADDING))
    const { from, to: end } = findVoice(rest, this.#last?.level ?? findVoice(recording).level)
    return from === end
  }

  /**
   * The recording is over. True when the look that is running now is worth
   * waiting for, because nothing was said after the sound it is reading.
   */
  stopping(recording: Float32Array): boolean {
    this.#stopping = true
    return this.#covers(recording, this.#reading)
  }

  /** The whole text, given the finished recording this one was fed from. */
  async finish(recording: Float32Array, read: Read, signal: AbortSignal): Promise<Heard> {
    let end = this.#last?.heard
    if (!end || !this.#covers(recording, this.#last!.to)) {
      const pcm = recording.subarray(this.#from)
      const voice = findVoice(pcm)
      if (voice.to === voice.from) end = { text: '', words: [] }
      else {
        const start = Math.max(0, voice.from - PADDING)
        end = shift(
          await read(pcm.subarray(start, Math.min(pcm.length, voice.to + PADDING)), signal),
          (start / RATE) * 1000,
        )
      }
    }
    const language = end.language ?? this.#language
    return {
      // A comma was left waiting for words that never came.
      text: joinText(this.#text, end.text.trim()).replace(/,$/, '.'),
      words: [...this.#words, ...shift(end, (this.#from / RATE) * 1000).words],
      ...(language ? { language } : {}),
    }
  }
}

function shift(heard: Heard, ms: number): Heard {
  const move = (words: DictationWord[]): DictationWord[] =>
    words.map((word) => ({ ...word, t0Ms: word.t0Ms + ms, t1Ms: word.t1Ms + ms }))
  return {
    ...heard,
    words: move(heard.words),
    ...(heard.segments ? { segments: move(heard.segments) } : {}),
  }
}

/** The parts of the engine's own stream that are used here. */
export interface EngineStream {
  feed(pcm: Float32Array): Promise<unknown>
  finalize(): Promise<unknown>
  readonly text: { full: string; committed: string; tentative: string }
  readonly snapshot: { text: string; language: string; words: DictationWord[] }
  reset(): void
}

/**
 * The same for a model that reads sound as it comes: it hears every part once,
 * and stopping only takes the last moment.
 */
export class Streaming {
  received = 0
  #waiting: Float32Array[] = []
  #stream: EngineStream | null = null
  /** Samples given to the stream that is open now, and to those before it. */
  #fed = 0
  #before = 0
  #text = ''
  #words: DictationWord[] = []
  #language: string | undefined
  readonly #open: () => Promise<EngineStream>
  /** How much one stream can take; 0 for no limit. */
  readonly #most: number

  constructor(open: () => Promise<EngineStream>, maxAudioMs = 0) {
    this.#open = open
    this.#most = (maxAudioMs / 1000) * RATE
  }

  add(pcm: Float32Array): void {
    this.#waiting.push(pcm)
    this.received += pcm.length
  }

  async look(): Promise<LiveText | null> {
    while (this.#waiting.length) await this.#feed(this.#waiting.shift()!)
    const now = this.#stream?.text
    if (!now?.full.trim() && !this.#text) return null
    return {
      settled: joinText(this.#text, now?.committed.trim() ?? ''),
      fresh: (now?.tentative ?? '').trim().replace(/[.。]$/, ''),
    }
  }

  async #feed(pcm: Float32Array): Promise<void> {
    if (this.#most && this.#fed + pcm.length > this.#most * 0.7) {
      // The next pause is a good place for a new stream; near the limit any place is.
      const full = this.#fed + pcm.length > this.#most * 0.95
      const pause = findPause(pcm, 0, pcm.length / RATE, full)
      if (pause !== null) {
        await this.#give(pcm.subarray(0, pause))
        await this.#close()
        return this.#feed(pcm.subarray(pause))
      }
    }
    await this.#give(pcm)
  }

  async #give(pcm: Float32Array): Promise<void> {
    if (!pcm.length) return
    this.#stream ??= await this.#open()
    await this.#stream.feed(pcm.slice())
    this.#fed += pcm.length
  }

  async #close(): Promise<void> {
    const stream = this.#stream
    if (!stream) return
    await stream.finalize()
    const { text, language, words } = stream.snapshot
    this.#text = joinText(this.#text, text.trim())
    this.#language = language || this.#language
    this.#words.push(...shift({ text, words }, (this.#before / RATE) * 1000).words)
    this.dispose()
    this.#before += this.#fed
    this.#fed = 0
  }

  /** Every look counts here, so there is never one to give up on. */
  stopping(): boolean {
    return true
  }

  async finish(recording: Float32Array): Promise<Heard> {
    const rest = recording.subarray(this.received)
    // In pieces, so that a limit on one stream can be met at a pause.
    for (let at = 0; at < rest.length; at += 4 * RATE) this.add(rest.subarray(at, at + 4 * RATE))
    await this.look()
    await this.#close()
    return {
      text: this.#text,
      words: this.#words,
      ...(this.#language ? { language: this.#language } : {}),
    }
  }

  dispose(): void {
    this.#stream?.reset()
    this.#stream = null
  }
}
