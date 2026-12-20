import { randomBytes } from 'node:crypto'
import { z } from 'zod'
import type { CoworkSignIn } from '@ari/contracts/cowork'
import { CoworkError } from './store'

/**
 * GitHub sign-in with the device flow: Ari shows a short code, the person types
 * it on github.com, and this server learns which account they are. It asks for
 * no scopes, so GitHub only confirms the public profile, and the GitHub token is
 * used once and dropped.
 */

const DEVICE_URL = 'https://github.com/login/device/code'
const TOKEN_URL = 'https://github.com/login/oauth/access_token'
const USER_URL = 'https://api.github.com/user'
/** A sign-in is only needed for the minutes it takes to create or join a team. */
const SESSION_MS = 60 * 60 * 1000
/** Unfinished sign-ins held at once, so a flood cannot fill memory. */
const MAX_FLOWS = 1000

const deviceSchema = z.object({
  device_code: z.string(),
  user_code: z.string(),
  verification_uri: z.string(),
  expires_in: z.number(),
  interval: z.number().default(5),
})
const tokenSchema = z.object({
  access_token: z.string().optional(),
  error: z.string().optional(),
})
const userSchema = z.object({ id: z.number(), login: z.string() })

export interface GitHubSignInOptions {
  clientId: string
  now: () => number
  fetch?: typeof fetch
  /** Records the account and returns the user it belongs to. */
  user: (githubId: string, login: string) => string
}

interface Flow {
  deviceCode: string
  expiresAt: number
  intervalMs: number
  nextPollAt: number
}

export class GitHubSignIn {
  readonly #options: GitHubSignInOptions
  readonly #flows = new Map<string, Flow>()
  readonly #sessions = new Map<string, { userId: string; expiresAt: number }>()

  constructor(options: GitHubSignInOptions) {
    this.#options = options
  }

  async #call(url: string, init: RequestInit): Promise<unknown> {
    try {
      const res = await (this.#options.fetch ?? fetch)(url, {
        ...init,
        signal: AbortSignal.timeout(10_000),
      })
      if (!res.ok) throw new Error(`GitHub answered ${String(res.status)}`)
      return await res.json()
    } catch (error) {
      console.error('[cowork] GitHub sign-in failed', error)
      throw new CoworkError('GitHub could not be reached. Try again in a moment.')
    }
  }

  #prune(): void {
    const now = this.#options.now()
    for (const [id, flow] of this.#flows) if (flow.expiresAt < now) this.#flows.delete(id)
    for (const [id, entry] of this.#sessions) if (entry.expiresAt < now) this.#sessions.delete(id)
  }

  async start(): Promise<CoworkSignIn> {
    this.#prune()
    if (this.#flows.size >= MAX_FLOWS)
      throw new CoworkError('Too many people are signing in. Try again in a few minutes.')
    const device = deviceSchema.parse(
      await this.#call(DEVICE_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({ client_id: this.#options.clientId }),
      }),
    )
    const flow = randomBytes(32).toString('base64url')
    const now = this.#options.now()
    const intervalMs = Math.max(1, device.interval) * 1000
    const expiresAt = now + device.expires_in * 1000
    this.#flows.set(flow, {
      deviceCode: device.device_code,
      expiresAt,
      intervalMs,
      nextPollAt: now + intervalMs,
    })
    return {
      flow,
      userCode: device.user_code,
      url: device.verification_uri,
      intervalMs,
      expiresAt,
    }
  }

  /** The new session once the person has approved the code; null while they have not. */
  async poll(id: string): Promise<{ session: string; login: string } | null> {
    const flow = this.#flows.get(id)
    const now = this.#options.now()
    if (!flow || flow.expiresAt < now)
      throw new CoworkError('That sign-in code expired. Start again.')
    // GitHub slows down clients that ask too often, so early polls wait here.
    if (now < flow.nextPollAt) return null
    flow.nextPollAt = now + flow.intervalMs
    const answer = tokenSchema.parse(
      await this.#call(TOKEN_URL, {
        method: 'POST',
        headers: { accept: 'application/json', 'content-type': 'application/json' },
        body: JSON.stringify({
          client_id: this.#options.clientId,
          device_code: flow.deviceCode,
          grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }),
      }),
    )
    if (!answer.access_token) {
      if (answer.error === 'authorization_pending') return null
      if (answer.error === 'slow_down') {
        flow.intervalMs += 5000
        flow.nextPollAt = now + flow.intervalMs
        return null
      }
      this.#flows.delete(id)
      throw new CoworkError(
        answer.error === 'access_denied'
          ? 'The sign-in was cancelled on GitHub.'
          : 'GitHub did not accept that sign-in. Start again.',
      )
    }
    this.#flows.delete(id)
    const user = userSchema.parse(
      await this.#call(USER_URL, {
        headers: {
          accept: 'application/vnd.github+json',
          authorization: `Bearer ${answer.access_token}`,
          'user-agent': 'ari-cowork-server',
        },
      }),
    )
    const session = randomBytes(32).toString('base64url')
    this.#sessions.set(session, {
      userId: this.#options.user(String(user.id), user.login),
      expiresAt: now + SESSION_MS,
    })
    return { session, login: user.login }
  }

  /** The user a session belongs to, or null when it is missing or old. */
  session(token: string | null): string | null {
    const entry = token ? this.#sessions.get(token) : undefined
    return entry && entry.expiresAt >= this.#options.now() ? entry.userId : null
  }
}
