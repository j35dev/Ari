// @vitest-environment node
import { mkdir, mkdtemp, rm, truncate, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, expect, it } from 'vitest'
import { LOCAL_VOICES, localVoice } from '@ari/contracts/aria-voices'
import { discoverVoiceModel, voiceModelFor, voiceStamp } from './voice-model'

const model = voiceModelFor(localVoice('zoey'))
let root = ''
beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'ari-voice-'))
  await mkdir(join(root, model.card.id))
})
afterEach(() => rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 }))
const place = async (name: string, size: number) => {
  const path = join(root, model.card.id, name)
  await writeFile(path, '')
  await truncate(path, size)
}

it('downloads every voice of an engine together, each file pinned', () => {
  for (const voice of LOCAL_VOICES) {
    const { engine, files, card } = voiceModelFor(voice)
    expect(engine).toBe(voice.engine)
    if (voice.engine === 'phonon')
      expect(files.map((file) => file.name)).toContain(`${voice.id}.safetensors`)
    expect(card.size).toBe(files.reduce((total, file) => total + file.size, 0))
    for (const file of files) {
      expect(file.sha256).toMatch(/^[0-9a-f]{64}$/)
      expect(file.url).toMatch(/\/resolve\/[0-9a-f]{40}\//)
    }
  }
})

it('counts a voice as here only when complete and stamped', async () => {
  expect(await discoverVoiceModel(root, model)).toMatchObject({ installed: false })
  for (const file of model.files) await place(file.name, file.size)
  expect(await discoverVoiceModel(root, model)).toMatchObject({ installed: false })
  await writeFile(join(root, model.card.id, 'verified.json'), voiceStamp(model))
  expect(await discoverVoiceModel(root, model)).toMatchObject({
    installed: { path: join(root, model.card.id), source: 'ari' },
  })
  await place(model.files[1]!.name, 3)
  expect(await discoverVoiceModel(root, model)).toMatchObject({ installed: false })
})

it('adds up what an unfinished download has so far', async () => {
  await place(model.files[1]!.name, model.files[1]!.size)
  await place(`${model.files[0]!.name}.partial`, 1000)
  const found = await discoverVoiceModel(root, model)
  expect(found.partial).toMatchObject({ size: model.files[1]!.size + 1000 })
})
