import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import { mkdirSync } from 'node:fs'
import { dirname } from 'node:path'
import { timingSafeEqual } from 'node:crypto'
import { WebSocketServer, type WebSocket } from 'ws'
import {
  COWORK_FILE_MAX,
  COWORK_FILE_NAME_HEADER,
  COWORK_PICTURE_MAX,
  COWORK_FRAME_MAX,
  COWORK_PROTOCOL,
  COWORK_WS_PATH,
  coworkClientFrameSchema,
  coworkCreateTeamBodySchema,
  coworkJoinBodySchema,
  type CoworkCloseReason,
  type CoworkCredentials,
  type CoworkHealth,
  type CoworkServerFrame,
} from '@ari/contracts/cowork'
import { GitHubSignIn } from './github'
import { CoworkHub, type CoworkConnection } from './hub'
import { CoworkError, CoworkStore } from './store'

export interface CoworkServerOptions {
  /** SQLite file, or `:memory:` for tests. */
  database: string
  /** When set, creating a team needs this token. Joining always needs an invite. */
  signupToken?: string
  /** GitHub OAuth app client id. When set, people sign in before creating or joining a team. */
  githubClientId?: string
  /**
   * Set behind a reverse proxy, so rate limits see the caller and not the proxy.
   * `loopback` trusts it only on requests from this machine, as a local tunnel makes.
   */
  trustProxy?: boolean | 'loopback'
  now?: () => number
  /** Bytes of files each team can keep. */
  teamStorage?: number
  /** Test seam for the calls to GitHub. */
  fetch?: typeof fetch
}

/** Requests one address may make in a window; the live connection has its own budget. */
const HTTP_BURST = 60
/** A thread full of pictures loads them all at once, so members' files count apart. */
const FILE_BURST = 600
const HTTP_WINDOW_MS = 60_000

class HttpLimiter {
  readonly #seen = new Map<string, { start: number; count: number }>()
  constructor(readonly burst: number) {}
  allow(address: string, now: number): boolean {
    if (this.#seen.size > 10_000)
      for (const [key, entry] of this.#seen)
        if (now - entry.start > HTTP_WINDOW_MS) this.#seen.delete(key)
    const entry = this.#seen.get(address)
    if (!entry || now - entry.start > HTTP_WINDOW_MS) {
      this.#seen.set(address, { start: now, count: 1 })
      return true
    }
    entry.count++
    return entry.count <= this.burst
  }
}

const BODY_MAX = 16 * 1024
/** A socket must say hello this soon after opening. */
const HELLO_MS = 10_000
const CLOSE_CODES: Record<CoworkCloseReason, number> = {
  unauthorized: 4401,
  removed: 4403,
  protocol: 4400,
  shutdown: 1001,
}

class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message)
  }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  })
  res.end(JSON.stringify(body))
}

async function readBody(req: IncomingMessage, max: number, tooLarge: string): Promise<Buffer> {
  if (Number(req.headers['content-length'] ?? 0) > max) throw new HttpError(413, tooLarge)
  const chunks: Buffer[] = []
  let size = 0
  for await (const chunk of req as AsyncIterable<Buffer>) {
    size += chunk.length
    if (size > max) throw new HttpError(413, tooLarge)
    chunks.push(chunk)
  }
  return Buffer.concat(chunks)
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  const body = await readBody(req, BODY_MAX, 'That request is too large.')
  try {
    return JSON.parse(body.toString('utf8') || '{}')
  } catch {
    throw new HttpError(400, 'That request is not JSON.')
  }
}

function sameSecret(a: string, b: string): boolean {
  const left = Buffer.from(a)
  const right = Buffer.from(b)
  return left.length === right.length && timingSafeEqual(left, right)
}

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)
}

/** What someone sees if they open an invite link in a browser instead of Ari. */
function joinPage(teamName: string | null): string {
  const heading = teamName ? `Join ${escapeHtml(teamName)} in Ari` : 'This invite has expired'
  const body = teamName
    ? 'Copy this page’s address, open Ari, choose <b>Team</b> in the sidebar, then <b>Join a team</b> and paste it.'
    : 'Ask a teammate for a new invite link.'
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width">
<title>${heading}</title>
<body style="margin:0;min-height:100vh;display:grid;place-items:center;background:#151518;color:#ececee;font:15px/1.5 system-ui,sans-serif">
<main style="max-width:420px;padding:32px"><h1 style="font-size:22px;margin:0 0 8px">${heading}</h1><p style="color:#a3a3aa;margin:0">${body}</p></main>
</body></html>`
}

export interface CoworkServer {
  readonly http: Server
  readonly store: CoworkStore
  readonly hub: CoworkHub
  close(): Promise<void>
}

export function createCoworkServer(options: CoworkServerOptions): CoworkServer {
  if (options.database !== ':memory:') mkdirSync(dirname(options.database), { recursive: true })
  const now = options.now ?? Date.now
  const store = new CoworkStore(options.database, now)
  const hub = new CoworkHub(store, now)
  const signup = options.signupToken?.trim() || null
  const limiter = new HttpLimiter(HTTP_BURST)
  const fileLimiter = new HttpLimiter(FILE_BURST)
  const clientId = options.githubClientId?.trim()
  const github = clientId
    ? new GitHubSignIn({
        clientId,
        now,
        user: (githubId, login) => store.signIn(githubId, login),
        ...(options.fetch ? { fetch: options.fetch } : {}),
      })
    : null

  function address(req: IncomingMessage): string {
    // The last hop is the one our own proxy saw; anything before it is the caller's claim.
    const remote = req.socket.remoteAddress ?? ''
    const trusted =
      options.trustProxy === 'loopback'
        ? /^(127\.|::1$|::ffff:127\.)/.test(remote)
        : options.trustProxy === true
    const forwarded = trusted
      ? String(req.headers['x-forwarded-for'] ?? '')
          .split(',')
          .at(-1)
          ?.trim()
      : ''
    return forwarded || (req.socket.remoteAddress ?? 'unknown')
  }

  function sessionUser(req: IncomingMessage): string | null {
    const token = /^Bearer (.+)$/.exec(req.headers.authorization ?? '')?.[1] ?? null
    return github?.session(token) ?? null
  }

  /** The signed-in user, or null on a server that does not use sign-in. */
  function requireUser(req: IncomingMessage): string | null {
    if (!github) return null
    const user = sessionUser(req)
    if (!user) throw new HttpError(401, 'Sign in with GitHub first.')
    return user
  }

  /** The member asking for a team's files; the live connection has its own hello. */
  function requireMember(req: IncomingMessage, teamId: string): string {
    const [, memberId = '', token = ''] =
      /^Bearer ([A-Za-z0-9-]{1,64})\.([A-Za-z0-9_-]{16,256})$/.exec(
        req.headers.authorization ?? '',
      ) ?? []
    const auth = store.authenticate(teamId, memberId, token)
    if ('reason' in auth) throw new HttpError(401, 'Only people in this team can use its files.')
    return memberId
  }

  async function files(
    req: IncomingMessage,
    res: ServerResponse,
    teamId: string,
    fileId: string | undefined,
  ): Promise<void> {
    if (!fileLimiter.allow(address(req), now()))
      throw new HttpError(429, 'Too many files at once. Try again in a minute.')
    const memberId = requireMember(req, teamId)
    if (req.method === 'POST' && !fileId) {
      let name: string
      try {
        name = decodeURIComponent(String(req.headers[COWORK_FILE_NAME_HEADER] ?? ''))
      } catch {
        throw new HttpError(400, 'That file name was not understood.')
      }
      const data = await readBody(req, COWORK_FILE_MAX, 'That file is too large.')
      json(res, 201, store.addFile(teamId, memberId, name, data, options.teamStorage))
      return
    }
    if (req.method === 'GET' && fileId) {
      const data = store.readFile(teamId, memberId, fileId)
      // Only ever a download: nothing a member uploads is served as a page.
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': data.length,
        'content-disposition': 'attachment',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      })
      res.end(data)
      return
    }
    throw new HttpError(404, 'Not found.')
  }

  /** Profile pictures: each member sets their own; anyone in the team reads them. */
  async function pictures(
    req: IncomingMessage,
    res: ServerResponse,
    teamId: string,
    of: string | undefined,
  ): Promise<void> {
    if (!fileLimiter.allow(address(req), now()))
      throw new HttpError(429, 'Too many requests. Try again in a minute.')
    const memberId = requireMember(req, teamId)
    if (of === undefined && (req.method === 'PUT' || req.method === 'DELETE')) {
      const data =
        req.method === 'PUT'
          ? await readBody(req, COWORK_PICTURE_MAX, 'That picture is too large.')
          : null
      const member = store.setPicture(teamId, memberId, data)
      hub.memberChanged(teamId, member)
      json(res, 200, member)
      return
    }
    if (of !== undefined && req.method === 'GET') {
      const picture = store.picture(teamId, of)
      if (!picture) throw new HttpError(404, 'No picture.')
      res.writeHead(200, {
        'content-type': 'application/octet-stream',
        'content-length': picture.data.length,
        'content-disposition': 'attachment',
        'content-security-policy': "default-src 'none'; sandbox",
        'x-content-type-options': 'nosniff',
        'cache-control': 'no-store',
      })
      res.end(picture.data)
      return
    }
    throw new HttpError(404, 'Not found.')
  }

  function credentialsOf(entry: ReturnType<CoworkStore['createTeam']>): CoworkCredentials {
    return {
      teamId: entry.team.id,
      memberId: entry.member.id,
      token: entry.token,
      teamName: entry.team.name,
    }
  }

  const health: CoworkHealth = {
    service: 'ari-cowork',
    protocol: COWORK_PROTOCOL,
    signup: signup ? 'token' : 'open',
    signIn: github ? 'github' : null,
    serverId: store.serverId(),
  }

  async function route(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const url = new URL(req.url ?? '/', 'http://localhost')
    const path = url.pathname.replace(/\/+$/, '') || '/'

    if (req.method === 'GET' && (path === '/v1/health' || path === '/')) {
      json(res, 200, health)
      return
    }

    const file = /^\/v1\/teams\/([A-Za-z0-9-]{1,64})\/files(?:\/([A-Za-z0-9-]{1,64}))?$/.exec(path)
    if (file) return files(req, res, file[1] ?? '', file[2])
    const picture =
      /^\/v1\/teams\/([A-Za-z0-9-]{1,64})\/(?:me|members\/([A-Za-z0-9-]{1,64}))\/picture$/.exec(
        path,
      )
    if (picture) {
      const of = path.includes('/members/') ? picture[2] : undefined
      return pictures(req, res, picture[1] ?? '', of)
    }

    if (!limiter.allow(address(req), now()))
      throw new HttpError(429, 'Too many requests. Try again in a minute.')

    if (github && req.method === 'POST' && path === '/v1/auth/github') {
      json(res, 201, await github.start())
      return
    }
    const flow = /^\/v1\/auth\/github\/([A-Za-z0-9_-]{16,256})$/.exec(path)
    if (github && flow && req.method === 'POST') {
      const done = await github.poll(flow[1] ?? '')
      json(res, 200, done ? { status: 'signed-in', ...done } : { status: 'pending' })
      return
    }
    if (github && req.method === 'GET' && path === '/v1/me/teams') {
      json(res, 200, { teams: store.teamsOf(requireUser(req) ?? '') })
      return
    }
    const mine = /^\/v1\/me\/teams\/([A-Za-z0-9-]{1,64})$/.exec(path)
    if (github && mine && req.method === 'POST') {
      json(res, 201, credentialsOf(store.openTeam(requireUser(req) ?? '', mine[1] ?? '')))
      return
    }

    if (req.method === 'POST' && path === '/v1/teams') {
      const userId = requireUser(req)
      const body = coworkCreateTeamBodySchema.safeParse(await readJson(req))
      if (!body.success) throw new HttpError(400, 'A team needs a name, and so do you.')
      if (signup && !sameSecret(body.data.signupToken ?? '', signup)) {
        throw new HttpError(403, 'This server needs its signup token to create a team.')
      }
      json(res, 201, credentialsOf(store.createTeam(body.data.team, body.data.name, userId)))
      return
    }

    const invite = /^\/v1\/invites\/([A-Za-z0-9_-]{16,256})(\/join)?$/.exec(path)
    if (invite) {
      const code = invite[1] ?? ''
      if (req.method === 'GET' && !invite[2]) {
        json(res, 200, store.previewInvite(code))
        return
      }
      if (req.method === 'POST' && invite[2]) {
        const userId = requireUser(req)
        const body = coworkJoinBodySchema.safeParse(await readJson(req))
        if (!body.success) throw new HttpError(400, 'Tell the team your name.')
        const joined = store.join(code, body.data.name, userId)
        hub.joined(joined.team.id, joined.member)
        json(res, 201, credentialsOf(joined))
        return
      }
    }

    const page = /^\/join\/([A-Za-z0-9_-]{16,256})$/.exec(path)
    if (req.method === 'GET' && page) {
      let teamName: string | null
      try {
        teamName = store.previewInvite(page[1] ?? '').teamName
      } catch {
        teamName = null
      }
      res.writeHead(teamName ? 200 : 404, {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': "default-src 'none'; style-src 'unsafe-inline'",
        'cache-control': 'no-store',
      })
      res.end(joinPage(teamName))
      return
    }

    throw new HttpError(404, 'Not found.')
  }

  const http = createServer((req, res) => {
    route(req, res).catch((error: unknown) => {
      // Refused before the whole upload was read: the rest of it is not wanted.
      if (!req.complete) res.setHeader('connection', 'close')
      if (error instanceof HttpError) json(res, error.status, { error: error.message })
      else if (error instanceof CoworkError) json(res, 400, { error: error.message })
      else {
        console.error('[cowork] request failed', error)
        json(res, 500, { error: 'The team server hit an error.' })
      }
    })
  })

  const wss = new WebSocketServer({ noServer: true, maxPayload: COWORK_FRAME_MAX })
  http.on('upgrade', (req, socket, head) => {
    const path = new URL(req.url ?? '/', 'http://localhost').pathname
    if (path !== COWORK_WS_PATH) {
      socket.destroy()
      return
    }
    wss.handleUpgrade(req, socket, head, (ws) => accept(ws))
  })

  function accept(ws: WebSocket): void {
    let connection: CoworkConnection | null = null
    const send = (frame: CoworkServerFrame) => {
      if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(frame))
    }
    const close = (reason: CoworkCloseReason) => {
      send({ type: 'closing', reason })
      ws.close(CLOSE_CODES[reason], reason)
    }
    const helloTimer = setTimeout(() => {
      if (!connection) close('protocol')
    }, HELLO_MS)

    ws.on('message', (raw, isBinary) => {
      if (isBinary) return close('protocol')
      const data = Buffer.isBuffer(raw) ? raw.toString('utf8') : ''
      let frame
      try {
        frame = coworkClientFrameSchema.safeParse(JSON.parse(data))
      } catch {
        return close('protocol')
      }
      if (!frame.success) {
        // A bad request still gets an answer, so the client is not left waiting.
        const raw = (() => {
          try {
            return JSON.parse(data) as { type?: unknown; id?: unknown }
          } catch {
            return null
          }
        })()
        if (connection && raw?.type === 'request' && typeof raw.id === 'string') {
          send({ type: 'reply', id: raw.id, ok: false, error: 'That change was not understood.' })
          return
        }
        return close('protocol')
      }
      const message = frame.data
      if (message.type === 'ping') return send({ type: 'pong' })
      if (message.type === 'hello') {
        if (connection) return close('protocol')
        const auth = store.authenticate(message.teamId, message.memberId, message.token)
        if ('reason' in auth) return close(auth.reason)
        clearTimeout(helloTimer)
        connection = { teamId: message.teamId, memberId: message.memberId, send, close }
        hub.attach(connection)
        return
      }
      if (!connection) return close('protocol')
      hub.handle(connection, message.id, message.body)
    })

    ws.on('close', () => {
      clearTimeout(helloTimer)
      if (connection) hub.detach(connection)
    })
    ws.on('error', () => ws.terminate())
  }

  return {
    http,
    store,
    hub,
    async close() {
      hub.shutdown()
      for (const client of wss.clients) client.terminate()
      wss.close()
      await new Promise<void>((resolve) => http.close(() => resolve()))
      store.close()
    },
  }
}
