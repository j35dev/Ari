import { beforeEach, describe, expect, it, vi } from 'vitest'
import { KEY_COMPANIES, companyOfKey, connectCompany, firstModel, localModels } from './setup-key'
import { installProblem } from './setup-problems'

const { invoke } = vi.hoisted(() => ({
  invoke: vi.fn<(method: string, params?: unknown) => Promise<unknown>>(),
}))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const company = (id: string) => KEY_COMPANIES.find((entry) => entry.id === id)!
const model = (id: string) => ({ id, label: id, contextWindow: null, owner: null })
beforeEach(() => {
  invoke.mockReset()
})

describe('setup with a key', () => {
  it.each([
    ['sk-ant-api03-x', 'anthropic'],
    ['sk-or-v1-x', 'openrouter'],
    [' sk-proj-x\n', 'openai'],
    ['AIzaSyx', 'google'],
    ['gsk_x', undefined],
  ])('knows whose key %j is', (key, id) => {
    expect(companyOfKey(key)?.id).toBe(id)
  })

  it('starts on the newest everyday model', () => {
    expect(
      firstModel(company('anthropic'), [
        model('claude-opus-5-6'),
        model('claude-sonnet-5'),
        model('claude-sonnet-5-6'),
      ]),
    ).toBe('claude-sonnet-5-6')
    expect(firstModel(company('openai'), [model('whisper-1'), model('gpt-5.2')])).toBe('gpt-5.2')
    expect(firstModel(company('google'), [model('something')])).toBe('something')
  })

  it('saves a key only after the company answered', async () => {
    invoke.mockImplementation(async (method) =>
      method === 'endpoints.discoverModels'
        ? { models: [model('claude-sonnet-5-6')], error: null }
        : {},
    )
    await expect(connectCompany(company('anthropic'), 'sk-ant-x')).resolves.toBeNull()
    expect(invoke.mock.calls.map(([method]) => method)).toEqual([
      'endpoints.discoverModels',
      'endpoints.upsert',
      'settings.update',
    ])
    expect(invoke.mock.calls[1]![1]).toMatchObject({
      model: 'claude-sonnet-5-6',
      apiKey: 'sk-ant-x',
    })
  })

  it('says a key was refused, and saves nothing', async () => {
    invoke.mockResolvedValue({ models: [], error: 'HTTP 401' })
    await expect(connectCompany(company('openai'), 'sk-x')).resolves.toBe(
      'OpenAI didn’t accept this key. Copy it again and paste the whole thing.',
    )
    expect(invoke).toHaveBeenCalledTimes(1)
  })

  it('finds no local models when nothing answers', async () => {
    invoke.mockRejectedValue(new Error('refused'))
    await expect(localModels()).resolves.toBe(0)
  })
})

describe('install problems', () => {
  it.each([
    ['curl: (6) Could not resolve host: claude.ai', /internet connection/],
    ['npm ERR! code EACCES', /blocked the install/],
    ['ENOSPC: no space left on device', /out of space/],
    ['Claude Code does not support 32-bit Windows', /too old/],
    ['something nobody has seen', /stopped before it was done/],
  ])('explains %j', (details, words) => {
    expect(installProblem('exit code 1', details)).toMatch(words)
  })
})
