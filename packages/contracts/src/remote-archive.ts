import { z } from 'zod'

/**
 * Managing archived sessions from a phone: bringing one back, and deleting
 * them for good. Only a session that is already archived can be deleted.
 *
 * Announced apart from the original operations list, like bots: a client from
 * before this one checks that list against a closed enum.
 */
export const remoteArchiveOperationSchema = z.enum([
  'session.restore',
  'session.destroy',
  'session.emptyArchive',
])
export type RemoteArchiveOperation = z.infer<typeof remoteArchiveOperationSchema>

/** Sessions one `session.emptyArchive` may name; a longer archive takes several. */
export const MAX_REMOTE_ARCHIVE_IDS = 200

const id = z.string().min(1).max(200)
const receipt = {
  clientCommandId: z.string().min(1).max(200),
  idempotencyKey: z.string().min(8).max(200),
}
export const remoteArchiveCommandSchema = z.discriminatedUnion('op', [
  z.object({ op: z.literal('session.restore'), sessionId: id, ...receipt }).strict(),
  /** The session and every agent below it, as deleting one at the desktop does. */
  z.object({ op: z.literal('session.destroy'), sessionId: id, ...receipt }).strict(),
  /** Answers with what was deleted: a parent of a session outside the archive is kept. */
  z
    .object({
      op: z.literal('session.emptyArchive'),
      sessionIds: z.array(id).min(1).max(MAX_REMOTE_ARCHIVE_IDS),
      ...receipt,
    })
    .strict(),
])
export type RemoteArchiveCommand = z.infer<typeof remoteArchiveCommandSchema>

export const remoteEmptyArchiveResultSchema = z.object({ deletedIds: z.array(z.string()) })
export type RemoteEmptyArchiveResult = z.infer<typeof remoteEmptyArchiveResultSchema>
