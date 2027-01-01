import { z } from 'zod'
import { MAX_ATTACHMENTS } from './attachments'
import { customThemeSchema, customThemeIdSchema } from './themes'
import { customWidgetSchema, customWidgetIdSchema } from './widgets'
import { frontendIdSchema, frontendUseSchema } from './frontends'
import { orchestrationParams } from './orchestration'
import { driverKindSchema, permissionModeSchema, type PermissionMode } from './common'
import {
  botFactSchema,
  botIdSchema,
  botRoutineInputSchema,
  botSchema,
  TEAM_MAX_BOTS,
  TEAM_TEXT_MAX,
  teamIdSchema,
  teamSchema,
} from './bots'
import { chiefBrainSchema, chiefIdSchema, chiefLookSchema, chiefSchema } from './chiefs'
import { delegationRoleSchema, type DelegationRole } from './session'
import type { ProjectAgent, ResolvedProjectAgent } from './project'
import type { HelmProjectContext } from './helm'
import type { QueuedMessage } from './attachments'

/** Queue inspection reuses the assignment's origin/held state, without inventing a future turn ID. */
export interface QueuedAssignmentSummary extends Pick<QueuedMessage, 'text' | 'origin'> {
  held: boolean
  /** This assignment's text was clipped by the shared read character budget. */
  truncated: boolean
}

export interface SessionReadQueue {
  /** FIFO summaries sharing tailMessages and maxChars with the returned transcript messages. */
  queuedMessages: QueuedAssignmentSummary[]
  /** Total persisted assignments, including summaries omitted by the read bounds. */
  queuedMessageCount: number
  queuedMessagesTruncated: boolean
}

/** Acceptance into the existing queue, not a claim that this assignment ran in the observed turn. */
export interface SessionPromptReceipt {
  sessionId: string
  queued: true
  execution: 'future_turn'
  observedActiveTurnId: string | null
  /** Legacy alias of observedActiveTurnId; never the queued assignment's future turn identity. */
  turnId: string | null
}

export const AGENT_CONTROL_VERSION = 1
export const CONTROL_MAX_FRAME_BYTES = 1024 * 1024
const target = z.string().min(1).max(128)
const key = z.string().min(1).max(128)
const text = z.string().trim().min(1).max(64_000)
/** A paired machine's name or id. */
const machineName = z.string().trim().min(1).max(200)
const timeout = z.number().int().min(1).max(3_600_000).default(60_000)
const botTarget = { botId: botIdSchema.optional() }
const teamMembers = z.array(botIdSchema).min(1).max(TEAM_MAX_BOTS)
/** How much of a bot team's chat to return, newest kept first. */
const teamRead = {
  tailMessages: z.number().int().min(1).max(200).default(20),
  maxChars: z.number().int().min(1).max(100_000).default(16_000),
}
const botModelId = botSchema.shape.modelId.unwrap()
/** `auto` and null leave effort to the provider. */
const botEffort = botSchema.shape.effort.unwrap().nullish()

/** What `ari chief create` and `ari chief update` may both set. */
const chiefFields = {
  /** Whatever is left out keeps its value. */
  look: chiefLookSchema.partial().optional(),
  instructions: chiefSchema.shape.instructions.optional(),
  maxAgents: chiefSchema.shape.maxAgents.optional(),
  permissionMode: permissionModeSchema.optional(),
  effort: botEffort,
  /** What the Chief's agents run on; null puts them back on the Chief's own. */
  agents: chiefBrainSchema.extend({ modelId: botModelId, effort: botEffort }).nullish(),
}

/** Explicit navigation only; targets are exact existing identities. */
export const appOpenParamsSchema = z.discriminatedUnion('view', [
  z.object({ view: z.literal('session'), sessionId: target, idempotencyKey: key }).strict(),
  z.object({ view: z.literal('aria'), idempotencyKey: key }).strict(),
  z.object({ view: z.literal('settings'), idempotencyKey: key }).strict(),
  z
    .object({
      view: z.literal('changes'),
      projectId: target.optional(),
      sessionId: target.optional(),
      idempotencyKey: key,
    })
    .strict()
    .refine(
      (params) => (params.projectId !== undefined) !== (params.sessionId !== undefined),
      'Changes needs exactly one project or session.',
    ),
])

/** A running Ari process is woken at most this often; shorter repeats are a typo, not a plan. */
export const ROUTINE_MIN_EVERY_MS = 5 * 60_000

/** One scheduled prompt, as the control surface reports it. */
export interface ScheduledRoutine {
  id: string
  sessionId: string
  prompt: string
  /** Epoch ms of the next fire. */
  at: number
  /** Repeat interval, or null for a one-shot. */
  everyMs: number | null
}

const delegationFields = {
  enabled: z.boolean(),
  maxConcurrentChildren: z.number().int().min(1).max(32),
  maxChildrenPerSession: z.number().int().min(1).max(100),
  maxDepth: z.number().int().min(1).max(8),
  defaultWorkspaceMode: z.enum(['isolated', 'shared']),
  allowSharedWorkspace: z.boolean(),
  recursiveDelegation: z.boolean(),
  approvalMode: z.enum(['first-per-root', 'always', 'never']),
  /** Wake an idle parent with its children's results instead of leaving it to poll. */
  autoDeliverResults: z.boolean(),
  /** Stopping a session also stops the children it delegated to. */
  cascadeStop: z.boolean(),
  /**
   * Run Ari's own commands without a permission prompt each time. Installing
   * the Ari skill still asks because it writes the user's agent configuration.
   */
  autoApproveCli: z.boolean(),
  /** Soft cap on a whole delegation tree's cost; null leaves it off. */
  maxTreeCostUsd: z.number().positive().nullable(),
  /** Soft cap on a whole delegation tree's tokens; null leaves it off. */
  maxTreeTokens: z.number().int().positive().nullable(),
}

export const delegationSettingsSchema = z.object({
  enabled: delegationFields.enabled.default(true),
  maxConcurrentChildren: delegationFields.maxConcurrentChildren.default(4),
  maxChildrenPerSession: delegationFields.maxChildrenPerSession.default(8),
  maxDepth: delegationFields.maxDepth.default(1),
  defaultWorkspaceMode: delegationFields.defaultWorkspaceMode.default('isolated'),
  allowSharedWorkspace: delegationFields.allowSharedWorkspace.default(false),
  recursiveDelegation: delegationFields.recursiveDelegation.default(false),
  approvalMode: delegationFields.approvalMode.default('never'),
  autoDeliverResults: delegationFields.autoDeliverResults.default(true),
  cascadeStop: delegationFields.cascadeStop.default(true),
  autoApproveCli: delegationFields.autoApproveCli.default(true),
  maxTreeCostUsd: delegationFields.maxTreeCostUsd.default(null),
  maxTreeTokens: delegationFields.maxTreeTokens.default(null),
})
export type DelegationSettings = z.infer<typeof delegationSettingsSchema>

/**
 * A change to some delegation settings. Built from the fields without their
 * defaults: `delegationSettingsSchema.partial()` still fills every absent key
 * in, so a patch that flipped one switch reset all the others.
 */
export const delegationSettingsPatchSchema = z.object(delegationFields).partial()

/** Where a delegated child stands, from its parent's point of view. */
export type ChildWorkState =
  | 'not_started'
  | 'queued'
  | 'working'
  /** A turn its lead started is waiting on a question the lead can answer. */
  | 'blocked_on_parent'
  | 'blocked_on_user'
  | 'waiting_for_children'
  | 'result_available'

/** One delegated child as `session status` and the transcript's task cards report it. */
export interface ChildTask {
  sessionId: string
  parentSessionId: string | null
  title: string
  role: DelegationRole | null
  driverKind: string
  modelId: string | null
  workState: ChildWorkState
  blockedOn: 'approval' | 'input' | null
  lastSeq?: number
  questionOwnerSessionId?: string | null
  pendingInputs?: { inputId: string; prompt: string; choicesJson: string | null }[]
  pendingApprovals?: { approvalId: string; toolName: string; summaryJson: string }[]
  queuedMessages: number
  latestTurn: {
    turnId: string
    stopReason: 'completed' | 'interrupted' | 'error'
    settledAt: number
    errorMessage?: string | null
  } | null
  /** The child's final message, once it has one to read. */
  report: string | null
  reportTruncated: boolean
  /** Whether the parent has seen the latest outcome; null below direct children. */
  delivered: boolean | null
  /** The child's own spend; cost is null when its provider reported no price. */
  usage: { inputTokens: number; outputTokens: number; costUsd: number | null }
  workspaceKind: 'project' | 'managed-worktree'
  branch: string | null
  /** The paired machine it runs on; absent for this PC. */
  machine?: { name: string; connected: boolean }
}

/** A project as Aria sees it. */
export interface HelmProject extends HelmProjectContext {
  projectId: string
  name: string
  path: string
  available: boolean
  defaultAgent?: ProjectAgent | null
  agent?: ResolvedProjectAgent | null
  agentError?: string
}

export interface CreatedProject {
  projectId: string
  name: string
  path: string
  created: boolean
}

export const controlParams = {
  ...orchestrationParams,
  'runtime.info': z.object({}).strict(),
  'image.show': z
    .object({
      paths: z.array(z.string().min(1).max(32_767)).min(1).max(MAX_ATTACHMENTS),
      idempotencyKey: key,
    })
    .strict(),
  'theme.schema': z.object({}).strict(),
  'theme.list': z.object({}).strict(),
  'theme.validate': z
    .object({ theme: customThemeSchema, assetsDir: z.string().min(1).max(4096).optional() })
    .strict(),
  'theme.install': z
    .object({
      theme: customThemeSchema,
      preview: z.boolean().default(false),
      assetsDir: z.string().min(1).max(4096).optional(),
      idempotencyKey: key,
    })
    .strict(),
  'theme.screenshot': z
    .object({
      out: z.string().min(1).max(4096).optional(),
      /** Lay the window out at this size for the picture. */
      size: z
        .object({
          width: z.number().int().min(320).max(3840),
          height: z.number().int().min(320).max(2160),
        })
        .strict()
        .optional(),
    })
    .strict(),
  'theme.remove': z.object({ id: customThemeIdSchema, idempotencyKey: key }).strict(),
  'theme.preview': z.object({ id: customThemeIdSchema, idempotencyKey: key }).strict(),
  'theme.reset': z.object({ idempotencyKey: key }).strict(),
  'widget.schema': z.object({}).strict(),
  'widget.list': z.object({}).strict(),
  'widget.validate': z.object({ widget: customWidgetSchema }).strict(),
  'widget.install': z.object({ widget: customWidgetSchema, idempotencyKey: key }).strict(),
  'widget.remove': z.object({ id: customWidgetIdSchema, idempotencyKey: key }).strict(),
  'frontend.guide': z.object({}).strict(),
  'frontend.list': z.object({}).strict(),
  'frontend.use': frontendUseSchema.extend({ idempotencyKey: key }).strict(),
  'frontend.restore': z.object({ idempotencyKey: key }).strict(),
  'frontend.remove': z.object({ id: frontendIdSchema, idempotencyKey: key }).strict(),
  'providers.list': z.object({}).strict(),
  'app.open': appOpenParamsSchema,
  /** Aria only: the projects it can start and steer work in. */
  'projects.list': z.object({}).strict(),
  /** Aria only: create a workspace or adopt a folder the user named. */
  'projects.create': z
    .object({
      name: z.string().trim().min(1).max(120),
      path: z.string().trim().min(1).max(4096).optional(),
      idempotencyKey: key,
    })
    .strict(),
  'projects.setDefault': z
    .object({
      projectId: target,
      driverKind: driverKindSchema,
      modelId: z.string().min(1),
      effort: z.string().min(1).nullish(),
      permissionMode: permissionModeSchema.optional(),
      idempotencyKey: key,
    })
    .strict(),
  'projects.ask': z
    .object({
      projectId: target,
      text,
      title: z.string().trim().min(1).max(120).optional(),
      driverKind: driverKindSchema.optional(),
      modelId: z.string().min(1).nullish(),
      effort: z.string().min(1).nullish(),
      permissionMode: permissionModeSchema.optional(),
      idempotencyKey: key,
    })
    .strict(),
  /** Aria only: change the most recently asked lead's agent, or delete its live project leads. */
  'projects.lead': z
    .object({
      projectId: target,
      driverKind: driverKindSchema.optional(),
      modelId: z.string().min(1).nullish(),
      effort: z.string().min(1).nullish(),
      reset: z.boolean().default(false),
      idempotencyKey: key,
    })
    .strict()
    .refine((p) =>
      p.reset
        ? p.driverKind === undefined && p.modelId === undefined && p.effort === undefined
        : p.driverKind !== undefined,
    )
    .refine((p) => p.reset || typeof p.modelId === 'string', {
      path: ['modelId'],
      message: 'Switching needs --model. Ask the user which model to use.',
    }),
  /** Aria only: sessions across every project, newest first. */
  'sessions.find': z
    .object({
      query: z.string().trim().max(200).optional(),
      projectId: target.optional(),
      /** `active` is working, queued or waiting on the user; `all` adds idle sessions. */
      scope: z.enum(['active', 'all']).default('all'),
      limit: z.number().int().min(1).max(100).default(20),
    })
    .strict(),
  /** The paired machines agents may work on, or the named one. Never wakes one. */
  'machines.list': z
    .object({
      machine: machineName.optional(),
      /** For Aria and bots: the project to look for there. Others mean their own. */
      projectId: target.optional(),
    })
    .strict(),
  'session.get': z.object({ targetSessionId: target.default('self') }).strict(),
  'session.children': z
    .object({ targetSessionId: target.default('self'), recursive: z.boolean().default(false) })
    .strict(),
  'session.status': z
    .object({ targetSessionId: target.default('self'), recursive: z.boolean().default(false) })
    .strict(),
  'session.spawn': z
    .object({
      title: z.string().trim().min(1).max(120),
      /** Aria only: the project the new session works in. */
      projectId: target.optional(),
      role: delegationRoleSchema.optional(),
      /** Aria may use the project's saved agent; child sessions require an explicit provider. */
      driverKind: driverKindSchema.optional(),
      modelId: z.string().min(1).nullish(),
      effort: z.string().min(1).nullish(),
      permissionMode: permissionModeSchema.optional(),
      workspaceMode: z.enum(['isolated', 'shared']).optional(),
      /** The paired machine to run it on, by name; this PC when absent. */
      machine: machineName.optional(),
      baseSnapshotCommit: z
        .string()
        .regex(/^[a-f0-9]{40,64}$/)
        .optional(),
      prompt: text.optional(),
      idempotencyKey: key,
    })
    .strict(),
  'session.prompt': z
    .object({
      targetSessionId: target,
      text,
      effort: z.string().min(1).nullish(),
      idempotencyKey: key,
    })
    .strict(),
  /** Aria only: switch a launched project session, or itself on explicit user instruction. */
  'session.switch': z
    .object({
      targetSessionId: target,
      driverKind: driverKindSchema,
      modelId: z.string().min(1),
      effort: z.string().min(1).nullish(),
      idempotencyKey: key,
    })
    .strict(),
  'session.message': z.object({ targetSessionId: target, text, idempotencyKey: key }).strict(),
  'session.delivery': z.object({ targetSessionId: target, messageId: target }).strict(),
  'session.inbox': z.object({ includeConsumed: z.boolean().default(false) }).strict(),
  'session.ack': z
    .object({ messageIds: z.array(target).min(1).max(100), idempotencyKey: key })
    .strict(),
  /** A direct parent answers a provider question its child is blocked on. */
  'session.answer': z
    .object({
      targetSessionId: target,
      inputId: target,
      value: z.string().max(64_000),
      idempotencyKey: key,
    })
    .strict(),
  'session.read': z
    .object({
      targetSessionId: target,
      /** Shared queue-summary/transcript count cap. The CLI uses 200 for --turns without --tail. */
      tailMessages: z.number().int().min(1).max(200).default(6),
      tailTurns: z.number().int().min(1).max(50).optional(),
      includeToolSummaries: z.boolean().default(false),
      /** Shared queue/transcript text budget, queue first. */
      maxChars: z.number().int().min(1).max(100_000).default(16_000),
    })
    .strict(),
  'session.wait': z
    .object({
      targetSessionIds: z.array(target).min(1).max(100),
      timeoutMs: timeout,
      /** `any` returns as soon as one target settles; the rest report `timeout`. */
      mode: z.enum(['all', 'any']).default('all'),
    })
    .strict(),
  'session.stop': z.object({ targetSessionId: target, idempotencyKey: key }).strict(),
  'session.destroy': z.object({ targetSessionId: target, idempotencyKey: key }).strict(),
  'session.diff': z.object({ targetSessionId: target, patch: z.boolean().default(false) }).strict(),
  'session.integrate': z
    .object({
      targetSessionId: target,
      snapshotCommit: z.string().regex(/^[a-f0-9]{40,64}$/),
      allowStale: z.boolean().default(false),
      idempotencyKey: key,
    })
    .strict(),
  'routine.add': z
    .object({
      targetSessionId: target.default('self'),
      prompt: text,
      at: z.number().int().min(0),
      everyMs: z.number().int().min(ROUTINE_MIN_EVERY_MS).nullish(),
      idempotencyKey: key,
    })
    .strict(),
  'routine.list': z
    .object({ targetSessionId: target.default('self'), recursive: z.boolean().default(false) })
    .strict(),
  'routine.remove': z.object({ routineId: target, idempotencyKey: key }).strict(),
  /**
   * Memory and routines. Inside a bot's sessions they act on that bot and
   * `botId` may only name it; Aria names the bot with `botId`.
   */
  'bot.list': z.strictObject({}),
  'bot.memory.list': z.strictObject({ ...botTarget }),
  'bot.memory.add': z.strictObject({ ...botTarget, text: botFactSchema.shape.text }),
  'bot.memory.remove': z.strictObject({ ...botTarget, factId: z.string().min(1).max(64) }),
  'bot.routine.list': z.strictObject({ ...botTarget }),
  'bot.routine.add': z.strictObject({ ...botTarget, routine: botRoutineInputSchema }),
  'bot.routine.setEnabled': z.strictObject({
    ...botTarget,
    routineId: z.string().min(1).max(64),
    enabled: z.boolean(),
  }),
  'bot.routine.remove': z.strictObject({ ...botTarget, routineId: z.string().min(1).max(64) }),
  /** Aria only: make a bot on the provider and model the user chose. */
  'bot.create': z.strictObject({
    name: botSchema.shape.name,
    role: botSchema.shape.role.optional(),
    instructions: botSchema.shape.instructions.optional(),
    driverKind: driverKindSchema,
    modelId: botModelId,
    effort: botEffort,
    permissionMode: permissionModeSchema.optional(),
    idempotencyKey: key,
  }),
  /** Aria only: change a bot's profile or brain. */
  'bot.update': z
    .strictObject({
      botId: botIdSchema,
      name: botSchema.shape.name.optional(),
      role: botSchema.shape.role.optional(),
      instructions: botSchema.shape.instructions.optional(),
      driverKind: driverKindSchema.optional(),
      modelId: botModelId.optional(),
      effort: botEffort,
      permissionMode: permissionModeSchema.optional(),
      idempotencyKey: key,
    })
    // A brain change names the provider and the model together, so both are checked.
    .refine(
      (p) => (p.driverKind === undefined && p.effort === undefined) || p.modelId !== undefined,
      {
        path: ['modelId'],
        message: 'Changing the brain needs --agent and --model. Ask the user which model to use.',
      },
    )
    .refine((p) => p.modelId === undefined || p.driverKind !== undefined, {
      path: ['driverKind'],
      message: 'Changing the model needs --agent too.',
    })
    .refine(
      (p) => Object.keys(p).some((name) => name !== 'botId' && name !== 'idempotencyKey'),
      'Name something to change.',
    ),
  /** Aria only: a message into the bot's chat; the bot's reply reports back to Aria. */
  'bot.ask': z.strictObject({ botId: botIdSchema, text, idempotencyKey: key }),
  /** Aria only, and only when the user asks: deletes the bot, its chat, memory and routines. */
  'bot.delete': z.strictObject({ botId: botIdSchema, idempotencyKey: key }),
  /**
   * Bot teams: the group chats of the user's bots, not the shared teams of
   * people. Aria manages every one; a bot only reads the teams it is in.
   */
  'bot.team.list': z.strictObject({}),
  'bot.team.show': z.strictObject({ teamId: teamIdSchema, ...teamRead }),
  /** Aria only, like everything below. */
  'bot.team.create': z.strictObject({
    name: teamSchema.shape.name,
    botIds: teamSchema.shape.botIds,
    leadBotId: teamSchema.shape.leadBotId.optional(),
    idempotencyKey: key,
  }),
  'bot.team.update': z
    .strictObject({
      teamId: teamIdSchema,
      name: teamSchema.shape.name.optional(),
      addBotIds: teamMembers.optional(),
      removeBotIds: teamMembers.optional(),
      /** Null leaves the team without a lead, so its first member answers. */
      leadBotId: teamSchema.shape.leadBotId.optional(),
      idempotencyKey: key,
    })
    .refine(
      (p) => Object.keys(p).some((name) => name !== 'teamId' && name !== 'idempotencyKey'),
      'Name something to change.',
    ),
  /** Posts in the team's chat for the user; every member turn it sets off reports back. */
  'bot.team.ask': z.strictObject({
    teamId: teamIdSchema,
    text: z.string().trim().min(1).max(TEAM_TEXT_MAX),
    idempotencyKey: key,
  }),
  /** Returns once nobody in the team is answering, or a member needs an answer. */
  'bot.team.wait': z.strictObject({ teamId: teamIdSchema, timeoutMs: timeout, ...teamRead }),
  'bot.team.stop': z.strictObject({ teamId: teamIdSchema, idempotencyKey: key }),
  /** Only when the user asks: deletes the team and its chat; the bots stay. */
  'bot.team.delete': z.strictObject({ teamId: teamIdSchema, idempotencyKey: key }),
  'chief.list': z.strictObject({}),
  /** Aria only, when the user asks: a Chief on the provider and model the user chose. */
  'chief.create': z.strictObject({
    ...chiefFields,
    projectId: target,
    name: chiefSchema.shape.name,
    driverKind: driverKindSchema,
    modelId: botModelId,
    /** Carry on an existing project lead as the Chief. */
    adoptSessionId: target.optional(),
    idempotencyKey: key,
  }),
  'chief.update': z
    .strictObject({
      ...chiefFields,
      chiefId: chiefIdSchema,
      name: chiefSchema.shape.name.optional(),
      driverKind: driverKindSchema.optional(),
      modelId: botModelId.optional(),
      idempotencyKey: key,
    })
    // A brain change names the provider and the model together, so both are checked.
    .refine(
      (p) => (p.driverKind === undefined && p.effort === undefined) || p.modelId !== undefined,
      {
        path: ['modelId'],
        message: 'Changing the brain needs --agent and --model. Ask the user which model to use.',
      },
    )
    .refine((p) => p.modelId === undefined || p.driverKind !== undefined, {
      path: ['driverKind'],
      message: 'Changing the model needs --agent too.',
    })
    .refine(
      (p) => Object.keys(p).some((name) => name !== 'chiefId' && name !== 'idempotencyKey'),
      'Name something to change.',
    ),
  /** Aria only: a message into the Chief's chat; its reply reports back to Aria. */
  'chief.ask': z.strictObject({ chiefId: chiefIdSchema, text, idempotencyKey: key }),
  /** Aria only, and only when the user asks. The chat, agents and project files stay. */
  'chief.remove': z.strictObject({ chiefId: chiefIdSchema, idempotencyKey: key }),
} as const
/** The `ari chief` commands; the desktop's Chief service answers them. */
export type ChiefControlMethod = Extract<keyof typeof controlParams, `chief.${string}`>
/** The `ari bot team` commands; the desktop's team service answers them. */
export type BotTeamControlMethod = Extract<keyof typeof controlParams, `bot.team.${string}`>
/** The other `ari bot` commands; the desktop's bot service answers them. */
export type BotControlMethod = Exclude<
  Extract<keyof typeof controlParams, `bot.${string}`>,
  BotTeamControlMethod
>

/** One bot team as `ari bot team` reports it. */
export interface BotTeamInfo {
  teamId: string
  name: string
  /** Answers a message that names nobody; null leaves that to the first member. */
  leadBotId: string | null
  members: BotTeamMember[]
  /** The last message, on one line. */
  lastMessage: string | null
  lastMessageAt: number | null
}

export interface BotTeamMember {
  botId: string
  name: string
  role: string
  /** Answering in this team right now. */
  working: boolean
  /** Aria only. */
  permissionMode?: PermissionMode
  /** Aria only: the member's own session behind this chat; null before its first turn. */
  sessionId?: string | null
}

export interface BotTeamTranscript extends BotTeamInfo {
  /** Oldest first. `from` is `user`, `aria`, `note`, or the bot's id. */
  messages: { at: number; from: string; name: string; text: string }[]
  /** Older messages were left out, or the oldest shown was clipped. */
  truncated: boolean
}
export type ControlMethod = keyof typeof controlParams
export type ControlParams<M extends ControlMethod> = z.output<(typeof controlParams)[M]>

export const controlHelloSchema = z
  .object({
    type: z.literal('hello'),
    version: z.number().int(),
    token: z.string().min(1).max(256),
  })
  .strict()
export const controlRequestSchema = z
  .object({
    type: z.literal('request'),
    id: key,
    method: z.enum(Object.keys(controlParams) as [ControlMethod, ...ControlMethod[]]),
    params: z.unknown(),
  })
  .strict()
export interface ControlError {
  code: string
  message: string
  details?: unknown
}
export type ControlResult<T = unknown> =
  { ok: true; result: T } | { ok: false; error: ControlError }

/** Stable failures for control clients; transport never exposes arbitrary exception text. */
export class ControlFailure extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly details?: unknown,
  ) {
    super(message)
  }
}
