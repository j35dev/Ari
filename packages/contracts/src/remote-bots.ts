import { z } from 'zod'
import {
  BOT_INSTRUCTIONS_MAX,
  BOT_MEMORY_FACT_MAX,
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  botCardStateSchema,
  botFactSchema,
  botIdSchema,
  botLookSchema,
  botRoutineInputSchema,
  botRoutineSchema,
  botRunSchema,
  botStatusSchema,
} from './bots'
import { driverKindSchema, permissionModeSchema, timestampSchema } from './common'

/**
 * Bots on a paired phone: the list, each bot's chat (an ordinary session the
 * phone reads and prompts like any other), and everything the desktop's bot
 * panel offers — routines, memory, the cards a bot handed over, and making,
 * editing or deleting a bot.
 *
 * A bot works across every project with its own permissions, so like Aria
 * only a device approved for all projects may reach bots at all.
 */
export const remoteBotOperationSchema = z.enum([
  'bots.list',
  'bots.get',
  'bots.inbox.list',
  'bots.create',
  'bots.update',
  'bots.delete',
  'bots.seen',
  'bots.resetChat',
  'bots.routine.add',
  'bots.routine.update',
  'bots.routine.remove',
  'bots.routine.run',
  'bots.memory.add',
  'bots.memory.remove',
  'bots.cards.set',
])
export type RemoteBotOperation = z.infer<typeof remoteBotOperationSchema>
export const REMOTE_BOT_OPERATIONS = remoteBotOperationSchema.options
export const REMOTE_BOT_COMMANDS = REMOTE_BOT_OPERATIONS.filter(
  (op): op is Exclude<RemoteBotOperation, 'bots.list' | 'bots.get' | 'bots.inbox.list'> =>
    op !== 'bots.list' && op !== 'bots.get' && op !== 'bots.inbox.list',
)

const read = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const write = <T extends z.ZodRawShape>(shape: T) =>
  read({
    ...shape,
    clientCommandId: z.string().min(1).max(200),
    idempotencyKey: z.string().min(8).max(200),
  })
const bot = { botId: botIdSchema }
const routineId = z.string().min(1).max(64)

export const remoteBotQuerySchema = z.discriminatedUnion('op', [
  read({ op: z.literal('bots.list') }),
  read({ op: z.literal('bots.get'), ...bot }),
  read({
    op: z.literal('bots.inbox.list'),
    includeDone: z.boolean().optional(),
    limit: z.number().int().min(1).max(200).optional(),
  }),
])
export type RemoteBotQuery = z.infer<typeof remoteBotQuerySchema>

/** What the phone may set on a bot. Permissions stay a desktop decision. */
const remoteBotFieldsSchema = z.object({
  name: z.string().trim().min(1).max(BOT_NAME_MAX),
  role: z.string().trim().max(BOT_ROLE_MAX),
  instructions: z.string().max(BOT_INSTRUCTIONS_MAX),
  driverKind: driverKindSchema,
  modelId: z.string().min(1).max(300).nullable(),
  effort: z.string().min(1).max(60).nullable(),
})

export const remoteBotCommandSchema = z.discriminatedUnion('op', [
  write({
    op: z.literal('bots.create'),
    bot: remoteBotFieldsSchema
      .pick({ name: true, driverKind: true, modelId: true })
      .extend(
        remoteBotFieldsSchema.pick({ role: true, instructions: true, effort: true }).partial()
          .shape,
      )
      .strict(),
  }),
  write({ op: z.literal('bots.update'), ...bot, patch: remoteBotFieldsSchema.partial().strict() }),
  write({ op: z.literal('bots.delete'), ...bot }),
  write({ op: z.literal('bots.seen'), ...bot }),
  write({ op: z.literal('bots.resetChat'), ...bot }),
  write({ op: z.literal('bots.routine.add'), ...bot, routine: botRoutineInputSchema.strict() }),
  write({
    op: z.literal('bots.routine.update'),
    ...bot,
    routineId,
    patch: botRoutineInputSchema.partial().strict(),
  }),
  write({ op: z.literal('bots.routine.remove'), ...bot, routineId }),
  write({ op: z.literal('bots.routine.run'), ...bot, routineId }),
  write({
    op: z.literal('bots.memory.add'),
    ...bot,
    text: z.string().trim().min(1).max(BOT_MEMORY_FACT_MAX),
  }),
  write({ op: z.literal('bots.memory.remove'), ...bot, factId: z.string().min(1).max(64) }),
  write({
    op: z.literal('bots.cards.set'),
    ...bot,
    id: botCardStateSchema.shape.id,
    status: botCardStateSchema.shape.status.optional(),
    text: botCardStateSchema.shape.text.optional(),
    checked: botCardStateSchema.shape.checked.optional(),
    choice: botCardStateSchema.shape.choice.optional(),
  }),
])
export type RemoteBotCommand = z.infer<typeof remoteBotCommandSchema>

/** One bot as the phone's list shows it. Its chat is `sessionId`. */
export const remoteBotSchema = z.object({
  id: botIdSchema,
  name: z.string(),
  role: z.string(),
  look: botLookSchema,
  driverKind: driverKindSchema,
  modelId: z.string().nullable(),
  effort: z.string().nullable(),
  permissionMode: permissionModeSchema,
  sessionId: z.string().nullable(),
  status: botStatusSchema,
  /** What it is doing or last said, one plain line. */
  line: z.string().nullable(),
  lineAt: timestampSchema.nullable(),
  unread: z.boolean(),
  nextRunAt: timestampSchema.nullable(),
  routineCount: z.number().int().nonnegative(),
  /** Sessions it started in projects that are still working. */
  working: z.number().int().nonnegative(),
})
export type RemoteBot = z.infer<typeof remoteBotSchema>

/** Everything the phone's bot panel shows. */
export const remoteBotDetailsSchema = z.object({
  bot: remoteBotSchema,
  instructions: z.string(),
  routines: z.array(botRoutineSchema),
  facts: z.array(botFactSchema),
  runs: z.array(botRunSchema),
  cards: z.array(botCardStateSchema),
})
export type RemoteBotDetails = z.infer<typeof remoteBotDetailsSchema>
