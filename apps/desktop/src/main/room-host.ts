import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { readFile, rename, rm, writeFile } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { join } from 'node:path'
import { z } from 'zod'
import {
  ROOM_BODY_BYTES,
  roomActionSchema,
  roomIdSchema,
  roomSnapshotSchema,
  type RoomAction,
  type RoomCredentials,
  type RoomDraft,
  type RoomSnapshot,
} from '@ari/contracts/rooms'
import {
  roomGitAccept,
  roomGitAncestor,
  roomGitApply,
  roomGitBundle,
  roomGitHead,
  roomGitInitialize,
  roomGitReview,
  roomGitStarter,
} from './room-git'

const hostDocument = z.object({
  room: roomSnapshotSchema,
  closed: z.boolean().default(false),
  credentials: z
    .array(z.object({ memberId: roomIdSchema, hash: z.string(), invitationHash: z.string() }))
    .max(32),
  invites: z.array(z.object({ hash: z.string(), expiresAt: z.number() })).max(24),
  receipts: z
    .array(z.object({ memberId: roomIdSchema, id: roomIdSchema, digest: z.string() }))
    .max(512),
})
type HostedRoom = z.infer<typeof hostDocument>
type RoomPresence = {
  at: number
  activity: NonNullable<Extract<RoomAction, { op: 'snapshot' }>['activity']>
}

function digest(value: string) {
  return createHash('sha256').update(value).digest('hex')
}

export function roomToken(): string {
  return randomBytes(32).toString('base64url')
}

export async function writeRoomData(path: string, value: unknown): Promise<void> {
  const pending = `${path}.${randomUUID()}.tmp`
  try {
    await writeFile(pending, JSON.stringify(value), { mode: 0o600, flag: 'wx' })
    await rename(pending, path)
  } finally {
    await rm(pending, { force: true })
  }
}

export class RoomRequestError extends Error {
  constructor(
    public readonly status: number,
    message: string,
    options?: ErrorOptions,
  ) {
    super(message, options)
  }
}

function reject(message: string, status = 409): never {
  throw new RoomRequestError(status, message)
}

function send(res: ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  res.end(JSON.stringify(payload))
}

async function readJson(req: IncomingMessage, maximum: number): Promise<unknown> {
  return new Promise((resolve, rejectBody) => {
    const chunks: Buffer[] = []
    let length = 0
    req.on('data', (chunk: Buffer) => {
      length += chunk.length
      if (length <= maximum) chunks.push(chunk)
      else rejectBody(new RoomRequestError(413, 'The room request exceeds the transfer limit.'))
    })
    req.on('error', rejectBody)
    req.on('end', () => {
      if (length > maximum) return
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8')) as unknown)
      } catch (cause) {
        rejectBody(new RoomRequestError(400, 'The room request is invalid.', { cause }))
      }
    })
  })
}

/** The room credential and project store are independent of remote device pairing. */
export class RoomHost {
  readonly #presence = new Map<string, Map<string, RoomPresence>>()
  readonly #dir: string
  #tail: Promise<unknown> = Promise.resolve()

  constructor(dir: string) {
    this.#dir = dir
  }

  async create(projectPath: string, project: string, title: string, name: string) {
    const id = randomUUID()
    const memberId = randomUUID()
    const base = await roomGitHead(projectPath)
    await roomGitInitialize(this.#repo(id), projectPath, base)
    const room: RoomSnapshot = {
      id,
      project: project.trim().slice(0, 100),
      title,
      base,
      head: base,
      sequence: 0,
      members: [{ id: memberId, name, role: 'host', left: false }],
      tasks: [],
      messages: [],
      drafts: [],
    }
    await this.#save({ room, closed: false, credentials: [], invites: [], receipts: [] })
    return { room, memberId }
  }

  async invite(id: string, origin: string) {
    return this.#serial(async () => {
      const doc = await this.#load(id)
      const now = Date.now()
      const token = roomToken()
      const expiresAt = now + 15 * 60_000
      doc.invites = [
        ...doc.invites.filter((invite) => invite.expiresAt > now).slice(-23),
        { hash: digest(token), expiresAt },
      ]
      await this.#save(doc)
      return { invite: `${origin}/#${new URLSearchParams({ room: id, code: token })}`, expiresAt }
    })
  }

  async local(id: string, action: RoomAction): Promise<unknown> {
    return this.#serial(async () => {
      const doc = await this.#load(id)
      return this.#execute(doc, doc.room.members[0]!.id, action)
    })
  }

  async close(id: string): Promise<void> {
    await this.#serial(async () => {
      const doc = await this.#load(id, true)
      if (doc.closed) return
      doc.closed = true
      this.#presence.delete(id)
      doc.invites = []
      await this.#update(doc)
    })
  }

  async handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    try {
      if (req.method !== 'POST' || req.headers['content-type'] !== 'application/json')
        reject('Use the Ari desktop app to join this room.', 405)
      const id = roomIdSchema.safeParse(req.headers['x-ari-room'])
      if (!id.success) reject('The room address is invalid.', 400)
      const bearer = req.headers.authorization?.match(/^Bearer ([A-Za-z0-9_-]{43})$/)?.[1]
      if (req.headers.authorization && !bearer) reject('Room access is invalid.', 403)
      if (bearer) this.#authorize(await this.#load(id.data), bearer)
      const action = roomActionSchema.safeParse(
        await readJson(req, bearer ? ROOM_BODY_BYTES : 4096),
      )
      if (!action.success) reject('The room request is invalid.', 400)
      const result = await this.#serial(async () => {
        const doc = await this.#load(id.data)
        if (action.data.op === 'preview' && !bearer) {
          const hash = digest(action.data.token)
          if (!doc.invites.some((invite) => invite.hash === hash && invite.expiresAt > Date.now()))
            reject('This room invite has expired or has already been used.', 403)
          const { title, project, base } = doc.room
          return { title, project, base }
        }
        if (action.data.op === 'join' && !bearer) return this.#join(doc, action.data)
        if (!bearer) reject('Join this room to access it.', 403)
        return this.#execute(doc, this.#authorize(doc, bearer), action.data)
      })
      send(res, 200, { ok: true, result })
    } catch (error) {
      if (error instanceof RoomRequestError)
        send(res, error.status, { ok: false, error: error.message })
      else send(res, 500, { ok: false, error: 'The host could not complete this room operation.' })
    }
  }

  async #join(doc: HostedRoom, input: Extract<RoomAction, { op: 'join' }>) {
    const invitationHash = digest(input.token)
    const hash = digest(input.credential)
    const previous = doc.credentials.find(
      (entry) => entry.hash === hash && entry.invitationHash === invitationHash,
    )
    if (previous) {
      this.#authorize(doc, input.credential)
      return {
        room: doc.room,
        credentials: {
          memberId: previous.memberId,
          token: input.credential,
        } satisfies RoomCredentials,
      }
    }
    if (
      !doc.invites.some((invite) => invite.hash === invitationHash && invite.expiresAt > Date.now())
    )
      reject('This room invite has expired or has already been used.', 403)
    if (doc.room.members.length >= 32) reject('This room has reached its member limit.')
    const memberId = randomUUID()
    doc.room.members.push({ id: memberId, name: input.name, role: 'member', left: false })
    doc.credentials.push({ memberId, hash, invitationHash })
    doc.invites = doc.invites.filter((invite) => invite.hash !== invitationHash)
    await this.#update(doc)
    return {
      room: doc.room,
      credentials: { memberId, token: input.credential } satisfies RoomCredentials,
    }
  }

  #authorize(doc: HostedRoom, bearer: string): string {
    const entry = doc.credentials.find((credential) => credential.hash === digest(bearer))
    if (!entry || !doc.room.members.some((member) => member.id === entry.memberId && !member.left))
      reject('Your access to this room has ended.', 403)
    return entry.memberId
  }

  async #execute(doc: HostedRoom, actor: string, action: RoomAction): Promise<unknown> {
    const { room } = doc
    const isHost = room.members[0]?.id === actor
    const repo = this.#repo(room.id)
    const draftOf = (id: string) =>
      room.drafts.find((draft) => draft.id === id) ??
      reject('That draft is no longer available.', 404)
    const taskOf = (id: string) =>
      room.tasks.find((task) => task.id === id) ?? reject('That task is no longer available.', 404)
    const owns = (id: string) => {
      const task = taskOf(id)
      if (task.memberId !== actor || task.status === 'accepted')
        reject('Claim this task before working on it.', 403)
      return task
    }
    const known = async (commit: string) =>
      commit === room.base ||
      room.drafts.some((draft) => draft.commit === commit) ||
      ((await roomGitAncestor(repo, commit, room.head).catch(() => false)) &&
        (await roomGitAncestor(repo, room.base, commit)))
    try {
      if (action.op === 'snapshot') {
        const participants = this.#presence.get(room.id) ?? new Map<string, RoomPresence>()
        this.#presence.set(room.id, participants)
        participants.set(actor, {
          at: Date.now(),
          activity: action.activity ?? participants.get(actor)?.activity ?? [],
        })
        return this.#project(room)
      }
      if (action.op === 'join' || action.op === 'preview') reject('Use a room invite to join.', 403)
      if (action.op === 'starter') return roomGitStarter(repo, room.base)
      if (action.op === 'bundle') {
        if (!(await known(action.commit))) reject('That revision is outside this room.', 404)
        if (action.commit === room.base) return null
        const have = action.have
        const base =
          have &&
          have !== action.commit &&
          (await known(have)) &&
          (await roomGitAncestor(repo, have, action.commit))
            ? have
            : room.base
        return roomGitBundle(repo, action.commit, base)
      }
      if (action.op === 'draft.review') {
        const draft = draftOf(action.draftId)
        // A merged draft can still be inspected against its original base.
        const head = draft.accepted ? draft.base : room.head
        return {
          base: draft.base,
          head,
          ...(await roomGitReview(repo, head, draft.commit, draft.base)),
          includes: await this.#includes(room, draft),
        }
      }

      const hash = digest(JSON.stringify(action))
      const prior = doc.receipts.find(
        (receipt) => receipt.memberId === actor && receipt.id === action.requestId,
      )
      if (prior) {
        if (prior.digest !== hash) reject('That request identifier is already in use.')
        return this.#project(room)
      }
      switch (action.op) {
        case 'task.create':
          if (room.tasks.length >= 120) reject('This room has reached its task limit.')
          room.tasks.push({
            id: randomUUID(),
            title: action.title,
            brief: action.brief,
            memberId: null,
            driver: null,
            status: 'open',
          })
          break
        case 'task.edit': {
          const task = taskOf(action.taskId)
          if (!isHost) owns(task.id)
          if (task.status === 'accepted') reject('This task has already been accepted.')
          Object.assign(task, { title: action.title, brief: action.brief })
          break
        }
        case 'task.assign': {
          if (!isHost) reject('Only the host can assign tasks.', 403)
          const task = taskOf(action.taskId)
          if (task.status === 'accepted') reject('This task has already been accepted.')
          if (
            action.memberId &&
            !room.members.some((member) => member.id === action.memberId && !member.left)
          )
            reject('Select a current room member.')
          if (task.memberId !== action.memberId) {
            Object.assign(task, {
              memberId: action.memberId,
              driver: null,
              status: action.memberId ? 'claimed' : 'open',
            })
          }
          break
        }
        case 'task.claim': {
          const task = taskOf(action.taskId)
          if (task.status !== 'open') reject('Someone has already claimed this task.')
          Object.assign(task, { memberId: actor, status: 'claimed' })
          break
        }
        case 'task.release': {
          const task = taskOf(action.taskId)
          if (!isHost) owns(task.id)
          if (task.status === 'accepted') reject('This task has already been accepted.')
          Object.assign(task, { memberId: null, driver: null, status: 'open' })
          break
        }
        case 'task.agent':
          owns(action.taskId).driver = action.driver
          break
        case 'message':
        case 'agent.message':
          if (action.op === 'agent.message') owns(action.taskId)
          if (action.toTaskId) taskOf(action.toTaskId)
          if (action.draftId) draftOf(action.draftId)
          room.messages = [
            ...room.messages.slice(-239),
            {
              id: randomUUID(),
              memberId: actor,
              agentTaskId: action.op === 'agent.message' ? action.taskId : null,
              toTaskId: action.toTaskId ?? null,
              draftId: action.draftId ?? null,
              text: action.text,
              at: Date.now(),
            },
          ]
          break
        case 'draft.publish': {
          const task = owns(action.taskId)
          if (!(await known(action.base)))
            reject('The draft must start from a known room revision.')
          if (room.drafts.length >= 120) reject('This room has reached its draft limit.')
          const commit = await roomGitApply(repo, action.base, action.patch, action.title)
          for (const earlier of room.drafts) {
            if (
              earlier.taskId === task.id &&
              earlier.memberId === actor &&
              !earlier.accepted &&
              (!earlier.state ||
                earlier.state === 'pending' ||
                earlier.state === 'changes_requested') &&
              !(await roomGitAncestor(repo, earlier.commit, action.base))
            )
              earlier.state = 'superseded'
          }
          room.drafts.push({
            id: randomUUID(),
            taskId: task.id,
            memberId: actor,
            title: action.title,
            base: action.base,
            commit,
            at: Date.now(),
            accepted: false,
            state: 'pending',
          })
          task.status = 'review'
          break
        }
        case 'draft.accept': {
          if (!isHost) reject('Only the host can accept a draft.', 403)
          if (room.head !== action.expectedHead)
            reject('The room revision has changed. Open the review again.')
          const draft = draftOf(action.draftId)
          if (draft.accepted) reject('This draft has already been accepted.')
          if (draft.state && draft.state !== 'pending')
            reject('This draft needs a new revision before it can be accepted.')
          const included = await this.#includes(room, draft)
          if (
            room.drafts.some(
              (entry) =>
                included.includes(entry.id) &&
                entry.state &&
                entry.state !== 'pending' &&
                !(entry.taskId === draft.taskId && entry.state === 'changes_requested'),
            )
          )
            reject(
              'This draft includes a revision that is no longer ready to accept. Publish an updated draft.',
            )
          room.head = await roomGitAccept(repo, room.head, draft.commit, `Accept ${draft.title}`)
          // The single durable room pointer is written only after the commit is pinned in Git.
          for (const accepted of [
            draft,
            ...room.drafts.filter((entry) => included.includes(entry.id)),
          ]) {
            accepted.accepted = true
            taskOf(accepted.taskId).status = 'accepted'
          }
          for (const replaced of room.drafts) {
            if (
              !replaced.accepted &&
              taskOf(replaced.taskId).status === 'accepted' &&
              replaced.state !== 'withdrawn'
            )
              replaced.state = 'superseded'
          }
          break
        }
        case 'draft.requestChanges':
        case 'draft.withdraw': {
          if (action.op === 'draft.requestChanges' && !isHost)
            reject('Only the host can request changes.', 403)
          const draft = draftOf(action.draftId)
          if (action.op === 'draft.withdraw' && !isHost && draft.memberId !== actor)
            reject('Only the author or host can withdraw this draft.', 403)
          if (draft.accepted || draft.state === 'withdrawn' || draft.state === 'superseded')
            reject('This draft is no longer awaiting review.')
          draft.state = action.op === 'draft.withdraw' ? 'withdrawn' : 'changes_requested'
          const task = taskOf(draft.taskId)
          if (
            task.status === 'review' &&
            !room.drafts.some(
              (entry) =>
                entry.taskId === task.id &&
                !entry.accepted &&
                (!entry.state || entry.state === 'pending'),
            )
          ) {
            const assigned = room.members.some(
              (member) => member.id === task.memberId && !member.left,
            )
            task.status = assigned ? 'claimed' : 'open'
            if (!assigned) Object.assign(task, { memberId: null, driver: null })
          }
          if (action.op === 'draft.requestChanges') {
            const at = Date.now()
            draft.feedback = { text: action.text, memberId: actor, at }
            room.messages = [
              ...room.messages.slice(-239),
              {
                id: randomUUID(),
                memberId: actor,
                agentTaskId: null,
                toTaskId: task.id,
                draftId: draft.id,
                text: action.text,
                at,
                kind: 'changes_requested',
              },
            ]
          }
          break
        }
        case 'member.revoke':
        case 'leave': {
          if (action.op === 'member.revoke' && !isHost)
            reject('Only the host can remove members.', 403)
          const memberId = action.op === 'leave' ? actor : action.memberId
          const member = room.members.find((row) => row.id === memberId)
          if (!member || member.role === 'host') reject('The host owns this room.')
          member.left = true
          for (const task of room.tasks) {
            if (task.memberId === memberId && task.status === 'claimed')
              Object.assign(task, { memberId: null, driver: null, status: 'open' })
          }
          break
        }
      }
      doc.receipts = [
        ...doc.receipts.slice(-511),
        { memberId: actor, id: action.requestId, digest: hash },
      ]
      await this.#update(doc)
      return this.#project(room)
    } catch (error) {
      if (error instanceof RoomRequestError) throw error
      const message =
        error instanceof Error && !('code' in error)
          ? error.message
          : 'The host could not complete this room operation.'
      throw new RoomRequestError(409, message, { cause: error })
    }
  }

  #project(room: RoomSnapshot): RoomSnapshot {
    const seen = this.#presence.get(room.id)
    const now = Date.now()
    const present = (id: string) => {
      const state = seen?.get(id)
      return state && now - state.at < 20_000 ? state : undefined
    }
    return {
      ...room,
      members: room.members.map((member) => ({
        ...member,
        online: !member.left && (member.role === 'host' || !!present(member.id)),
      })),
      tasks: room.tasks.map((task) => {
        const state = task.memberId
          ? present(task.memberId)?.activity.find((entry) => entry.taskId === task.id)?.state
          : undefined
        return state ? { ...task, activity: state } : task
      }),
    }
  }

  async #includes(room: RoomSnapshot, draft: RoomDraft): Promise<string[]> {
    const included = []
    for (const earlier of room.drafts) {
      if (
        earlier.id !== draft.id &&
        !earlier.accepted &&
        (await roomGitAncestor(this.#repo(room.id), earlier.commit, draft.commit))
      )
        included.push(earlier.id)
    }
    return included
  }

  #repo(id: string) {
    return join(this.#dir, id, 'project.git')
  }
  #file(id: string) {
    return join(this.#dir, id, 'room.json')
  }

  async #load(id: string, includeClosed = false): Promise<HostedRoom> {
    try {
      const doc = hostDocument.parse(
        JSON.parse(await readFile(this.#file(roomIdSchema.parse(id)), 'utf8')),
      )
      if (doc.closed && !includeClosed) reject('The host closed this room.', 404)
      return doc
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT')
        reject('That room is unavailable on this host.', 404)
      throw error
    }
  }

  async #save(doc: HostedRoom) {
    await writeRoomData(this.#file(doc.room.id), doc)
  }
  async #update(doc: HostedRoom) {
    doc.room.sequence += 1
    await this.#save(doc)
  }

  #serial<T>(operation: () => Promise<T>): Promise<T> {
    const next = this.#tail.then(operation, operation)
    this.#tail = next.catch(() => undefined)
    return next
  }
}
