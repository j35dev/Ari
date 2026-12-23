import { readFile } from 'node:fs/promises'
import { createRequire } from 'node:module'
import { cpus } from 'node:os'
import { join } from 'node:path'
import type { VoiceRuntime } from './voice-runtime'
import { LetterToSound } from './letter-to-sound'
import { parseDictionary, Phonemes } from './phonemes'
import { normalizeSpeech } from './pronunciation'

interface Tts {
  readonly sampleRate: number
  generateAsync(request: {
    text: string
    enableExternalBuffer: boolean
    generationConfig: {
      sid: number
      speed: number
      silenceScale: number
      phonemeCodepoints: number[][]
    }
    onProgress?: () => number
  }): Promise<{ samples: Float32Array; sampleRate: number }>
}
interface Sherpa {
  OfflineTts: { createAsync(config: unknown): Promise<Tts> }
}

export async function loadKokoro(path: string, pronunciation: string): Promise<VoiceRuntime> {
  const phonemes = new Phonemes(
    parseDictionary(await readFile(join(path, 'lexicon-us-en.txt'), 'utf8')),
    new LetterToSound(await readFile(pronunciation)),
  )
  const sherpa = createRequire(import.meta.url)('sherpa-onnx-node') as Sherpa
  const tts = await sherpa.OfflineTts.createAsync({
    model: {
      kokoro: {
        model: join(path, 'model.onnx'),
        voices: join(path, 'voices.bin'),
        tokens: join(path, 'tokens.txt'),
      },
      numThreads: Math.max(1, Math.min(4, Math.floor(cpus().length / 2))),
      provider: 'cpu',
      debug: 0,
    },
    maxNumSentences: 1,
  })
  return {
    sampleRate: tts.sampleRate,
    async speak(text, voice, speed, listener) {
      if (voice.engine !== 'kokoro') throw new Error('This voice belongs to another model.')
      const sounds = [...phonemes.say(normalizeSpeech(text))].map((sound) => sound.codePointAt(0)!)
      const { samples } = await tts.generateAsync({
        text: '',
        // Electron disallows native external ArrayBuffers. Ask sherpa to copy the sound.
        enableExternalBuffer: false,
        generationConfig: { sid: voice.sid, speed, silenceScale: 1, phonemeCodepoints: [sounds] },
        onProgress: () => (listener.stopped() ? 0 : 1),
      })
      if (!listener.stopped()) listener.sound(samples)
    },
  }
}
