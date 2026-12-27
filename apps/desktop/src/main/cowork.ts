import { randomUUID } from 'node:crypto'
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises'
import { dirname } from 'node:path'
import { z } from 'zod'
import { WebSocket } from 'ws'
import {
  COWORK_FILE_MAX,
  COWORK_FILE_NAME_HEADER,
  COWORK_PROTOCOL,
  COWORK_WS_PATH,
  applyCoworkEvent,
  coworkCredentialsSchema,
  coworkFileSchema,
  coworkFilesPath,
  coworkHealthSchema,
  coworkInvitePreviewSchema,
  coworkMemberAuth,
  coworkMyPicturePath,
  coworkPicturePath,
  COWORK_PICTURE_MAX,
  coworkMyTeamSchema,
  coworkSignInSchema,
  coworkSignInStatusSchema,
  coworkServerFrameSchema,
  parseCoworkInviteLink,
  type CoworkConnectionView,
  type CoworkCredentials,
  type CoworkFile,
  type CoworkHealth,
  type CoworkEvent,
  type CoworkInvitePreview,
  type CoworkMyTeam,
  type CoworkOp,
  type CoworkOpResults,
  type CoworkRpcResults,
  type CoworkSignedIn,
  type CoworkSignIn,
  type CoworkSnapshot,
  type CoworkUpdate,
} from '@ari/contracts/cowork'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { createLogger } from '@ari/shared/logger'
import { coworkServerOf, secureCoworkServer } from './cowork-address'
import type { CoworkAgents } from './cowork-agents'
import type { CoworkFiles } from './cowork-files'
import type { RpcRegistry } from './rpc-registry'

const log = createLogger('desktop:cowork')

/** How long a request waits for the server's answer. */
const REQUEST_MS = 15_000
/** How long a connection may take from dial to the server's first snapshot. */
const CONNECT_MS = 10_000
/** Files can be 20 MB over a slow line. */
const FILE_MS = 5 * 60_000
/** A quiet socket is checked this often, and dropped if the check goes unanswered. */
const PING_MS = 25_000
const PONG_MS = 10_000
const BACKOFF_MS = [1_000, 2_000, 5_000, 10_000, 30_000]

const storedSchema = z.object({
  version: z.literal(1),
  connections: z.array(
    z.object({
      teamId: z.string(),
      teamName: z.string(),
      server: z.string(),
      memberId: z.string(),
      /** The member token, sealed by the OS keychain when it is available. */
      token: z.string(),
      sealed: z.boolean(),
      /** The server's own id, so a move to a new address can be checked before the pass goes there. */
      serverId: z.string().optional(),
    }),
  ),
})
type Stored = z.infer<typeof storedSchema>['connections'][number]

export interface CoworkSocket {
  readonly readyState: number
  send(data: string): void
  close(code?: number): void
  terminate(): void
  on(event: 'open', listener: () => void): unknown
  on(event: 'message', listener: (data: unknown) => void): unknown
  on(event: 'close', listener: (code: number) => void): unknown
  on(event: 'error', listener: (error: Error) => void): unknown
}

export interface CoworkServiceOptions {
  /** JSON file holding the teams this Ari has joined. */
  path: string
  /** Seals member tokens at rest; null where the OS offers no keychain. */
  secrets: () => SecretBox | null
  onUpdate: (update: CoworkUpdate) => void
  /** A team came online, or came back, with a fresh snapshot. */
  onOnline?: (teamId: string) => void
  /** A change as it arrives, with the snapshots after and before it. */
  onEvent?: (
    teamId: string,
    event: CoworkEvent,
    snapshot: CoworkSnapshot,
    before: CoworkSnapshot,
  ) => void
  fetch?: typeof fetch
  socket?: (url: string) => CoworkSocket
}

function errorText(error: unknown, fallback: string): string {
  return error instanceof Error && error.message ? error.message : fallback
}

function socketUrl(server: string): string {
  const url = new URL(`${server}${COWORK_WS_PATH}`)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  return url.toString()
}

/** One joined team: its socket, the latest snapshot and the requests waiting for answers. */
class TeamLink {
  status: CoworkConnectionView['status'] = 'connecting'
  error: string | null = null
  snapshot: CoworkSnapshot | null = null
  #socket: CoworkSocket | null = null
  #attempt = 0
  #retry: ReturnType<typeof setTimeout> | null = null
  #ping: ReturnType<typeof setInterval> | null = null
  #pong: ReturnType<typeof setTimeout> | null = null
  #opening: ReturnType<typeof setTimeout> | null = null
  #checking = false
  #stopped = false
  /** A nearer way to the same server, used instead of its address: the host's own loopback. */
  via: string | null = null
  readonly #pending = new Map<
    string,
    {
      resolve: (value: unknown) => void
      reject: (error: Error) => void
      timer: ReturnType<typeof setTimeout>
    }
  >()

  constructor(
    readonly stored: Stored,
    readonly token: string,
    readonly open: (url: string) => CoworkSocket,
    readonly changed: (
      link: TeamLink,
      update?: CoworkUpdate,
      before?: CoworkSnapshot | null,
    ) => void,
    /** Why this address is not the team's server any more, or null when it is. */
    readonly verify: (server: string, serverId: string) => Promise<string | null> = () =>
      Promise.resolve(null),
  ) {}

  /** Where requests and the live connection go. */
  get base(): string {
    return this.via ?? this.stored.server
  }

  view(): CoworkConnectionView {
    return {
      teamId: this.stored.teamId,
      teamName: this.snapshot?.team.name ?? this.stored.teamName,
      server: this.stored.server,
      memberId: this.stored.memberId,
      status: this.status,
      error: this.error,
    }
  }

  connect(): void {
    if (this.#stopped) return
    // Only the first attempt shows "Connecting…". Retries stay offline until they
    // succeed, so an unreachable server does not make the UI flicker on every try.
    if (this.status !== 'offline') {
      this.status = 'connecting'
      this.changed(this)
    }
    // An address can outlive its server (a quick tunnel's name is handed out again),
    // so the pass goes only where the server's id still matches. Loopback is our own.
    const serverId = this.stored.serverId
    if (this.via || !serverId) return this.#dial()
    if (this.#checking) return
    this.#checking = true
    void this.verify(this.stored.server, serverId).then(
      (problem) => {
        this.#checking = false
        if (this.#stopped || this.#socket) return
        if (problem) this.#lost(problem)
        else this.#dial()
      },
      (error: unknown) => {
        this.#checking = false
        this.#lost(errorText(error, 'The team server could not be reached.'))
      },
    )
  }

  #dial(): void {
    let socket: CoworkSocket
    try {
      // A hand-edited teams file still cannot send the pass over plain http to the internet.
      if (!this.via) secureCoworkServer(this.stored.server)
      socket = this.open(socketUrl(this.base))
    } catch (error) {
      this.#lost(errorText(error, 'The team server address is not valid.'))
      return
    }
    this.#socket = socket
    this.#opening = setTimeout(() => {
      this.#opening = null
      if (this.#socket !== socket) return
      log.warn('team server did not answer in time', { teamId: this.stored.teamId })
      socket.terminate()
    }, CONNECT_MS)
    socket.on('open', () => {
      socket.send(
        JSON.stringify({
          type: 'hello',
          protocol: COWORK_PROTOCOL,
          teamId: this.stored.teamId,
          memberId: this.stored.memberId,
          token: this.token,
        }),
      )
    })
    socket.on('message', (data) => this.#receive(socket, data))
    socket.on('close', (code) => {
      if (this.#socket !== socket) return
      this.#socket = null
      this.#clearTimers()
      if (code === 4401)
        return this.#final(
          'unauthorized',
          'This Ari’s team pass was refused. Join again with a new invite.',
        )
      if (code === 4403) return this.#final('removed', 'You were removed from this team.')
      this.#lost(this.status === 'online' ? null : 'The team server could not be reached.')
    })
    socket.on('error', (error) => {
      log.debug('team socket error', { teamId: this.stored.teamId, error: error.message })
    })
  }

  #receive(socket: CoworkSocket, data: unknown): void {
    let frame
    try {
      frame = coworkServerFrameSchema.safeParse(JSON.parse(String(data)))
    } catch {
      return
    }
    if (!frame.success) {
      log.warn('team server sent an unknown frame', { teamId: this.stored.teamId })
      return
    }
    const message = frame.data
    switch (message.type) {
      case 'snapshot':
        this.snapshot = message.snapshot
        this.status = 'online'
        this.error = null
        this.#attempt = 0
        this.#startPing(socket)
        this.changed(this, {
          kind: 'snapshot',
          teamId: this.stored.teamId,
          snapshot: message.snapshot,
        })
        return
      case 'event': {
        const before = this.snapshot
        if (before) this.snapshot = applyCoworkEvent(before, message.event)
        this.changed(
          this,
          { kind: 'event', teamId: this.stored.teamId, event: message.event },
          before,
        )
        return
      }
      case 'reply': {
        const waiting = this.#pending.get(message.id)
        if (!waiting) return
        this.#pending.delete(message.id)
        clearTimeout(waiting.timer)
        if (message.ok) waiting.resolve(message.result)
        else waiting.reject(new Error(message.error))
        return
      }
      case 'pong':
        if (this.#pong) clearTimeout(this.#pong)
        this.#pong = null
        return
      case 'closing':
        return
    }
  }

  #startPing(socket: CoworkSocket): void {
    this.#clearTimers()
    this.#ping = setInterval(() => {
      if (socket.readyState !== WebSocket.OPEN) return
      socket.send(JSON.stringify({ type: 'ping' }))
      this.#pong ??= setTimeout(() => socket.terminate(), PONG_MS)
    }, PING_MS)
  }

  #clearTimers(): void {
    if (this.#ping) clearInterval(this.#ping)
    if (this.#pong) clearTimeout(this.#pong)
    if (this.#opening) clearTimeout(this.#opening)
    this.#ping = null
    this.#pong = null
    this.#opening = null
  }

  #failPending(reason: string): void {
    for (const [, waiting] of this.#pending) {
      clearTimeout(waiting.timer)
      waiting.reject(new Error(reason))
    }
    this.#pending.clear()
  }

  #final(status: 'unauthorized' | 'removed', error: string): void {
    this.status = status
    this.error = error
    this.#stopped = true
    this.#failPending(error)
    this.changed(this)
  }

  #lost(error: string | null): void {
    const changed = this.status !== 'offline' || this.error !== error
    this.status = 'offline'
    this.error = error
    this.#failPending('The team server connection dropped. Try again in a moment.')
    if (changed) this.changed(this)
    if (this.#stopped) return
    if (this.#retry) clearTimeout(this.#retry)
    const delay = BACKOFF_MS[Math.min(this.#attempt, BACKOFF_MS.length - 1)] ?? 30_000
    this.#attempt++
    this.#retry = setTimeout(() => {
      this.#retry = null
      this.connect()
    }, delay)
  }

  request(body: CoworkOp): Promise<unknown> {
    const socket = this.#socket
    if (this.status !== 'online' || !socket || socket.readyState !== WebSocket.OPEN) {
      return Promise.reject(
        new Error(this.error ?? 'Not connected to the team server yet. Try again in a moment.'),
      )
    }
    const id = randomUUID()
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.#pending.delete(id)
        reject(new Error('The team server did not answer in time.'))
      }, REQUEST_MS)
      this.#pending.set(id, { resolve, reject, timer })
      socket.send(JSON.stringify({ type: 'request', id, body }))
    })
  }

  stop(): void {
    this.#stopped = true
    if (this.#retry) clearTimeout(this.#retry)
    this.#clearTimers()
    this.#failPending('You left this team.')
    const socket = this.#socket
    this.#socket = null
    socket?.close(1000)
  }
}

/**
 * The teams this Ari belongs to: their saved passes, one live connection per
 * team, and the cached snapshot each one keeps current.
 */
export class CoworkService {
  readonly #options: CoworkServiceOptions
  readonly #links = new Map<string, TeamLink>()
  #loaded: Promise<void> | null = null
  /** GitHub sign-ins by server. Short-lived, and kept in memory only. */
  readonly #sessions = new Map<string, string>()
  /** Servers this computer hosts, by server id: reached over loopback, whatever their address. */
  readonly #routes = new Map<string, string>()

  constructor(options: CoworkServiceOptions) {
    this.#options = options
  }

  get #fetch(): typeof fetch {
    return this.#options.fetch ?? fetch
  }

  #open = (url: string): CoworkSocket =>
    this.#options.socket ? this.#options.socket(url) : new WebSocket(url)

  start(): Promise<void> {
    this.#loaded ??= this.#load()
    return this.#loaded
  }

  async #load(): Promise<void> {
    let stored: Stored[] = []
    try {
      const parsed = storedSchema.safeParse(JSON.parse(await readFile(this.#options.path, 'utf8')))
      if (parsed.success) stored = parsed.data.connections
    } catch {
      // No teams yet.
    }
    for (const entry of stored) {
      const token = this.#unseal(entry)
      if (token === null) {
        log.warn('team pass could not be unsealed', { teamId: entry.teamId })
        continue
      }
      this.#link(entry, token)
    }
    this.#publishList()
  }

  #unseal(entry: Stored): string | null {
    if (!entry.sealed) return entry.token
    return this.#options.secrets()?.decrypt(entry.token) ?? null
  }

  #link(stored: Stored, token: string): TeamLink {
    const link = new TeamLink(
      stored,
      token,
      this.#open,
      (from, update, before) => {
        if (update) this.#options.onUpdate(update)
        if (update?.kind !== 'event') this.#publishList()
        if (update?.kind === 'snapshot') {
          this.#options.onOnline?.(stored.teamId)
          if (!from.stored.serverId) void this.#learnServerId(from)
        }
        if (update?.kind === 'event' && from.snapshot && before)
          this.#options.onEvent?.(stored.teamId, update.event, from.snapshot, before)
      },
      (server, serverId) => this.#verify(server, serverId),
    )
    link.via = (stored.serverId && this.#routes.get(stored.serverId)) || null
    this.#links.set(stored.teamId, link)
    link.connect()
    return link
  }

  async #verify(server: string, serverId: string): Promise<string | null> {
    let health: CoworkHealth
    try {
      health = await this.health(server)
    } catch (error) {
      return errorText(error, 'The team server could not be reached.')
    }
    return health.serverId === serverId
      ? null
      : 'A different team server answers at this address now. If the team moved, use Change server address in the team menu.'
  }

  /** A team joined before servers had ids learns its server's id from the address it already trusts. */
  async #learnServerId(link: TeamLink): Promise<void> {
    try {
      const { serverId } = await this.health(link.base)
      if (!serverId || this.#links.get(link.stored.teamId) !== link) return
      link.stored.serverId = serverId
      await this.#save()
    } catch {
      // Asked again the next time it comes online.
    }
  }

  /**
   * The team's server moved to a new address. Only its health is asked there,
   * and the pass goes there only if it is the same server.
   */
  async move(teamId: string, input: string): Promise<CoworkConnectionView> {
    await this.start()
    const link = this.#links.get(teamId)
    if (!link) throw new Error('This Ari is not in that team.')
    const server = coworkServerOf(input)
    if (server === link.stored.server && link.status === 'online') return link.view()
    const known = link.stored.serverId
    if (!known)
      throw new Error(
        'Ari has not been able to check this team’s server yet. Connect once at its old address, or join again with a new invite.',
      )
    const health = await this.health(server)
    if (health.serverId !== known)
      throw new Error(
        'That address is a different team server, so Ari did not send it your team pass.',
      )
    link.stop()
    const moved = this.#link({ ...link.stored, server }, link.token)
    await this.#save()
    this.#publishList()
    return moved.view()
  }

  /**
   * The server this computer hosts has a new address to share, or a new way in
   * from here. Its teams take the new address, so invites carry it, and connect
   * over `via` (loopback) so the host never depends on its own tunnel.
   */
  async hostRoute(serverId: string, share: string | null, via: string | null): Promise<void> {
    await this.start()
    if (via) this.#routes.set(serverId, via)
    else this.#routes.delete(serverId)
    let changed = false
    for (const link of [...this.#links.values()]) {
      if (link.stored.serverId !== serverId) continue
      const server = share ?? link.stored.server
      if (link.via === via && link.stored.server === server) continue
      changed = true
      if (link.via === via) {
        link.stored.server = server
        continue
      }
      link.stop()
      this.#link({ ...link.stored, server }, link.token)
    }
    if (!changed) return
    await this.#save()
    this.#publishList()
  }

  async #save(): Promise<void> {
    const box = this.#options.secrets()
    const connections: Stored[] = [...this.#links.values()].map((link) => {
      const sealed = box ? box.encrypt(link.token) : null
      return {
        ...link.stored,
        teamName: link.view().teamName,
        token: sealed ?? link.token,
        sealed: sealed !== null,
      }
    })
    await mkdir(dirname(this.#options.path), { recursive: true })
    const tmp = `${this.#options.path}.${randomUUID()}.tmp`
    await writeFile(tmp, JSON.stringify({ version: 1, connections }, null, 2), { mode: 0o600 })
    await rename(tmp, this.#options.path)
  }

  #publishList(): void {
    this.#options.onUpdate({ kind: 'connections', connections: this.list() })
  }

  list(): CoworkConnectionView[] {
    return [...this.#links.values()].map((link) => link.view())
  }

  async snapshot(teamId: string): Promise<CoworkSnapshot | null> {
    await this.start()
    return this.#links.get(teamId)?.snapshot ?? null
  }

  /** The last snapshot this Ari holds, without asking the server for anything. */
  current(teamId: string): CoworkSnapshot | null {
    return this.#links.get(teamId)?.snapshot ?? null
  }

  /** Headers that say who is asking, on servers that use sign-in. */
  #signedIn(server: string): RequestInit {
    const session = this.#sessions.get(server)
    return session ? { headers: { authorization: `Bearer ${session}` } } : {}
  }

  async signInStart(input: string): Promise<CoworkSignIn> {
    const server = secureCoworkServer(input)
    return coworkSignInSchema.parse(
      await this.#json(`${server}/v1/auth/github`, { method: 'POST' }),
    )
  }

  async signInPoll(input: string, flow: string): Promise<{ signedIn: CoworkSignedIn | null }> {
    const server = secureCoworkServer(input)
    const status = coworkSignInStatusSchema.parse(
      await this.#json(`${server}/v1/auth/github/${encodeURIComponent(flow)}`, { method: 'POST' }),
    )
    if (status.status === 'pending') return { signedIn: null }
    this.#sessions.set(server, status.session)
    return { signedIn: { server, login: status.login } }
  }

  /** Teams the signed-in person already belongs to, minus the ones open here. */
  async myTeams(input: string): Promise<CoworkMyTeam[]> {
    const server = secureCoworkServer(input)
    const { teams } = z
      .object({ teams: z.array(coworkMyTeamSchema) })
      .parse(await this.#json(`${server}/v1/me/teams`, this.#signedIn(server)))
    return teams.filter((team) => !this.#links.has(team.teamId))
  }

  async openTeam(input: string, teamId: string): Promise<CoworkConnectionView> {
    const server = secureCoworkServer(input)
    const credentials = coworkCredentialsSchema.parse(
      await this.#json(`${server}/v1/me/teams/${encodeURIComponent(teamId)}`, {
        method: 'POST',
        ...this.#signedIn(server),
      }),
    )
    return this.#adopt(server, credentials)
  }

  async #json(url: string, init?: RequestInit): Promise<unknown> {
    const res = await this.#send(
      url,
      { ...init, headers: { 'content-type': 'application/json', ...(init?.headers ?? {}) } },
      REQUEST_MS,
    )
    return res.json().catch(() => null)
  }

  /** One HTTP call to a team server; a refusal becomes an error in its own words. */
  async #send(url: string, init: RequestInit, timeout: number): Promise<Response> {
    let res: Response
    try {
      res = await this.#fetch(url, { ...init, signal: AbortSignal.timeout(timeout) })
    } catch {
      throw new Error(
        'The team server could not be reached. Check the address and that it is running.',
      )
    }
    if (!res.ok) {
      const body = (await res.json().catch(() => null)) as { error?: unknown } | null
      throw new Error(
        typeof body?.error === 'string'
          ? body.error
          : `The team server answered ${String(res.status)}.`,
      )
    }
    return res
  }

  #files(teamId: string): { url: string; authorization: string } {
    const link = this.#links.get(teamId)
    if (!link) throw new Error('This Ari is not in that team.')
    return {
      url: `${link.base}${coworkFilesPath(teamId)}`,
      authorization: coworkMemberAuth(link.stored.memberId, link.token),
    }
  }

  async uploadFile(teamId: string, name: string, bytes: Buffer): Promise<CoworkFile> {
    await this.start()
    const { url, authorization } = this.#files(teamId)
    const res = await this.#send(
      url,
      {
        method: 'POST',
        headers: {
          authorization,
          'content-type': 'application/octet-stream',
          [COWORK_FILE_NAME_HEADER]: encodeURIComponent(name),
        },
        body: new Uint8Array(bytes),
      },
      FILE_MS,
    )
    return coworkFileSchema.parse(await res.json())
  }

  async downloadFile(teamId: string, fileId: string): Promise<Buffer> {
    await this.start()
    const { url, authorization } = this.#files(teamId)
    const res = await this.#send(
      `${url}/${encodeURIComponent(fileId)}`,
      { headers: { authorization } },
      FILE_MS,
    )
    const chunks: Uint8Array[] = []
    let size = 0
    const reader = res.body?.getReader()
    for (let next = await reader?.read(); next && !next.done; next = await reader?.read()) {
      size += next.value.length
      if (size > COWORK_FILE_MAX) {
        void reader?.cancel()
        throw new Error('That file is larger than a team file can be.')
      }
      chunks.push(next.value)
    }
    return Buffer.concat(chunks)
  }

  /** Sets this person's picture in a team, or removes it with null. */
  async setPicture(teamId: string, data: Buffer | null): Promise<void> {
    await this.start()
    const link = this.#links.get(teamId)
    if (!link) throw new Error('This Ari is not in that team.')
    await this.#send(
      `${link.base}${coworkMyPicturePath(teamId)}`,
      {
        method: data ? 'PUT' : 'DELETE',
        headers: {
          authorization: coworkMemberAuth(link.stored.memberId, link.token),
          ...(data ? { 'content-type': 'application/octet-stream' } : {}),
        },
        ...(data ? { body: new Uint8Array(data) } : {}),
      },
      FILE_MS,
    )
  }

  /** A teammate's picture as the server holds it; the caller checks it. */
  async readPicture(teamId: string, memberId: string): Promise<Buffer> {
    await this.start()
    const link = this.#links.get(teamId)
    if (!link) throw new Error('This Ari is not in that team.')
    const res = await this.#send(
      `${link.base}${coworkPicturePath(teamId, memberId)}`,
      { headers: { authorization: coworkMemberAuth(link.stored.memberId, link.token) } },
      FILE_MS,
    )
    const data = Buffer.from(await res.arrayBuffer())
    if (data.length > COWORK_PICTURE_MAX) throw new Error('That picture is too large.')
    return data
  }

  async health(server: string): Promise<CoworkHealth> {
    const base = secureCoworkServer(server)
    const parsed = coworkHealthSchema.safeParse(await this.#json(`${base}/v1/health`))
    if (!parsed.success) throw new Error('That address is not an Ari team server.')
    if (parsed.data.protocol !== COWORK_PROTOCOL) {
      throw new Error('That team server runs a different version. Update Ari or the server.')
    }
    return parsed.data
  }

  async #adopt(
    server: string,
    credentials: CoworkCredentials,
    serverId?: string,
  ): Promise<CoworkConnectionView> {
    await this.start()
    this.#links.get(credentials.teamId)?.stop()
    const link = this.#link(
      {
        teamId: credentials.teamId,
        teamName: credentials.teamName,
        server,
        memberId: credentials.memberId,
        token: '',
        sealed: false,
        ...(serverId ? { serverId } : {}),
      },
      credentials.token,
    )
    await this.#save()
    this.#publishList()
    return link.view()
  }

  /**
   * Creates a team. `via` is the host's own way to a server it runs: the team
   * keeps `server` as its address while this Ari talks to it over `via`.
   */
  async create(
    input: {
      server: string
      team: string
      name: string
      signupToken?: string
    },
    via?: string,
  ): Promise<CoworkConnectionView> {
    const server = secureCoworkServer(input.server)
    const reach = via ?? server
    const { serverId } = await this.health(reach)
    if (via && serverId) this.#routes.set(serverId, via)
    const credentials = coworkCredentialsSchema.parse(
      await this.#json(`${reach}/v1/teams`, {
        method: 'POST',
        ...this.#signedIn(server),
        body: JSON.stringify({
          team: input.team,
          name: input.name,
          ...(input.signupToken ? { signupToken: input.signupToken } : {}),
        }),
      }),
    )
    return this.#adopt(server, credentials, serverId)
  }

  #invite(link: string): { server: string; code: string } {
    const invite = parseCoworkInviteLink(link)
    if (!invite) throw new Error('That is not an Ari team invite link.')
    return { server: secureCoworkServer(invite.server), code: invite.code }
  }

  async preview(link: string): Promise<CoworkInvitePreview> {
    const { server, code } = this.#invite(link)
    const parsed = coworkInvitePreviewSchema.safeParse(
      await this.#json(`${server}/v1/invites/${code}`),
    )
    if (!parsed.success) throw new Error('That invite link did not lead to an Ari team.')
    return parsed.data
  }

  async join(link: string, name: string): Promise<CoworkConnectionView> {
    const { server, code } = this.#invite(link)
    const { serverId } = await this.health(server)
    const credentials = coworkCredentialsSchema.parse(
      await this.#json(`${server}/v1/invites/${code}/join`, {
        method: 'POST',
        ...this.#signedIn(server),
        body: JSON.stringify({ name }),
      }),
    )
    return this.#adopt(server, credentials, serverId)
  }

  /**
   * Leaves a team: the server forgets the member (when it can be reached), and
   * this Ari forgets the team either way. The last owner
   * cannot leave while others are still in it.
   */
  async leave(teamId: string): Promise<{ teamId: string }> {
    await this.start()
    const link = this.#links.get(teamId)
    if (!link) return { teamId }
    if (link.status === 'online') {
      try {
        await link.request({ op: 'member.remove', memberId: link.stored.memberId })
      } catch (error) {
        const message = errorText(error, '')
        if (message.includes('last owner')) throw new Error(message, { cause: error })
      }
    }
    link.stop()
    this.#links.delete(teamId)
    await this.#save()
    this.#publishList()
    return { teamId }
  }

  async op<O extends CoworkOp>(teamId: string, body: O): Promise<CoworkOpResults[O['op']]> {
    await this.start()
    const link = this.#links.get(teamId)
    if (!link) throw new Error('This Ari is not in that team.')
    return (await link.request(body)) as CoworkOpResults[O['op']]
  }

  dispose(): void {
    for (const link of this.#links.values()) link.stop()
    this.#links.clear()
  }
}

export function registerCoworkRpc(
  r: RpcRegistry,
  service: CoworkService,
  agents: CoworkAgents,
  files: CoworkFiles,
  openFile: (path: string, reveal: boolean) => Promise<CoworkRpcResults['cowork.file.open']>,
  /** The person wrote in a thread, for their activity. */
  wrote?: () => void,
): void {
  r.register('cowork.list', async () => {
    await service.start()
    return service.list()
  })
  r.register('cowork.snapshot', (params) => service.snapshot(params.teamId))
  r.register('cowork.health', (params) => service.health(params.server))
  r.register('cowork.create', (params) => service.create(params))
  r.register('cowork.preview', (params) => service.preview(params.link))
  r.register('cowork.join', (params) => service.join(params.link, params.name))
  r.register('cowork.leave', async (params) => {
    const left = await service.leave(params.teamId)
    await agents.left(params.teamId)
    return left
  })
  r.register('cowork.op', async (params) => {
    // Agents speak for themselves from the main process; the window only speaks for the person.
    if (params.body.op === 'message.send' && params.body.agent)
      throw new Error('Only an agent’s own run can post as an agent.')
    const before = service.current(params.teamId)
    const result = await service.op(params.teamId, params.body)
    if (params.body.op === 'message.send' || params.body.op === 'thread.create') wrote?.()
    void agents.asked(params.teamId, params.body, result, before).catch((error: unknown) => {
      log.warn('team agent could not start', { error: String(error) })
    })
    return result
  })
  r.register('cowork.links', async () => {
    await agents.start()
    return agents.links()
  })
  r.register('cowork.agent.options', (params) => agents.options(params.teamId, params.projectId))
  r.register('cowork.agent.save', (params) =>
    agents.saveSetup(params.teamId, params.projectId, params.setup),
  )
  r.register('cowork.run.answer', async (params) => {
    await agents.answer(params.teamId, params.runId, params.allow, params.prompt, params.files)
    return { ok: true as const }
  })
  r.register('cowork.file.add', (params) =>
    files.add(params.teamId, params.name, Buffer.from(params.dataBase64, 'base64')),
  )
  r.register('cowork.file.image', (params) => files.image(params.teamId, params.file))
  r.register('cowork.file.open', async (params) =>
    openFile(await files.path(params.teamId, params.file), params.reveal === true),
  )
  r.register('cowork.recap', (params) => agents.recap(params.teamId))
  r.register('cowork.signIn.start', (params) => service.signInStart(params.server))
  r.register('cowork.signIn.poll', (params) => service.signInPoll(params.server, params.flow))
  r.register('cowork.signIn.teams', (params) => service.myTeams(params.server))
  r.register('cowork.signIn.open', (params) => service.openTeam(params.server, params.teamId))
  r.register('cowork.move', (params) => service.move(params.teamId, params.server))
}
