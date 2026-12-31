import { z } from 'zod'
import { attachmentRefSchema, MAX_ATTACHMENTS } from './attachments'
import type { Card } from './bot-cards'
import { driverKindSchema, permissionModeSchema, timestampSchema } from './common'

/**
 * Bots: named, persistent agents with a look, a brain (provider and model),
 * instructions, a memory, routines and extensions. A bot is not a session. It
 * owns one permanent chat, and the sessions it starts in projects are its work.
 *
 * Each bot has a hidden built-in project whose id is the bot's id and whose
 * folder is the bot's home under Ari's data directory. Membership of that
 * project is what identifies a bot's own chat, the same way Aria is identified
 * by her home project.
 */
export const BOT_ID_PREFIX = 'bot_'
export const TEAM_ID_PREFIX = 'team_'

export const botIdSchema = z.string().regex(/^bot_[a-z0-9]{6,40}$/)
export const teamIdSchema = z.string().regex(/^team_[a-z0-9]{6,40}$/)
const shortId = z.string().regex(/^[a-z0-9_-]{4,64}$/)

export function isBotProjectId(projectId: string | null | undefined): boolean {
  return typeof projectId === 'string' && projectId.startsWith(BOT_ID_PREFIX)
}

/** True for a bot's own chat and for its team threads: both live in the bot's home project. */
export function isBotSession(session: { projectId: string } | null | undefined): boolean {
  return isBotProjectId(session?.projectId)
}

// ───────── look ─────────

/** Append-only: removing or renaming a value would fail to parse a saved bot. */
export const BOT_SHAPES = [
  'pebble',
  'round',
  'block',
  'dome',
  'tri',
  'hex',
  'cloud',
  'gem',
  'pill',
  'ghost',
] as const
export const BOT_STYLES = ['dither', 'flat', 'soft', 'pixel'] as const
/** Hue angles (oklch) a bot can wear; `colour` indexes this list. */
export const BOT_HUES = [250, 45, 330, 160, 95, 200, 290, 20] as const

export const botLookSchema = z.object({
  shape: z.enum(BOT_SHAPES),
  style: z.enum(BOT_STYLES),
  colour: z
    .number()
    .int()
    .min(0)
    .max(BOT_HUES.length - 1),
})
export type BotLook = z.infer<typeof botLookSchema>

/** What the face shows. Derived by the shell from the bot's status; never stored. */
export type BotMood = 'idle' | 'think' | 'work' | 'need' | 'done' | 'sleep'

// ───────── bot ─────────

export const BOT_NAME_MAX = 40
export const BOT_ROLE_MAX = 100
export const BOT_INSTRUCTIONS_MAX = 16_000
export const BOT_MAX = 24

export const botSchema = z.object({
  id: botIdSchema,
  name: z.string().trim().min(1).max(BOT_NAME_MAX),
  /** One line: what this bot does. Other bots and Aria route on it. */
  role: z.string().trim().max(BOT_ROLE_MAX),
  look: botLookSchema,
  /** Markdown the bot always runs under. Stored in the bot's home, never in a project. */
  instructions: z.string().max(BOT_INSTRUCTIONS_MAX),
  driverKind: driverKindSchema,
  modelId: z.string().min(1).max(300).nullable(),
  effort: z.string().min(1).max(60).nullable(),
  /** Bots default to full access; the user can tighten it per bot. */
  permissionMode: permissionModeSchema,
  /** A provider account id from Settings; null uses the provider's default account. */
  accountId: z.string().min(1).max(120).nullable(),
  /** The bot's permanent chat. Null only between creating the record and its session. */
  sessionId: z.string().min(1).nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})
export type Bot = z.infer<typeof botSchema>

export const botCreateSchema = botSchema
  .pick({ name: true, role: true, instructions: true, driverKind: true, modelId: true })
  .extend({
    look: botLookSchema.optional(),
    effort: botSchema.shape.effort.optional(),
    permissionMode: permissionModeSchema.optional(),
    accountId: botSchema.shape.accountId.optional(),
  })
export type BotCreate = z.infer<typeof botCreateSchema>

/** Everything about a bot can change after it is made, the brain included. */
export const botPatchSchema = botSchema
  .pick({
    name: true,
    role: true,
    look: true,
    instructions: true,
    driverKind: true,
    modelId: true,
    effort: true,
    permissionMode: true,
    accountId: true,
  })
  .partial()
export type BotPatch = z.infer<typeof botPatchSchema>

export const botStatusSchema = z.enum(['idle', 'working', 'needs-you', 'error'])
export type BotStatus = z.infer<typeof botStatusSchema>

/** One roster row: the bot plus what the shell needs to draw it without loading its chat. */
export interface BotView {
  bot: Bot
  status: BotStatus
  /** What the bot is doing or last said, one line, whitespace-collapsed; null before any turn. */
  line: string | null
  /** When `line` was produced. */
  lineAt: number | null
  /** The bot said something since the user last opened its chat. */
  unread: boolean
  /** Soonest enabled routine fire, or null. */
  nextRunAt: number | null
  routineCount: number
  /** Sessions the bot started in projects that are still working. */
  working: { sessionId: string; projectId: string; title: string }[]
}

// ───────── memory ─────────

export const BOT_MEMORY_MAX_FACTS = 30
export const BOT_MEMORY_FACT_MAX = 280

/** A durable fact the bot carries into every chat. The bot and the user can both edit them. */
export const botFactSchema = z.object({
  id: shortId,
  text: z.string().trim().min(1).max(BOT_MEMORY_FACT_MAX),
  at: timestampSchema,
  by: z.enum(['bot', 'user']),
})
export type BotFact = z.infer<typeof botFactSchema>

// ───────── cards: what a bot hands the user ─────────

export const BOT_CARD_STATES_MAX = 1000

/**
 * What the user did with a card the bot handed them (a post, an email, a
 * checklist…): an edit they made, the steps they ticked, and whether they
 * finished or dismissed it. Keyed by the card's id, which the renderer
 * derives from the bot's original content.
 */
export const botCardStateSchema = z.object({
  id: z.string().regex(/^d[a-z0-9]{1,16}$/),
  status: z.enum(['done', 'dismissed']).nullable(),
  /** The user's edit; null keeps the bot's text. */
  text: z.string().max(40_000).nullable(),
  /** Checklist steps ticked, by position. */
  checked: z.array(z.number().int().min(0).max(200)).max(200),
  /** Decision card option value picked by the user. */
  choice: z.string().max(500).nullable().optional(),
  at: timestampSchema,
})
export type BotCardState = z.infer<typeof botCardStateSchema>

/** One card handed over by any bot, for the cross-bot Inbox. */
export interface GlobalInboxItem {
  botId: string
  botName: string
  botLook: BotLook
  card: Card
  state: BotCardState | null
  at: number | null
  /** The team chat it was handed over in; absent for the bot's own chat. */
  team?: { id: string; name: string }
}

// ───────── knowledge: reference files a bot carries ─────────

export const BOT_KNOWLEDGE_MAX_FILES = 30
export const BOT_KNOWLEDGE_MAX_BYTES = 10 * 1024 * 1024

export const botKnowledgeFileSchema = z.object({
  /** Safe filename inside `<botsDir>/<botId>/knowledge/`. */
  name: z.string().min(1).max(160),
  size: z.number().int().nonnegative(),
  addedAt: timestampSchema,
  /** Short plain-text preview for text/markdown files. */
  excerpt: z.string().max(240).nullable().optional(),
})
export type BotKnowledgeFile = z.infer<typeof botKnowledgeFileSchema>

// ───────── routines ─────────

export const BOT_ROUTINE_MIN_EVERY_MS = 5 * 60_000
export const BOT_ROUTINE_MAX_PER_BOT = 20
/** A routine that fails this many runs in a row is switched off. */
export const BOT_ROUTINE_MAX_FAILURES = 5
export const BOT_RUN_HISTORY = 50

const timeOfDay = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/)

/**
 * Optional zero-token pre-check attached to a scheduled routine: Ari checks the
 * target locally and skips waking the model when its content hash is unchanged.
 */
export const botWatcherSchema = z.object({
  kind: z.enum(['url', 'command', 'file']),
  target: z.string().trim().min(1).max(2000),
})
export type BotWatcher = z.infer<typeof botWatcherSchema>

export const botScheduleSchema = z.discriminatedUnion('kind', [
  /** Repeats on a fixed interval from its first fire. */
  z.object({ kind: z.literal('every'), everyMs: z.number().int().min(BOT_ROUTINE_MIN_EVERY_MS) }),
  /** Local time on the given weekdays (0 is Sunday); an empty list means every day. */
  z.object({
    kind: z.literal('daily'),
    time: timeOfDay,
    days: z.array(z.number().int().min(0).max(6)).max(7),
  }),
  /** Fires once, then switches itself off. */
  z.object({ kind: z.literal('once'), at: timestampSchema }),
  /** Fires automatically when another bot completes a routine (optionally a specific one). */
  z.object({
    kind: z.literal('after'),
    sourceBotId: botIdSchema,
    sourceRoutineId: shortId.nullable().optional(),
  }),
])
export type BotSchedule = z.infer<typeof botScheduleSchema>

export const botRoutineSchema = z.object({
  id: shortId,
  botId: botIdSchema,
  name: z.string().trim().min(1).max(60),
  prompt: z.string().trim().min(1).max(16_000),
  schedule: botScheduleSchema,
  /** Optional zero-token change guard checked before waking the bot. */
  watch: botWatcherSchema.nullable().optional(),
  /** Last observed hash from `watch`, used to detect changes without calling a model. */
  lastWatchHash: z.string().max(128).nullable().optional(),
  enabled: z.boolean(),
  /** A quiet run that reports nothing new leaves no unread mark and no notification. */
  quiet: z.boolean(),
  /** Next fire; null while disabled, for event/chain routines, or once a `once` routine has run. */
  nextAt: timestampSchema.nullable(),
  consecutiveFailures: z.number().int().nonnegative(),
  /** Why Ari switched it off; null when the user paused it or it is on. */
  disabledReason: z.string().max(200).nullable(),
  createdAt: timestampSchema,
})
export type BotRoutine = z.infer<typeof botRoutineSchema>

export const botRoutineInputSchema = botRoutineSchema
  .pick({ name: true, prompt: true, schedule: true })
  .extend({
    watch: botWatcherSchema.nullable().optional(),
    quiet: z.boolean().optional(),
    enabled: z.boolean().optional(),
  })
export type BotRoutineInput = z.infer<typeof botRoutineInputSchema>

export const botRunSchema = z.object({
  id: shortId,
  botId: botIdSchema,
  routineId: shortId,
  /** The routine's name when it ran, so history survives a rename or delete. */
  name: z.string(),
  startedAt: timestampSchema,
  endedAt: timestampSchema.nullable(),
  outcome: z.enum(['running', 'completed', 'failed', 'skipped']),
  /** One line: a duration note, the failure reason, or why it was skipped. */
  detail: z.string().max(300).nullable(),
  turnId: z.string().nullable(),
})
export type BotRun = z.infer<typeof botRunSchema>

// ───────── teams ─────────

export const TEAM_MIN_BOTS = 2
export const TEAM_MAX_BOTS = 6
/** Bot-to-bot handoffs a single user message may set off before the team waits for the user. */
export const TEAM_MAX_HOPS = 6
export const TEAM_TEXT_MAX = 32_000

export const teamSchema = z.object({
  id: teamIdSchema,
  name: z.string().trim().min(1).max(BOT_NAME_MAX),
  botIds: z.array(botIdSchema).min(TEAM_MIN_BOTS).max(TEAM_MAX_BOTS),
  /** Answers a message that names nobody. Null lets the first member answer. */
  leadBotId: botIdSchema.nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})
export type Team = z.infer<typeof teamSchema>

const botDocumentSchema = z.strictObject({
  name: z.string().min(1).max(512),
  path: z.string().min(1).max(32_000),
})
export type BotDocument = z.infer<typeof botDocumentSchema>

const teamMessageFiles = {
  attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).optional(),
  documents: z.array(botDocumentSchema).max(MAX_ATTACHMENTS).optional(),
}

export const teamMessageSchema = z.object({
  id: shortId,
  teamId: teamIdSchema,
  at: timestampSchema,
  from: z.discriminatedUnion('kind', [
    /** `via` marks what Aria posted for the user. */
    z.object({ kind: z.literal('user'), via: z.literal('aria').optional() }),
    z.object({ kind: z.literal('bot'), botId: botIdSchema }),
    /** A one-line event, such as a handoff or a member joining. */
    z.object({ kind: z.literal('system'), botId: botIdSchema.optional() }),
  ]),
  text: z.string().max(TEAM_TEXT_MAX),
  ...teamMessageFiles,
  /** Bots this message addresses with an @mention. */
  mentions: z.array(botIdSchema),
})
export type TeamMessage = z.infer<typeof teamMessageSchema>

export interface TeamView {
  team: Team
  /** Last message, one line, prefixed with the sender's name for bots. */
  line: string | null
  lineAt: number | null
  unread: boolean
  /** Members answering right now. */
  workingBotIds: string[]
}

export interface TeamThread {
  team: Team
  messages: TeamMessage[]
  workingBotIds: string[]
  waitingThreads: { botId: string; sessionId: string }[]
}

// ───────── extensions: skills, MCP servers, connectors, marketplace ─────────

export const EXTENSION_SLUG = /^[a-z0-9][a-z0-9-]{1,62}$/
const slug = z.string().regex(EXTENSION_SLUG)

/** A skill installed into one bot's home: a folder holding a SKILL.md. */
export const botSkillSchema = z.object({
  slug,
  name: z.string().min(1).max(80),
  description: z.string().max(400),
  source: z.enum(['catalog', 'folder', 'written']),
  enabled: z.boolean(),
})
export type BotSkill = z.infer<typeof botSkillSchema>

/** A secret a server needs. Values are stored encrypted on this machine and never returned. */
export const secretFieldSchema = z.object({
  key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,80}$/),
  label: z.string().min(1).max(80),
  /** Where to get it, one line. */
  help: z.string().max(300).optional(),
  /** `env` sets a variable for a local server; `header` sends it to a remote one. */
  placement: z.enum(['env', 'header']),
  /** Wraps the value for headers, e.g. "Bearer {value}". */
  format: z.string().max(80).optional(),
  optional: z.boolean().optional(),
})
export type SecretField = z.infer<typeof secretFieldSchema>

export const mcpTransportSchema = z.discriminatedUnion('kind', [
  z.object({
    kind: z.literal('stdio'),
    command: z.string().min(1).max(400),
    args: z.array(z.string().max(1000)).max(40),
    /** Plain, non-secret variables. */
    env: z.record(z.string(), z.string().max(2000)).optional(),
  }),
  z.object({
    kind: z.literal('http'),
    url: z.string().url().max(1000),
    /** Plain, non-secret headers. */
    headers: z.record(z.string(), z.string().max(2000)).optional(),
  }),
])
export type McpTransport = z.infer<typeof mcpTransportSchema>

/** An MCP server saved on this machine. Shared, with a list of the bots allowed to use it. */
export const mcpServerSchema = z.object({
  id: shortId,
  /** The name the provider sees; unique on this machine. */
  name: z.string().regex(/^[a-z0-9][a-z0-9_-]{0,40}$/),
  title: z.string().min(1).max(80),
  transport: mcpTransportSchema,
  secrets: z.array(secretFieldSchema).max(12),
  /** Secret keys that have a stored value. */
  secretsSet: z.array(z.string()),
  enabled: z.boolean(),
  /** Bots that get this server; null means every bot. */
  botIds: z.array(botIdSchema).nullable(),
  /** The marketplace entry it was installed from, if any. */
  catalogSlug: slug.nullable(),
  createdAt: timestampSchema,
})
export type McpServer = z.infer<typeof mcpServerSchema>

export const mcpServerInputSchema = mcpServerSchema
  .pick({ name: true, title: true, transport: true, secrets: true })
  .extend({ botIds: mcpServerSchema.shape.botIds.optional() })
export type McpServerInput = z.infer<typeof mcpServerInputSchema>

export const MARKETPLACE_CATEGORIES = [
  'life',
  'social',
  'meetings',
  'productivity',
  'comms',
  'writing',
  'web',
  'work',
  'code',
  'data',
  'design',
  'ops',
] as const

/** A portable `.aribot` blueprint: everything needed to stamp out a ready-to-run bot. */
export const botBlueprintSchema = z.object({
  version: z.literal(1).default(1),
  name: z.string().trim().min(1).max(BOT_NAME_MAX),
  role: z.string().trim().max(BOT_ROLE_MAX),
  instructions: z.string().max(BOT_INSTRUCTIONS_MAX),
  look: botLookSchema.optional(),
  /** Marketplace slugs (skills or browser playbooks) installed when creating from this blueprint. */
  extensions: z.array(slug).max(16).default([]),
  /** Starter routines added to the new bot (excluding cross-bot chains). */
  routines: z.array(botRoutineInputSchema).max(10).default([]),
})
export type BotBlueprint = z.infer<typeof botBlueprintSchema>

/** One marketplace entry. The catalog ships with Ari; nothing is fetched to list it. */
export const marketplaceEntrySchema = z.object({
  slug,
  kind: z.enum(['connector', 'skill', 'playbook', 'blueprint']),
  name: z.string().min(1).max(60),
  /** One line for the card. */
  summary: z.string().min(1).max(140),
  description: z.string().max(1200),
  category: z.enum(MARKETPLACE_CATEGORIES),
  /** Who makes the service or server, shown on the card. */
  publisher: z.string().max(60),
  homepage: z.string().url().optional(),
  /** Connectors: the MCP server this entry installs. */
  server: mcpServerInputSchema.omit({ botIds: true }).optional(),
  /** Connectors that sign in through the provider's own OAuth flow, secret, or bot browser. */
  signIn: z.enum(['none', 'secret', 'oauth', 'browser']).optional(),
  /** Playbooks: the website the user can sign into inside the bot's own browser. */
  siteUrl: z.string().url().optional(),
  /** Skills and browser playbooks: the SKILL.md body this entry installs. */
  skillMd: z.string().max(40_000).optional(),
  /** Blueprints: the portable bot template this entry creates. */
  blueprint: botBlueprintSchema.optional(),
})
export type MarketplaceEntry = z.infer<typeof marketplaceEntrySchema>

/** A marketplace entry plus what this machine has done with it. */
export interface MarketplaceItem {
  entry: MarketplaceEntry
  /** Connectors: the saved server, once installed. */
  serverId: string | null
  /** Connectors still missing a required secret. */
  needsSetup: boolean
  /** Bots that have it: skill installs, or a connector's allowed bots (null means every bot). */
  botIds: string[] | null
}

/** What one bot can use right now, for its profile. */
export interface BotExtensions {
  skills: BotSkill[]
  servers: McpServer[]
}

// ───────── rpc ─────────

const bot = { botId: botIdSchema }
const team = { teamId: teamIdSchema }

export const botsRpcParams = {
  'bots.list': z.undefined().optional(),
  'bots.get': z.strictObject(bot),
  'bots.create': z.strictObject({ bot: botCreateSchema }),
  'bots.update': z.strictObject({ ...bot, patch: botPatchSchema }),
  'bots.delete': z.strictObject(bot),
  /** Marks the bot's chat as read. */
  'bots.seen': z.strictObject(bot),
  /** Starts the bot's chat over: a new permanent session; memory and routines stay. */
  'bots.resetChat': z.strictObject(bot),

  'bots.cards.list': z.strictObject(bot),
  /** Saves what the user did with one card; omitted fields keep their value. */
  'bots.cards.set': z.strictObject({
    ...bot,
    id: botCardStateSchema.shape.id,
    status: botCardStateSchema.shape.status.optional(),
    text: botCardStateSchema.shape.text.optional(),
    checked: botCardStateSchema.shape.checked.optional(),
    choice: botCardStateSchema.shape.choice.optional(),
  }),
  /** Cross-bot Inbox: cards handed over across every bot, newest first. */
  'bots.inbox.list': z
    .strictObject({
      includeDone: z.boolean().optional(),
      limit: z.number().int().min(1).max(200).optional(),
    })
    .optional(),

  'bots.knowledge.list': z.strictObject(bot),
  'bots.knowledge.addFile': z.strictObject({ ...bot, path: z.string().min(1).max(4000) }),
  'bots.knowledge.addNote': z.strictObject({
    ...bot,
    name: z.string().trim().min(1).max(120),
    content: z.string().max(200_000),
  }),
  'bots.knowledge.remove': z.strictObject({ ...bot, name: z.string().min(1).max(160) }),

  'bots.blueprint.export': z.strictObject(bot),
  'bots.blueprint.create': z.strictObject({
    blueprint: botBlueprintSchema,
    driverKind: driverKindSchema,
    modelId: botSchema.shape.modelId,
    effort: botSchema.shape.effort.optional(),
    permissionMode: permissionModeSchema.optional(),
    accountId: botSchema.shape.accountId.optional(),
  }),

  'bots.memory.list': z.strictObject(bot),
  'bots.memory.add': z.strictObject({ ...bot, text: botFactSchema.shape.text }),
  'bots.memory.remove': z.strictObject({ ...bot, factId: shortId }),

  'bots.routines.list': z.strictObject({ botId: botIdSchema.optional() }),
  'bots.routines.add': z.strictObject({ ...bot, routine: botRoutineInputSchema }),
  'bots.routines.update': z.strictObject({
    ...bot,
    routineId: shortId,
    patch: botRoutineInputSchema.partial(),
  }),
  'bots.routines.remove': z.strictObject({ ...bot, routineId: shortId }),
  'bots.routines.runNow': z.strictObject({ ...bot, routineId: shortId }),
  /** Newest first; omit `botId` for every bot's runs (the Bots home timeline). */
  'bots.runs.list': z.strictObject({
    botId: botIdSchema.optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),

  'bots.teams.list': z.undefined().optional(),
  'bots.teams.create': z.strictObject({
    name: teamSchema.shape.name,
    botIds: teamSchema.shape.botIds,
    leadBotId: teamSchema.shape.leadBotId.optional(),
  }),
  'bots.teams.update': z.strictObject({
    ...team,
    patch: teamSchema.pick({ name: true, botIds: true, leadBotId: true }).partial(),
  }),
  'bots.teams.delete': z.strictObject(team),
  'bots.teams.thread': z.strictObject({
    ...team,
    limit: z.number().int().min(1).max(500).optional(),
  }),
  'bots.teams.send': z
    .strictObject({ ...team, text: z.string().trim().max(TEAM_TEXT_MAX), ...teamMessageFiles })
    .refine(
      ({ text, attachments, documents }) =>
        Boolean(text || attachments?.length || documents?.length),
      {
        message: 'Add a message or attach a file.',
      },
    ),
  'bots.teams.seen': z.strictObject(team),
  /** Stops every member that is answering in this team. */
  'bots.teams.stop': z.strictObject(team),

  'bots.extensions.get': z.strictObject(bot),
  'bots.skills.install': z.strictObject({ ...bot, slug }),
  'bots.skills.installFolder': z.strictObject({ ...bot, path: z.string().min(1).max(1000) }),
  'bots.skills.write': z.strictObject({
    ...bot,
    slug,
    skillMd: z.string().min(1).max(40_000),
  }),
  'bots.skills.setEnabled': z.strictObject({ ...bot, slug, enabled: z.boolean() }),
  'bots.skills.remove': z.strictObject({ ...bot, slug }),

  'mcp.servers.list': z.undefined().optional(),
  'mcp.servers.add': z.strictObject({ server: mcpServerInputSchema }),
  'mcp.servers.update': z.strictObject({
    serverId: shortId,
    patch: mcpServerSchema
      .pick({ title: true, transport: true, secrets: true, enabled: true, botIds: true })
      .partial(),
  }),
  'mcp.servers.remove': z.strictObject({ serverId: shortId }),
  /** Stores or clears secret values; an empty string clears one. */
  'mcp.servers.setSecrets': z.strictObject({
    serverId: shortId,
    values: z.record(z.string(), z.string().max(8000)),
  }),

  'marketplace.list': z.undefined().optional(),
  /** Installs a connector for the given bots (null for every bot), or a skill into each bot. */
  'marketplace.install': z.strictObject({ slug, botIds: z.array(botIdSchema).nullable() }),
  'marketplace.uninstall': z.strictObject({ slug }),
}

export interface BotsRpcResults {
  'bots.list': BotView[]
  'bots.get': BotView
  'bots.create': BotView
  'bots.update': BotView
  'bots.delete': { deleted: true }
  'bots.seen': { seen: true }
  'bots.resetChat': BotView

  'bots.cards.list': BotCardState[]
  'bots.cards.set': BotCardState[]
  'bots.inbox.list': GlobalInboxItem[]

  'bots.knowledge.list': BotKnowledgeFile[]
  'bots.knowledge.addFile': BotKnowledgeFile[]
  'bots.knowledge.addNote': BotKnowledgeFile[]
  'bots.knowledge.remove': BotKnowledgeFile[]

  'bots.blueprint.export': BotBlueprint
  'bots.blueprint.create': BotView

  'bots.memory.list': BotFact[]
  'bots.memory.add': BotFact[]
  'bots.memory.remove': BotFact[]

  'bots.routines.list': BotRoutine[]
  'bots.routines.add': BotRoutine
  'bots.routines.update': BotRoutine
  'bots.routines.remove': { removed: true }
  'bots.routines.runNow': BotRun
  'bots.runs.list': BotRun[]

  'bots.teams.list': TeamView[]
  'bots.teams.create': TeamView
  'bots.teams.update': TeamView
  'bots.teams.delete': { deleted: true }
  'bots.teams.thread': TeamThread
  'bots.teams.send': TeamThread
  'bots.teams.seen': { seen: true }
  'bots.teams.stop': TeamThread

  'bots.extensions.get': BotExtensions
  'bots.skills.install': BotExtensions
  'bots.skills.installFolder': BotExtensions
  'bots.skills.write': BotExtensions
  'bots.skills.setEnabled': BotExtensions
  'bots.skills.remove': BotExtensions

  'mcp.servers.list': McpServer[]
  'mcp.servers.add': McpServer
  'mcp.servers.update': McpServer
  'mcp.servers.remove': { removed: true }
  'mcp.servers.setSecrets': McpServer

  'marketplace.list': MarketplaceItem[]
  'marketplace.install': MarketplaceItem
  'marketplace.uninstall': MarketplaceItem
}
