import { stat, readFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { SpeechModel } from '@ari/contracts/rpc'
import {
  LOCAL_VOICES,
  VOICE_DOWNLOADS,
  type LocalVoice,
  type VoiceEngine,
} from '@ari/contracts/aria-voices'

export interface VoiceFile {
  /** Its name on disk. */
  name: string
  url: string
  size: number
  sha256: string
}
export interface VoiceModel {
  engine: VoiceEngine
  card: Omit<SpeechModel, 'installed'>
  files: readonly VoiceFile[]
}

const hub = (repository: string, revision: string, path: string): string =>
  `https://huggingface.co/${repository}/resolve/${revision}/${path}`

const KOKORO_REPOSITORY = 'csukuangfj/kokoro-multi-lang-v1_0'
const KOKORO_REVISION = 'f7b96bb6bef5c5da4d3aa4f4e0498fbbf62dc78b'
/** Name, size and hash, in the order an installed copy was stamped with. */
export const KOKORO_FILES = [
  {
    name: 'model.onnx',
    size: 325560556,
    sha256: 'b40f62b166ac8164b0627ef48a0b358eda0985e272fb03ef5252e7206305da11',
  },
  {
    name: 'voices.bin',
    size: 28200960,
    sha256: '1c5a5b983d3d50d8586d437a51f3faa2da7919ce76a013c081e65671a3447c29',
  },
  {
    name: 'lexicon-us-en.txt',
    size: 5956885,
    sha256: '7daaab53a181be9885b853a8582bf1838186317e5dadacbcef9c426d6fa0da14',
  },
  {
    name: 'tokens.txt',
    size: 687,
    sha256: '6ebb6bb288f20f3ae8d004d3c2ca27697da27c037d75e81a60e2a6a663f95425',
  },
] as const

const PHONON_REPOSITORY = 'gradium/phonon-31m-en'
const PHONON_REVISION = 'a924866d9e6e2ad91fc3c797d3ef28587f021026'
const PHONON_VOICES_REPOSITORY = 'gradium/phonon-voices'
const PHONON_VOICES_REVISION = '6eb682034a8b7ddf8b0cc14664975b93f1bcb403'
const PHONON_VOICE_SIZE = 256136

const sum = (files: readonly { size: number }[]): number =>
  files.reduce((total, file) => total + file.size, 0)

const phononFiles: VoiceFile[] = [
  {
    name: 'model.q8.gguf',
    size: 64512352,
    sha256: 'a7d9aad2cd6dc66473f24a08bc6d2939030ef4d751ef82349361fbef3272dbae',
  },
  {
    name: 'tokenizer.json',
    size: 277967,
    sha256: '691a00068fa7b989f2f3e5ae5daa2d1a5bb319f2d5360deafcfb19a8bb6e7936',
  },
  {
    name: 'config.json',
    size: 4634,
    sha256: 'b5d0f88353638370d94035b7d73d7d6577c0554d78f8d7ecfd40490aae39ae85',
  },
].map((file) => ({ ...file, url: hub(PHONON_REPOSITORY, PHONON_REVISION, file.name) }))
for (const voice of LOCAL_VOICES)
  if (voice.engine === 'phonon')
    phononFiles.push({
      name: `${voice.id}.safetensors`,
      size: PHONON_VOICE_SIZE,
      sha256: voice.sha256,
      url: hub(
        PHONON_VOICES_REPOSITORY,
        PHONON_VOICES_REVISION,
        `voices/${voice.source}.safetensors`,
      ),
    })

export const VOICE_MODELS: readonly VoiceModel[] = [
  {
    engine: 'phonon',
    files: phononFiles,
    card: {
      id: VOICE_DOWNLOADS.phonon,
      kind: 'tts',
      name: 'Aria’s voices',
      description: 'English. Apache-2.0. About 370 MB of memory while she speaks.',
      languages: ['en'],
      filename: VOICE_DOWNLOADS.phonon,
      size: sum(phononFiles),
      sha256: null,
      repository: PHONON_REPOSITORY,
      revision: PHONON_REVISION,
    },
  },
  {
    engine: 'kokoro',
    files: KOKORO_FILES.map((file) => ({
      ...file,
      url: hub(KOKORO_REPOSITORY, KOKORO_REVISION, file.name),
    })),
    card: {
      id: VOICE_DOWNLOADS.kokoro,
      kind: 'tts',
      name: 'Kokoro voices',
      description: 'English. Apache-2.0. About 900 MB of memory while she speaks.',
      languages: ['en'],
      filename: VOICE_DOWNLOADS.kokoro,
      size: sum(KOKORO_FILES),
      sha256: null,
      repository: KOKORO_REPOSITORY,
      revision: KOKORO_REVISION,
    },
  },
]

export const voiceModel = (id: string): VoiceModel | undefined =>
  VOICE_MODELS.find((model) => model.card.id === id)

/** The download a voice comes in. */
export const voiceModelFor = (voice: LocalVoice): VoiceModel =>
  VOICE_MODELS.find((model) => model.engine === voice.engine)!

/** What a finished download is stamped with, so a changed file list counts as not installed. */
export const voiceStamp = (model: VoiceModel): string =>
  JSON.stringify(model.files.map(({ name, size, sha256 }) => ({ name, size, sha256 })))

export async function discoverVoiceModel(root: string, model: VoiceModel): Promise<SpeechModel> {
  const path = join(root, model.card.id)
  const info = (name: string) => stat(join(path, name)).catch(() => null)
  const files = await Promise.all(model.files.map((file) => info(file.name)))
  const stamp = await readFile(join(path, 'verified.json'), 'utf8').catch(() => '')
  const installed =
    stamp === voiceStamp(model) &&
    files.every((file, at) => file?.isFile() && file.size === model.files[at]!.size)
  const partials = await Promise.all(model.files.map((file) => info(`${file.name}.partial`)))
  const saved = [...files, ...partials].reduce((total, file) => total + (file?.size ?? 0), 0)
  return {
    ...model.card,
    installed: installed ? { path, source: 'ari' } : false,
    ...(!installed && saved
      ? {
          partial: {
            size: saved,
            updatedAt: Math.max(...partials.map((file) => file?.mtimeMs ?? 0)),
          },
        }
      : {}),
  }
}
