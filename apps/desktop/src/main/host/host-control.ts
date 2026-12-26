import { chmodSync, lstatSync, mkdirSync, rmSync } from 'node:fs'
import { createServer, type Socket } from 'node:net'
import { isAbsolute, join } from 'node:path'
import { z } from 'zod'
import type { RemoteState } from '@ari/contracts/rpc'
import type { PairingResult } from '@ari/remote-gateway/pairing'
import type { HostActivitySummary } from './host-activity'

/**
 * How `ari host …` reaches the running host: a Unix socket inside a folder only
 * this user can open. It is never a TCP port or a gateway route, and it has its
 * own frames, so an agent's control token means nothing here.
 */
export const HOST_CONTROL_DIR = 'control'
export const HOST_CONTROL_SOCKET = 'host.sock'
const MAX_REQUEST_BYTES = 16 * 1024
const REQUEST_TIMEOUT_MS = 5_000

const requestSchema = z.discriminatedUnion('command', [
  z.object({ v: z.literal(1), command: z.literal('status') }).strict(),
  z.object({ v: z.literal(1), command: z.literal('pair') }).strict(),
  z.object({ v: z.literal(1), command: z.literal('devices') }).strict(),
  z
    .object({
      v: z.literal(1),
      command: z.literal('approve'),
      invitationId: z.string().min(1).max(200),
      code: z.string().min(1).max(100),
      allowTerminal: z.boolean(),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      command: z.literal('deny'),
      invitationId: z.string().min(1).max(200),
    })
    .strict(),
  z
    .object({
      v: z.literal(1),
      command: z.literal('project.add'),
      path: z.string().min(1).max(4096),
    })
    .strict(),
])
export type HostRequest = z.infer<typeof requestSchema>
export type HostReply =
  { ok: true; result: unknown } | { ok: false; error: { code: string; message: string } }

const failure = (code: string, message: string): HostReply => ({
  ok: false,
  error: { code, message },
})

/** The part of the remote service these commands use. */
export interface HostRemote {
  readonly running: boolean
  state(): RemoteState
  invite(): RemoteState
  decide(
    invitationId: string,
    decision: { approve: false } | { approve: true; code: string; allowTerminal: boolean },
  ): PairingResult<object>
}

export interface HostCommandDeps {
  remote: HostRemote
  version: string
  port: number
  activity: () => HostActivitySummary
  addProject: (path: string) => Promise<{ id: string; name: string; path: string }>
}

export async function runHostCommand(
  request: HostRequest,
  { remote, version, port, activity, addProject }: HostCommandDeps,
): Promise<HostReply> {
  if (request.command === 'status') {
    const { working, waiting, seq } = activity()
    const origin = remote.state().origin
    return {
      ok: true,
      result: {
        ready: remote.running,
        version,
        port: origin === null ? port : Number(new URL(origin).port),
        busy: working > 0,
        working,
        waiting,
        seq,
      },
    }
  }
  if (request.command === 'project.add') {
    if (!isAbsolute(request.path))
      return failure('invalid_request', 'Give the full path of the project folder.')
    try {
      const { id, name, path } = await addProject(request.path)
      return { ok: true, result: { projectId: id, name, path } }
    } catch {
      return failure('not_found', 'That project folder could not be opened on this host.')
    }
  }
  if (!remote.running)
    return failure(
      'gateway_unavailable',
      remote.state().error ?? 'The host is still starting. Try again in a moment.',
    )
  if (request.command === 'pair') {
    const invitation = remote.invite().invitation
    if (invitation === null)
      return failure('gateway_unavailable', 'The host could not create an invitation.')
    return {
      ok: true,
      result: { invitationId: invitation.invitationId, expiresAt: invitation.expiresAt },
    }
  }
  const { pending, devices } = remote.state()
  if (request.command === 'devices')
    return {
      ok: true,
      result: {
        pending: pending === null ? [] : [pending],
        paired: devices.map(({ deviceId, displayName }) => ({ deviceId, displayName })),
      },
    }
  if (pending?.invitationId !== request.invitationId)
    return failure('not_found', 'No device is waiting for approval with that invitation.')
  if (request.command === 'approve' && pending.confirmationCode !== request.code)
    return failure('code_mismatch', 'That code does not match the device waiting for approval.')
  const decided = remote.decide(
    request.invitationId,
    request.command === 'approve'
      ? { approve: true, code: request.code, allowTerminal: request.allowTerminal }
      : { approve: false },
  )
  if (!decided.ok) return failure(decided.code, 'The decision could not be recorded.')
  return {
    ok: true,
    result:
      request.command === 'approve'
        ? {
            invitationId: request.invitationId,
            approved: true,
            displayName: pending.displayName,
            allowTerminal: request.allowTerminal,
          }
        : { invitationId: request.invitationId, denied: true },
  }
}

/** Creates the folder, or refuses one that another user owns or can enter. */
export function preparePrivateDirectory(dir: string): void {
  mkdirSync(dir, { recursive: true, mode: 0o700 })
  const info = lstatSync(dir)
  if (!info.isDirectory()) throw new Error('The host control folder is not a folder.')
  if (process.getuid !== undefined && info.uid !== process.getuid())
    throw new Error('The host control folder belongs to another user.')
  chmodSync(dir, 0o700)
  if (process.platform !== 'win32' && (lstatSync(dir).mode & 0o077) !== 0)
    throw new Error('The host control folder is open to other users.')
}

export interface HostControl {
  path: string
  close(): Promise<void>
}

/**
 * Listens for one request per connection. The caller holds the profile's
 * single-instance lock, so a socket file already there is left over.
 */
export async function startHostControl(
  profile: string,
  handle: (request: HostRequest) => Promise<HostReply>,
  options: { path?: string; timeoutMs?: number } = {},
): Promise<HostControl> {
  const dir = join(profile, HOST_CONTROL_DIR)
  preparePrivateDirectory(dir)
  const path = options.path ?? join(dir, HOST_CONTROL_SOCKET)
  if (options.path === undefined) rmSync(path, { force: true })
  const sockets = new Set<Socket>()
  const server = createServer((socket) => {
    sockets.add(socket)
    socket.once('close', () => sockets.delete(socket))
    socket.on('error', () => socket.destroy())
    socket.setTimeout(options.timeoutMs ?? REQUEST_TIMEOUT_MS, () => socket.destroy())
    let buffer = Buffer.alloc(0)
    const answer = (reply: HostReply): void => {
      if (!socket.destroyed) socket.end(`${JSON.stringify(reply)}\n`)
    }
    const read = (chunk: Buffer): void => {
      buffer = Buffer.concat([buffer, chunk])
      const end = buffer.indexOf(10)
      if (end === -1 && buffer.length <= MAX_REQUEST_BYTES) return
      socket.off('data', read)
      let parsed: ReturnType<typeof requestSchema.safeParse> | null = null
      try {
        if (end !== -1 && end <= MAX_REQUEST_BYTES)
          parsed = requestSchema.safeParse(JSON.parse(buffer.toString('utf8', 0, end)))
      } catch {
        /* Answered as an invalid request below. */
      }
      if (parsed?.success !== true)
        return answer(failure('invalid_request', 'The host did not understand that request.'))
      handle(parsed.data).then(answer, () =>
        answer(failure('internal_error', 'The host could not run that command.')),
      )
    }
    socket.on('data', read)
  })
  await new Promise<void>((resolve, reject) => {
    server.once('error', reject)
    server.listen(path, () => {
      server.off('error', reject)
      resolve()
    })
  })
  if (process.platform !== 'win32') chmodSync(path, 0o600)
  return {
    path,
    close: () =>
      new Promise((resolve) => {
        for (const socket of sockets) socket.destroy()
        server.close(() => resolve())
      }),
  }
}
