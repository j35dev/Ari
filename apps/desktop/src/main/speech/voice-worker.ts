import { setPriority, constants } from 'node:os'
import { join } from 'node:path'
import { localVoice } from '@ari/contracts/aria-voices'
import { verifyDownload } from './download'
import { loadKokoro } from './voice-kokoro'
import { loadPhonon } from './voice-phonon'
import type { VoiceRuntime } from './voice-runtime'
import { voiceModelFor } from './voice-model'
import { canStart, expectedSeconds, PAUSE_SECONDS, Trim } from './voice-sound'

/** What the main process asks of this one. */
export type VoiceRequest =
  | { kind: 'cancel'; generation: number }
  | ({ id: number; voice: string; path: string; pronunciation: string } & (
      { kind: 'load' } | { kind: 'speak'; text: string; speed: number; generation: number }
    ))
/** A request is answered by any number of sounds and then exactly one of the others. */
export type VoiceReply = { id: number } & (
  | { sound: Float32Array; sampleRate: number }
  | { done: true }
  | { cancelled: true }
  | { error: string }
)

/** Sound is sent on in bits of at least this many seconds. */
const BIT = 0.24

let loaded: { path: string; runtime: VoiceRuntime } | null = null
let generation = 0
let queue = Promise.resolve()
try {
  setPriority(process.pid, constants.priority.PRIORITY_BELOW_NORMAL)
} catch {
  /* The OS may deny a priority change. */
}

const send = (reply: VoiceReply): void => process.parentPort?.postMessage(reply)

async function load(request: {
  voice: string
  path: string
  pronunciation: string
}): Promise<VoiceRuntime> {
  if (loaded?.path === request.path) return loaded.runtime
  const { engine, files } = voiceModelFor(localVoice(request.voice))
  loaded = null
  // The manager already checks downloads. Verify once per lifetime before native code reads them.
  for (const file of files) await verifyDownload(join(request.path, file.name), file.sha256)
  const runtime =
    engine === 'phonon'
      ? await loadPhonon(request.path)
      : await loadKokoro(request.path, request.pronunciation)
  loaded = { path: request.path, runtime }
  return runtime
}

async function speak(request: Extract<VoiceRequest, { kind: 'speak' }>): Promise<void> {
  const { id, text, speed } = request
  const runtime = await load(request)
  const stopped = () => request.generation !== generation
  if (stopped()) return send({ id, cancelled: true })
  const rate = runtime.sampleRate
  const trim = new Trim(rate)
  const expected = expectedSeconds(text, speed)
  let waiting: Float32Array[] = []
  let held = 0
  let made = 0
  let started = false
  let firstAt: number | null = null
  let firstLength = 0
  const flush = () => {
    if (!held) return
    const sound = new Float32Array(held)
    let at = 0
    for (const part of waiting) {
      sound.set(part, at)
      at += part.length
    }
    waiting = []
    held = 0
    started = true
    send({ id, sound, sampleRate: rate })
  }
  const add = (samples: Float32Array) => {
    if (!samples.length) return
    waiting.push(samples)
    held += samples.length
  }
  await runtime.speak(text, localVoice(request.voice), speed, {
    stopped,
    sound(samples) {
      made += samples.length / rate
      add(trim.push(samples))
      if (firstAt === null) {
        firstAt = performance.now()
        firstLength = made
        return
      }
      const pace = (performance.now() - firstAt) / 1000 / (made - firstLength)
      if (started ? held >= BIT * rate : canStart({ made: held / rate, pace, expected })) flush()
    },
    sentenceEnd() {
      add(trim.end())
      add(new Float32Array(Math.round((PAUSE_SECONDS.sentence / speed) * rate)))
    },
  })
  if (stopped()) return send({ id, cancelled: true })
  add(trim.end())
  flush()
  send({ id, done: true })
}

process.parentPort?.on('message', (event: { data: VoiceRequest }) => {
  const request = event.data
  if (request.kind === 'cancel') {
    generation = request.generation
    return
  }
  queue = queue.then(async () => {
    try {
      if (request.kind === 'speak') await speak(request)
      else {
        await load(request)
        send({ id: request.id, done: true })
      }
    } catch (error) {
      send({
        id: request.id,
        error: error instanceof Error ? error.message : 'Aria’s voice could not speak.',
      })
    }
  })
})
