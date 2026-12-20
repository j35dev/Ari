import { z } from 'zod'
import { driverKindSchema, permissionModeSchema } from './common'

/**
 * Ari coworking: a team shares projects, threads, messages and tasks through a
 * small team server (apps/cowork-server). Agents never run on the server; each
 * member's agents run on that member's own machine and post into threads.
 *
 * This module is the wire protocol between Ari and that server, plus the
 * desktop's RPC surface over it. Both sides validate with these schemas.
 */

export const COWORK_PROTOCOL = 1
export const COWORK_WS_PATH = '/v1/ws'
export const COWORK_NAME_MAX = 60
export const COWORK_TITLE_MAX = 200
export const COWORK_TEXT_MAX = 20_000
export const COWORK_PAGE_MAX = 100
export const COWORK_NOTES_MAX = 4000
export const COWORK_MENTIONS_MAX = 20
export const COWORK_PLAN_MAX = 20
/** Agents one message can call on. */
export const COWORK_ASKS_MAX = 5
export const COWORK_RECAP_MAX = 4000
/** Files one message can carry, and how large each may be. */
export const COWORK_FILES_MAX = 6
export const COWORK_FILE_MAX = 20 * 1024 * 1024
export const COWORK_FILE_NAME_MAX = 180
/** Server frames larger than this are refused, so one client cannot flood a team. */
export const COWORK_FRAME_MAX = 64 * 1024

const id = z.string().min(1).max(64)
const name = z.string().trim().min(1).max(COWORK_NAME_MAX)
const title = z.string().trim().min(1).max(COWORK_TITLE_MAX)
const text = z.string().trim().min(1).max(COWORK_TEXT_MAX)
const secret = z.string().min(16).max(256)
const at = z.number().int().nonnegative()

export const coworkRoleSchema = z.enum(['owner', 'member'])
export const coworkMemberSchema = z.object({
  id,
  name,
  role: coworkRoleSchema,
  /** Index into the client's avatar palette, fixed at join so colours stay put. */
  color: z.number().int().min(0).max(7),
  joinedAt: at,
  /** sha256 of their profile picture; fetched apart so snapshots stay small. */
  picture: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .nullable()
    .optional(),
})

/** A profile picture is small and square; Ari shrinks it before sending. */
export const COWORK_PICTURE_MAX = 64 * 1024
/** Days of activity a profile shows, a year back. */
export const COWORK_ACTIVITY_DAYS = 371
/** One day of someone's work in a team. `date` is YYYY-MM-DD in the asker's time. */
export const coworkActivityDaySchema = z.object({
  date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  /** What they wrote in threads. */
  messages: z.number().int().nonnegative(),
  /** Answers their agents posted. */
  agent: z.number().int().nonnegative(),
  /** Tasks of theirs that were finished. */
  tasks: z.number().int().nonnegative(),
})
export type CoworkActivityDay = z.infer<typeof coworkActivityDaySchema>

/** Short uppercase prefix for task numbers, like `WEB` in WEB-51. */
export const coworkProjectKeySchema = z.string().regex(/^[A-Z][A-Z0-9]{1,5}$/)
export const coworkProjectSchema = z.object({
  id,
  name,
  key: coworkProjectKeySchema,
  /** Where the code lives, e.g. a git remote URL. Code never goes through the server. */
  repo: z.string().max(500).nullable(),
  createdBy: id,
  createdAt: at,
})

export const coworkThreadSchema = z.object({
  id,
  projectId: id,
  title,
  createdBy: id,
  createdAt: at,
  /** Last message time, for ordering. */
  updatedAt: at,
  archived: z.boolean(),
})

/** Who wrote a message: a person, one of a person's agents, or the server. */
export const coworkAuthorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('member'), memberId: id }),
  z.object({
    kind: z.literal('agent'),
    /** The member whose machine runs the agent and who answers for it. */
    memberId: id,
    agent: z.object({
      name,
      model: z.string().max(80).optional(),
      machine: z.string().max(80).optional(),
    }),
  }),
  z.object({ kind: z.literal('system') }),
])

/** An agent's folded tool work: one line, never a wall of steps. */
export const coworkReceiptSchema = z.object({
  summary: z.string().max(300),
  additions: z.number().int().nonnegative().optional(),
  deletions: z.number().int().nonnegative().optional(),
  durationMs: z.number().int().nonnegative().optional(),
  /** The branch the work is on, on the agent's machine until its owner pushes it. */
  branch: z.string().max(200).optional(),
})

/** Aria's suggested split of a thread into tasks. Nothing reaches the board until a person adds it. */
export const coworkPlanTaskSchema = z.object({
  title,
  notes: z.string().max(COWORK_NOTES_MAX).optional(),
  assigneeId: id.nullable().optional(),
  /** Meant for the assignee's agent rather than the assignee. */
  agent: z.boolean().optional(),
})
export const coworkPlanSchema = z.object({
  tasks: z.array(coworkPlanTaskSchema).min(1).max(COWORK_PLAN_MAX),
  /** Who put the plan on the board; null until someone does. */
  addedBy: id.nullable(),
})

/**
 * A file shared in a thread. The hash is what makes it safe to pass on: every
 * Ari checks what it downloads against it, so the file a person looked at is
 * the file their agent gets.
 */
export const coworkFileSchema = z.object({
  id,
  name: z.string().min(1).max(COWORK_FILE_NAME_MAX),
  size: z.number().int().positive().max(COWORK_FILE_MAX),
  sha256: z.string().regex(/^[0-9a-f]{64}$/),
  /** Set when the bytes are a picture every Ari can show; never taken from the sender. */
  image: z.enum(['image/png', 'image/jpeg', 'image/gif', 'image/webp']).nullable(),
})

export const coworkMessageSchema = z.object({
  id,
  threadId: id,
  author: coworkAuthorSchema,
  text: z.string().max(COWORK_TEXT_MAX),
  at,
  receipt: coworkReceiptSchema.optional(),
  /** People this message calls on. */
  mentions: z.array(id).max(COWORK_MENTIONS_MAX).optional(),
  /** The agent run this message answers. */
  runId: id.optional(),
  plan: coworkPlanSchema.optional(),
  files: z.array(coworkFileSchema).max(COWORK_FILES_MAX).optional(),
})

export const coworkTaskStatusSchema = z.enum(['todo', 'in_progress', 'review', 'done'])
export const coworkTaskSchema = z.object({
  id,
  projectId: id,
  /** Per-project sequence; shown as `${project.key}-${number}`. */
  number: z.number().int().positive(),
  title,
  notes: z.string().max(COWORK_NOTES_MAX),
  status: coworkTaskStatusSchema,
  assigneeId: id.nullable(),
  /** The assignee's agent has it, rather than the assignee in person. */
  agent: z.boolean(),
  threadId: id.nullable(),
  createdBy: id,
  createdAt: at,
  updatedAt: at,
})

export const coworkAgentSchema = z.object({
  name,
  model: z.string().max(80).optional(),
  machine: z.string().max(80).optional(),
})

/**
 * - `asked`: waiting for the agent's owner to let it run
 * - `waiting`: running, but stopped on a question or approval its owner must answer
 * The rest after `waiting` are final.
 */
export const coworkRunStatusSchema = z.enum([
  'asked',
  'running',
  'waiting',
  'done',
  'failed',
  'declined',
  'stopped',
])
/** One piece of work a member's agent was asked to do in a thread, on that member's machine. */
export const coworkRunSchema = z.object({
  id,
  threadId: id,
  messageId: id,
  taskId: id.nullable(),
  ownerId: id,
  askedBy: id,
  /** `lead` is Aria reading the thread and proposing tasks; it changes no code. */
  kind: z.enum(['agent', 'lead']),
  prompt: z.string().max(COWORK_TEXT_MAX),
  status: coworkRunStatusSchema,
  agent: coworkAgentSchema.nullable(),
  /** What it is doing right now, in a few words. Never file names or command lines. */
  activity: z.string().max(120).nullable(),
  /** Why it did not finish. */
  note: z.string().max(300).nullable(),
  createdAt: at,
  updatedAt: at,
})

export const coworkRecapSchema = z.object({ text: z.string().max(COWORK_RECAP_MAX), by: id, at })

/** Who is connected, which thread they have open, and whether they are typing. */
export const coworkPresenceSchema = z.object({
  memberId: id,
  threadId: id.nullable(),
  typing: z.boolean(),
})

export const coworkTeamSchema = z.object({ id, name, createdAt: at })

export const coworkSnapshotSchema = z.object({
  protocol: z.literal(COWORK_PROTOCOL),
  team: coworkTeamSchema,
  me: id,
  members: z.array(coworkMemberSchema),
  projects: z.array(coworkProjectSchema),
  threads: z.array(coworkThreadSchema),
  tasks: z.array(coworkTaskSchema),
  /** Every unfinished run and the latest finished ones. */
  runs: z.array(coworkRunSchema),
  recap: coworkRecapSchema.nullable(),
  presence: z.array(coworkPresenceSchema),
})

export type CoworkRole = z.infer<typeof coworkRoleSchema>
export type CoworkMember = z.infer<typeof coworkMemberSchema>
export type CoworkProject = z.infer<typeof coworkProjectSchema>
export type CoworkThread = z.infer<typeof coworkThreadSchema>
export type CoworkAuthor = z.infer<typeof coworkAuthorSchema>
export type CoworkReceipt = z.infer<typeof coworkReceiptSchema>
export type CoworkFile = z.infer<typeof coworkFileSchema>
export type CoworkMessage = z.infer<typeof coworkMessageSchema>
export type CoworkTaskStatus = z.infer<typeof coworkTaskStatusSchema>
export type CoworkTask = z.infer<typeof coworkTaskSchema>
export type CoworkPresence = z.infer<typeof coworkPresenceSchema>
export type CoworkTeam = z.infer<typeof coworkTeamSchema>
export type CoworkSnapshot = z.infer<typeof coworkSnapshotSchema>
export type CoworkAgent = z.infer<typeof coworkAgentSchema>
export type CoworkRun = z.infer<typeof coworkRunSchema>
export type CoworkRunStatus = z.infer<typeof coworkRunStatusSchema>
export type CoworkPlan = z.infer<typeof coworkPlanSchema>
export type CoworkPlanTask = z.infer<typeof coworkPlanTaskSchema>
export type CoworkRecap = z.infer<typeof coworkRecapSchema>

const FINAL_RUNS: readonly CoworkRunStatus[] = ['done', 'failed', 'declined', 'stopped']
export function coworkRunFinished(run: Pick<CoworkRun, 'status'>): boolean {
  return FINAL_RUNS.includes(run.status)
}

// ── Client → server operations, sent over the socket after `hello` ──

export const coworkOpSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('project.create'),
    name,
    key: coworkProjectKeySchema.optional(),
    repo: z.string().trim().max(500).optional(),
  }),
  z.strictObject({
    op: z.literal('project.update'),
    projectId: id,
    name: name.optional(),
    repo: z.string().trim().max(500).nullable().optional(),
  }),
  z.strictObject({ op: z.literal('thread.create'), projectId: id, title, text: text.optional() }),
  z.strictObject({ op: z.literal('thread.rename'), threadId: id, title }),
  z.strictObject({ op: z.literal('thread.archive'), threadId: id, archived: z.boolean() }),
  z.strictObject({
    op: z.literal('message.send'),
    threadId: id,
    /** May be empty when files come with it. */
    text: z.string().trim().max(COWORK_TEXT_MAX),
    /** Files uploaded by this member and not sent yet, by id. */
    files: z.array(id).min(1).max(COWORK_FILES_MAX).optional(),
    /** Set when one of the sender's own agents is speaking. */
    agent: coworkAgentSchema.optional(),
    receipt: coworkReceiptSchema.optional(),
    mentions: z.array(id).max(COWORK_MENTIONS_MAX).optional(),
    /** Agents this message asks to work, each by its owner. */
    ask: z
      .array(z.strictObject({ ownerId: id, kind: z.enum(['agent', 'lead']) }))
      .max(COWORK_ASKS_MAX)
      .optional(),
    /** With `agent`: the run this answers. Sending it finishes the run. */
    runId: id.optional(),
    plan: z.array(coworkPlanTaskSchema).min(1).max(COWORK_PLAN_MAX).optional(),
  }),
  /** Takes an asked run for this machine. Only one of the owner's devices wins. */
  z.strictObject({ op: z.literal('run.claim'), runId: id, agent: coworkAgentSchema }),
  z.strictObject({
    op: z.literal('run.update'),
    runId: id,
    status: z.enum(['running', 'waiting', 'failed', 'declined', 'stopped']).optional(),
    activity: z.string().max(120).nullable().optional(),
    note: z.string().max(300).optional(),
  }),
  /** The asker or the owner calls it off. */
  z.strictObject({ op: z.literal('run.stop'), runId: id }),
  z.strictObject({ op: z.literal('plan.add'), messageId: id }),
  z.strictObject({
    op: z.literal('recap.set'),
    text: z.string().trim().min(1).max(COWORK_RECAP_MAX),
  }),
  z.strictObject({
    op: z.literal('messages.page'),
    threadId: id,
    /** Messages strictly older than this time; omitted for the newest page. */
    before: at.optional(),
    limit: z.number().int().min(1).max(COWORK_PAGE_MAX).optional(),
  }),
  z.strictObject({
    op: z.literal('task.create'),
    projectId: id,
    title,
    notes: z.string().max(COWORK_NOTES_MAX).optional(),
    status: coworkTaskStatusSchema.optional(),
    threadId: id.optional(),
    assigneeId: id.nullable().optional(),
    agent: z.boolean().optional(),
  }),
  z.strictObject({
    op: z.literal('task.update'),
    taskId: id,
    title: title.optional(),
    notes: z.string().max(COWORK_NOTES_MAX).optional(),
    status: coworkTaskStatusSchema.optional(),
    assigneeId: id.nullable().optional(),
    agent: z.boolean().optional(),
    threadId: id.nullable().optional(),
  }),
  z.strictObject({ op: z.literal('task.remove'), taskId: id }),
  /** Asks a member's agent to do a task, opening its thread if it has none. */
  z.strictObject({ op: z.literal('task.start'), taskId: id, ownerId: id }),
  z.strictObject({ op: z.literal('invite.create') }),
  z.strictObject({ op: z.literal('member.rename'), name }),
  z.strictObject({
    op: z.literal('member.activity'),
    memberId: id,
    /** Minutes to add to UTC for the asker's local day, like `Date#getTimezoneOffset` negated. */
    offset: z
      .number()
      .int()
      .min(-14 * 60)
      .max(14 * 60),
  }),
  z.strictObject({ op: z.literal('member.remove'), memberId: id }),
  z.strictObject({ op: z.literal('member.role'), memberId: id, role: coworkRoleSchema }),
  z.strictObject({ op: z.literal('team.rename'), name }),
  z.strictObject({ op: z.literal('presence'), threadId: id.nullable(), typing: z.boolean() }),
])
export type CoworkOp = z.infer<typeof coworkOpSchema>
export type CoworkOpName = CoworkOp['op']

export const coworkInviteSchema = z.object({ code: secret, expiresAt: at })
export type CoworkInvite = z.infer<typeof coworkInviteSchema>

/** A sent message and the agent runs it asked for. */
export interface CoworkSent {
  message: CoworkMessage
  runs: CoworkRun[]
}

/** What each operation answers with. */
export interface CoworkOpResults {
  'project.create': CoworkProject
  'project.update': CoworkProject
  'thread.create': { thread: CoworkThread; message: CoworkMessage | null }
  'thread.rename': CoworkThread
  'thread.archive': CoworkThread
  'message.send': CoworkSent
  'run.claim': CoworkRun
  'run.update': CoworkRun
  'run.stop': CoworkRun
  'plan.add': CoworkTask[]
  'recap.set': CoworkRecap
  'messages.page': { messages: CoworkMessage[]; more: boolean }
  'task.create': CoworkTask
  'task.update': CoworkTask
  'task.remove': { taskId: string }
  'task.start': CoworkSent & { task: CoworkTask }
  'invite.create': CoworkInvite
  'member.rename': CoworkMember
  'member.activity': CoworkActivityDay[]
  'member.remove': { memberId: string }
  'member.role': CoworkMember
  'team.rename': CoworkTeam
  presence: { ok: true }
}

export const coworkHelloSchema = z.strictObject({
  type: z.literal('hello'),
  protocol: z.literal(COWORK_PROTOCOL),
  teamId: id,
  memberId: id,
  token: secret,
})
export const coworkRequestSchema = z.strictObject({
  type: z.literal('request'),
  id: z.string().min(1).max(64),
  body: coworkOpSchema,
})
export const coworkClientFrameSchema = z.discriminatedUnion('type', [
  coworkHelloSchema,
  coworkRequestSchema,
  z.strictObject({ type: z.literal('ping') }),
])
export type CoworkClientFrame = z.infer<typeof coworkClientFrameSchema>

/** A change everyone in the team sees; clients upsert by id. */
export const coworkEventSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('team'), team: coworkTeamSchema }),
  z.object({ kind: z.literal('member'), member: coworkMemberSchema }),
  z.object({ kind: z.literal('member.removed'), memberId: id }),
  z.object({ kind: z.literal('project'), project: coworkProjectSchema }),
  z.object({ kind: z.literal('thread'), thread: coworkThreadSchema }),
  z.object({ kind: z.literal('message'), message: coworkMessageSchema }),
  z.object({ kind: z.literal('task'), task: coworkTaskSchema }),
  z.object({ kind: z.literal('task.removed'), taskId: id }),
  z.object({ kind: z.literal('run'), run: coworkRunSchema }),
  z.object({ kind: z.literal('recap'), recap: coworkRecapSchema }),
  z.object({ kind: z.literal('presence'), presence: z.array(coworkPresenceSchema) }),
])
export type CoworkEvent = z.infer<typeof coworkEventSchema>

/** Why the server closed a session; `removed` and `unauthorized` are final. */
export const coworkCloseReasonSchema = z.enum(['unauthorized', 'removed', 'protocol', 'shutdown'])
export type CoworkCloseReason = z.infer<typeof coworkCloseReasonSchema>

// A plain union: the two reply shapes share `type`, which a discriminated union refuses.
export const coworkServerFrameSchema = z.union([
  z.object({ type: z.literal('snapshot'), snapshot: coworkSnapshotSchema }),
  z.object({ type: z.literal('event'), event: coworkEventSchema }),
  z.object({
    type: z.literal('reply'),
    id: z.string(),
    ok: z.literal(true),
    result: z.unknown(),
  }),
  z.object({ type: z.literal('reply'), id: z.string(), ok: z.literal(false), error: z.string() }),
  z.object({ type: z.literal('closing'), reason: coworkCloseReasonSchema }),
  z.object({ type: z.literal('pong') }),
])
export type CoworkServerFrame = z.infer<typeof coworkServerFrameSchema>

// ── HTTP, for the steps that happen before a member has credentials ──

export const coworkHealthSchema = z.object({
  service: z.literal('ari-cowork'),
  protocol: z.number().int(),
  /** `open`: anyone who reaches the server can create a team; `token`: needs the server's signup token. */
  signup: z.enum(['open', 'token']),
  /** Set when people sign in with GitHub before creating or joining a team here. */
  signIn: z.enum(['github']).nullable(),
  /**
   * Random and fixed for the life of the server's data. When a server moves to a
   * new address, Ari checks this before it sends a member's pass there.
   */
  serverId: z
    .string()
    .regex(/^[A-Za-z0-9_-]{16,64}$/)
    .optional(),
})
export type CoworkHealth = z.infer<typeof coworkHealthSchema>

export const coworkCreateTeamBodySchema = z.strictObject({
  team: name,
  name,
  signupToken: z.string().max(256).optional(),
})
export const coworkJoinBodySchema = z.strictObject({ name })
export const coworkCredentialsSchema = z.object({
  teamId: id,
  memberId: id,
  token: secret,
  teamName: name,
})
export type CoworkCredentials = z.infer<typeof coworkCredentialsSchema>

export const coworkInvitePreviewSchema = z.object({
  teamName: name,
  invitedBy: name,
  members: z.number().int().nonnegative(),
  expiresAt: at,
})
export type CoworkInvitePreview = z.infer<typeof coworkInvitePreviewSchema>

/** A GitHub device sign-in in progress: the person types `userCode` at `url`. */
export const coworkSignInSchema = z.object({
  flow: secret,
  userCode: z.string().min(1).max(40),
  url: z.url({ protocol: /^https$/ }),
  intervalMs: z.number().int().positive(),
  expiresAt: at,
})
export type CoworkSignIn = z.infer<typeof coworkSignInSchema>

export const coworkSignInStatusSchema = z.discriminatedUnion('status', [
  z.object({ status: z.literal('pending') }),
  z.object({ status: z.literal('signed-in'), session: secret, login: name }),
])

/** A team the signed-in person already belongs to, for opening it on another machine. */
export const coworkMyTeamSchema = z.object({
  teamId: id,
  teamName: name,
  members: z.number().int().nonnegative(),
})
export type CoworkMyTeam = z.infer<typeof coworkMyTeamSchema>

export const COWORK_FILE_NAME_HEADER = 'x-ari-file-name'

/** Where a member puts or removes their own picture (PUT/DELETE). */
export function coworkMyPicturePath(teamId: string): string {
  return `/v1/teams/${encodeURIComponent(teamId)}/me/picture`
}
/** Where anyone in the team reads a member's picture (GET). */
export function coworkPicturePath(teamId: string, memberId: string): string {
  return `/v1/teams/${encodeURIComponent(teamId)}/members/${encodeURIComponent(memberId)}/picture`
}
/** Uploads go here; `/<file id>` after it downloads one. */
export function coworkFilesPath(teamId: string): string {
  return `/v1/teams/${encodeURIComponent(teamId)}/files`
}
/** Says which member is asking, outside the live connection. */
export function coworkMemberAuth(memberId: string, token: string): string {
  return `Bearer ${memberId}.${token}`
}

/**
 * A file name that is safe to write on any system: no folders, no characters or
 * device names Windows refuses, and the extension kept when it must be cut.
 */
export function coworkFileName(input: string): string {
  const base = input.split(/[\\/]/).at(-1) ?? ''
  const clean = base
    // Control and direction-changing characters can make one name read as another.
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[<>:"|?*]/g, '_')
    .replace(/[. ]+$/, '')
    .trim()
  const named = /^\.*$/.test(clean) ? 'file' : clean
  const safe = /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(named) ? `_${named}` : named
  if (safe.length <= COWORK_FILE_NAME_MAX) return safe
  const extension = /\.[^.]{1,16}$/.exec(safe)?.[0] ?? ''
  return safe.slice(0, COWORK_FILE_NAME_MAX - extension.length).trimEnd() + extension
}

/**
 * An invite link is `<server>/join/<code>`. Returns null for anything else, so
 * a pasted link from the wrong place fails before any request is made.
 */
export function parseCoworkInviteLink(link: string): { server: string; code: string } | null {
  let url: URL
  try {
    url = new URL(link.trim())
  } catch {
    return null
  }
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null
  const match = /^(.*)\/join\/([A-Za-z0-9_-]{16,256})\/?$/.exec(url.pathname)
  if (!match) return null
  return { server: `${url.origin}${match[1] ?? ''}`, code: match[2] ?? '' }
}

export function coworkInviteLink(server: string, code: string): string {
  return `${normalizeCoworkServer(server)}/join/${code}`
}

/** `https://host/base/` → `https://host/base`; rejects anything that is not http(s). */
export function normalizeCoworkServer(server: string): string {
  const url = new URL(server.trim())
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error('A team server address starts with https://')
  }
  return `${url.origin}${url.pathname.replace(/\/+$/, '')}`
}

export function coworkTaskLabel(
  project: Pick<CoworkProject, 'key'>,
  task: Pick<CoworkTask, 'number'>,
) {
  return `${project.key}-${String(task.number)}`
}

/** A project key guessed from its name: `ari-web` → `AW`, `payments` → `PAY`. */
export function coworkProjectKey(projectName: string): string {
  const words = projectName
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter((word) => word.length > 0)
  const letters = words.length > 1 ? words.map((word) => word[0]).join('') : (words[0] ?? '')
  const key = letters.replace(/^[0-9]+/, '').slice(0, words.length > 1 ? 6 : 3)
  return key.length >= 2 ? key : `${key}PROJ`.slice(0, 4)
}

function upsert<T extends { id: string }>(list: readonly T[], item: T): T[] {
  const index = list.findIndex((entry) => entry.id === item.id)
  if (index === -1) return [...list, item]
  const next = list.slice()
  next[index] = item
  return next
}

/**
 * A snapshot with one event folded in. Messages are not part of a snapshot
 * (threads are paged on demand), so a message event changes nothing here; the
 * server sends the thread's new `updatedAt` as its own event.
 */
export function applyCoworkEvent(snapshot: CoworkSnapshot, event: CoworkEvent): CoworkSnapshot {
  switch (event.kind) {
    case 'team':
      return { ...snapshot, team: event.team }
    case 'member':
      return { ...snapshot, members: upsert(snapshot.members, event.member) }
    case 'member.removed':
      return {
        ...snapshot,
        members: snapshot.members.filter((member) => member.id !== event.memberId),
        presence: snapshot.presence.filter((entry) => entry.memberId !== event.memberId),
      }
    case 'project':
      return { ...snapshot, projects: upsert(snapshot.projects, event.project) }
    case 'thread':
      return { ...snapshot, threads: upsert(snapshot.threads, event.thread) }
    case 'task':
      return { ...snapshot, tasks: upsert(snapshot.tasks, event.task) }
    case 'task.removed':
      return { ...snapshot, tasks: snapshot.tasks.filter((task) => task.id !== event.taskId) }
    case 'run':
      return { ...snapshot, runs: upsert(snapshot.runs, event.run) }
    case 'recap':
      return { ...snapshot, recap: event.recap }
    case 'presence':
      return { ...snapshot, presence: event.presence }
    case 'message':
      return snapshot
  }
}

// ── Desktop RPC (renderer ↔ main) ──

/** One team this Ari has joined, as the sidebar lists it. */
export interface CoworkConnectionView {
  teamId: string
  teamName: string
  server: string
  memberId: string
  status: 'connecting' | 'online' | 'offline' | 'removed' | 'unauthorized'
  /** Why the last attempt failed, in words for a person. */
  error: string | null
}

/** The local Ari session behind a team thread. It never leaves this machine. */
export interface CoworkSessionLink {
  teamId: string
  threadId: string
  /** The member's agent, or Aria leading. A thread can have one session of each. */
  kind: CoworkRun['kind']
  sessionId: string
}

/** Where and how this machine's agent works for one team project. */
export const coworkAgentSetupSchema = z.object({
  /** The local Ari project holding the team project's code. */
  localProjectId: z.string().min(1).max(200),
  driverKind: driverKindSchema,
  modelId: z.string().max(200).nullable(),
  effort: z.string().min(1).max(100).nullable(),
  permissionMode: permissionModeSchema,
})
export type CoworkAgentSetup = z.infer<typeof coworkAgentSetupSchema>

export interface CoworkAgentOptions {
  setup: CoworkAgentSetup | null
  /** What to offer before anything is saved; null when no local project could be it. */
  suggested: CoworkAgentSetup | null
  projects: { id: string; name: string; path: string }[]
}

export interface CoworkSignedIn {
  server: string
  login: string
}

/** Pushed on the `cowork.updates` stream. */
export type CoworkUpdate =
  | { kind: 'links'; links: CoworkSessionLink[] }
  | { kind: 'connections'; connections: CoworkConnectionView[] }
  | { kind: 'snapshot'; teamId: string; snapshot: CoworkSnapshot }
  | { kind: 'event'; teamId: string; event: CoworkEvent }
  | { kind: 'host'; host: CoworkHostView }

/** How a hosted team server is reached from outside this network. */
export type CoworkHostInternet = 'off' | 'quick' | 'named'

/** The team server this Ari runs on this computer, as Settings shows it. */
export interface CoworkHostView {
  /** Hosting is on: the server starts with Ari and runs while Ari runs. */
  enabled: boolean
  status: 'off' | 'starting' | 'running' | 'failed'
  error: string | null
  port: number | null
  serverId: string | null
  /** Addresses on this network, like `http://192.168.1.20:7420`. */
  lan: string[]
  /** The address invite links use: the internet one when there is one, else the first network one. */
  share: string | null
  internet: {
    mode: CoworkHostInternet
    status: 'off' | 'downloading' | 'starting' | 'online' | 'failed'
    /** The https address people outside the network use, once known. */
    address: string | null
    error: string | null
    /** The fixed address saved for a named Cloudflare tunnel. */
    namedAddress: string | null
    /** A named-tunnel token is saved. It is never sent back to the window. */
    hasToken: boolean
  }
}

const serverAddress = z.string().min(1).max(500)

export const coworkRpcParams = {
  'cowork.list': z.undefined(),
  'cowork.snapshot': z.object({ teamId: id }),
  'cowork.health': z.object({ server: z.string().min(1).max(500) }),
  'cowork.create': z.object({
    server: z.string().min(1).max(500),
    team: name,
    name,
    signupToken: z.string().max(256).optional(),
  }),
  'cowork.preview': z.object({ link: z.string().min(1).max(1000) }),
  'cowork.join': z.object({ link: z.string().min(1).max(1000), name }),
  'cowork.leave': z.object({ teamId: id }),
  'cowork.op': z.object({ teamId: id, body: coworkOpSchema }),
  'cowork.links': z.undefined(),
  'cowork.agent.options': z.object({ teamId: id, projectId: id }),
  'cowork.agent.save': z.object({ teamId: id, projectId: id, setup: coworkAgentSetupSchema }),
  /** The owner lets an asked run start on this machine, or turns it down. */
  'cowork.run.answer': z.object({
    teamId: id,
    runId: id,
    allow: z.boolean(),
    /** The request as the owner read it; the agent is given this text and no other. */
    prompt: z.string().max(COWORK_TEXT_MAX),
    /** The files the owner saw with it; the agent is given these and no others. */
    files: z.array(coworkFileSchema).max(COWORK_FILES_MAX),
  }),
  /** Uploads a file to the team, ready to go out with a message. */
  'cowork.file.add': z.object({
    teamId: id,
    name: z.string().min(1).max(1000),
    dataBase64: z
      .string()
      .min(1)
      .max(Math.ceil(COWORK_FILE_MAX / 3) * 4),
  }),
  /** The picture to show for a file, or null when it is not one. */
  'cowork.file.image': z.object({ teamId: id, file: coworkFileSchema }),
  /** A teammate's profile picture, cached by its sha256. */
  'cowork.member.picture': z.object({
    teamId: id,
    memberId: id,
    sha256: z.string().regex(/^[a-f0-9]{64}$/),
  }),
  /** Downloads a file and opens it in its app, or shows it in its folder. */
  'cowork.file.open': z.object({
    teamId: id,
    file: coworkFileSchema,
    reveal: z.boolean().optional(),
  }),
  'cowork.recap': z.object({ teamId: id }),
  'cowork.signIn.start': z.object({ server: z.string().min(1).max(500) }),
  'cowork.signIn.poll': z.object({ server: z.string().min(1).max(500), flow: secret }),
  'cowork.signIn.teams': z.object({ server: z.string().min(1).max(500) }),
  'cowork.signIn.open': z.object({ server: z.string().min(1).max(500), teamId: id }),
  /** The team's server moved: same server, new address. Checked before any pass is sent. */
  'cowork.move': z.object({ teamId: id, server: serverAddress }),
  'cowork.host.get': z.undefined(),
  'cowork.host.set': z.object({
    enabled: z.boolean().optional(),
    internet: z.enum(['off', 'quick', 'named']).optional(),
    /** A named Cloudflare tunnel: its token and the https address it serves. */
    named: z
      .object({
        token: z.string().min(1).max(4000).optional(),
        address: serverAddress,
      })
      .optional(),
  }),
  /** Creates a team on the server this computer hosts, starting it if needed. */
  'cowork.host.create': z.object({ team: name, name }),
} as const

export interface CoworkRpcResults {
  'cowork.list': CoworkConnectionView[]
  'cowork.snapshot': CoworkSnapshot | null
  'cowork.health': CoworkHealth
  'cowork.create': CoworkConnectionView
  'cowork.preview': CoworkInvitePreview
  'cowork.join': CoworkConnectionView
  'cowork.leave': { teamId: string }
  'cowork.op': unknown
  'cowork.links': CoworkSessionLink[]
  'cowork.agent.options': CoworkAgentOptions
  'cowork.agent.save': CoworkAgentSetup
  'cowork.run.answer': { ok: true }
  'cowork.file.add': CoworkFile
  'cowork.file.image': { mimeType: string; dataBase64: string } | null
  'cowork.member.picture': { mimeType: string; dataBase64: string } | null
  'cowork.file.open': { opened: true } | { opened: false; reason: string }
  'cowork.recap': CoworkRecap
  'cowork.signIn.start': CoworkSignIn
  'cowork.signIn.poll': { signedIn: CoworkSignedIn | null }
  'cowork.signIn.teams': CoworkMyTeam[]
  'cowork.signIn.open': CoworkConnectionView
  'cowork.move': CoworkConnectionView
  'cowork.host.get': CoworkHostView
  'cowork.host.set': CoworkHostView
  'cowork.host.create': CoworkConnectionView
}
