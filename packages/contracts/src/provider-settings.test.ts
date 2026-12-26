import { describe, expect, it } from 'vitest'
import {
  cliKindSchema,
  defaultSettings,
  providerConnectionsSchema,
  settingsSchema,
  settingsUpdateSchema,
} from './settings'

const PRIMARY = ['claude', 'codex', 'opencode', 'grok'] as const

describe('provider preferences', () => {
  it('enables only the four primary CLIs for a fresh settings file', () => {
    const parsed = settingsSchema.parse({ version: 1 })
    expect(Object.keys(parsed.providers)).toEqual(cliKindSchema.options)
    expect(
      Object.entries(parsed.providers)
        .filter(([, connection]) => connection.enabled)
        .map(([kind]) => kind),
    ).toEqual(PRIMARY)
    expect(parsed.providers).toEqual(defaultSettings.providers)
    expect(parsed.sessions.defaultDriverKind).toBeNull()
    // Ari Core endpoints live in their own user-added connection store.
    expect(parsed.providers).not.toHaveProperty('ari-core')
  })

  it('defaults a missing pi enabled field to off while keeping its connection', () => {
    const parsed = providerConnectionsSchema.parse({
      pi: {
        binaryPath: '/tools/agent',
        accounts: [{ id: 'work', label: 'Work' }],
        activeAccount: 'work',
      },
    })
    expect(parsed.pi).toEqual({
      enabled: false,
      binaryPath: '/tools/agent',
      accounts: [{ id: 'work', label: 'Work' }],
      activeAccount: 'work',
    })
  })

  it('migrates older choices without opting existing Pi or Hermes users out', () => {
    const migrated = settingsSchema.parse({
      version: 1,
      providers: { codex: { enabled: false }, pi: { enabled: true }, hermes: { enabled: true } },
      sessions: { defaultDriverKind: 'pi' },
    })
    expect(migrated.providers.codex.enabled).toBe(false)
    expect(migrated.providers.pi.enabled).toBe(true)
    expect(migrated.providers.hermes.enabled).toBe(true)
    for (const kind of ['qoder', 'muse'] as const)
      expect(migrated.providers[kind].enabled).toBe(false)
    expect(migrated.sessions.defaultDriverKind).toBe('pi')
  })

  it('drops a saved default naming a provider this build no longer ships', () => {
    const parsed = settingsSchema.parse({
      version: 1,
      sessions: { defaultDriverKind: 'retired-harness' },
    })
    expect(parsed.sessions.defaultDriverKind).toBeNull()
    expect(parsed.appearance.themeId).toBe(defaultSettings.appearance.themeId)
  })

  it('accepts a scoped pi enable patch without supplying defaults for other providers', () => {
    expect(settingsUpdateSchema.parse({ providers: { pi: { enabled: true } } })).toEqual({
      providers: { pi: { enabled: true } },
    })
    expect(
      settingsSchema.parse({ version: 1, sessions: { defaultDriverKind: 'pi' } }).sessions
        .defaultDriverKind,
    ).toBe('pi')
  })

  it('rejects malformed saved enable preferences rather than silently changing them', () => {
    expect(providerConnectionsSchema.safeParse({ muse: { enabled: 'false' } }).success).toBe(false)
  })

  it('defaults Ari Core on and stores its switch separately from the CLIs', () => {
    expect(settingsSchema.parse({ version: 1 }).ariCore.enabled).toBe(true)
    expect(defaultSettings.ariCore.enabled).toBe(true)
    expect(settingsUpdateSchema.parse({ ariCore: { enabled: false } })).toEqual({
      ariCore: { enabled: false },
    })
    expect(settingsSchema.parse({ version: 1, ariCore: { enabled: false } }).ariCore.enabled).toBe(
      false,
    )
  })
})
