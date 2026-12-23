import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { app, utilityProcess, type UtilityProcess, type WebContents } from 'electron'
import type { SettingsStore } from '@ari/engine/settings'
import type { RpcResults, SpeechProgress } from '@ari/contracts/rpc'
import {
  condenseReply,
  readableReply,
  speechPieces,
  spokenReply,
  type SpokenPause,
} from '@ari/contracts/aria-voice'
import {
  LOCAL_VOICES,
  localVoice,
  VOICE_SAMPLE_LINE,
  type LocalVoice,
} from '@ari/contracts/aria-voices'
import { getAudioDucking } from './audio-ducking'
import { type SpeechService } from './service'
import { voiceModelFor } from './voice-model'
import { PAUSE_SECONDS, readWav, Trim } from './voice-sound'
import type { VoiceReply, VoiceRequest } from './voice-worker'
import { GROQ_SPEECH_LIMIT, type GroqSpeech, pcmWav, withLocalFallback } from './groq'
import { normalizeCloudSpeech } from './pronunciation'

type Status = RpcResults['aria.voice.status']
interface Clip {
  audio: Uint8Array
  /** How long it takes, including the rest before it. */
  seconds: number
  /** Silence between what came before and this, in seconds. */
  rest: number
}

/** Sound kept ahead of the listener. More only makes work that a "stop" throws away. */
const AHEAD_SECONDS = 8
/** A voice that has been silent this long while working is stuck. */
const STUCK_MS = 60_000

const resources = (): string =>
  app.isPackaged
    ? join(process.resourcesPath, 'voice')
    : join(app.getAppPath(), 'resources', 'voice')

const clip = (samples: Float32Array, sampleRate: number, rest = 0): Clip => ({
  audio: pcmWav(samples, sampleRate),
  seconds: samples.length / sampleRate + rest,
  rest,
})

/** Replacement, cancellation and playback acknowledgments are generation-scoped. */
export class VoiceService {
  private worker: UtilityProcess | null = null
  private pending = new Map<
    number,
    {
      sound?: (samples: Float32Array, sampleRate: number) => void
      resolve: () => void
      reject: (error: Error) => void
      timeout: ReturnType<typeof setTimeout>
    }
  >()
  private nextId = 0
  private generation = 0
  private abort = new AbortController()
  private idle: ReturnType<typeof setTimeout> | undefined
  /** Settles when all audio queued so far has been sent to the player. */
  private tail: Promise<void> = Promise.resolve()
  private loading: Promise<void> | null = null
  private owner = randomUUID()
  private loaded = false
  private error: string | null = null
  private playback = new Map<
    number,
    {
      seconds: number
      finished: Promise<string | undefined>
      resolve: (error?: string) => void
      timeout: ReturnType<typeof setTimeout>
    }
  >()
  publish: (frame: SpeechProgress) => void = () => undefined
  constructor(
    private readonly settings: SettingsStore,
    private readonly models: SpeechService,
    private readonly groq: GroqSpeech,
    private readonly contents: WebContents,
  ) {
    contents.on('render-process-gone', () => this.stop())
    contents.on('did-navigate', () => this.stop())
  }
  private enabled(): boolean {
    return this.settings.current.experimental.ariaEnabled
  }
  /**
   * The chosen voice when it is on this computer, and otherwise the first one
   * that is, so a new voice never silences Aria before it is downloaded.
   */
  private async usable(
    wanted: readonly LocalVoice[] = [
      localVoice(this.settings.current.ariaVoice.voice),
      ...LOCAL_VOICES,
    ],
  ): Promise<{ voice: LocalVoice; path: string } | null> {
    const models = await this.models.models(false)
    for (const voice of wanted) {
      const { installed } = models.find((model) => model.id === voiceModelFor(voice).card.id) ?? {}
      if (installed) return { voice, path: installed.path }
    }
    return null
  }
  async status(): Promise<Status> {
    return {
      voice: (await this.usable())?.voice.id ?? null,
      loaded: this.loaded,
      error: this.error,
    }
  }
  private report(message: string): void {
    this.error = message
    this.publish({ id: 'aria-voice', phase: 'error', received: 0, total: 0, error: message })
  }
  private start(): UtilityProcess {
    const worker = utilityProcess.fork(join(import.meta.dirname, 'voice-worker.js'), [], {
      stdio: 'ignore',
      serviceName: 'Aria voice',
    })
    this.worker = worker
    worker.postMessage({ kind: 'cancel', generation: this.generation } satisfies VoiceRequest)
    worker.on('message', (reply: VoiceReply) => {
      const pending = this.pending.get(reply.id)
      if (!pending || this.worker !== worker) return
      if ('sound' in reply) {
        pending.timeout.refresh()
        pending.sound?.(reply.sound, reply.sampleRate)
        return
      }
      this.pending.delete(reply.id)
      clearTimeout(pending.timeout)
      if ('error' in reply) pending.reject(new Error(reply.error))
      else if ('cancelled' in reply) pending.reject(new Error('Speech interrupted.'))
      else pending.resolve()
    })
    worker.once('exit', () => {
      if (this.worker === worker) this.unload('Aria’s voice stopped. Try again.')
    })
    return worker
  }
  private async request(
    message: { kind: 'load' } | { kind: 'speak'; text: string },
    choice: { voice: LocalVoice; path: string } | null,
    signal?: AbortSignal,
    sound?: (samples: Float32Array, sampleRate: number) => void,
  ): Promise<void> {
    if (!this.enabled()) throw new Error('Aria is off.')
    signal?.throwIfAborted()
    if (!choice)
      throw new Error('Aria has no voice yet. Download one in Settings, under Experimental.')
    const worker = this.worker ?? this.start()
    const id = ++this.nextId
    return new Promise((resolve, reject) => {
      const timeout = setTimeout(
        () => this.unload('Aria’s voice took too long. Try again.'),
        STUCK_MS,
      )
      this.pending.set(id, { sound, resolve, reject, timeout })
      const common = {
        id,
        voice: choice.voice.id,
        path: choice.path,
        pronunciation: join(resources(), 'pronunciation.bin'),
      }
      try {
        worker.postMessage(
          (message.kind === 'load'
            ? { ...common, kind: 'load' }
            : {
                ...common,
                kind: 'speak',
                text: message.text,
                speed: this.settings.current.ariaVoice.speed,
                generation: this.generation,
              }) satisfies VoiceRequest,
        )
      } catch {
        this.unload('Aria’s voice could not start. Try again.')
      }
    })
  }
  /** Loads the voice ahead of the first word. */
  warm(): Promise<void> {
    if (!this.enabled()) return Promise.resolve()
    clearTimeout(this.idle)
    this.loading ??= this.usable()
      .then((choice) => this.request({ kind: 'load' }, choice))
      .then(() => {
        this.loaded = true
        this.error = null
      })
      .catch((error) => {
        this.report(error instanceof Error ? error.message : 'Aria’s voice is not available.')
      })
      .finally(() => {
        this.loading = null
        this.scheduleIdle()
      })
    return this.loading
  }
  private scheduleIdle(): void {
    clearTimeout(this.idle)
    this.idle = setTimeout(() => this.unload(), 5 * 60_000)
    this.idle.unref()
  }
  stop(): void {
    this.generation++
    this.abort.abort()
    this.abort = new AbortController()
    this.tail = Promise.resolve()
    this.worker?.postMessage({
      kind: 'cancel',
      generation: this.generation,
    } satisfies VoiceRequest)
    if (!this.contents.isDestroyed())
      this.contents.send('ari:ariaVoice.audio', { generation: this.generation, stop: true })
    for (const entry of this.playback.values()) {
      clearTimeout(entry.timeout)
      entry.resolve()
    }
    this.playback.clear()
    this.error = null
    this.publish({ id: 'aria-voice', phase: 'cancelled', received: 0, total: 0 })
    getAudioDucking().setActive(this.owner, false)
    this.scheduleIdle()
  }
  played(id: number, generation: number, error?: string): void {
    if (generation !== this.generation) return
    this.finishPlayback(id, error ? 'The sound could not be played. Try again.' : undefined)
  }
  private finishPlayback(id: number, error?: string): void {
    const pending = this.playback.get(id)
    if (!pending) return
    this.playback.delete(id)
    clearTimeout(pending.timeout)
    pending.resolve(error)
    if (!this.playback.size) getAudioDucking().setActive(this.owner, false)
  }
  private play({ audio, seconds, rest }: Clip, generation: number): Promise<string | undefined> {
    if (generation !== this.generation || this.contents.isDestroyed())
      throw new Error('Speech interrupted.')
    const id = ++this.nextId
    let resolve!: (error?: string) => void
    const finished = new Promise<string | undefined>((done) => {
      resolve = done
    })
    const timeout = setTimeout(
      () => this.finishPlayback(id, 'The sound stopped early. Try again.'),
      90_000,
    )
    if (!this.playback.size)
      getAudioDucking().setActive(this.owner, this.settings.current.speech.duckAudio)
    this.playback.set(id, { seconds, finished, resolve, timeout })
    try {
      this.contents.send('ari:ariaVoice.audio', {
        id,
        generation,
        audio,
        rest,
        volume: this.settings.current.ariaVoice.volume,
      })
    } catch {
      this.finishPlayback(id, 'The sound could not be played. Try again.')
    }
    return finished
  }
  /** Waits until there is little enough left to hear that more should be made. */
  private async room(signal: AbortSignal): Promise<void> {
    for (;;) {
      signal.throwIfAborted()
      const clips = [...this.playback.values()]
      if (clips.reduce((total, entry) => total + entry.seconds, 0) <= AHEAD_SECONDS) return
      await clips[0]!.finished
    }
  }
  /**
   * Says a reply. On its own it replaces whatever is being said. With
   * `follow` it queues after the previous passage and can render while it plays.
   */
  speak(reply: string, options: { readAll?: boolean; follow?: boolean } = {}): Promise<void> {
    if (!options.follow) this.stop()
    return this.enqueue((generation, signal, playback) =>
      this.queueReply(reply, options, generation, signal, playback),
    )
  }
  /** Lets the user hear a voice, from a recording when it is not on this computer yet. */
  preview(id: string): Promise<void> {
    this.stop()
    return this.enqueue(async (generation, signal, playback) => {
      const voice = localVoice(id)
      const choice = await this.usable([voice])
      if (choice) return this.say(VOICE_SAMPLE_LINE, choice, generation, signal, playback)
      const audio = new Uint8Array(await readFile(join(resources(), 'samples', `${voice.id}.ogg`)))
      signal.throwIfAborted()
      playback.push(this.play({ audio, seconds: 0, rest: 0 }, generation))
    })
  }
  private enqueue(
    work: (
      generation: number,
      signal: AbortSignal,
      playback: Promise<string | undefined>[],
    ) => Promise<void>,
  ): Promise<void> {
    if (!this.enabled()) return Promise.resolve()
    const generation = this.generation
    const signal = this.abort.signal
    const playback: Promise<string | undefined>[] = []
    const submitted = this.tail.then(() => {
      signal.throwIfAborted()
      this.error = null
      return work(generation, signal, playback)
    })
    this.tail = submitted.catch(() => undefined)
    return submitted
      .catch((error: unknown) => (error instanceof Error ? error.message : 'Speech failed.'))
      .then(async (error) => {
        const results = await Promise.all(playback)
        if (signal.aborted) return
        const failure = error ?? results.find((result) => result !== undefined)
        if (failure) this.report(failure)
        else if (playback.length)
          this.publish({ id: 'aria-voice', phase: 'complete', received: 0, total: 0 })
        this.scheduleIdle()
      })
  }
  private async queueReply(
    reply: string,
    options: { readAll?: boolean },
    generation: number,
    signal: AbortSignal,
    playback: Promise<string | undefined>[],
  ): Promise<void> {
    const authored = options.readAll ? null : spokenReply(reply)
    const text = options.readAll ? readableReply(reply) : (authored?.text ?? condenseReply(reply))
    if (!text) return
    if (this.settings.current.ariaVoice.engine === 'groq')
      return this.sayWithGroq(text, authored?.tone, generation, signal, playback)
    return this.say(text, await this.usable(), generation, signal, playback)
  }
  /** Says text with a voice on this computer, playing each piece while it is being made. */
  private async say(
    text: string,
    choice: { voice: LocalVoice; path: string } | null,
    generation: number,
    signal: AbortSignal,
    playback: Promise<string | undefined>[],
    before: SpokenPause = 'paragraph',
  ): Promise<void> {
    const { speed } = this.settings.current.ariaVoice
    clearTimeout(this.idle)
    let pause = before
    for (const piece of speechPieces(text)) {
      await this.room(signal)
      let rest = PAUSE_SECONDS[pause] / speed
      await this.request({ kind: 'speak', text: piece.text }, choice, signal, (samples, rate) => {
        if (signal.aborted) return
        playback.push(this.play(clip(samples, rate, rest), generation))
        rest = 0
      })
      signal.throwIfAborted()
      this.loaded = true
      pause = piece.pause
    }
  }
  private async sayWithGroq(
    text: string,
    tone: string | undefined,
    generation: number,
    signal: AbortSignal,
    playback: Promise<string | undefined>[],
  ): Promise<void> {
    const pieces = speechPieces(text, {
      limit: GROQ_SPEECH_LIMIT,
      length: (part) => normalizeCloudSpeech(part).length,
    })
    let cloud = true
    let pause: SpokenPause = 'paragraph'
    for (const [index, piece] of pieces.entries()) {
      await this.room(signal)
      const before = pause
      pause = piece.pause
      const local = async () => {
        await this.say(piece.text, await this.usable(), generation, signal, playback, before)
        return null
      }
      if (!cloud) {
        await local()
        continue
      }
      const said = normalizeCloudSpeech(piece.text)
      const directed = tone && index === 0 ? `[${tone}] ${said}` : said
      const audio = await withLocalFallback(
        () =>
          this.groq.speak(
            directed.length <= GROQ_SPEECH_LIMIT ? directed : said,
            this.settings.current.ariaVoice.groqVoice,
            signal,
          ),
        local,
        (message) => {
          cloud = false
          this.report(message)
        },
        signal,
      )
      signal.throwIfAborted()
      if (audio) playback.push(this.play(cloudClip(audio, before), generation))
    }
  }
  configure(): void {
    this.stop()
    if (!this.enabled()) this.unload()
  }
  unload(message = 'Aria’s voice was put away.'): void {
    clearTimeout(this.idle)
    const worker = this.worker
    this.worker = null
    worker?.kill()
    this.loaded = false
    for (const pending of this.pending.values()) {
      clearTimeout(pending.timeout)
      pending.reject(new Error(message))
    }
    this.pending.clear()
  }
  dispose(): void {
    this.stop()
    this.unload()
  }
}

/** Groq pads its clips with silence; ours are trimmed so the rests between them are even. */
function cloudClip(audio: Uint8Array, pause: SpokenPause): Clip {
  const rest = PAUSE_SECONDS[pause]
  const wav = readWav(audio)
  if (!wav) return { audio, seconds: 0, rest }
  const trim = new Trim(wav.sampleRate)
  const words = trim.push(wav.samples)
  const tail = trim.end()
  const samples = new Float32Array(words.length + tail.length)
  samples.set(words)
  samples.set(tail, words.length)
  return clip(samples, wav.sampleRate, rest)
}
