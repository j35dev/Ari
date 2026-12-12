import { existsSync } from 'node:fs'
import { join } from 'node:path'
import { z } from 'zod'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { isBotProjectId } from '@ari/contracts/bots'
import {
  BOT_COMPUTER_IDLE_PAUSE_MS,
  botBrowserTabId,
  botDesktopTabId,
  computerProviderSchema,
  type BotComputerState,
  type BotComputerStatus,
  type BotComputerView,
  type ComputerProvider,
  type ComputerProviderSettings,
  type ComputerScreenshot,
  type ComputerSource,
} from '@ari/contracts/bot-computer'
import type { DriverKind } from '@ari/contracts/common'
import type { SessionMcpServer } from '@ari/providers/driver'
import { createLogger } from '@ari/shared/logger'
import { readJson, Serial, writeAtomic } from '../marketplace/files'
import type { BrowserService } from '../browser-service'
import type { RpcRegistry } from '../rpc-registry'
import {
  startComputerMcpServer,
  type ComputerMcpHandle,
  type DesktopControls,
} from './computer-mcp'

const log = createLogger('desktop:bot-computer')

/** E2B's own timeout: if Ari is gone when it passes, E2B pauses the desktop itself. */
const SANDBOX_TIMEOUT_MS = BOT_COMPUTER_IDLE_PAUSE_MS + 5 * 60_000
/** A busy desktop's E2B timeout is pushed back at most this often. */
const EXTEND_EVERY_MS = 60_000
/** How long quitting Ari waits for running desktops to pause. */
const DISPOSE_WAIT_MS = 4000

/** One cloud desktop, as the provider's SDK hands it back. */
export interface CloudDesktop extends DesktopControls {
  readonly sandboxId: string
  pause(): Promise<boolean>
  kill(): Promise<boolean>
  setTimeout(timeoutMs: number): Promise<void>
  stream: {
    start(opts?: { requireAuth?: boolean }): Promise<void>
    stop(): Promise<void>
    getAuthKey(): string
    getUrl(opts?: { authKey?: string }): string
  }
}

/** The provider SDK, narrowed to what Ari calls. Tests pass a fake. */
export interface CloudDesktopSdk {
  create(opts: {
    apiKey: string
    timeoutMs: number
    metadata: Record<string, string>
  }): Promise<CloudDesktop>
  /** Reattaches to a desktop, resuming it when it is paused. */
  connect(sandboxId: string, opts: { apiKey: string; timeoutMs: number }): Promise<CloudDesktop>
  kill(sandboxId: string, opts: { apiKey: string }): Promise<boolean>
  /** The desktop no longer exists on the provider's side. */
  isNotFound(error: unknown): boolean
}

/** E2B through `@e2b/desktop`, loaded on first use. */
export async function e2bDesktopSdk(): Promise<CloudDesktopSdk> {
  const { Sandbox, NotFoundError } = await import('@e2b/desktop')
  return {
    create: ({ apiKey, timeoutMs, metadata }) =>
      // On timeout E2B pauses rather than deletes it, so a bot never loses its
      // desktop to Ari quitting; resuming is always an explicit connect.
      Sandbox.create({
        apiKey,
        timeoutMs,
        metadata,
        lifecycle: { onTimeout: 'pause', autoResume: false },
      }),
    connect: (sandboxId, opts) => Sandbox.connect(sandboxId, opts),
    kill: (sandboxId, opts) => Sandbox.kill(sandboxId, opts),
    isNotFound: (error) => error instanceof NotFoundError,
  }
}

/** The bits of the in-app browser a bot's computer uses. */
export type ComputerBrowser = Pick<
  BrowserService,
  'has' | 'open' | 'reveal' | 'screenshot' | 'snapshot' | 'close'
>

/** `computer.json` in the bot's folder. */
const storedConfigSchema = z.object({
  cloud: z.boolean(),
  sandboxId: z.string().min(1).nullable().default(null),
  lastUsedAt: z.number().nullable().default(null),
})
type StoredConfig = z.infer<typeof storedConfigSchema>
const EMPTY_CONFIG: StoredConfig = { cloud: false, sandboxId: null, lastUsedAt: null }

/** `<dir>/keys.json`: provider to ciphertext. Never plain text. */
const keysFileSchema = z.record(z.string(), z.string())

/** A desktop this run of Ari is holding, or trying to. */
interface Live {
  status: Extract<BotComputerStatus, 'starting' | 'running' | 'error'>
  desktop: CloudDesktop | null
  error: string | null
  startedAt: number | null
  lastUsedAt: number | null
  extendedAt: number
  timer: ReturnType<typeof setTimeout> | null
  /** The take-over URL, once this connection started the stream. */
  streamUrl: string | null
}

export interface ComputerServiceOptions {
  /** `<userData>/bots`: each bot's `computer.json` lives in its folder. */
  botsDir: string
  /** `<userData>/computers`: provider keys. */
  dir: string
  /** Encrypts provider keys at rest; resolved lazily, like the MCP secrets. */
  secretBox: () => SecretBox
  /** The in-app browser; null until the window has one. */
  browsers: () => ComputerBrowser | null
  sdk?: () => Promise<CloudDesktopSdk>
  /** Path of a stdio→HTTP MCP proxy, for agents that only take local servers. */
  stdioProxy?: () => Promise<string>
  now?: () => number
  idlePauseMs?: number
}

function message(error: unknown): string {
  return error instanceof Error && error.message ? error.message : String(error)
}

/**
 * Bots' computers. The local one is the bot's own tab in Ari's browser; the
 * cloud one is an E2B desktop that is created on first use, remembered by id
 * in the bot's folder, paused after it sits idle and resumed on the next use,
 * so the bot keeps its files and logins. Keys are kept encrypted and never
 * leave the main process.
 */
export class ComputerService {
  readonly #opts: ComputerServiceOptions
  readonly #live = new Map<string, Live>()
  readonly #locks = new Map<string, Serial>()
  readonly #files = new Serial()
  readonly #now: () => number
  readonly #idleMs: number
  #sdk: Promise<CloudDesktopSdk> | null = null
  #mcp: Promise<ComputerMcpHandle> | null = null
  #disposed = false

  constructor(options: ComputerServiceOptions) {
    this.#opts = options
    this.#now = options.now ?? Date.now
    this.#idleMs = options.idlePauseMs ?? BOT_COMPUTER_IDLE_PAUSE_MS
  }

  // ───────── provider keys ─────────

  async #keys(): Promise<Record<string, string>> {
    const parsed = keysFileSchema.safeParse(await readJson(join(this.#opts.dir, 'keys.json')))
    return parsed.success ? parsed.data : {}
  }

  /** The decrypted key, or null when none is set or it no longer decrypts here. */
  async #key(provider: ComputerProvider): Promise<string | null> {
    const cipher = (await this.#keys())[provider]
    if (cipher === undefined) return null
    return this.#opts.secretBox().decrypt(cipher)
  }

  async settings(): Promise<ComputerProviderSettings[]> {
    return Promise.all(
      computerProviderSchema.options.map(async (provider) => ({
        provider,
        keySet: (await this.#key(provider)) !== null,
      })),
    )
  }

  /** Stores the key encrypted; an empty string clears it. */
  async setKey(provider: ComputerProvider, key: string): Promise<ComputerProviderSettings> {
    const value = key.trim()
    await this.#files.run(async () => {
      const keys = await this.#keys()
      if (value === '') delete keys[provider]
      else keys[provider] = this.#opts.secretBox().encrypt(value)
      await writeAtomic(join(this.#opts.dir, 'keys.json'), JSON.stringify(keys, null, 2))
    })
    return { provider, keySet: value !== '' }
  }

  // ───────── per-bot config ─────────

  #configPath(botId: string): string {
    return join(this.#opts.botsDir, botId, 'computer.json')
  }

  async #config(botId: string): Promise<StoredConfig> {
    const parsed = storedConfigSchema.safeParse(await readJson(this.#configPath(botId)))
    return parsed.success ? parsed.data : EMPTY_CONFIG
  }

  async #writeConfig(botId: string, patch: Partial<StoredConfig>): Promise<StoredConfig> {
    return this.#files.run(async () => {
      const next = { ...(await this.#config(botId)), ...patch }
      // A deleted bot's folder is not brought back by a late write.
      if (!existsSync(join(this.#opts.botsDir, botId))) return next
      await writeAtomic(this.#configPath(botId), JSON.stringify(next, null, 2))
      return next
    })
  }

  #lock(botId: string): Serial {
    let lock = this.#locks.get(botId)
    if (!lock) {
      lock = new Serial()
      this.#locks.set(botId, lock)
    }
    return lock
  }

  // ───────── views ─────────

  async view(botId: string): Promise<BotComputerView> {
    const config = await this.#config(botId)
    const live = this.#live.get(botId)
    if (live)
      return {
        status: live.status,
        sandboxId: live.desktop?.sandboxId ?? config.sandboxId,
        startedAt: live.startedAt,
        lastUsedAt: live.lastUsedAt ?? config.lastUsedAt,
        error: live.error,
      }
    // Not held by this run: a remembered desktop is paused, by Ari or by its
    // own E2B timeout.
    return {
      status: config.sandboxId === null ? 'off' : 'paused',
      sandboxId: config.sandboxId,
      startedAt: null,
      lastUsedAt: config.lastUsedAt,
      error: null,
    }
  }

  async state(botId: string): Promise<BotComputerState> {
    const [config, providers, cloud] = await Promise.all([
      this.#config(botId),
      this.settings(),
      this.view(botId),
    ])
    const browsers = this.#opts.browsers()
    const tab = botBrowserTabId(botId)
    const page = browsers?.has(tab) ? browsers.snapshot(tab) : null
    return {
      botId,
      config: { cloud: config.cloud },
      provider: providers[0] ?? { provider: 'e2b', keySet: false },
      local: { open: page !== null, url: page?.url ?? null, title: page?.title ?? null },
      cloud,
    }
  }

  async setCloud(botId: string, cloud: boolean): Promise<BotComputerState> {
    if (!existsSync(join(this.#opts.botsDir, botId))) throw new Error('There is no such bot.')
    await this.#writeConfig(botId, { cloud })
    // Turning it off leaves the desktop paused, with the bot's files on it.
    if (!cloud) await this.pause(botId)
    return this.state(botId)
  }

  // ───────── lifecycle ─────────

  async start(botId: string): Promise<BotComputerState> {
    await this.desktop(botId)
    return this.state(botId)
  }

  /**
   * The bot's desktop, started or resumed as needed, counted as used now.
   * This is what every tool call goes through.
   */
  async desktop(botId: string): Promise<CloudDesktop> {
    const held = this.#running(botId)
    if (held) return held
    return this.#lock(botId).run(async () => this.#running(botId) ?? this.#bringUp(botId))
  }

  #running(botId: string): CloudDesktop | null {
    const live = this.#live.get(botId)
    if (live?.status !== 'running' || live.desktop === null) return null
    this.#touch(botId, live)
    return live.desktop
  }

  async #bringUp(botId: string): Promise<CloudDesktop> {
    if (this.#disposed) throw new Error('Ari is shutting down.')
    const config = await this.#config(botId)
    if (!config.cloud)
      throw new Error("This bot has no cloud computer. Turn it on in the bot's profile.")
    const apiKey = await this.#key('e2b')
    if (apiKey === null) throw new Error("Connect an E2B account in the bot's profile first.")
    const live: Live = {
      status: 'starting',
      desktop: null,
      error: null,
      startedAt: null,
      lastUsedAt: this.#now(),
      extendedAt: this.#now(),
      timer: null,
      streamUrl: null,
    }
    this.#live.set(botId, live)
    try {
      this.#sdk ??= (this.#opts.sdk ?? e2bDesktopSdk)()
      const sdk = await this.#sdk.catch((error: unknown) => {
        this.#sdk = null
        throw error
      })
      let desktop: CloudDesktop | null = null
      if (config.sandboxId !== null) {
        try {
          desktop = await sdk.connect(config.sandboxId, { apiKey, timeoutMs: SANDBOX_TIMEOUT_MS })
        } catch (error: unknown) {
          if (!sdk.isNotFound(error)) throw error
          log.info('cloud desktop is gone; starting a new one', { botId })
        }
      }
      desktop ??= await sdk.create({
        apiKey,
        timeoutMs: SANDBOX_TIMEOUT_MS,
        metadata: { app: 'ari', botId },
      })
      const now = this.#now()
      Object.assign(live, { status: 'running', desktop, startedAt: now, lastUsedAt: now })
      live.extendedAt = now
      await this.#writeConfig(botId, { sandboxId: desktop.sandboxId, lastUsedAt: now })
      this.#arm(botId, live)
      log.info('cloud desktop up', { botId, sandboxId: desktop.sandboxId })
      return desktop
    } catch (error: unknown) {
      Object.assign(live, { status: 'error', error: message(error) })
      log.warn('cloud desktop did not start', { botId, error: message(error) })
      throw error
    }
  }

  #touch(botId: string, live: Live): void {
    const now = this.#now()
    live.lastUsedAt = now
    this.#arm(botId, live)
    if (live.desktop !== null && now - live.extendedAt >= EXTEND_EVERY_MS) {
      live.extendedAt = now
      live.desktop
        .setTimeout(SANDBOX_TIMEOUT_MS)
        .catch((error: unknown) =>
          log.warn('cloud desktop timeout not extended', { botId, error: message(error) }),
        )
    }
  }

  #arm(botId: string, live: Live): void {
    if (live.timer !== null) clearTimeout(live.timer)
    live.timer = setTimeout(() => {
      live.timer = null
      // The user driving it in the browser is using it too.
      if (this.#opts.browsers()?.has(botDesktopTabId(botId))) {
        this.#touch(botId, live)
        return
      }
      void this.pause(botId).catch(() => undefined)
    }, this.#idleMs)
    live.timer.unref?.()
  }

  #release(botId: string): Live | undefined {
    const live = this.#live.get(botId)
    if (live?.timer) clearTimeout(live.timer)
    this.#live.delete(botId)
    this.#opts.browsers()?.close(botDesktopTabId(botId))
    return live
  }

  /** Pauses a running desktop; it keeps its disk and memory until the next use. */
  async pause(botId: string): Promise<BotComputerState> {
    await this.#lock(botId).run(async () => {
      const live = this.#live.get(botId)
      if (!live?.desktop || live.status !== 'running') {
        // A failed start holds nothing; clear it so the view is honest.
        if (live?.status === 'error') this.#release(botId)
        return
      }
      const { desktop } = live
      this.#release(botId)
      try {
        await desktop.pause()
        await this.#writeConfig(botId, { lastUsedAt: live.lastUsedAt })
        log.info('cloud desktop paused', { botId })
      } catch (error: unknown) {
        // E2B's own timeout pauses it anyway; say what happened meanwhile.
        log.warn('cloud desktop did not pause', { botId, error: message(error) })
        this.#live.set(botId, { ...live, status: 'error', error: message(error), timer: null })
      }
    })
    return this.state(botId)
  }

  /** Deletes the desktop and everything on it. The next use starts a fresh one. */
  async stop(botId: string): Promise<BotComputerState> {
    await this.#lock(botId).run(async () => {
      const live = this.#release(botId)
      const config = await this.#config(botId)
      const sandboxId = live?.desktop?.sandboxId ?? config.sandboxId
      if (sandboxId === null) return
      if (live?.desktop) await live.desktop.kill()
      else {
        const apiKey = await this.#key('e2b')
        if (apiKey === null) throw new Error('Connect E2B again to delete this cloud desktop.')
        this.#sdk ??= (this.#opts.sdk ?? e2bDesktopSdk)()
        await (await this.#sdk).kill(sandboxId, { apiKey })
      }
      await this.#writeConfig(botId, { sandboxId: null })
      log.info('cloud desktop deleted', { botId })
    })
    return this.state(botId)
  }

  /** A bot is being deleted: its desktop goes with it. Never throws. */
  async forget(botId: string): Promise<void> {
    await this.stop(botId).catch((error: unknown) =>
      log.warn('cloud desktop of a deleted bot was not deleted', { botId, error: message(error) }),
    )
    this.#locks.delete(botId)
    this.#mcp?.then((handle) => handle.revoke(botId)).catch(() => undefined)
  }

  // ───────── preview and take-over ─────────

  /** A preview. Never starts or resumes anything, and does not count as use. */
  async screenshot(botId: string, source: ComputerSource): Promise<ComputerScreenshot | null> {
    try {
      if (source === 'local') {
        const browsers = this.#opts.browsers()
        const tab = botBrowserTabId(botId)
        if (!browsers?.has(tab)) return null
        const dataUrl = await browsers.screenshot(tab)
        return dataUrl === null ? null : { dataUrl, at: this.#now() }
      }
      const live = this.#live.get(botId)
      if (live?.status !== 'running' || live.desktop === null) return null
      const png = await live.desktop.screenshot()
      return {
        dataUrl: `data:image/png;base64,${Buffer.from(png).toString('base64')}`,
        at: this.#now(),
      }
    } catch {
      return null
    }
  }

  /**
   * Shows the computer in Ari's browser so the user can drive it: the bot's
   * own tab, opened blank when it has none yet, or the cloud desktop's
   * stream, password-protected, in a tab of its own.
   */
  async takeOver(botId: string, source: ComputerSource): Promise<{ tabId: string }> {
    const browsers = this.#opts.browsers()
    if (!browsers) throw new Error("Ari's browser is not ready yet.")
    if (source === 'local') {
      const tabId = botBrowserTabId(botId)
      if (!browsers.has(tabId)) await browsers.open(tabId)
      browsers.reveal(tabId)
      return { tabId }
    }
    const desktop = await this.desktop(botId)
    const url = await this.#lock(botId).run(async () => {
      const live = this.#live.get(botId)
      if (live?.desktop !== desktop) throw new Error('The cloud desktop stopped.')
      if (live.streamUrl !== null) return live.streamUrl
      // A stream left by an earlier run of Ari has a password nobody knows.
      await desktop.stream.stop()
      await desktop.stream.start({ requireAuth: true })
      live.streamUrl = desktop.stream.getUrl({ authKey: desktop.stream.getAuthKey() })
      return live.streamUrl
    })
    const tabId = botDesktopTabId(botId)
    await browsers.open(tabId, url)
    browsers.reveal(tabId)
    return { tabId }
  }

  // ───────── the bot's tools ─────────

  async #server(): Promise<ComputerMcpHandle> {
    this.#mcp ??= startComputerMcpServer(this).catch((error: unknown) => {
      this.#mcp = null
      throw error
    })
    return this.#mcp
  }

  /**
   * The `ari-computer` server for a bot session whose bot may use the cloud
   * desktop and has a key to do it with; nothing for any other session.
   * Never rejects: a turn without its computer still runs.
   */
  async sessionServers(session: {
    projectId: string
    driverKind: DriverKind
  }): Promise<SessionMcpServer[]> {
    if (this.#disposed || !isBotProjectId(session.projectId)) return []
    return this.#sessionServers(session.projectId, session.driverKind).catch((error: unknown) => {
      log.warn('computer server not attached', { botId: session.projectId, error: message(error) })
      return []
    })
  }

  async #sessionServers(botId: string, driverKind: DriverKind): Promise<SessionMcpServer[]> {
    if (!(await this.#config(botId)).cloud || (await this.#key('e2b')) === null) return []
    const handle = await this.#server()
    const token = handle.tokenFor(botId)
    // Ari Core has no remote MCP client: it gets the browser's stdio proxy.
    if (driverKind === 'ari-core' && this.#opts.stdioProxy) {
      return [
        {
          kind: 'stdio',
          name: 'ari-computer',
          command: process.execPath,
          args: [await this.#opts.stdioProxy()],
          env: {
            ELECTRON_RUN_AS_NODE: '1',
            ARI_BROWSER_MCP_URL: handle.url,
            ARI_BROWSER_MCP_TOKEN: token,
          },
        },
      ]
    }
    return [
      {
        kind: 'http',
        name: 'ari-computer',
        url: handle.url,
        headers: { Authorization: `Bearer ${token}` },
      },
    ]
  }

  /** Stops the server and pauses every running desktop, waiting a few seconds at most. */
  async dispose(): Promise<void> {
    this.#disposed = true
    const pauses = [...this.#live.keys()].map((botId) => this.pause(botId).catch(() => undefined))
    await Promise.race([
      Promise.all(pauses),
      new Promise((resolve) => setTimeout(resolve, DISPOSE_WAIT_MS).unref?.()),
    ])
    await this.#mcp?.then((handle) => handle.close()).catch(() => undefined)
    this.#mcp = null
  }
}

/** The renderer's computer methods. */
export function registerComputerRpc(r: RpcRegistry, computers: ComputerService): void {
  r.register('computers.settings.get', () => computers.settings())
  r.register('computers.settings.setKey', ({ provider, key }) => computers.setKey(provider, key))
  r.register('bots.computer.get', ({ botId }) => computers.state(botId))
  r.register('bots.computer.setCloud', ({ botId, cloud }) => computers.setCloud(botId, cloud))
  r.register('bots.computer.start', ({ botId }) => computers.start(botId))
  r.register('bots.computer.pause', ({ botId }) => computers.pause(botId))
  r.register('bots.computer.stop', ({ botId }) => computers.stop(botId))
  r.register('bots.computer.screenshot', ({ botId, source }) => computers.screenshot(botId, source))
  r.register('bots.computer.takeOver', ({ botId, source }) => computers.takeOver(botId, source))
}
