import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { DriverKind } from '@ari/contracts/common'
import type { ProviderAllowance } from '@ari/contracts/rpc'
import { AcpConnection } from '@ari/providers/acp/connection'
import { probeLaunch, resolveAcpLaunch, type BundledAcpRuntime } from '@ari/providers/acp/launches'
import { AppServerConnection } from '@ari/providers/codex/appserver-connection'
import { createLogger } from '@ari/shared/logger'
import { withClaudeQuery } from '@ari/providers/claude'

import {
  parseAllowance,
  parseCodexResetCredits,
  parsePiAnthropicUsage,
  parsePiCodexUsage,
  parseClaudeSdkAllowance,
} from './allowance-windows'
import { providerEnvironment } from './provider-env'
import { resetCreditService } from './reset-credits'

const log = createLogger('desktop:allowance')
type Windows = ProviderAllowance['windows']

export interface AllowanceReading {
  windows: Windows
  resetCredits: ProviderAllowance['resetCredits']
  /** False when the bank request failed. A missing bank is a real zero. */
  resetCreditsKnown?: boolean
}

function asReading(value: Windows | AllowanceReading): AllowanceReading {
  return Array.isArray(value) ? { windows: value, resetCredits: null } : value
}

async function readCodexAllowance(binaryPath: string): Promise<AllowanceReading> {
  const connection = AppServerConnection.start({
    binaryPath,
    cwd: homedir(),
    env: { ...process.env, ...providerEnvironment('codex') },
  })
  try {
    await connection.request(
      'initialize',
      { clientInfo: { name: 'ari-usage', version: '0.1.0' } },
      10_000,
    )
    const raw = await connection.request('account/rateLimits/read', {}, 10_000)
    return { windows: parseAllowance('codex', raw), resetCredits: parseCodexResetCredits(raw) }
  } finally {
    await connection.shutdown()
  }
}

const PI_QUOTA_TIMEOUT_MS = 15_000

/** Pi agent dir; relocated wholesale via PI_CODING_AGENT_DIR, auth.json included. */
function piAgentDir(): string {
  const override = process.env['PI_CODING_AGENT_DIR']
  return override && override.length > 0 ? override : join(homedir(), '.pi', 'agent')
}

function readPiAuth(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync(join(piAgentDir(), 'auth.json'), 'utf8')) as Record<
      string,
      unknown
    >
  } catch {
    return {}
  }
}

function piToken(credential: unknown): string | null {
  if (typeof credential === 'string') return credential.length > 0 ? credential : null
  if (!credential || typeof credential !== 'object') return null
  const record = credential as Record<string, unknown>
  for (const key of ['access', 'apiKey', 'key', 'token'] as const) {
    const value = record[key]
    if (typeof value === 'string' && value.length > 0) return value
  }
  return null
}

function piCodexAccountId(credential: unknown): string | null {
  if (credential && typeof credential === 'object') {
    const record = credential as Record<string, unknown>
    const direct = record['accountId']
    if (typeof direct === 'string' && direct.length > 0) return direct
  }
  try {
    const stored = JSON.parse(readFileSync(join(homedir(), '.codex', 'auth.json'), 'utf8')) as {
      tokens?: { account_id?: unknown; accountId?: unknown }
    }
    const fallback = stored.tokens?.account_id ?? stored.tokens?.accountId
    return typeof fallback === 'string' && fallback.length > 0 ? fallback : null
  } catch {
    return null
  }
}

async function fetchPiJson(url: string, headers: Record<string, string>): Promise<unknown> {
  const response = await fetch(url, { headers, signal: AbortSignal.timeout(PI_QUOTA_TIMEOUT_MS) })
  if (!response.ok) throw new Error(`pi quota request failed: ${response.status}`)
  return (await response.json()) as unknown
}

/**
 * Pi has no central quota endpoint; allowance lives per upstream provider.
 * Polls Anthropic and Codex through pi's stored OAuth credentials, mirroring
 * pi-quotas' provider fetchers (MIT, latentminds-ai/pi-quotas). Needs no pi
 * turn and no pi-quotas install.
 */
async function fetchPiAllowance(): Promise<Windows> {
  const auth = readPiAuth()
  const anthropicToken = piToken(auth['anthropic'])
  const codexCredential = auth['openai-codex']
  const codexToken = piToken(codexCredential)
  const codexAccountId = codexToken ? piCodexAccountId(codexCredential) : null
  const jobs: Promise<Windows>[] = []
  if (anthropicToken && !anthropicToken.startsWith('sk-ant-api')) {
    const token = anthropicToken
    jobs.push(
      fetchPiJson('https://api.anthropic.com/api/oauth/usage', {
        Authorization: `Bearer ${token}`,
        'anthropic-beta': 'oauth-2025-04-20',
        Accept: 'application/json',
      }).then(parsePiAnthropicUsage),
    )
  }
  if (codexToken && codexAccountId) {
    const token = codexToken
    const accountId = codexAccountId
    jobs.push(
      fetchPiJson('https://chatgpt.com/backend-api/wham/usage', {
        Authorization: `Bearer ${token}`,
        'ChatGPT-Account-Id': accountId,
        Accept: 'application/json',
        Origin: 'https://chatgpt.com',
        Referer: 'https://chatgpt.com/',
        'User-Agent': 'Mozilla/5.0',
      }).then(parsePiCodexUsage),
    )
  }
  if (jobs.length === 0) return []
  const settled = await Promise.allSettled(jobs)
  const windows = settled.flatMap((result) => (result.status === 'fulfilled' ? result.value : []))
  if (windows.length > 0) return windows
  for (const result of settled) {
    if (result.status === 'rejected') throw result.reason
  }
  return []
}

/** Fetches account usage without starting a model turn in the user's session. */
export async function fetchAllowance(
  kind: DriverKind,
  binaryPath: string,
  bundledRuntime?: BundledAcpRuntime,
): Promise<Windows> {
  if (kind === 'pi') return fetchPiAllowance()
  if (kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp') {
    return withClaudeQuery(
      binaryPath,
      homedir(),
      { ...process.env, ...providerEnvironment(kind) },
      async (runtime) =>
        parseClaudeSdkAllowance(
          await runtime.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
            skipBehaviors: true,
          }),
        ),
      15_000,
    )
  }
  if (kind === 'codex') {
    // Ari's pinned ACP /status reads a stale snapshot. The underlying native
    // account request actively fetches limits, even without an active turn.
    return (await readCodexAllowance(binaryPath)).windows
  }
  const launch = resolveAcpLaunch(kind, { cliBinaryPath: binaryPath, bundledRuntime })
  if (!launch || (kind !== 'grok' && kind !== 'claude')) return []
  const connection = await AcpConnection.connect({
    launch: probeLaunch(launch),
    cwd: homedir(),
    initializeTimeoutMs: 15_000,
    runtimeEnv: providerEnvironment(kind),
  })
  try {
    if (kind === 'grok')
      return parseAllowance(kind, await connection.requestExtension('_x.ai/billing', {}))
    let text = ''
    let advertised = false
    let announce: () => void = () => undefined
    const commandsReady = new Promise<void>((resolve) => {
      announce = resolve
    })
    connection.onSessionUpdate = ({ update }) => {
      const commands = (update as { availableCommands?: { name?: string }[] } | undefined)
        ?.availableCommands
      if (Array.isArray(commands)) {
        advertised = commands.some((command) => command?.name === 'usage')
        announce()
      }
      if (update?.sessionUpdate === 'agent_message_chunk' && !Array.isArray(update.content)) {
        text = (text + (update.content?.text ?? '')).slice(0, 32_000)
      }
    }
    const session = await connection.newSession(homedir())
    const commandDeadline = setTimeout(announce, 1500)
    await commandsReady
    clearTimeout(commandDeadline)
    if (!advertised || !session.sessionId) return []
    // /usage is a CLI command, advertised by this adapter; never guess a slash
    // command and accidentally submit it as a paid model prompt.
    await connection.prompt(session.sessionId, '/usage', { timeoutMs: 10_000 })
    return parseAllowance(kind, text)
  } finally {
    await connection.shutdown()
  }
}

/** Windows plus any banked resets the same probe was able to see. */
export async function fetchAllowanceReading(
  kind: DriverKind,
  binaryPath: string,
  bundledRuntime?: BundledAcpRuntime,
): Promise<AllowanceReading> {
  if (kind === 'codex') return readCodexAllowance(binaryPath)
  const windows = await fetchAllowance(kind, binaryPath, bundledRuntime)
  if (kind !== 'claude') return { windows, resetCredits: null }
  try {
    return {
      windows,
      resetCredits: await resetCreditService.readClaude(binaryPath),
      resetCreditsKnown: true,
    }
  } catch (error) {
    log.debug('Claude reset bank unread', {
      error: error instanceof Error ? error.name : 'UnknownError',
    })
    return { windows, resetCredits: null, resetCreditsKnown: false }
  }
}

/** Coalesces concurrent reads and keeps the last successful sample on failures. */
export class ProviderAllowanceReader {
  readonly #pending = new Map<string, Promise<ProviderAllowance>>()
  readonly #last = new Map<string, ProviderAllowance>()
  /** Bumped by `forget`; a read begun before it must not store what it finds. */
  readonly #epochs = new Map<DriverKind, number>()
  constructor(
    private readonly fetch: (
      kind: DriverKind,
      binaryPath: string,
      bundledRuntime?: BundledAcpRuntime,
    ) => Promise<Windows | AllowanceReading> = fetchAllowanceReading,
    private readonly now = Date.now,
  ) {}

  /**
   * Drops what is remembered for a kind, for when the account behind it
   * changes: the last sample is another account's allowance, not a stale one
   * of this account's.
   */
  forget(kind: DriverKind): void {
    this.#epochs.set(kind, (this.#epochs.get(kind) ?? 0) + 1)
    for (const key of [...this.#last.keys()]) {
      if (key.startsWith(`${kind}:`)) this.#last.delete(key)
    }
    for (const key of [...this.#pending.keys()]) {
      if (key.startsWith(`${kind}:`)) this.#pending.delete(key)
    }
  }

  /**
   * `maxAgeMs` reuses a recent sample: every read launches the provider's CLI,
   * and the pill, session switches and paired phones all ask.
   */
  read(kind: DriverKind, binaryPath: string | null, maxAgeMs = 0): Promise<ProviderAllowance> {
    const key = `${kind}:${binaryPath ?? ''}`
    const pending = this.#pending.get(key)
    if (pending) return pending
    const last = this.#last.get(key)
    if (last && this.now() - last.checkedAt < maxAgeMs) return Promise.resolve(last)
    const read: Promise<ProviderAllowance> = this.#read(kind, binaryPath, key).finally(() => {
      if (this.#pending.get(key) === read) this.#pending.delete(key)
    })
    this.#pending.set(key, read)
    return read
  }

  /** The last good sample, without waiting on the provider for a newer one. */
  last(kind: DriverKind, binaryPath: string | null): ProviderAllowance | undefined {
    return this.#last.get(`${kind}:${binaryPath ?? ''}`)
  }

  /**
   * Waits out a read that started before a redemption, then fetches again.
   * `spent` takes one reset off the remembered bank first, so a failed fetch
   * cannot bring the redeemed one back.
   */
  async reread(
    kind: DriverKind,
    binaryPath: string | null,
    spent = false,
  ): Promise<ProviderAllowance> {
    const key = `${kind}:${binaryPath ?? ''}`
    const pending = this.#pending.get(key)
    if (pending) await pending.catch(() => undefined)
    const last = this.#last.get(key)
    const banked = last?.resetCredits?.availableCount ?? 0
    if (spent && last && banked > 0) {
      // Which reset the provider took is unknown here, so the dates go too.
      this.#last.set(key, {
        ...last,
        resetCredits: { availableCount: banked - 1, nextExpiresAt: null },
      })
    }
    return this.read(kind, binaryPath)
  }

  async #read(
    kind: DriverKind,
    binaryPath: string | null,
    key: string,
  ): Promise<ProviderAllowance> {
    const epoch = this.#epochs.get(kind) ?? 0
    const current = (): boolean => (this.#epochs.get(kind) ?? 0) === epoch
    try {
      const reading = asReading(binaryPath ? await this.fetch(kind, binaryPath) : [])
      const { windows } = reading
      const previous = this.#last.get(key)
      const resetCredits =
        reading.resetCreditsKnown === false
          ? (previous?.resetCredits ?? null)
          : (reading.resetCredits ?? null)
      const visible = windows.length > 0 || (resetCredits?.availableCount ?? 0) > 0
      const result: ProviderAllowance = {
        kind,
        windows,
        resetCredits,
        status: visible ? 'available' : 'unavailable',
        updatedAt: visible ? this.now() : null,
        checkedAt: this.now(),
        detail: visible ? '' : 'This provider did not expose account allowance.',
      }
      if (current()) this.#last.set(key, result)
      return result
    } catch (error) {
      log.debug('Account allowance refresh failed', {
        kind,
        error: error instanceof Error ? error.name : 'UnknownError',
      })
      const last = this.#last.get(key)
      return {
        kind,
        status: 'error',
        windows: last?.windows ?? [],
        resetCredits: last?.resetCredits ?? null,
        updatedAt: last?.updatedAt ?? null,
        checkedAt: this.now(),
        detail: 'Could not refresh usage. Retrying automatically.',
      }
    }
  }
}
