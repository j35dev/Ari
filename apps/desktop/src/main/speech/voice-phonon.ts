import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import type { LocalVoice } from '@ari/contracts/aria-voices'
import type { VoiceRuntime } from './voice-runtime'
import { normalizeSpeech, respell } from './pronunciation'

type Phonon = typeof import('phonon-tts/raw-threads')

/** The package's own choice: past three threads, sharing the work costs more than it saves. */
const THREADS = Math.max(1, Math.min(3, Math.floor(cpus().length / 2)))
/** The package's default. Higher is livelier and less steady. */
const TEMPERATURE = 0.3
/** Fixed, so the same words always sound the same. */
const SEED = 4242424242424242n

type Listener = (event: { data: unknown }) => void

/** A browser `Worker`, as the package expects one, on a Node thread. */
class BrowserWorker {
  private readonly thread: Worker
  private readonly listeners = new Map<Listener, (data: unknown) => void>()
  constructor(url: URL | string) {
    this.thread = new Worker(join(import.meta.dirname, 'voice-thread.js'), {
      workerData: { url: String(url) },
    })
    this.thread.unref()
  }
  addEventListener(_type: string, listener: Listener): void {
    const receive = (data: unknown) => listener({ data })
    this.listeners.set(listener, receive)
    this.thread.on('message', receive)
  }
  removeEventListener(_type: string, listener: Listener): void {
    const receive = this.listeners.get(listener)
    if (receive) this.thread.off('message', receive)
    this.listeners.delete(listener)
  }
  postMessage(message: unknown): void {
    this.thread.postMessage(message)
  }
}

let started: Promise<Phonon> | null = null

/** The engine runs on threads of its own and cannot be unloaded, so it is started once. */
async function start(): Promise<Phonon> {
  Object.assign(globalThis, {
    self: globalThis,
    Worker: BrowserWorker,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
  })
  const find = createRequire(import.meta.url).resolve
  const phonon = await import('phonon-tts/raw-threads')
  const module = async (name: string): Promise<WebAssembly.Module> =>
    WebAssembly.compile(
      new Uint8Array(await readFile(find(`phonon-tts/wasm-threads/${name}.wasm`))),
    )
  // The faster build needs instructions an older processor or system may lack.
  const code = await module('phonon_tts_bg').catch(() => module('phonon_tts_simd_bg'))
  await phonon.default({ module_or_path: code })
  if (THREADS > 1) {
    await phonon.initThreadPool(THREADS - 1)
    phonon.start_cpu_pool(THREADS - 1)
  }
  return phonon
}

export async function loadPhonon(path: string): Promise<VoiceRuntime> {
  const phonon = await (started ??= start())
  const file = async (name: string) => new Uint8Array(await readFile(join(path, name)))
  const model = await phonon.Model.load(
    await file('model.q8.gguf'),
    await file('tokenizer.json'),
    await file('config.json'),
    'q8',
    'en',
    // Numbers and symbols are already words when they get here.
    'none',
    undefined,
    'cpu',
  )
  const voices = new Map<string, number>()
  const indexOf = async (voice: LocalVoice): Promise<number> => {
    const known = voices.get(voice.id)
    if (known !== undefined) return known
    const index = model.add_voice(await file(`${voice.id}.safetensors`))
    voices.set(voice.id, index)
    return index
  }
  return {
    sampleRate: model.sample_rate(),
    async speak(text, voice, _speed, listener) {
      model.start_generation(
        await indexOf(voice),
        respell(normalizeSpeech(text)),
        TEMPERATURE,
        SEED,
      )
      // The engine splits a long piece where sentences end and speaks the parts in turn.
      for (let part = 0; model.next_chunk() !== undefined; part++) {
        if (part > 0) listener.sentenceEnd()
        for (;;) {
          const frame = (await model.generation_step()) as Float32Array | undefined
          if (frame === undefined) break
          listener.sound(frame)
          // Lets a "stop" that has arrived be heard between two frames.
          await setImmediate()
          if (listener.stopped()) {
            model.stop_generation()
            return
          }
        }
      }
    },
  }
}
