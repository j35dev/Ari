import { z } from 'zod'
import { driverKindSchema, permissionModeSchema } from './common'

/**
 * Running an agent of another computer's session on this machine: its code is
 * sent here as a Git bundle, the agent works in a worktree of its own, and what
 * it did goes back the same way. A device reaches only the agents it started.
 *
 * Every operation here can be repeated: a second start, message or piece of a
 * bundle with the same identity changes nothing, so a lost answer is asked for
 * again with a new receipt.
 *
 * Announced apart from the other operation lists, which older computers check
 * against a closed enum.
 */
export const remoteAgentOperationSchema = z.enum([
  'agent.commits',
  'agent.code',
  'agent.start',
  'agent.get',
  'agent.send',
  'agent.events',
  'agent.result',
  'agent.result.read',
  'agent.remove',
])
export type RemoteAgentOperation = z.infer<typeof remoteAgentOperationSchema>
export const REMOTE_AGENT_OPERATIONS = remoteAgentOperationSchema.options

/** The most a bundle may hold, in either direction. */
export const MAX_AGENT_CODE_BYTES = 50 * 1024 * 1024
/** One piece of it; a request with one stays below the gateway's limit for ordinary bodies. */
export const AGENT_CODE_CHUNK_BYTES = 512 * 1024
export const MAX_AGENT_COMMITS = 1000
/** How long the machine holds a question for new events before it answers with none: well below the 10 seconds after which a PC gives up. */
export const MAX_AGENT_EVENTS_WAIT_MS = 6_000

/**
 * Who asked for the work, as the machine writes it down. It names nobody: the
 * machine has no use for the id of a session on another computer.
 */
export const REMOTE_PARENT_ID = 'remote-parent'

/**
 * What a journal there may add to the copy of it here: the chat, and whether it
 * is working. Anything about permissions, folders or other sessions stays out,
 * however it is written.
 */
export const REMOTE_AGENT_EVENTS = [
  'session.status.changed',
  'user.message.added',
  'assistant.parts.appended',
  'turn.started',
  'turn.settled',
  'usage.recorded',
  'context.recorded',
  'approval.requested',
  'approval.responded',
  'input.requested',
  'input.responded',
  'background.task.updated',
  'background.task.parts.appended',
  'message.dequeued',
  'coordination.updated',
] as const

const id = z.string().min(1).max(200)
/** Made by the computer that asks, so that it finds its agent again after a lost answer. */
export const remoteAgentIdSchema = z.string().regex(/^sess_[a-f0-9]{32}$/)
const commit = z.string().regex(/^[a-f0-9]{40,64}$/)
const bytes = z.number().int().nonnegative().max(MAX_AGENT_CODE_BYTES)
const chunk = z
  .string()
  .min(4)
  .max(Math.ceil(AGENT_CODE_CHUNK_BYTES / 3) * 4)
  .regex(/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/)
const receipt = {
  clientCommandId: id,
  idempotencyKey: z.string().min(8).max(200),
}

export const remoteAgentCommandSchema = z.discriminatedUnion('op', [
  z
    .object({
      op: z.literal('agent.code'),
      sessionId: remoteAgentIdSchema,
      projectId: id,
      offset: bytes,
      dataBase64: chunk,
      ...receipt,
    })
    .strict(),
  /** Answers at once; `agent.get` tells when the agent has its worktree. */
  z
    .object({
      op: z.literal('agent.start'),
      sessionId: remoteAgentIdSchema,
      projectId: id,
      title: z.string().trim().min(1).max(120),
      driverKind: driverKindSchema,
      modelId: z.string().min(1).max(200).nullable(),
      effort: z.string().min(1).max(64).nullable(),
      permissionMode: permissionModeSchema,
      /** The files it starts from: a snapshot, or a commit. */
      baseCommit: commit,
      /** Length of the bundle sent before; absent when the machine had everything. */
      codeBytes: bytes.optional(),
      ...receipt,
    })
    .strict(),
  z
    .object({
      op: z.literal('agent.send'),
      sessionId: remoteAgentIdSchema,
      /** Becomes the id of the chat message there, which is how one is never sent twice. */
      messageId: z.string().regex(/^[A-Za-z0-9_-]{8,100}$/),
      /** `prompt` is a task for a turn; `note` joins the running one, like `ari session message`. */
      kind: z.enum(['prompt', 'note']),
      from: z.enum(['parent', 'person']),
      text: z.string().min(1).max(64_000),
      ...receipt,
    })
    .strict(),
  /** Ends it and deletes its chat and worktree. One that is gone already counts as done. */
  z
    .object({
      op: z.literal('agent.remove'),
      sessionId: remoteAgentIdSchema,
      /** The result its parent took over, if any. A branch that holds nothing else is deleted too. */
      integrated: commit.optional(),
      ...receipt,
    })
    .strict(),
])
export type RemoteAgentCommand = z.infer<typeof remoteAgentCommandSchema>

export const remoteAgentQuerySchema = z.discriminatedUnion('op', [
  /** Which of these commits the project there has, so that only the rest is sent. */
  z
    .object({
      op: z.literal('agent.commits'),
      projectId: id,
      commits: z.array(commit).min(1).max(MAX_AGENT_COMMITS),
    })
    .strict(),
  z.object({ op: z.literal('agent.get'), sessionId: remoteAgentIdSchema }).strict(),
  z
    .object({
      op: z.literal('agent.events'),
      sessionId: remoteAgentIdSchema,
      /** The last journal entry the computer has; -1 asks for all. */
      after: z.number().int().min(-1),
      waitMs: z.number().int().min(0).max(MAX_AGENT_EVENTS_WAIT_MS).default(0),
    })
    .strict(),
  z.object({ op: z.literal('agent.result'), sessionId: remoteAgentIdSchema }).strict(),
  z
    .object({
      op: z.literal('agent.result.read'),
      sessionId: remoteAgentIdSchema,
      snapshotCommit: commit,
      offset: bytes,
    })
    .strict(),
])
export type RemoteAgentQuery = z.infer<typeof remoteAgentQuerySchema>

const failure = z
  .object({
    state: z.literal('failed'),
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(1000),
  })
  .strict()
const working = z.object({ state: z.literal('working') }).strict()

/** `null` answers for an agent this device did not start, or that is gone. */
export const remoteAgentQueryResultSchemas = {
  'agent.commits': z.object({ known: z.array(commit).max(MAX_AGENT_COMMITS) }).nullable(),
  'agent.get': z
    .discriminatedUnion('state', [
      working,
      z
        .object({ state: z.literal('ready'), branch: z.string().max(240).regex(/^\w[\w./-]*$/), baseCommit: commit })
        .strict(),
      failure,
    ])
    .nullable(),
  'agent.events': z
    .object({
      /** Journal entries; the computer that asked checks each one itself. */
      events: z.array(z.unknown()).max(2000),
      /** The entry to ask from next. */
      last: z.number().int().min(-1),
      more: z.boolean(),
    })
    .nullable(),
  'agent.result': z
    .discriminatedUnion('state', [
      working,
      /** A bundle with one commit: the files as they are, on top of the commit it began from. */
      z.object({ state: z.literal('ready'), snapshotCommit: commit, bytes }).strict(),
      failure,
    ])
    .nullable(),
  'agent.result.read': z.object({ dataBase64: chunk }).strict().nullable(),
} as const

export const remoteAgentCommandResultSchemas = {
  'agent.code': z.object({ received: bytes }).strict(),
  'agent.start': z.object({ sessionId: remoteAgentIdSchema }).strict(),
  'agent.send': z.object({ accepted: z.literal(true) }).strict(),
  'agent.remove': z.object({ removed: z.literal(true) }).strict(),
} as const

export type RemoteAgentQueryResult<Op extends RemoteAgentQuery['op']> = z.infer<
  (typeof remoteAgentQueryResultSchemas)[Op]
>
