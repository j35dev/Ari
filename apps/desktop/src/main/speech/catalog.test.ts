// @vitest-environment node
import { expect, it } from 'vitest'
import { catalog, suggestedModel } from './discovery'
import { engineRelease } from './engine'

it('ships a short list of pinned models, each with what someone needs to choose', () => {
  expect(new Set(catalog.map((model) => model.id)).size).toBe(catalog.length)
  expect(catalog.filter((model) => !model.retired).length).toBeLessThanOrEqual(10)
  for (const model of catalog) {
    expect(model.filename).toMatch(/\.gguf$/)
    expect(model.sha256).toMatch(/^[a-f0-9]{64}$/)
    expect(model.revision).toMatch(/^[a-f0-9]{40}$/)
    expect(model.repository).toMatch(/^handy-computer\//)
    expect(model.size).toBeGreaterThan(0)
    expect(model.languages.length).toBeGreaterThan(0)
    for (const fact of ['title', 'description', 'license', 'speed', 'accuracy'] as const)
      expect(model[fact], `${model.id} ${fact}`).toBeTruthy()
  }
})
it.each([
  [['en-US', 'de'], 16, 8, 'parakeet-ultra'],
  [['de-DE'], 16, 8, 'parakeet-ultra'],
  [['ja'], 16, 8, 'qwen3-asr-0.6b'],
  [['sw-KE'], 16, 8, 'whisper-large-v3-turbo'],
  [[], 16, 8, 'parakeet-ultra'],
  [['en-GB'], 4, 8, 'parakeet-tdt_ctc-110m'],
  [['ja'], 16, 2, 'whisper-small'],
])('suggests a model for %j on a computer with %i GB and %i cores', (languages, gb, cores, id) => {
  expect(suggestedModel(languages, { memoryBytes: gb * 1024 ** 3, cores })).toBe(id)
})
it('pins engine checksums for every supported target and rejects unsupported targets', () => {
  for (const [platform, arch] of [
    ['win32', 'x64'],
    ['darwin', 'x64'],
    ['darwin', 'arm64'],
    ['linux', 'x64'],
    ['linux', 'arm64'],
  ] as const) {
    expect(engineRelease(platform, arch).sha256).toMatch(/^[a-f0-9]{64}$/)
  }
  expect(() => engineRelease('win32', 'arm64')).toThrow('not available')
})
