/** Which program speaks a voice that runs on this computer. */
export type VoiceEngine = 'phonon' | 'kokoro'
/** The download each program's voices come in. */
export const VOICE_DOWNLOADS: Record<VoiceEngine, string> = {
  phonon: 'phonon-31m-en',
  kokoro: 'kokoro-82m-v1.0',
}

interface VoiceCard {
  id: string
  name: string
  /** How it sounds, in a few words. */
  description: string
}
/** `source` is the voice's file in Gradium's catalogue. */
type PhononVoice = VoiceCard & { engine: 'phonon'; source: string; sha256: string }
/** `sid` is the voice's place in Kokoro's voice file. */
type KokoroVoice = VoiceCard & { engine: 'kokoro'; sid: number }
export const LOCAL_VOICES = [
  {
    id: 'juniper',
    name: 'Juniper',
    description: 'American woman',
    engine: 'phonon',
    source: 'NIWIOv5vTi5eRMj8',
    sha256: '444378eb06b7c492b86e8fc7d13e4db1a3c0cf3e68891a960bf6f0a41a13ef35',
  },
  {
    id: 'harper',
    name: 'Harper',
    description: 'American woman',
    engine: 'phonon',
    source: '4SZHfMpw-p46Ywgs',
    sha256: '6b3da6e2d796a20c51af892c482bd6509fb88267a221aff83c870843dee2a123',
  },
  {
    id: 'maeve',
    name: 'Maeve',
    description: 'British woman',
    engine: 'phonon',
    source: '6PWnV0Nq4wu7RVBT',
    sha256: '56494ee67d533ad227ff0dfd0b1c13ff5aa91f1ad6e596e66c2986ba3005e844',
  },
  {
    id: 'miles',
    name: 'Miles',
    description: 'American man',
    engine: 'phonon',
    source: 'd9XCyhjo4JhkHF1d',
    sha256: 'eab20e4f159b48cfbc01b1885804e24f681f80e7a64f909182763a4e3361bee8',
  },
  {
    id: 'edwin',
    name: 'Edwin',
    description: 'British man',
    engine: 'phonon',
    source: 'zUCxzrOrugTSis03',
    sha256: 'ff1d0735b8b45710462b1d1f846da040f970c6eb62c7c2f36dbfb8e5bde74f1e',
  },
  { id: 'heart', name: 'Heart', description: 'American woman', engine: 'kokoro', sid: 3 },
  { id: 'michael', name: 'Michael', description: 'American man', engine: 'kokoro', sid: 16 },
] as const satisfies readonly (PhononVoice | KokoroVoice)[]

export type LocalVoice = (typeof LOCAL_VOICES)[number]
export type LocalVoiceId = LocalVoice['id']
export const LOCAL_VOICE_IDS = LOCAL_VOICES.map((voice) => voice.id) as [
  LocalVoiceId,
  ...LocalVoiceId[],
]
export const DEFAULT_LOCAL_VOICE: LocalVoiceId = 'juniper'

export const localVoice = (id: string): LocalVoice =>
  LOCAL_VOICES.find((voice) => voice.id === id) ?? LOCAL_VOICES[0]

/** What a voice says when the user tries it. Its recording in `resources/voice/samples` says the same. */
export const VOICE_SAMPLE_LINE =
  "Hi, I'm Aria. Two sessions are done, and one has a question for you. Want to hear it?"
