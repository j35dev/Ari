import { z } from 'zod'

/**
 * Putting a project on a paired machine: cloning a repository there, adding one
 * that is already there, or making an empty one. Only a device approved for
 * every project may, and the machine alone decides which folder is used.
 *
 * Announced apart from the desktop operations list, like bots: a computer from
 * before this one checks that list against a closed enum and could no longer
 * connect to a machine that names more in it.
 */
export const remoteProjectOperationSchema = z.enum([
  'project.clone',
  'project.clone.get',
  'project.clone.cancel',
  'project.found',
  'project.found.add',
  'project.new',
])
export type RemoteProjectOperation = z.infer<typeof remoteProjectOperationSchema>
export const REMOTE_PROJECT_OPERATIONS = remoteProjectOperationSchema.options

const id = z.string().min(1).max(200)
const name = z.string().trim().min(1).max(120)
/** Made by the client before it asks, so it can find its clone again after a lost reply. */
export const cloneIdSchema = z.string().regex(/^[A-Za-z0-9_-]{8,100}$/)
const receipt = {
  clientCommandId: id,
  idempotencyKey: z.string().min(8).max(200),
}

export const remoteProjectCommandSchema = z.discriminatedUnion('op', [
  /** Starts the clone, or joins the one that already has this id, and answers at once. */
  z
    .object({
      op: z.literal('project.clone'),
      cloneId: cloneIdSchema,
      /** http, https or ssh, without a sign-in; the machine checks it (`clone-url.ts`). */
      url: z.string().min(1).max(2048),
      /** What to call the project there; the repository's name when absent. */
      name: name.optional(),
      ...receipt,
    })
    .strict(),
  z.object({ op: z.literal('project.clone.cancel'), cloneId: cloneIdSchema, ...receipt }).strict(),
  /** `token` comes from `project.found`; there is no way to name a folder. */
  z.object({ op: z.literal('project.found.add'), token: id, ...receipt }).strict(),
  z.object({ op: z.literal('project.new'), name, ...receipt }).strict(),
])
export type RemoteProjectCommand = z.infer<typeof remoteProjectCommandSchema>

export const remoteProjectQuerySchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('project.clone.get'), cloneId: cloneIdSchema }).strict(),
  z.object({ op: z.literal('project.found') }).strict(),
])
export type RemoteProjectQuery = z.infer<typeof remoteProjectQuerySchema>

/** A clone as its machine last saw it. Holds no address and no folder. */
export const projectCloneSchema = z
  .object({
    cloneId: cloneIdSchema,
    name: z.string().min(1).max(120),
    status: z.enum(['running', 'done', 'failed', 'cancelled']),
    stage: z.enum(['connecting', 'downloading', 'unpacking', 'adding']),
    /** Of the stage, when Git says; never an estimate. */
    percent: z.number().int().min(0).max(100).nullable(),
    /** Set once the status is `done`. */
    projectId: id.nullable(),
    /** The machine already had the repository, so its own folder was added and nothing was cloned. */
    existing: z.boolean(),
    /** Set once the status is `failed`. */
    error: z
      .object({
        code: z.enum(['no-access', 'host-key', 'unreachable', 'no-git', 'disk', 'failed']),
        message: z.string().min(1).max(500),
      })
      .strict()
      .nullable(),
  })
  .strict()
export type ProjectClone = z.infer<typeof projectCloneSchema>

export const addedProjectSchema = z
  .object({ projectId: id, name: z.string().min(1).max(200) })
  .strict()
export type AddedProject = z.infer<typeof addedProjectSchema>

export const foundRepositoriesSchema = z
  .object({
    repositories: z
      .array(
        z
          .object({
            token: id,
            name: z.string().min(1).max(255),
            branch: z.string().max(240).nullable(),
            /** `owner/name` at its remote, to tell two folders of one name apart. */
            repository: z.string().max(512).nullable(),
          })
          .strict(),
      )
      .max(100),
    truncated: z.boolean(),
  })
  .strict()
export type FoundRepositories = z.infer<typeof foundRepositoriesSchema>

/** `null` answers a device that may not ask, and a clone this machine does not know. */
export const remoteProjectQueryResultSchemas = {
  'project.clone.get': projectCloneSchema.nullable(),
  'project.found': foundRepositoriesSchema.nullable(),
} as const
export const remoteProjectCommandResultSchemas = {
  'project.clone': projectCloneSchema,
  'project.clone.cancel': z.object({ cancelled: z.boolean() }).strict(),
  'project.found.add': addedProjectSchema,
  'project.new': addedProjectSchema,
} as const

/** What another machine could clone this PC's project from, and whether that is all of it. */
export const cloneSourceSchema = z
  .object({
    /** Null when the project has no Git remote another machine can reach. */
    url: z.string().max(2048).nullable(),
    /** There are changes, or commits on the current branch, that no remote has. */
    unpushed: z.boolean(),
  })
  .strict()
export type CloneSource = z.infer<typeof cloneSourceSchema>
