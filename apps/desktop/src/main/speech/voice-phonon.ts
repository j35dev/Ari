import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'
import { Worker } from 'node:worker_threads'
import type { LocalVoice } from '@ari/contracts/aria-voices'
import type * as PhononModule from 'phonon-tts/raw-threads'
import type { VoiceRuntime } from './voice-runtime'
import { normalizeSpeech, respell } from './pronunciation'

type Phonon = typeof PhononModule

/** The package's own choice: past three threads, sharing the work costs more than it saves. */
const THREADS = Math.max(1, Math.min(3, Math.floor(cpus().length / 2)))
/** The package's default. Higher is livelier and less steady. */
const TEMPERATURE = 0.3
/** Fixed, so the same words always sound the same. */
const SEED = 4242424242424242n

type Listener = (event: { data: unknown }) => void

/** Threads cannot read inside Ari's packed archive, so their files are kept beside it. */
const onDisk = (path: string): string =>
  path.replace(/([\\/]app(?:-\w+)?\.asar)(?=[\\/])/, '$1.unpacked')

/** A browser `Worker`, as the package expects one, on a Node thread. */
class BrowserWorker {
  private readonly thread: Worker
  private readonly listeners = new Map<Listener, (data: unknown) => void>()
  constructor(url: URL | string) {
    this.thread = new Worker(onDisk(join(import.meta.dirname, 'voice-thread.js')), {
      workerData: { url: onDisk(String(url)) },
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

/**
 * The model's own setting for slower and faster speech, measured with several
 * sentences: speed on the left, setting on the right.
 */
const PACES = [
  [0.86, 0.6],
  [0.9, 0.3],
  [0.95, 0.15],
  [1, 0],
  [1.13, -0.15],
  [1.18, -0.3],
  [1.27, -0.6],
] as const

export function paceFor(speed: number): number {
  let [below, setting] = PACES[0] as readonly [number, number]
  if (speed <= below) return setting
  for (const [above, next] of PACES) {
    if (speed <= above)
      return above === below
        ? next
        : setting + ((speed - below) / (above - below)) * (next - setting)
    below = above
    setting = next
  }
  return setting
}

export async function loadPhonon(path: string): Promise<VoiceRuntime> {
  const phonon = await (started ??= start())
  const file = async (name: string) => new Uint8Array(await readFile(join(path, name)))
  const load = async (pace: number) => ({
    pace,
    voices: new Map<string, number>(),
    model: await phonon.Model.load(
      await file('model.q8.gguf'),
      await file('tokenizer.json'),
      await file('config.json'),
      'q8',
      'en',
      // Numbers and symbols are already words when they get here.
      'none',
      [`duration_delta=${pace}`],
      'cpu',
    ),
  })
  let current = await load(0)
  const sampleRate = current.model.sample_rate()
  /** The model with its speed set, which it only takes when it is loaded, and the voice in it. */
  const prepare = async (voice: LocalVoice, speed: number) => {
    const pace = Math.round(paceFor(speed) * 100) / 100
    if (pace !== current.pace) {
      const next = await load(pace)
      current.model.free()
      current = next
    }
    const { model, voices } = current
    let index = voices.get(voice.id)
    if (index === undefined) {
      index = model.add_voice(await file(`${voice.id}.safetensors`))
      voices.set(voice.id, index)
    }
    return { model, index }
  }
  return {
    sampleRate,
    async speak(text, voice, speed, listener) {
      const { model, index } = await prepare(voice, speed)
      model.start_generation(index, respell(normalizeSpeech(text)), TEMPERATURE, SEED)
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
