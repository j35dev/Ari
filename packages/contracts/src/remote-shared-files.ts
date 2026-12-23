import { z } from 'zod'

/**
 * Files an agent shared in a reply (an `ari-file` block), opened on a phone.
 *
 * Announced apart from the original operations list, like bots: a client from
 * before this one checks that list against a closed enum.
 */
export const remoteSharedFileOperationSchema = z.enum(['sharedFile.read'])
export type RemoteSharedFileOperation = z.infer<typeof remoteSharedFileOperationSchema>

/** One piece of a file. Whole pieces of three bytes, so base64 never pads mid-file. */
export const REMOTE_SHARED_FILE_PIECE_BYTES = 384 * 1024
/** The largest shared file a phone may fetch. */
export const MAX_REMOTE_SHARED_FILE_BYTES = 25 * 1024 * 1024

/** `path` is the text the reply named; the desktop refuses any other. */
export const remoteSharedFileQuerySchema = z
  .object({
    op: z.literal('sharedFile.read'),
    sessionId: z.string().min(1).max(200),
    path: z.string().min(1).max(4096),
    offset: z.number().int().nonnegative().max(MAX_REMOTE_SHARED_FILE_BYTES).default(0),
  })
  .strict()

export const remoteSharedFileSchema = z.object({
  file: z
    .object({
      name: z.string(),
      mimeType: z.string(),
      size: z.number().int().nonnegative(),
      /** Changes between pieces when the file was rewritten: start again. */
      modifiedAt: z.number(),
      offset: z.number().int().nonnegative(),
      dataBase64: z.string(),
      /** Where the next piece starts; null when this was the last one. */
      nextOffset: z.number().int().positive().nullable(),
    })
    .nullable(),
  error: z.string().nullable(),
})
export type RemoteSharedFile = z.infer<typeof remoteSharedFileSchema>
