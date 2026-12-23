import type { Session, TranscribeModel as Model } from 'transcribe-cpp'
import type { SpeechRequest } from './worker-protocol'
import { Listening, Streaming, joinText, type Heard } from './listening'
import { WINDOWS_SPEECH_RUNTIME_HINT } from './runtime-hint'
import { findPause } from './sound'

const RATE = 16_000
/** Whisper reads half a minute at a time whatever the length, so short pieces gain nothing. */
const CUT_SECONDS = { whisper: 14, other: 9 }

let model: Model | null = null
let session: Session | null = null
let loadedPath: string | null = null
/** Set for good once this computer's graphics card has let a model down. */
let cpuOnly = process.env['ARI_SPEECH_CPU'] === '1'
let hasLoaded = false
let idle: ReturnType<typeof setTimeout> | undefined
let queue = Promise.resolve()

/** The recording that is running, and the look at it that is running. */
let live: { id: string; reader: Listening | Streaming } | null = null
let look: AbortController | null = null

function forget(): void {
  if (live?.reader instanceof Streaming) live.reader.dispose()
  live = null
}

function unload(): void {
  forget()
  session?.dispose()
  session = null
  model?.dispose()
  model = null
  loadedPath = null
}

async function load(path: string): Promise<void> {
  if (loadedPath === path) return
  unload()
  const { TranscribeModel } = await import('transcribe-cpp')
  if (!cpuOnly) {
    try {
      model = await TranscribeModel.load(path)
      session = model.createSession()
      await warmUp(model, session)
    } catch (error) {
      if (!model || model.device.deviceType === 'cpu') throw error
      cpuOnly = true
    }
  }
  if (cpuOnly) {
    unload()
    model = await TranscribeModel.load(path, { backend: 'cpu' })
    session = model.createSession()
  }
  loadedPath = path
  hasLoaded = true
}

/**
 * The first run on a graphics card builds its programs, which can take many
 * seconds. It happens here, before anyone speaks. A built-in graphics chip that
 * cannot keep up even then is worse than the processor.
 */
async function warmUp(loaded: Model, open: Session): Promise<void> {
  const { deviceType } = loaded.device
  if (deviceType !== 'gpu' && deviceType !== 'igpu') return
  const noise = Float32Array.from({ length: 4 * RATE }, (_, i) => Math.sin(i * i) * 0.002)
  await open.run(noise)
  if (deviceType !== 'igpu') return
  const started = performance.now()
  await open.run(noise)
  if (performance.now() - started > 3_000) cpuOnly = true
}

type Ask = Pick<SpeechRequest, 'language' | 'formatText'>

function options(ask: Ask) {
  return {
    ...(ask.language ? { language: ask.language } : {}),
    ...(ask.formatText && model!.supports('pnc') ? { pnc: 'on' as const } : {}),
  }
}

async function read(pcm: Float32Array, ask: Ask, signal?: AbortSignal): Promise<Heard> {
  const most = (model!.capabilities.maxAudioMs / 1000) * RATE
  if (most && pcm.length > most) {
    // Longer than the model can take at once: two pieces, parted at a pause.
    const seconds = most / RATE
    const cut = findPause(pcm, seconds / 2, seconds * 0.95, true) ?? Math.floor(most * 0.9)
    const first = await read(pcm.subarray(0, cut), ask, signal)
    const rest = await read(pcm.subarray(cut), ask, signal)
    return { ...first, text: joinText(first.text.trim(), rest.text.trim()), words: [] }
  }
  const result = await session!.run(pcm, { ...options(ask), ...(signal ? { signal } : {}) })
  const plain = (words: Heard['words'] = []): Heard['words'] =>
    words.map(({ text, t0Ms, t1Ms }) => ({ text, t0Ms, t1Ms }))
  return {
    text: result.text,
    words: plain(result.words),
    segments: plain(result.segments),
    ...(result.language ? { language: result.language } : {}),
  }
}

function open(id: string, ask: Ask): Listening | Streaming {
  if (live?.id === id) return live.reader
  forget()
  const { supportsStreaming, maxAudioMs } = model!.capabilities
  const reader =
    supportsStreaming && !ask.language
      ? new Streaming(
          () =>
            session!.stream({
              ...options(ask),
              ...(model!.accepts({ kind: 'parakeet_buffered' })
                ? { family: { kind: 'parakeet_buffered', chunkMs: 560, rightMs: 560 } }
                : {}),
            }),
          maxAudioMs,
        )
      : new Listening(/whisper/i.test(model!.arch) ? CUT_SECONDS.whisper : CUT_SECONDS.other)
  live = { id, reader }
  return reader
}

async function answer(request: SpeechRequest): Promise<unknown> {
  if (request.kind === 'unload') {
    unload()
    return { text: '' }
  }
  await load(request.path!)
  if (request.kind === 'load') return { text: '' }
  const pcm = request.pcm!
  if (request.kind === 'listen') {
    const reader = open(request.listening!, request)
    const from = request.from ?? 0
    // A gap means this process is newer than the recording: ask for the rest again.
    if (from > reader.received) return { received: reader.received, text: null }
    reader.add(pcm.subarray(reader.received - from))
    look = new AbortController()
    const { signal } = look
    try {
      const text = await reader.look((clip, stop) => read(clip, request, stop), signal)
      return { received: reader.received, text }
    } catch (error) {
      if (!signal.aborted) throw error
      return { received: reader.received, text: null }
    } finally {
      look = null
    }
  }
  if (live && live.id === request.listening) {
    const { reader } = live
    try {
      return await reader.finish(
        pcm,
        (clip, stop) => read(clip, request, stop),
        new AbortController().signal,
      )
    } finally {
      forget()
    }
  }
  // A stream that was left behind would keep the model to itself.
  forget()
  return await read(pcm, request)
}

function reply(heard: Heard): { text: string; language?: string; words?: Heard['words'] } {
  return {
    text: heard.text ?? '',
    ...(heard.language ? { language: heard.language } : {}),
    ...(heard.words?.length ? { words: heard.words } : {}),
  }
}

process.parentPort?.on('message', (event: { data: SpeechRequest }) => {
  const request = event.data
  // The finished recording does not wait for a look that will not help it.
  if (request.kind === 'transcribe' && look) {
    const useful = live?.id === request.listening && live?.reader.stopping(request.pcm!)
    if (!useful) look.abort()
  }
  queue = queue.then(async () => {
    clearTimeout(idle)
    process.parentPort?.postMessage({ id: request.id, started: true })
    const wasLoaded = hasLoaded
    try {
      let result: unknown
      try {
        result = await answer(request)
      } catch (error) {
        // The graphics driver may be at fault. The processor always works, only slower.
        if (cpuOnly || !model || model.device.deviceType === 'cpu') throw error
        cpuOnly = true
        unload()
        result = await answer(request)
      }
      process.parentPort?.postMessage({
        id: request.id,
        result: request.kind === 'transcribe' ? reply(result as Heard) : result,
      })
    } catch (error) {
      unload()
      const message = String(error)
      process.parentPort?.postMessage({
        id: request.id,
        error:
          !wasLoaded &&
          !hasLoaded &&
          process.platform === 'win32' &&
          /shared library|specified module|\.dll/i.test(message)
            ? `${message} ${WINDOWS_SPEECH_RUNTIME_HINT}`
            : message,
      })
    } finally {
      idle = setTimeout(unload, 5 * 60_000)
    }
  })
})
