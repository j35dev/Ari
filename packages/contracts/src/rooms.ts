import { z } from 'zod'
import { driverKindSchema } from './common'

export const ROOMS_PATH = '/ari-rooms/v1'
export const ROOM_ARTIFACT_BYTES = 8 * 1024 * 1024
export const ROOM_BODY_BYTES = Math.ceil(ROOM_ARTIFACT_BYTES / 3) * 4 + 8192
export const roomIdSchema = z.uuid()
const name = z.string().trim().min(1).max(100)
const detail = z.string().trim().max(6000)
export const roomCommitSchema = z.string().regex(/^(?:[a-f0-9]{40}|[a-f0-9]{64})$/)
const token = z.string().regex(/^[A-Za-z0-9_-]{43}$/)
const room = { roomId: roomIdSchema }
const task = { ...room, taskId: roomIdSchema }
const project = { projectId: z.string().min(1).max(200) }
const operation = { requestId: roomIdSchema }

export const roomMemberSchema = z.object({
  id: roomIdSchema,
  name,
  role: z.enum(['host', 'member']),
  left: z.boolean(),
  online: z.boolean().optional(),
})
export const roomTaskSchema = z.object({
  id: roomIdSchema,
  title: name,
  brief: detail,
  memberId: roomIdSchema.nullable(),
  driver: driverKindSchema.nullable(),
  status: z.enum(['open', 'claimed', 'review', 'accepted']),
  activity: z.enum(['working', 'waiting', 'idle']).optional(),
})
export const roomMessageSchema = z.object({
  id: roomIdSchema,
  memberId: roomIdSchema,
  agentTaskId: roomIdSchema.nullable(),
  toTaskId: roomIdSchema.nullable(),
  draftId: roomIdSchema.nullable(),
  text: detail.min(1),
  at: z.number().int().nonnegative(),
  kind: z.literal('changes_requested').optional(),
})
export const roomDraftSchema = z.object({
  id: roomIdSchema,
  taskId: roomIdSchema,
  memberId: roomIdSchema,
  title: name,
  base: roomCommitSchema,
  commit: roomCommitSchema,
  at: z.number().int().nonnegative(),
  accepted: z.boolean(),
  state: z.enum(['pending', 'changes_requested', 'withdrawn', 'superseded']).optional(),
  feedback: z
    .object({ text: detail.min(1), memberId: roomIdSchema, at: z.number().int().nonnegative() })
    .optional(),
})
export const roomSnapshotSchema = z.object({
  id: roomIdSchema,
  title: name,
  project: name,
  base: roomCommitSchema,
  head: roomCommitSchema,
  sequence: z.number().int().nonnegative(),
  members: z.array(roomMemberSchema).max(32),
  tasks: z.array(roomTaskSchema).max(120),
  messages: z.array(roomMessageSchema).max(240),
  drafts: z.array(roomDraftSchema).max(120),
})

export const roomCredentialsSchema = z.object({ memberId: roomIdSchema, token })
export const roomDraftReviewSchema = z.object({
  base: roomCommitSchema,
  head: roomCommitSchema,
  diff: z.string(),
  truncated: z.boolean(),
  conflicts: z.boolean(),
  includes: z.array(roomIdSchema),
})
export const roomBundleSchema = z.object({
  commit: roomCommitSchema,
  ref: z.string().regex(/^refs\/ari-room\/objects\/[a-f0-9]{40,64}$/),
  data: z.string().max(Math.ceil(ROOM_ARTIFACT_BYTES / 3) * 4),
})
export const roomStarterSchema = roomBundleSchema.pick({ commit: true, data: true })
const message = {
  text: detail.min(1),
  toTaskId: roomIdSchema.optional(),
  draftId: roomIdSchema.optional(),
}
export const roomActionSchema = z.discriminatedUnion('op', [
  z.strictObject({
    op: z.literal('snapshot'),
    activity: z
      .array(z.object({ taskId: roomIdSchema, state: z.enum(['working', 'waiting', 'idle']) }))
      .max(120)
      .optional(),
  }),
  z.strictObject({ op: z.literal('preview'), token }),
  z.strictObject({ op: z.literal('join'), token, name, credential: token }),
  z.strictObject({ op: z.literal('starter') }),
  z.strictObject({ op: z.literal('task.create'), ...operation, title: name, brief: detail }),
  z.strictObject({
    op: z.literal('task.edit'),
    ...operation,
    taskId: roomIdSchema,
    title: name,
    brief: detail,
  }),
  z.strictObject({
    op: z.literal('task.assign'),
    ...operation,
    taskId: roomIdSchema,
    memberId: roomIdSchema.nullable(),
  }),
  z.strictObject({ op: z.literal('task.claim'), ...operation, taskId: roomIdSchema }),
  z.strictObject({ op: z.literal('task.release'), ...operation, taskId: roomIdSchema }),
  z.strictObject({
    op: z.literal('task.agent'),
    ...operation,
    taskId: roomIdSchema,
    driver: driverKindSchema,
  }),
  z.strictObject({ op: z.literal('message'), ...operation, ...message }),
  z.strictObject({
    op: z.literal('agent.message'),
    ...operation,
    taskId: roomIdSchema,
    ...message,
  }),
  z.strictObject({
    op: z.literal('bundle'),
    commit: roomCommitSchema,
    have: roomCommitSchema.optional(),
  }),
  z.strictObject({ op: z.literal('draft.review'), draftId: roomIdSchema }),
  z.strictObject({
    op: z.literal('draft.publish'),
    ...operation,
    taskId: roomIdSchema,
    title: name,
    base: roomCommitSchema,
    patch: roomBundleSchema.shape.data.min(1),
  }),
  z.strictObject({
    op: z.literal('draft.accept'),
    ...operation,
    draftId: roomIdSchema,
    expectedHead: roomCommitSchema,
  }),
  z.strictObject({
    op: z.literal('draft.requestChanges'),
    ...operation,
    draftId: roomIdSchema,
    text: detail.min(1),
  }),
  z.strictObject({ op: z.literal('draft.withdraw'), ...operation, draftId: roomIdSchema }),
  z.strictObject({ op: z.literal('member.revoke'), ...operation, memberId: roomIdSchema }),
  z.strictObject({ op: z.literal('leave'), ...operation }),
])

export type RoomAction = z.infer<typeof roomActionSchema>
export type RoomSnapshot = z.infer<typeof roomSnapshotSchema>
export type RoomMember = z.infer<typeof roomMemberSchema>
export type RoomTask = z.infer<typeof roomTaskSchema>
export type RoomDraft = z.infer<typeof roomDraftSchema>
export type RoomDraftReview = z.infer<typeof roomDraftReviewSchema>
export type RoomBundle = z.infer<typeof roomBundleSchema>
export type RoomCredentials = z.infer<typeof roomCredentialsSchema>

export interface RoomLink {
  id: string
  title: string
  projectId: string
  role: 'host' | 'member'
  memberId: string
}

export interface RoomView {
  link: RoomLink
  room: RoomSnapshot | null
  error: string | null
  connected?: boolean
  localHead: string | null
  agents: { taskId: string; sessionId: string; base: string }[]
}

export const roomsRpcParams = {
  'rooms.list': z.undefined().optional(),
  'rooms.view': z.strictObject(room),
  'rooms.create': z.strictObject({ ...project, name, title: name }),
  'rooms.invite': z.strictObject(room),
  'rooms.join': z.strictObject({
    projectId: project.projectId.optional(),
    invite: z.string().trim().min(1).max(2048),
    name,
  }),
  'rooms.command': z.strictObject({ ...room, action: roomActionSchema }),
  'rooms.leave': z.strictObject(room),
  'rooms.close': z.strictObject(room),
  'rooms.checkout': z.strictObject(room),
  'rooms.agent.start': z.strictObject({
    ...task,
    driverKind: driverKindSchema,
    modelId: z.string().min(1).max(300).nullable(),
    draftId: roomIdSchema.optional(),
    fresh: z.boolean().optional(),
  }),
  'rooms.agent.update': z.strictObject(task),
  'rooms.draft.prepare': z.strictObject({ ...task, title: name }),
  'rooms.draft.publish': z.strictObject({ ...room, previewId: roomIdSchema }),
  'rooms.draft.review': z.strictObject({ ...room, draftId: roomIdSchema }),
}

export interface RoomsRpcResults {
  'rooms.list': RoomLink[]
  'rooms.view': RoomView
  'rooms.create': RoomView
  'rooms.invite': { invite: string; expiresAt: number }
  'rooms.join': RoomView
  'rooms.command': RoomView
  'rooms.leave': { left: true }
  'rooms.close': { closed: true }
  'rooms.checkout': { path: string; name: string }
  'rooms.agent.start': { sessionId: string }
  'rooms.agent.update': RoomView
  'rooms.draft.prepare': { previewId: string; files: string; diff: string; truncated: boolean }
  'rooms.draft.publish': RoomView
  'rooms.draft.review': RoomDraftReview
}
