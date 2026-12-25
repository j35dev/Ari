// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import { err, ok } from '@ari/shared/result'
import type { ResetCreditClient } from './reset-credits'
import { createResetCreditService, resetCreditId } from './reset-credits'

function client(overrides: Partial<ResetCreditClient> = {}): ResetCreditClient {
  return {
    now: () => Date.parse('2026-09-01T00:00:00Z'),
    platform: 'win32',
    configDir: () => 'C:\\claude',
    accountPath: () => 'C:\\home\\.claude.json',
    cliVersion: async () => '2.1.289',
    readText: vi.fn(async (path: string) => {
      if (path.endsWith('.credentials.json')) {
        return JSON.stringify({ claudeAiOauth: { accessToken: 'token' } })
      }
      if (path.endsWith('.claude.json')) {
        return JSON.stringify({ oauthAccount: { organizationUuid: 'org_1' } })
      }
      return null
    }),
    fetchJson: vi.fn(async () => ({ status: 200, json: {} })),
    codexRequest: vi.fn(async () => ({ outcome: 'reset' })),
    renewLogin: vi.fn(async () => undefined),
    wait: vi.fn(async () => undefined),
    newKey: () => 'key-1',
    ...overrides,
  }
}

describe('reset credits', () => {
  it('retries a timed-out Codex redemption with the same idempotency key', async () => {
    const keys: string[] = []
    let attempt = 0
    const service = createResetCreditService(
      client({
        newKey: () => `key-${keys.length + 1}`,
        codexRequest: vi.fn(async (_binary, _method, params) => {
          attempt += 1
          keys.push((params as { idempotencyKey: string }).idempotencyKey)
          if (attempt === 1) throw new Error('timed out')
          return { outcome: 'reset' }
        }),
      }),
    )
    await expect(service.consume({ kind: 'codex', binaryPath: 'codex' })).resolves.toEqual(
      err('Codex could not use the reset.'),
    )
    await expect(service.consume({ kind: 'codex', binaryPath: 'codex' })).resolves.toEqual(
      ok('reset'),
    )
    expect(keys).toEqual(['key-1', 'key-1'])
  })

  it('shares one in-flight Codex redemption', async () => {
    let calls = 0
    let release: () => void = () => undefined
    const gate = new Promise<void>((resolve) => {
      release = resolve
    })
    const service = createResetCreditService(
      client({
        codexRequest: vi.fn(async () => {
          calls += 1
          await gate
          return { outcome: 'nothingToReset' }
        }),
      }),
    )
    const first = service.consume({ kind: 'codex', binaryPath: 'codex' })
    const second = service.consume({ kind: 'codex', binaryPath: 'codex' })
    release()
    await expect(Promise.all([first, second])).resolves.toEqual([
      ok('nothingToReset'),
      ok('nothingToReset'),
    ])
    expect(calls).toBe(1)
  })

  /** Answers each claim in turn, the last one for good, and records what was asked. */
  function claims(...answers: ({ status: number; json: unknown } | Error)[]) {
    const bodies: { grant_id: string; request_id: string }[] = []
    let key = 0
    const overrides = {
      newKey: () => `request-${++key}`,
      fetchJson: vi.fn(async (_url: string, init: { body?: string }) => {
        const answer = answers[Math.min(bodies.length, answers.length - 1)]
        bodies.push(JSON.parse(init.body ?? '{}') as { grant_id: string; request_id: string })
        if (answer instanceof Error || !answer) throw answer ?? new Error('no answer')
        return answer
      }),
    }
    return { bodies, overrides }
  }
  const said = (result: string, reason?: string) => ({ status: 200, json: { result, reason } })
  const use = (creditId: string) => ({ kind: 'claude' as const, binaryPath: 'claude', creditId })

  it.each([
    ['no answer', new Error('timed out')],
    ['a server error', { status: 503, json: null }],
    ['an unsettled claim', said('unavailable', 'reset_unconfirmed')],
  ])('asks again by itself, under the same request id, after %s', async (_name, first) => {
    const { bodies, overrides } = claims(first, said('reset'))
    const service = createResetCreditService(client(overrides))
    await expect(service.consume(use('grant_a'))).resolves.toEqual(ok('reset'))
    expect(bodies).toEqual([
      { program: 'cedar_ember', grant_id: 'grant_a', request_id: 'request-1' },
      { program: 'cedar_ember', grant_id: 'grant_a', request_id: 'request-1' },
    ])
  })

  it('asks once more after a claim that timed out, and not a third time', async () => {
    let clock = 0
    const { bodies, overrides } = claims(new Error('timed out'))
    const answer = overrides.fetchJson
    const service = createResetCreditService(
      client({
        ...overrides,
        now: () => clock,
        fetchJson: async (url, init) => {
          clock += init.timeoutMs
          return answer(url, init)
        },
      }),
    )
    await expect(service.consume(use('grant_a'))).resolves.toEqual(
      err('Claude did not answer. Try the reset again.'),
    )
    expect(bodies).toHaveLength(2)
  })

  it('stops after three tries and keeps the request id for that reset alone', async () => {
    const { bodies, overrides } = claims({ status: 500, json: null })
    const service = createResetCreditService(client(overrides))
    await expect(service.consume(use('grant_a'))).resolves.toEqual(
      err('Claude could not use the reset (error 500).'),
    )
    expect(bodies).toHaveLength(3)
    await service.consume(use('grant_b'))
    await service.consume(use('grant_a'))
    expect(new Set(bodies.map((body) => `${body.grant_id} ${body.request_id}`))).toEqual(
      new Set(['grant_a request-1', 'grant_b request-2']),
    )
  })

  it('has an expired login renewed and asks once more with the new one', async () => {
    let token = 'old'
    const tokens: (string | undefined)[] = []
    const base = client()
    const service = createResetCreditService(
      client({
        readText: async (path) =>
          path.endsWith('.credentials.json')
            ? JSON.stringify({ claudeAiOauth: { accessToken: token } })
            : base.readText(path),
        renewLogin: async () => {
          token = 'new'
        },
        fetchJson: async (_url, init) => {
          tokens.push(init.headers['authorization'])
          return token === 'old' ? { status: 401, json: null } : said('reset')
        },
      }),
    )
    await expect(service.consume(use('grant_a'))).resolves.toEqual(ok('reset'))
    expect(tokens).toEqual(['Bearer old', 'Bearer new'])
  })

  it('asks for a sign-in once when the login cannot be renewed', async () => {
    const { bodies, overrides } = claims({ status: 401, json: null })
    const service = createResetCreditService(client(overrides))
    await expect(service.consume(use('grant_a'))).resolves.toEqual(
      err('Sign in to Claude again to use a reset.'),
    )
    expect(bodies).toHaveLength(1)
  })

  it('says when the reset expired before it was used', async () => {
    const { overrides } = claims(said('ineligible', 'expired'))
    const service = createResetCreditService(client(overrides))
    await expect(service.consume(use('grant_a'))).resolves.toEqual(err('That reset has expired.'))
  })

  it('does not answer a tap on one reset with the outcome of another', async () => {
    const { bodies, overrides } = claims(said('reset'))
    const service = createResetCreditService(client(overrides))
    const first = service.consume(use('grant_a'))
    const again = service.consume(use('grant_a'))
    const other = service.consume(use('grant_b'))
    await expect(other).resolves.toEqual(err('Another reset is being used. Try again in a moment.'))
    await expect(Promise.all([first, again])).resolves.toEqual([ok('reset'), ok('reset')])
    expect(bodies.map((body) => body.grant_id)).toEqual(['grant_a'])
  })

  it('finds the reset a phone named by what it refills and when it expires', () => {
    const bank = {
      availableCount: 2,
      nextExpiresAt: 5,
      credits: [
        { creditId: 'grant_week', kind: 'weekly' as const, expiresAt: 5 },
        { creditId: 'grant_fable', kind: 'fable' as const, expiresAt: 5 },
      ],
    }
    expect(resetCreditId(bank, { kind: 'fable', expiresAt: 5 })).toBe('grant_fable')
    expect(resetCreditId(bank, { kind: 'fable', expiresAt: 6 })).toBeUndefined()
    expect(resetCreditId(null, { expiresAt: null })).toBeUndefined()
  })

  it('does not bank a second key after Claude answers with a cooldown', async () => {
    const keys: string[] = []
    let n = 0
    const service = createResetCreditService(
      client({
        newKey: () => `request-${++n}`,
        fetchJson: vi.fn(async (_url: string, init: { body?: string }) => {
          const parsed: unknown = JSON.parse(init.body ?? '{}')
          const requestId =
            parsed && typeof parsed === 'object' && 'request_id' in parsed
              ? parsed.request_id
              : undefined
          keys.push(typeof requestId === 'string' ? requestId : '')
          return { status: 200, json: { result: keys.length === 1 ? 'cooldown' : 'reset' } }
        }),
      }),
    )
    await expect(
      service.consume({ kind: 'claude', binaryPath: 'claude', creditId: 'grant_a' }),
    ).resolves.toEqual(err('Claude resets are cooling down. Try again later.'))
    await expect(
      service.consume({ kind: 'claude', binaryPath: 'claude', creditId: 'grant_a' }),
    ).resolves.toEqual(ok('reset'))
    expect(keys).toEqual(['request-1', 'request-2'])
  })

  it('reports an unreadable bank as a refusal and starts the next attempt afresh', async () => {
    const requestIds: unknown[] = []
    let n = 0
    let bankDown = true
    const service = createResetCreditService(
      client({
        newKey: () => `request-${++n}`,
        fetchJson: vi.fn(async (_url: string, init: { method: string; body?: string }) => {
          if (init.method === 'POST') {
            requestIds.push((JSON.parse(init.body ?? '{}') as { request_id?: unknown }).request_id)
            return { status: 200, json: { result: 'reset' } }
          }
          if (bankDown) throw new Error('offline')
          const grant = { id: 'grant_a', resets_left: 1, usable_now: true }
          return {
            status: 200,
            json: { cedar_ember: { eligible: true, next_grant_id: 'grant_a', grants: [grant] } },
          }
        }),
      }),
    )
    await expect(service.consume({ kind: 'claude', binaryPath: 'claude' })).resolves.toEqual(
      err('Could not read your saved resets. Try again.'),
    )
    bankDown = false
    await expect(service.consume({ kind: 'claude', binaryPath: 'claude' })).resolves.toEqual(
      ok('reset'),
    )
    expect(requestIds).toEqual(['request-2'])
  })

  it('returns no credit for providers that do not bank resets', async () => {
    const service = createResetCreditService(client())
    await expect(service.consume({ kind: 'grok', binaryPath: 'grok' })).resolves.toEqual(
      ok('noCredit'),
    )
    await expect(service.consume({ kind: 'codex', binaryPath: null })).resolves.toEqual(
      ok('noCredit'),
    )
  })

  it('asks Anthropic as the installed Claude CLI, which is what unlocks the reset bank', async () => {
    const headers: Record<string, string>[] = []
    const service = createResetCreditService(
      client({
        now: () => Date.parse('2026-09-01T00:00:00Z'),
        cliVersion: async () => '2.1.289',
        fetchJson: vi.fn(async (_url: string, init: { headers: Record<string, string> }) => {
          headers.push(init.headers)
          return {
            status: 200,
            json: {
              cedar_ember: {
                eligible: true,
                next_grant_id: 'grant_a',
                grants: [
                  {
                    id: 'grant_a',
                    resets_left: 1,
                    usable_now: true,
                    ends_at: '2026-12-01T00:00:00Z',
                  },
                ],
              },
            },
          }
        }),
      }),
    )
    await expect(service.readClaude('claude.exe')).resolves.toMatchObject({ availableCount: 1 })
    expect(headers[0]?.['user-agent']).toBe('claude-cli/2.1.289 (external, cli)')
  })

  it('refuses Claude redemption on macOS, where the login stays in the Keychain', async () => {
    const service = createResetCreditService(client({ platform: 'darwin' }))
    await expect(service.consume({ kind: 'claude', binaryPath: 'claude' })).resolves.toEqual(
      err('Claude resets stay in the Keychain on macOS and cannot be used from here.'),
    )
    await expect(service.readClaude()).resolves.toBeNull()
  })
})
