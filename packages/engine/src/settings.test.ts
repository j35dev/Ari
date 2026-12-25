import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { SettingsStore } from './settings'
import {
  defaultSpeechShortcut,
  defaultDictationShortcut,
  speechBindingsError,
  settingsUpdateSchema,
  defaultSnapshotShortcut,
  defaultSettings,
} from '@ari/contracts/settings'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-settings-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

describe('SettingsStore', () => {
  it('keeps SnapShots off by default and persists partial preferences across restart', async () => {
    const store = new SettingsStore({ dir })
    expect((await store.load()).snapshots).toEqual({
      enabled: false,
      shortcut: defaultSnapshotShortcut(process.platform),
      animation: true,
      sound: true,
    })
    await store.update({ snapshots: { enabled: true, shortcut: 'ctrl+alt+p', animation: false } })
    await store.update(settingsUpdateSchema.parse({ snapshots: { sound: false } }))
    expect((await new SettingsStore({ dir }).load()).snapshots).toEqual({
      enabled: true,
      shortcut: 'ctrl+alt+p',
      animation: false,
      sound: false,
    })
  })
  it('rejects colliding capture and dictation bindings without changing disk preferences', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await expect(
      store.update({ snapshots: { shortcut: 'ctrl+k', enabled: true } }),
    ).rejects.toThrow('Ari')
    await store.update({ snapshots: { enabled: true, shortcut: 'f19' } })
    await expect(store.update({ speech: { dictationShortcut: 'f19' } })).rejects.toThrow(
      'dictation',
    )
    expect((await new SettingsStore({ dir }).load()).snapshots.shortcut).toBe('f19')
  })
  it('migrates Aria off and preserves its choices across disable, restart and enable', async () => {
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        speech: { shortcut: 'f20', dictationShortcut: 'f21', enabled: true },
        sessions: { defaultDriverKind: 'codex', defaultPermissionMode: 'full' },
      }),
    )
    const store = new SettingsStore({ dir })
    const saved = await store.load()
    expect(saved.experimental.ariaEnabled).toBe(false)
    await store.update({ experimental: { ariaEnabled: true } })
    await store.update({ experimental: { ariaEnabled: false } })
    const restarted = new SettingsStore({ dir })
    const off = await restarted.load()
    expect(off.experimental.ariaEnabled).toBe(false)
    expect(off.speech).toEqual(saved.speech)
    expect(off.sessions).toEqual(saved.sessions)
    const on = await restarted.update({ experimental: { ariaEnabled: true } })
    expect(on.experimental.ariaEnabled).toBe(true)
    expect(on.speech).toEqual(saved.speech)
    expect(on.delegation).toEqual(saved.delegation)
  })
  it.each(['ctrl+k', 'ctrl+enter', 'ctrl+alt+s'])(
    'repairs legacy Aria action binding %s without discarding speech preferences',
    async (shortcut) => {
      await writeFile(
        join(dir, 'settings.json'),
        JSON.stringify({
          version: 1,
          speech: {
            shortcut,
            enabled: true,
            modelId: 'custom',
            modelPath: 'custom.gguf',
            duckAudio: false,
          },
        }),
      )
      const store = new SettingsStore({ dir })
      const { speech } = await store.load()
      expect(speech).toMatchObject({
        shortcut: defaultSpeechShortcut(process.platform),
        dictationShortcut: defaultDictationShortcut(process.platform),
        enabled: true,
        modelId: 'custom',
        modelPath: 'custom.gguf',
        duckAudio: false,
      })
      expect(
        speechBindingsError(speech.shortcut, speech.dictationShortcut, process.platform),
      ).toBeNull()
      await store.update({ speech: { duckAudio: true } })
      const reloaded = await new SettingsStore({ dir }).load()
      expect(reloaded.speech).toEqual({ ...speech, duckAudio: true })
    },
  )

  it('preserves valid custom Aria binding and chooses an unused general default on upgrade', async () => {
    const shortcut = defaultDictationShortcut(process.platform)
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, speech: { shortcut, duckAudio: false } }),
    )
    const { speech } = await new SettingsStore({ dir }).load()
    expect(speech.shortcut).toBe(shortcut)
    expect(speech.dictationShortcut).not.toBe(shortcut)
    expect(
      speechBindingsError(speech.shortcut, speech.dictationShortcut, process.platform),
    ).toBeNull()
    expect(speech.duckAudio).toBe(false)
  })

  it('keeps a valid custom general shortcut when repairing the Aria binding', async () => {
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, speech: { shortcut: 'ctrl+k', dictationShortcut: 'f20' } }),
    )
    const { speech } = await new SettingsStore({ dir }).load()
    expect(speech.shortcut).toBe(defaultSpeechShortcut(process.platform))
    expect(speech.dictationShortcut).toBe('f20')
  })
  it('migrates the saved delegation default once and preserves an explicit later choice', async () => {
    const path = join(dir, 'settings.json')
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        delegation: {
          approvalMode: 'first-per-root',
          maxConcurrentChildren: 2,
          autoApproveCli: false,
        },
      }),
    )
    const store = new SettingsStore({ dir })
    expect((await store.load()).delegation).toMatchObject({
      approvalMode: 'never',
      maxConcurrentChildren: 2,
      autoApproveCli: false,
    })
    const persisted: unknown = JSON.parse(await readFile(path, 'utf8'))
    expect(persisted).toMatchObject({
      delegation: { approvalMode: 'never' },
      delegationApprovalMigrated: true,
    })
    expect((await new SettingsStore({ dir }).load()).delegation.approvalMode).toBe('never')

    await store.update({ delegation: { approvalMode: 'first-per-root' } })
    expect((await new SettingsStore({ dir }).load()).delegation.approvalMode).toBe('first-per-root')
  })

  it.each(['always', 'never'] as const)(
    'preserves the saved %s delegation policy',
    async (approvalMode) => {
      await writeFile(
        join(dir, 'settings.json'),
        JSON.stringify({ version: 1, delegation: { approvalMode } }),
      )
      expect((await new SettingsStore({ dir }).load()).delegation.approvalMode).toBe(approvalMode)
      expect((await new SettingsStore({ dir }).load()).delegation.approvalMode).toBe(approvalMode)
    },
  )

  it('drops retired Aria preferences while preserving app session defaults', async () => {
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        aria: { driverKind: 'codex', modelId: 'gpt-6' },
        sessions: { defaultDriverKind: 'claude', defaultPermissionMode: 'allow-edits' },
        fullAutoMigrated: true,
      }),
    )
    const store = new SettingsStore({ dir })
    expect(await store.load()).not.toHaveProperty('aria')
    await store.update({ notifications: { desktop: false } })
    expect((await new SettingsStore({ dir }).load()).sessions).toEqual({
      defaultDriverKind: 'claude',
      defaultPermissionMode: 'allow-edits',
    })
    expect(JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))).not.toHaveProperty(
      'aria',
    )
  })
  it('caps retired oversized text preferences and rejects new oversized choices', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, appearance: { fontSize: 22, fontFamily: 'jetbrains-mono' } }),
    )
    const store = new SettingsStore({ dir })
    expect((await store.load()).appearance).toMatchObject({
      fontSize: 18,
      fontFamily: 'jetbrains-mono',
    })
    expect(settingsUpdateSchema.safeParse({ appearance: { fontSize: 20 } }).success).toBe(false)
    expect((await store.update({ appearance: { fontSize: 20 as 18 } })).appearance.fontSize).toBe(
      18,
    )
    await store.update({ appearance: { chatWidth: 'comfortable' } })
    expect((await new SettingsStore({ dir }).load()).appearance.fontSize).toBe(18)
  })
  it('migrates old appearance settings and preserves chat preferences across theme saves', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, appearance: { themeId: 'verdant', wallpaper: 'anime-city' } }),
    )
    const store = new SettingsStore({ dir })
    expect((await store.load()).appearance).toMatchObject({
      fontFamily: 'theme',
      codeFont: 'geist-mono',
      fontSize: 16,
      chatWidth: 'comfortable',
      chatStyle: 'conversation',
      chatSteps: 'clean',
    })
    await store.update({
      appearance: {
        fontFamily: 'jetbrains-mono',
        codeFont: 'fira-code',
        fontSize: 17,
        chatWidth: 'full',
        chatStyle: 'terminal',
        chatSteps: 'detailed',
      },
    })
    await store.update({ appearance: { themeId: 'porcelain', mode: 'porcelain' } })
    expect((await new SettingsStore({ dir }).load()).appearance).toMatchObject({
      themeId: 'porcelain',
      fontFamily: 'jetbrains-mono',
      codeFont: 'fira-code',
      fontSize: 17,
      chatWidth: 'full',
      chatStyle: 'terminal',
      chatSteps: 'detailed',
    })
    await expect(store.update({ appearance: { fontSize: 200 as 16 } })).rejects.toThrow()
    expect(store.current.appearance.fontSize).toBe(17)
  })
  it('persists first-run completion across unrelated updates and rejects invalid markers', async () => {
    const store = new SettingsStore({ dir })
    expect((await store.load()).onboarding).toBeUndefined()
    await store.update({ onboarding: { completedAt: 1234 } })
    await store.update({ appearance: { reducedMotion: true } })
    expect((await new SettingsStore({ dir }).load()).onboarding?.completedAt).toBe(1234)
    await expect(store.update({ onboarding: { completedAt: -1 } })).rejects.toThrow()
    expect(store.current.onboarding?.completedAt).toBe(1234)
  })
  it('persists the Ari Core switch without touching provider connections', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await store.update({ ariCore: { enabled: false } })
    const reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.ariCore.enabled).toBe(false)
    expect(reloaded.providers).toEqual(defaultSettings.providers)
  })

  it('persists delegation patches without resetting other limits', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await store.update({ delegation: { maxConcurrentChildren: 2 } })
    await store.update({ delegation: { recursiveDelegation: true } })
    const reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.delegation).toMatchObject({
      maxConcurrentChildren: 2,
      maxChildrenPerSession: 8,
      recursiveDelegation: true,
      defaultWorkspaceMode: 'isolated',
    })
  })

  it('changes one field of one provider and leaves every other connection alone', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await store.update({ providers: { claude: { binaryPath: '  /opt/tools/claude ' } } })
    await store.update({ providers: { claude: { enabled: false }, codex: { enabled: false } } })
    const reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.providers.claude).toMatchObject({
      enabled: false,
      binaryPath: '/opt/tools/claude',
    })
    expect(reloaded.providers.codex).toMatchObject({ enabled: false, binaryPath: '' })
    expect(reloaded.providers.grok).toMatchObject({ enabled: true, binaryPath: '' })
  })

  it('stores a provider’s accounts and never leaves a removed one in use', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await store.update({
      providers: {
        claude: { accounts: [{ id: 'work', label: 'Work' }], activeAccount: 'work' },
      },
    })
    await store.update({ providers: { claude: { binaryPath: '/opt/claude' } } })
    let reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.providers.claude).toEqual({
      enabled: true,
      binaryPath: '/opt/claude',
      accounts: [{ id: 'work', label: 'Work' }],
      activeAccount: 'work',
    })
    expect(reloaded.providers.codex.activeAccount).toBe('default')

    await store.update({ providers: { claude: { accounts: [] } } })
    reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.providers.claude.activeAccount).toBe('default')
  })

  it('refuses an account whose id could not name a folder', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    for (const id of ['../escape', 'Work', 'default', '']) {
      await expect(
        store.update({ providers: { claude: { accounts: [{ id, label: 'x' }] } } }),
      ).rejects.toThrow()
    }
    expect(store.current.providers.claude.accounts).toEqual([])
  })

  it('keeps every one of several updates made at the same moment', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    await Promise.all([
      store.update({ providers: { hermes: { enabled: false } } }),
      store.update({ providers: { opencode: { enabled: false } } }),
      store.update({ notifications: { settleSound: false } }),
    ])
    const reloaded = await new SettingsStore({ dir }).load()
    expect(reloaded.providers.hermes.enabled).toBe(false)
    expect(reloaded.providers.opencode.enabled).toBe(false)
    expect(reloaded.notifications.settleSound).toBe(false)
    expect(store.current).toEqual(reloaded)
  })

  it('does not let a reload that overlaps a save bring the old settings back', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    const saved = store.update({ providers: { grok: { enabled: false } } })
    const reloaded = store.load()
    await Promise.all([saved, reloaded])
    expect(store.current.providers.grok.enabled).toBe(false)
    await store.update({ notifications: { settleSound: false } })
    expect((await new SettingsStore({ dir }).load()).providers.grok.enabled).toBe(false)
  })

  it('reads a settings file written before providers existed with only the four default providers enabled', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({ version: 1, notifications: { settleSound: false } }),
      'utf8',
    )
    const loaded = await new SettingsStore({ dir }).load()
    expect(loaded.notifications.settleSound).toBe(false)
    expect(Object.values(loaded.providers).every((c) => c.binaryPath === '')).toBe(true)
    expect(
      Object.entries(loaded.providers)
        .filter(([, connection]) => connection.enabled)
        .map(([kind]) => kind)
        .sort(),
    ).toEqual(['claude', 'codex', 'grok', 'opencode'])
    expect(Object.keys(loaded.providers).sort()).toEqual([
      'antigravity',
      'claude',
      'codex',
      'grok',
      'hermes',
      'muse',
      'opencode',
      'pi',
      'qoder',
    ])
  })

  it('creates defaults on first load', async () => {
    const store = new SettingsStore({ dir })
    const settings = await store.load()
    expect(settings.appearance.themeId).toBe('obsidian')
    expect(settings.appearance.mode).toBe('system')
    expect(settings.appearance).not.toHaveProperty('glass')
    expect(settings.sessions.defaultPermissionMode).toBe('full')
    expect(settings.delegation.approvalMode).toBe('never')
    await store.update({ delegation: { approvalMode: 'first-per-root' } })
    expect((await new SettingsStore({ dir }).load()).delegation.approvalMode).toBe('first-per-root')
    const raw: unknown = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8'))
    expect((raw as { version: number }).version).toBe(1)
    expect((await new SettingsStore({ dir }).load()).sessions.defaultPermissionMode).toBe('full')
  })

  it('updates sections with merge semantics and persists atomically', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    const next = await store.update({ appearance: { themeId: 'nocturne', mode: 'nocturne' } })
    expect(next.appearance.themeId).toBe('nocturne')
    expect(next.appearance.reducedMotion).toBe(false)
    expect(store.current.appearance.themeId).toBe('nocturne')

    const reloaded = new SettingsStore({ dir })
    const persisted = await reloaded.load()
    expect(persisted.appearance.themeId).toBe('nocturne')
    expect(persisted.appearance.mode).toBe('nocturne')
  })

  it('loads a file that still carries the removed Hive settings, and drops them', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        appearance: { themeId: 'nocturne', hiveView: true },
        hive: { selfMemory: true },
      }),
    )
    const store = new SettingsStore({ dir })
    const loaded = await store.load()
    expect(loaded.appearance.themeId).toBe('nocturne')
    expect(loaded).not.toHaveProperty('hive')
    expect(loaded.appearance).not.toHaveProperty('hiveView')

    await store.update({ notifications: { settleSound: false } })
    const persisted = JSON.parse(await readFile(join(dir, 'settings.json'), 'utf8')) as object
    expect(persisted).not.toHaveProperty('hive')
  })

  it('merges notification patches and defaults the settle sound for old files', async () => {
    const store = new SettingsStore({ dir })
    await store.load()
    expect(store.current.notifications.settleSound).toBe(true)
    const next = await store.update({ notifications: { settleSound: false } })
    expect(next.notifications.settleSound).toBe(false)
    expect(next.appearance.themeId).toBe('obsidian') // untouched section survives

    const persisted = await new SettingsStore({ dir }).load()
    expect(persisted.notifications.settleSound).toBe(false)
  })

  it.each(['{corrupt', '{"version":99}'])(
    'preserves invalid settings and refuses automatic writes: %s',
    async (raw) => {
      const { writeFile } = await import('node:fs/promises')
      const path = join(dir, 'settings.json')
      const store = new SettingsStore({ dir })
      await store.load()
      await writeFile(path, raw, 'utf8')
      await expect(store.load()).rejects.toThrow()
      await expect(store.update({ onboarding: { completedAt: 1 } })).rejects.toThrow()
      expect(await readFile(path, 'utf8')).toBe(raw)
      await writeFile(
        path,
        JSON.stringify({ version: 1, sessions: { defaultDriverKind: 'codex' } }),
      )
      expect((await store.load()).sessions.defaultDriverKind).toBe('codex')
      await store.update({ onboarding: { completedAt: 2 } })
      expect((await new SettingsStore({ dir }).load()).onboarding?.completedAt).toBe(2)
    },
  )

  // A font another build added made the whole file unreadable, so no change could
  // ever be saved again, theme resets included.
  it('keeps a settings file with a value this build cannot read, and can save again', async () => {
    const { writeFile } = await import('node:fs/promises')
    const path = join(dir, 'settings.json')
    const raw = JSON.stringify({
      version: 1,
      appearance: { themeId: 'redline', mode: 'redline', fontFamily: 'not-a-font' },
      notifications: { settleSound: false },
    })
    await writeFile(path, raw, 'utf8')
    const store = new SettingsStore({ dir })
    const loaded = await store.load()
    expect(loaded.appearance.mode).toBe('redline')
    expect(loaded.appearance.fontFamily).toBe(defaultSettings.appearance.fontFamily)
    expect(loaded.notifications.settleSound).toBe(false)
    expect(await readFile(`${path}.bak`, 'utf8')).toBe(raw)
    await store.update({ appearance: { mode: 'obsidian', themeId: 'obsidian' } })
    expect((await new SettingsStore({ dir }).load()).appearance.mode).toBe('obsidian')
  })

  it('reads a settings file that starts with a byte-order mark', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      '\uFEFF' + JSON.stringify({ version: 1, notifications: { settleSound: false } }),
      'utf8',
    )
    expect((await new SettingsStore({ dir }).load()).notifications.settleSound).toBe(false)
  })

  it('does not mistake an unreadable settings path for a missing file', async () => {
    await mkdir(join(dir, 'settings.json'))
    const store = new SettingsStore({ dir })
    await expect(store.load()).rejects.toThrow()
    await expect(store.update({ notifications: { settleSound: false } })).rejects.toThrow()
    await rm(join(dir, 'settings.json'), { recursive: true })
    expect((await store.load()).version).toBe(1)
  })

  it('reads saved preferences before accepting a window update at boot', async () => {
    const saved = new SettingsStore({ dir })
    await saved.update({ providers: { claude: { enabled: false } } })
    const cold = new SettingsStore({ dir })
    await cold.update({ window: { x: 0, y: 0, width: 1280, height: 800, maximized: false } })
    expect(cold.current.providers.claude.enabled).toBe(false)
  })

  it('migrates the pre-M16 single-appearance themeId to the default theme', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        appearance: { themeId: 'comet-glass', glass: false, reducedMotion: true },
      }),
      'utf8',
    )
    const settings = await new SettingsStore({ dir }).load()
    expect(settings.appearance.themeId).toBe('obsidian')
    expect(settings.appearance.reducedMotion).toBe(true)
    expect(settings.appearance).not.toHaveProperty('glass')
  })

  it('drops unknown fields via schema validation', async () => {
    const { writeFile } = await import('node:fs/promises')
    await writeFile(
      join(dir, 'settings.json'),
      JSON.stringify({
        version: 1,
        appearance: { themeId: 'verdant', evilField: true },
        bogus: 'x',
      }),
      'utf8',
    )
    const store = new SettingsStore({ dir })
    const settings = await store.load()
    expect(settings.appearance.themeId).toBe('verdant')
    expect(JSON.stringify(settings)).not.toContain('bogus')
  })

  it('moves a saved Ask or Edits default to full auto once, then keeps a later choice', async () => {
    const path = join(dir, 'settings.json')
    await writeFile(
      path,
      JSON.stringify({
        version: 1,
        sessions: { defaultDriverKind: 'claude', defaultPermissionMode: 'ask' },
      }),
    )
    const store = new SettingsStore({ dir })
    expect((await store.load()).sessions).toEqual({
      defaultDriverKind: 'claude',
      defaultPermissionMode: 'full',
    })
    expect(JSON.parse(await readFile(path, 'utf8'))).toMatchObject({ fullAutoMigrated: true })

    // Choosing Ask again afterwards is the user's own choice and survives a restart.
    await store.update({ sessions: { defaultPermissionMode: 'ask' } })
    expect((await new SettingsStore({ dir }).load()).sessions.defaultPermissionMode).toBe('ask')
  })
})
