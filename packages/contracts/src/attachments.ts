import { z } from 'zod'
import { messageOriginSchema, wakePrioritySchema } from './message'
import { externalSourceSchema } from './external'

/** Maximum images carried by one message (mirrors the composer's cap). */
export const MAX_ATTACHMENTS = 4

/** Maximum decoded bytes accepted for a single image (8MB). */
export const MAX_ATTACHMENT_BYTES = 8 * 1024 * 1024

/** Ceiling on a base64 image payload crossing IPC (8MB decoded ≈ 10.7M chars). */
export const MAX_ATTACHMENT_BASE64_CHARS = 12_000_000

/**
 * One staged image, as referenced by commands, queued messages, and journal
 * events. The bytes live on disk in the main process keyed by `id`; only this
 * lightweight ref is journaled, so replaying history never replays megabytes.
 */
export const attachmentRefSchema = z.object({
  id: z.string().min(1).max(128),
  name: z.string().min(1).max(128),
  mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/),
  size: z.number().int().nonnegative().max(MAX_ATTACHMENT_BYTES),
})
export type AttachmentRef = z.infer<typeof attachmentRefSchema>

/**
 * Where a message a person sent into a running turn is. `sending` and `waiting`
 * are in the queue: on its way into the turn, or to run as the next one.
 * `stopped` and `uncertain` have left it and never run by themselves: the agent
 * did not get the message, or nobody can say whether it did.
 */
export const messageDeliverySchema = z.enum(['sending', 'waiting', 'stopped', 'uncertain'])
export type MessageDelivery = z.infer<typeof messageDeliverySchema>

/**
 * A user message waiting behind the active turn. Text may be empty when the
 * message is images-only; attachments ride along so the follow-up turn still
 * delivers them to the agent.
 */
export const queuedMessageSchema = z.object({
  /** Becomes the id of the chat message; absent on journals written before it. */
  id: z.string().optional(),
  /** Set on what a person sent into a turn; absent work always waits for its own turn. */
  delivery: messageDeliverySchema.optional(),
  origin: messageOriginSchema.optional(),
  externalSource: externalSourceSchema.optional(),
  text: z.string(),
  attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).default([]),
  /** Delegated work waiting for a free slot; it survives a stop and an error. */
  held: z.boolean().optional(),
  /** Who the turn is for; absent on journals written before wake priority. */
  priority: wakePrioritySchema.optional(),
})
export type QueuedMessage = z.infer<typeof queuedMessageSchema>
