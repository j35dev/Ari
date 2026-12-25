import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { buildShellSpawnArgs, needsWindowsShell } from '@ari/providers/spawn-cli'
import type { DriverKind } from '@ari/contracts/common'
import { resetCreditOutcomeSchema } from '@ari/contracts/rpc'
import type { ProviderResetCredits, ResetCreditOutcome } from '@ari/contracts/rpc'
import type { ResetChoice } from '@ari/contracts/usage-reset'
import { withClaudeQuery } from '@ari/providers/claude'
import { AppServerConnection } from '@ari/providers/codex/appserver-connection'
import { createLogger } from '@ari/shared/logger'
import { err, mapErr, ok, type Result } from '@ari/shared/result'

import { parseClaudeResetCredits } from './allowance-windows'
import { providerEnvironment } from './provider-env'

const log = createLogger('desktop:resets')

const GRANT_ID = /^[a-z0-9_-]{1,40}$/
const REQUEST_ID = /^[A-Za-z0-9_-]{1,64}$/
const ORG_ID = /^[A-Za-z0-9_-]{1,80}$/
const PROGRAM = 'cedar_ember'
const API_BASE = 'https://api.anthropic.com'
/** Pauses before asking again. The request id is the same, so Claude spends one reset at most. */
const RETRY_AFTER_MS = [1_000, 3_000]
/** Past this, another try would outlast the phone that is waiting for the answer. */
const RETRY_WITHIN_MS = 25_000

/**
 * One idempotency key is kept per reset until the provider reports an outcome.
 * A timeout retries the same attempt instead of spending a second credit.
 */
interface Attempt {
  key: string
  creditId?: string
}

export interface ResetCreditClient {
  now(): number
  platform: NodeJS.Platform
  configDir(): string
  accountPath(): string
  readText(path: string): Promise<string | null>
  /** Semver of the installed Claude CLI. An old client is told the bank is empty. */
  cliVersion(binaryPath: string | null): Promise<string>
  fetchJson(
    url: string,
    init: { method: string; headers: Record<string, string>; body?: string; timeoutMs: number },
  ): Promise<{ status: number; json: unknown }>
  codexRequest(binaryPath: string, method: string, params: unknown): Promise<unknown>
  /** Has the Claude CLI renew its own expired login; Ari never writes that file. */
  renewLogin(binaryPath: string | null): Promise<void>
  wait(ms: number): Promise<void>
  newKey(): string
}

export interface ConsumeResetCreditInput {
  kind: DriverKind
  binaryPath: string | null
  creditId?: string | undefined
}

/** A refusal worded for the user. `retainKey` keeps the attempt for the retry. */
interface RedeemFailure {
  message: string
  retainKey: boolean
}

type Redeemed = Result<ResetCreditOutcome, RedeemFailure>

function refused(message: string, retainKey: boolean): Result<never, RedeemFailure> {
  return err({ message, retainKey })
}

function claudeConfigDir(): string {
  const override =
    providerEnvironment('claude')['CLAUDE_CONFIG_DIR'] ?? process.env['CLAUDE_CONFIG_DIR']
  return override && override.length > 0 ? override : join(homedir(), '.claude')
}

function claudeAccountPath(): string {
  const override =
    providerEnvironment('claude')['CLAUDE_CONFIG_DIR'] ?? process.env['CLAUDE_CONFIG_DIR']
  return override && override.length > 0
    ? join(override, '.claude.json')
    : join(homedir(), '.claude.json')
}

function claudeHeaders(token: string, version: string): Record<string, string> {
  return {
    authorization: `Bearer ${token}`,
    'anthropic-beta': 'oauth-2025-04-20',
    'user-agent': `claude-cli/${version} (external, cli)`,
    accept: 'application/json',
  }
}

const claudeVersions = new Map<string, Promise<string>>()

/** Claude hides `cedar_ember` from clients that identify as an old CLI. */
function probeClaudeVersion(binaryPath: string | null): Promise<string> {
  const command = binaryPath && binaryPath.length > 0 ? binaryPath : 'claude'
  const cached = claudeVersions.get(command)
  if (cached) return cached
  const pending = new Promise<string>((resolve) => {
    let stdout = ''
    const finish = (version: string): void => resolve(version)
    const wrapped = needsWindowsShell(command) ? buildShellSpawnArgs(command, ['--version']) : null
    const child = wrapped
      ? spawn(wrapped.file, wrapped.args, {
          windowsVerbatimArguments: wrapped.windowsVerbatimArguments,
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 8_000,
        })
      : spawn(command, ['--version'], {
          stdio: ['ignore', 'pipe', 'ignore'],
          windowsHide: true,
          timeout: 8_000,
        })
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.on('error', () => finish('2.1.289'))
    child.on('close', () => {
      finish(/(\d+\.\d+\.\d+)/.exec(stdout)?.[1] ?? '2.1.289')
    })
  })
  claudeVersions.set(command, pending)
  return pending
}

async function readJson(client: ResetCreditClient, path: string): Promise<unknown> {
  const text = await client.readText(path)
  if (!text) return null
  try {
    return JSON.parse(text) as unknown
  } catch {
    return null
  }
}

async function readAccessToken(client: ResetCreditClient): Promise<string | null> {
  if (client.platform === 'darwin') return null
  const parsed = await readJson(client, join(client.configDir(), '.credentials.json'))
  if (!parsed || typeof parsed !== 'object') return null
  const oauth = (parsed as Record<string, unknown>)['claudeAiOauth']
  if (!oauth || typeof oauth !== 'object') return null
  const token = (oauth as Record<string, unknown>)['accessToken']
  return typeof token === 'string' && token.trim().length > 0 ? token.trim() : null
}

async function readOrganization(client: ResetCreditClient): Promise<string | null> {
  const parsed = await readJson(client, client.accountPath())
  if (!parsed || typeof parsed !== 'object') return null
  const account = (parsed as Record<string, unknown>)['oauthAccount']
  if (!account || typeof account !== 'object') return null
  const org = (account as Record<string, unknown>)['organizationUuid']
  return typeof org === 'string' && ORG_ID.test(org.trim()) ? org.trim() : null
}

const defaultClient: ResetCreditClient = {
  now: Date.now,
  platform: process.platform,
  configDir: claudeConfigDir,
  accountPath: claudeAccountPath,
  async readText(path) {
    try {
      return await readFile(path, 'utf8')
    } catch {
      return null
    }
  },
  cliVersion: probeClaudeVersion,
  async fetchJson(url, init) {
    const response = await fetch(url, {
      method: init.method,
      headers: init.headers,
      ...(init.body ? { body: init.body } : {}),
      signal: AbortSignal.timeout(init.timeoutMs),
    })
    let json: unknown
    try {
      json = (await response.json()) as unknown
    } catch {
      json = null
    }
    return { status: response.status, json }
  },
  async codexRequest(binaryPath, method, params) {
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
      return await connection.request(method, params, 20_000)
    } finally {
      await connection.shutdown()
    }
  },
  async renewLogin(binaryPath) {
    await withClaudeQuery(
      binaryPath ?? 'claude',
      homedir(),
      { ...process.env, ...providerEnvironment('claude') },
      (runtime) =>
        runtime.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true }),
      15_000,
    )
  },
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  newKey: randomUUID,
}

/** The id behind the reset a screen named, when the bank still holds it. */
export function resetCreditId(
  bank: ProviderResetCredits | null | undefined,
  choice: ResetChoice,
): string | undefined {
  return bank?.credits?.find(
    (credit) => credit.kind === choice.kind && credit.expiresAt === choice.expiresAt,
  )?.creditId
}

/** Reads Claude's bank. Any failure is "no resets" so the usage bars still render. */
export async function readClaudeResetCredits(
  client: ResetCreditClient = defaultClient,
  binaryPath: string | null = null,
): Promise<ProviderResetCredits | null> {
  const token = await readAccessToken(client)
  if (!token) return null
  const version = await client.cliVersion(binaryPath)
  const { status, json } = await client.fetchJson(
    `${API_BASE}/api/oauth/usage?cedar_ember=1&skip_spend=1`,
    { method: 'GET', headers: claudeHeaders(token, version), timeoutMs: 10_000 },
  )
  if (status !== 200 || !json || typeof json !== 'object') {
    throw new Error(`Claude reset bank unread (HTTP ${status})`)
  }
  return parseClaudeResetCredits((json as Record<string, unknown>)['cedar_ember'], client.now())
}

/** A code from Claude's answer, safe to log; anything else it sent is not repeated. */
function answerCode(json: unknown, field: 'result' | 'reason'): string {
  const value =
    json && typeof json === 'object' ? (json as Record<string, unknown>)[field] : undefined
  return typeof value === 'string' && /^[a-z_]{1,40}$/.test(value) ? value : ''
}

function mapClaudeResult(result: string, reason: string): Redeemed {
  if (result === 'ineligible' && reason === 'expired')
    return refused('That reset has expired.', false)
  if (result === 'ineligible' && reason === 'paused')
    return refused('Claude has paused that reset. Try again later.', false)
  if (result === 'ineligible' && reason === 'not_next_grant')
    return refused('Claude wants another of your resets used first.', false)
  switch (result) {
    case 'reset':
      return ok('reset')
    case 'not_limited':
      return ok('nothingToReset')
    case 'already_used':
      return ok('alreadyRedeemed')
    case 'ineligible':
      return ok('noCredit')
    case 'cooldown':
      return refused('Claude resets are cooling down. Try again later.', false)
    case 'unavailable':
      return refused(
        'Claude could not confirm the reset. If you are still limited in a moment, try again.',
        true,
      )
    default:
      return refused('Claude could not use the reset.', true)
  }
}

export function createResetCreditService(client: ResetCreditClient = defaultClient) {
  const pending = new Map<string, Attempt>()
  const inflight = new Map<
    string,
    { creditId: string | undefined; run: Promise<Result<ResetCreditOutcome, string>> }
  >()

  async function redeemCodex(binaryPath: string, key: string): Promise<Redeemed> {
    let raw: unknown
    try {
      raw = await client.codexRequest(binaryPath, 'account/rateLimitResetCredit/consume', {
        idempotencyKey: key,
      })
    } catch (error) {
      log.debug('Codex reset failed', {
        error: error instanceof Error ? error.name : 'UnknownError',
      })
      return refused('Codex could not use the reset.', true)
    }
    const parsed = resetCreditOutcomeSchema.safeParse(
      raw && typeof raw === 'object' ? (raw as Record<string, unknown>)['outcome'] : raw,
    )
    return parsed.success ? ok(parsed.data) : refused('Codex could not use the reset.', true)
  }

  /** Asks Claude to spend one reset, again if the answer never came or settled nothing. */
  async function claimClaude(
    url: string,
    body: string,
    login: { token: string; version: string },
    binaryPath: string | null,
  ): Promise<Redeemed> {
    const started = client.now()
    let token = login.token
    let renewed = false
    for (let attempt = 0; ; attempt++) {
      let answer: { status: number; json: unknown } | null = null
      try {
        answer = await client.fetchJson(url, {
          method: 'POST',
          headers: { ...claudeHeaders(token, login.version), 'content-type': 'application/json' },
          body,
          timeoutMs: 25_000,
        })
      } catch (error) {
        log.warn(`Claude reset got no answer: ${error instanceof Error ? error.name : 'unknown'}`)
      }
      const result = answerCode(answer?.json, 'result')
      const reason = answerCode(answer?.json, 'reason')
      if (answer && result !== 'reset') {
        log.warn(
          `Claude did not apply a reset: HTTP ${answer.status} ${result || 'no result'} ${reason}`.trim(),
        )
      }
      if (answer?.status === 401 && !renewed) {
        renewed = true
        await client.renewLogin(binaryPath).catch(() => log.warn('Claude login was not renewed'))
        const next = await readAccessToken(client)
        if (next && next !== token) {
          token = next
          continue
        }
      }
      if (answer?.status === 401 || answer?.status === 403) {
        return refused('Sign in to Claude again to use a reset.', false)
      }
      if (answer?.status === 429) {
        return refused('Claude is rate limiting resets. Try again soon.', false)
      }
      const redeemed: Redeemed = !answer
        ? refused('Claude did not answer. Try the reset again.', true)
        : answer.status === 200
          ? mapClaudeResult(result, reason)
          : refused(`Claude could not use the reset (error ${answer.status}).`, true)
      if (redeemed.ok || !redeemed.error.retainKey) return redeemed
      const pause = RETRY_AFTER_MS[attempt]
      if (pause === undefined || client.now() - started > RETRY_WITHIN_MS) return redeemed
      await client.wait(pause)
    }
  }

  async function redeemClaude(
    pendingKey: string,
    attempt: Attempt,
    binaryPath: string | null,
  ): Promise<Redeemed> {
    const token = await readAccessToken(client)
    if (!token) return refused('Sign in to Claude again to use a reset.', false)
    const version = await client.cliVersion(binaryPath)
    let creditId = attempt.creditId
    if (!creditId) {
      creditId = (await readClaudeResetCredits(client, binaryPath))?.nextCreditId
      if (!creditId) return ok('noCredit')
      pending.set(pendingKey, { ...attempt, creditId })
    }
    if (!GRANT_ID.test(creditId) || !REQUEST_ID.test(attempt.key)) {
      return refused('That reset credit is not valid.', false)
    }
    const organization = await readOrganization(client)
    if (!organization) return refused('Sign in to Claude again to use a reset.', false)
    return claimClaude(
      `${API_BASE}/api/organizations/${encodeURIComponent(organization)}/reset_rate_limits`,
      JSON.stringify({ program: PROGRAM, grant_id: creditId, request_id: attempt.key }),
      { token, version },
      binaryPath,
    )
  }

  async function redeem(
    pendingKey: string,
    input: ConsumeResetCreditInput,
  ): Promise<Result<ResetCreditOutcome, string>> {
    const attempt = pending.get(pendingKey) ?? {
      key: client.newKey(),
      ...(input.creditId ? { creditId: input.creditId } : {}),
    }
    pending.set(pendingKey, attempt)
    let redeemed: Redeemed
    try {
      redeemed =
        input.kind === 'codex'
          ? await redeemCodex(input.binaryPath ?? '', attempt.key)
          : await redeemClaude(pendingKey, attempt, input.binaryPath)
    } catch (error) {
      log.warn(`Reset not sent: ${error instanceof Error ? error.message : 'unknown error'}`)
      redeemed = refused('Could not read your saved resets. Try again.', false)
    }
    if (redeemed.ok || !redeemed.error.retainKey) pending.delete(pendingKey)
    return mapErr(redeemed, (failure) => failure.message)
  }

  function accountKey(input: ConsumeResetCreditInput): Result<string | null, string> {
    if (input.kind === 'codex') return ok(input.binaryPath ? 'codex' : null)
    if (input.kind !== 'claude') return ok(null)
    if (client.platform === 'darwin') {
      return err('Claude resets stay in the Keychain on macOS and cannot be used from here.')
    }
    return ok(`claude:${client.configDir()}`)
  }

  return {
    readClaude: (binaryPath?: string | null) => readClaudeResetCredits(client, binaryPath ?? null),
    /** Resolves with the provider's outcome, or with the message to show when it refused. */
    consume(input: ConsumeResetCreditInput): Promise<Result<ResetCreditOutcome, string>> {
      const account = accountKey(input)
      if (!account.ok) return Promise.resolve(account)
      const key = account.value
      if (!key) return Promise.resolve(ok('noCredit'))
      const existing = inflight.get(key)
      // Two taps on one reset are one redemption; a tap on another waits its turn.
      if (existing)
        return existing.creditId === input.creditId
          ? existing.run
          : Promise.resolve(err('Another reset is being used. Try again in a moment.'))
      const run = redeem(`${key}/${input.creditId ?? 'next'}`, input).finally(() =>
        inflight.delete(key),
      )
      inflight.set(key, { creditId: input.creditId, run })
      return run
    },
  }
}

export const resetCreditService = createResetCreditService()
