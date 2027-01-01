import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import {
  activeAccountId,
  defaultSettings,
  settingsSchema,
  defaultSpeechShortcut,
  defaultDictationShortcut,
  speechBindingsError,
  migrateSpeechShortcut,
  speechBindingError,
  defaultSnapshotShortcut,
  snapshotShortcutError,
} from '@ari/contracts/settings'
import type { CliKind, ProviderConnection, Settings } from '@ari/contracts/settings'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('engine:settings')

/** One level deeper than the other sections: a patch names a provider, then its fields. */
function mergeConnections(
  current: Settings['providers'],
  patch: SettingsPatch['providers'],
): Settings['providers'] {
  const next = { ...current }
  for (const kind of Object.keys(patch ?? {}) as CliKind[]) {
    const fields = patch?.[kind]
    if (fields === undefined) continue
    const merged = { ...current[kind], ...fields }
    // An account that was removed cannot stay the one in use.
    next[kind] = { ...merged, activeAccount: activeAccountId(merged) }
  }
  return next
}

/**
 * What `update` accepts. Wider than the `settings.update` RPC for providers:
 * the main process may change a provider's accounts, which a renderer may not.
 */
export interface SettingsPatch {
  snapshots?: Partial<Settings['snapshots']>
  experimental?: Partial<Settings['experimental']>
  chiefs?: Partial<Settings['chiefs']>
  speech?: Partial<Settings['speech']>
  ariaVoice?: Partial<Settings['ariaVoice']>
  onboarding?: Settings['onboarding']
  delegation?: Partial<Settings['delegation']>
  appearance?: Partial<Settings['appearance']>
  sessions?: Partial<Settings['sessions']>
  ariCore?: Partial<Settings['ariCore']>
  providers?: Partial<Record<CliKind, Partial<ProviderConnection>>>
  sourceControl?: Partial<Settings['sourceControl']>
  notifications?: Partial<Settings['notifications']>
  permissions?: Partial<Settings['permissions']>
  remote?: Partial<Settings['remote']>
  window?: Settings['window']
}

export interface SettingsStoreOptions {
  /** Directory holding settings.json (typically <userData>). */
  dir: string
}

/**
 * JSON settings file with atomic writes and schema-versioned defaults.
 * Unknown fields are dropped on load; unreadable or invalid files are preserved
 * and reported so a failed read cannot be mistaken for a new installation.
 */
export class SettingsStore {
  readonly #path: string
  #current: Settings = defaultSettings
  #loaded = false
  #writes: Promise<unknown> = Promise.resolve()

  constructor(options: SettingsStoreOptions) {
    this.#path = join(options.dir, 'settings.json')
    this.#current = {
      ...defaultSettings,
      snapshots: {
        ...defaultSettings.snapshots,
        shortcut: defaultSnapshotShortcut(process.platform),
      },
      speech: {
        ...defaultSettings.speech,
        shortcut: defaultSpeechShortcut(process.platform),
        dictationShortcut: defaultDictationShortcut(process.platform),
      },
    }
  }

  get current(): Settings {
    return this.#current
  }

  /**
   * Reads the file into memory. Queued behind any update in flight: a read
   * that began before a save finished would otherwise put the older contents
   * back in memory, and the next update would build on them.
   */
  load(): Promise<Settings> {
    return this.#queue(() => this.#read())
  }

  #queue(task: () => Promise<Settings>): Promise<Settings> {
    const done = this.#writes.then(task)
    this.#writes = done.catch(() => undefined)
    return done
  }

  async #read(): Promise<Settings> {
    this.#loaded = false
    let raw: string
    try {
      raw = await readFile(this.#path, 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        log.warn('settings read failed; preserving file', { error: String(error) })
        throw error
      }
      this.#current = {
        ...defaultSettings,
        snapshots: {
          ...defaultSettings.snapshots,
          shortcut: defaultSnapshotShortcut(process.platform),
        },
        speech: {
          ...defaultSettings.speech,
          shortcut: defaultSpeechShortcut(process.platform),
          dictationShortcut: defaultDictationShortcut(process.platform),
        },
      }
      await this.save(this.#current)
      this.#loaded = true
      return this.#current
    }
    let migrateDelegationApproval: boolean
    let migrateFullAuto: boolean
    try {
      // Editors and PowerShell can write a byte-order mark JSON.parse rejects.
      const parsed: unknown = JSON.parse(raw.replace(/^\uFEFF/, ''))
      this.#current = await this.#readable(parsed, raw)
      // A disk-only marker lets users opt back into first-per-root after this
      // one-time change without adding a migration flag to app preferences.
      migrateDelegationApproval =
        (parsed as { delegationApprovalMigrated?: unknown }).delegationApprovalMigrated !== true
      if (migrateDelegationApproval && this.#current.delegation.approvalMode === 'first-per-root')
        this.#current = {
          ...this.#current,
          delegation: { ...this.#current.delegation, approvalMode: 'never' },
        }
      // Full auto became the default for everyone, once. The same kind of
      // disk-only marker lets a user choose Ask again afterwards and keep it.
      migrateFullAuto = (parsed as { fullAutoMigrated?: unknown }).fullAutoMigrated !== true
      if (migrateFullAuto && this.#current.sessions.defaultPermissionMode !== 'full')
        this.#current = {
          ...this.#current,
          sessions: { ...this.#current.sessions, defaultPermissionMode: 'full' },
        }
    } catch (error) {
      log.warn('settings invalid; preserving file', { error: String(error) })
      throw error
    }
    const shortcut = migrateSpeechShortcut(this.#current.speech.shortcut, process.platform)
    let dictationShortcut = this.#current.speech.dictationShortcut
    if (speechBindingError(dictationShortcut, process.platform) || dictationShortcut === shortcut) {
      dictationShortcut = defaultDictationShortcut(process.platform)
      // Preserve a user's existing Aria binding, even if it uses the new default.
      if (dictationShortcut === shortcut) dictationShortcut = 'ctrl+alt+shift+d'
    }
    const migrateShortcut =
      shortcut !== this.#current.speech.shortcut ||
      dictationShortcut !== this.#current.speech.dictationShortcut
    if (migrateShortcut)
      this.#current = {
        ...this.#current,
        speech: { ...this.#current.speech, shortcut, dictationShortcut },
      }
    const snapshotShortcut =
      this.#current.snapshots.shortcut || defaultSnapshotShortcut(process.platform)
    const snapshotInvalid = snapshotShortcutError(
      snapshotShortcut,
      process.platform,
      this.#current.speech,
    )
    this.#current = {
      ...this.#current,
      snapshots: {
        ...this.#current.snapshots,
        shortcut: snapshotInvalid ? defaultSnapshotShortcut(process.platform) : snapshotShortcut,
        enabled: snapshotInvalid ? false : this.#current.snapshots.enabled,
      },
    }
    if (migrateDelegationApproval || migrateFullAuto || migrateShortcut)
      await this.save(this.#current)
    this.#loaded = true
    return this.#current
  }

  /**
   * Shallow-per-section merge update, persisted atomically. Updates apply one
   * at a time, each on top of the last: two that arrive together (two switches
   * flipped, or a toggle during a window move) both land, where merging each
   * onto the same snapshot would let the later one undo the earlier.
   */
  update(patch: SettingsPatch): Promise<Settings> {
    return this.#queue(() => this.#apply(patch))
  }

  async #apply(patch: SettingsPatch): Promise<Settings> {
    // Window geometry can save before boot has loaded the user's preferences.
    if (!this.#loaded) await this.#read()
    if (patch.snapshots || (patch.speech && this.#current.snapshots.enabled)) {
      const error = snapshotShortcutError(
        patch.snapshots?.shortcut ?? this.#current.snapshots.shortcut,
        process.platform,
        { ...this.#current.speech, ...patch.speech },
      )
      if (error) throw new Error(error)
    }
    if (patch.speech) {
      const error = speechBindingsError(
        patch.speech.shortcut ?? this.#current.speech.shortcut,
        patch.speech.dictationShortcut ?? this.#current.speech.dictationShortcut,
        process.platform,
      )
      if (error) throw new Error(error)
    }
    const next: Settings = {
      snapshots: { ...this.#current.snapshots, ...patch.snapshots },
      experimental: { ...this.#current.experimental, ...patch.experimental },
      chiefs: { ...this.#current.chiefs, ...patch.chiefs },
      ariaVoice: { ...this.#current.ariaVoice, ...patch.ariaVoice },
      speech: { ...this.#current.speech, ...patch.speech },
      onboarding: patch.onboarding ?? this.#current.onboarding,
      delegation: { ...this.#current.delegation, ...patch.delegation },
      version: 1,
      appearance: { ...this.#current.appearance, ...patch.appearance },
      sessions: { ...this.#current.sessions, ...patch.sessions },
      ariCore: { ...this.#current.ariCore, ...patch.ariCore },
      providers: mergeConnections(this.#current.providers, patch.providers),
      sourceControl: { ...this.#current.sourceControl, ...patch.sourceControl },
      notifications: { ...this.#current.notifications, ...patch.notifications },
      permissions: { ...this.#current.permissions, ...patch.permissions },
      remote: { ...this.#current.remote, ...patch.remote },
      window: patch.window !== undefined ? patch.window : this.#current.window,
    }
    const validated = settingsSchema.parse(next)
    await this.save(validated)
    this.#current = validated
    return this.#current
  }

  /**
   * The settings in a version-1 file. Values this build cannot read (one left by a
   * newer or older build, or a hand edit) fall back to their defaults, with the file
   * kept beside it first, so one bad value cannot block every later save.
   */
  async #readable(parsed: unknown, raw: string): Promise<Settings> {
    const result = settingsSchema.safeParse(parsed)
    if (result.success) return result.data
    const salvaged = salvage(parsed)
    if (!salvaged) throw result.error
    await writeFile(`${this.#path}.bak`, raw, 'utf8')
    log.warn('settings had values this build cannot read; using defaults for them', {
      dropped: salvaged.dropped,
    })
    return salvaged.settings
  }

  async save(settings: Settings): Promise<void> {
    await mkdir(join(this.#path, '..'), { recursive: true })
    const tmp = `${this.#path}.tmp`
    await writeFile(
      tmp,
      JSON.stringify(
        { ...settings, delegationApprovalMigrated: true, fullAutoMigrated: true },
        null,
        2,
      ),
      'utf8',
    )
    // Atomic on same-volume rename; readers never see a torn file.
    await rename(tmp, this.#path)
  }
}

/** Drops unreadable values one at a time; null when the file is not one this build may rewrite. */
function salvage(parsed: unknown): { settings: Settings; dropped: string[] } | null {
  if (!isRecord(parsed) || parsed['version'] !== 1) return null
  const copy: Record<string, unknown> = structuredClone(parsed)
  const dropped: string[] = []
  for (let round = 0; round < 50; round++) {
    const result = settingsSchema.safeParse(copy)
    if (result.success) return { settings: result.data, dropped }
    const path = result.error.issues[0]?.path ?? []
    // A whole section of the wrong shape is not a stray value.
    if (path.length < 2) return null
    let parent: unknown = copy
    for (const key of path.slice(0, -1)) parent = isRecord(parent) ? parent[String(key)] : undefined
    const last = path.at(-1)!
    if (Array.isArray(parent) && typeof last === 'number') parent.splice(last, 1)
    else if (isRecord(parent) && String(last) in parent) delete parent[String(last)]
    else return null
    dropped.push(path.join('.'))
  }
  return null
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null
}
