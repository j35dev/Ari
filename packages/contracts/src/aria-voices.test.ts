import { expect, it } from 'vitest'
import { DEFAULT_LOCAL_VOICE, LOCAL_VOICES, localVoice } from './aria-voices'
import { defaultSettings, settingsSchema, settingsUpdateSchema } from './settings'

const read = (ariaVoice: unknown) =>
  settingsSchema.parse({ ...defaultSettings, ariaVoice }).ariaVoice

it('names every voice once and always finds one', () => {
  expect(new Set(LOCAL_VOICES.map((voice) => voice.id)).size).toBe(LOCAL_VOICES.length)
  expect(localVoice(DEFAULT_LOCAL_VOICE).id).toBe(DEFAULT_LOCAL_VOICE)
  expect(localVoice('gone').id).toBe(LOCAL_VOICES[0].id)
})

it('carries over settings saved when Kokoro was the only local voice', () => {
  expect(read({ engine: 'kokoro', kokoroVoice: 'am_michael', speed: 1.1 })).toMatchObject({
    engine: 'local',
    voice: 'michael',
    speed: 1.1,
    progress: false,
  })
  expect(read({ engine: 'kokoro', kokoroVoice: 'af_heart' }).voice).toBe(DEFAULT_LOCAL_VOICE)
  expect(read({ engine: 'groq', groqVoice: 'diana' })).toMatchObject({
    engine: 'groq',
    groqVoice: 'diana',
  })
})

it('changes only what an update names', () => {
  expect(settingsUpdateSchema.parse({ ariaVoice: { speed: 1.1 } }).ariaVoice).toEqual({
    speed: 1.1,
  })
})
