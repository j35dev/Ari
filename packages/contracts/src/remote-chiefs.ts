import { z } from 'zod'
import {
  chiefBrainSchema,
  chiefCreateSchema,
  chiefIdSchema,
  chiefPatchSchema,
  type Chief,
  type ChiefBoard,
  type ChiefView,
} from './chiefs'

/**
 * Chiefs on a paired phone: the list, one Chief with its board, and making,
 * changing or removing one. A Chief's chat is an ordinary session of its
 * project, which the phone reads, prompts and answers like any other.
 *
 * A Chief belongs to one project, so a device reaches the Chiefs of the
 * projects it was approved for and is never told about the rest.
 */
export const remoteChiefOperationSchema = z.enum([
  'chiefs.list',
  'chiefs.get',
  'chiefs.open',
  'chiefs.create',
  'chiefs.update',
  'chiefs.remove',
])
export type RemoteChiefOperation = z.infer<typeof remoteChiefOperationSchema>
export const REMOTE_CHIEF_OPERATIONS = remoteChiefOperationSchema.options

const read = <T extends z.ZodRawShape>(shape: T) => z.object(shape).strict()
const write = <T extends z.ZodRawShape>(shape: T) =>
  read({
    ...shape,
    clientCommandId: z.string().min(1).max(200),
    idempotencyKey: z.string().min(8).max(200),
  })
const chief = { chiefId: chiefIdSchema }

export const remoteChiefQuerySchema = z.discriminatedUnion('op', [
  read({ op: z.literal('chiefs.list') }),
  read({ op: z.literal('chiefs.get'), ...chief }),
])
export type RemoteChiefQuery = z.infer<typeof remoteChiefQuerySchema>

/** Left to the desktop: what a Chief may do on its own, and how many agents it runs at once. */
const DESKTOP_ONLY = { permissionMode: true, maxAgents: true } as const

export const remoteChiefCommandSchema = z.discriminatedUnion('op', [
  /** Makes a Chief's chat again when it was deleted, and brings an archived one back. */
  write({ op: z.literal('chiefs.open'), ...chief }),
  write({
    op: z.literal('chiefs.create'),
    projectId: chiefCreateSchema.shape.projectId,
    chief: chiefCreateSchema.omit({ ...DESKTOP_ONLY, projectId: true, adoptSessionId: true }),
  }),
  write({
    op: z.literal('chiefs.update'),
    ...chief,
    patch: chiefPatchSchema
      .omit({ ...DESKTOP_ONLY, driverKind: true, modelId: true, effort: true })
      // Together or not at all: half a choice would run one provider on another's model.
      .extend({ brain: chiefBrainSchema.optional() }),
  }),
  write({ op: z.literal('chiefs.remove'), ...chief }),
])
export type RemoteChiefCommand = z.infer<typeof remoteChiefCommandSchema>

/** One Chief as the phone's home shows it. */
export interface RemoteChief
  extends
    Pick<
      Chief,
      'id' | 'projectId' | 'name' | 'look' | 'driverKind' | 'modelId' | 'effort' | 'agents'
    >,
    Omit<ChiefView, 'chief'> {
  /** Its chat; null when that was deleted or archived, until `chiefs.open`. */
  sessionId: string | null
}

export interface RemoteChiefDetails {
  chief: RemoteChief
  instructions: string
  board: ChiefBoard
}
