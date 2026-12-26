import { z } from 'zod'

/**
 * Opening a chat on a paired computer from its saved messages, page by page
 * from the newest back, instead of replaying every piece it was streamed in.
 *
 * Announced apart from the desktop operations list, like bots: a computer from
 * before this one checks that list against a closed enum.
 */
export const remoteTranscriptOperationSchema = z.enum(['session.desktop.snapshot'])
export type RemoteTranscriptOperation = z.infer<typeof remoteTranscriptOperationSchema>

/**
 * Message text in one page, unless a single message is longer. The gateway
 * compresses a reply in one go, so a whole long chat would freeze the computer.
 * The newest page is what the reader waits for, so it is smaller.
 */
export const REMOTE_TRANSCRIPT_PAGE_CHARS = { newest: 512 * 1024, older: 1024 * 1024 }

export const remoteTranscriptQuerySchema = z
  .object({
    op: z.literal('session.desktop.snapshot'),
    sessionId: z.string().min(1).max(200),
    /** Page backwards: the messages just before this position. Absent asks for the newest. */
    before: z.number().int().nonnegative().optional(),
    /** At most this many messages. Zero asks only where the chat's events end. */
    limit: z.number().int().min(0).max(500).optional(),
  })
  .strict()

/** `null` when this computer cannot answer from saved messages; replay the chat instead. */
export const remoteTranscriptPageSchema = z
  .object({
    /** Every event up to this one is in the page's messages. */
    seq: z.number().int().min(-1),
    /** Position of the first message here; zero when nothing is older. */
    from: z.number().int().nonnegative(),
    /** Messages as JSON text, oldest first. */
    messages: z.array(z.string()),
    /** With the newest page only: every other event up to `seq`, as a local open sends them. */
    controls: z.array(z.object({ json: z.string(), anchor: z.string().nullable() })),
  })
  .nullable()
export type RemoteTranscriptPage = z.infer<typeof remoteTranscriptPageSchema>
