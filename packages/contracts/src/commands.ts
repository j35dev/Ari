import { z } from 'zod'
import { driverKindSchema, permissionModeSchema } from './common'
import { attachmentRefSchema, MAX_ATTACHMENTS } from './attachments'
import { wakePrioritySchema } from './message'
import { externalSourceSchema } from './external'

/**
 * A user turn needs text, images, or both: an images-only message (empty
 * text) is a legitimate "look at this", while empty + imageless sends
 * nothing and is rejected.
 */
function requiresTextOrAttachments(
  value: { text: string; attachments: { id: string }[] },
  ctx: z.RefinementCtx,
): void {
  if (value.text.trim().length === 0 && value.attachments.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'text or attachments required' })
  }
}

/**
 * Commands dispatched from the renderer to the engine. The engine validates
 * every payload with these schemas before acting; unknown or malformed
 * commands are rejected, never guessed.
 */
export const commandSchema = z.discriminatedUnion('type', [
  z.object({
    type: z.literal('session.create'),
    projectId: z.string(),
    title: z.string(),
    driverKind: driverKindSchema,
    modelId: z.string().nullable(),
    permissionMode: permissionModeSchema,
  }),
  z
    .object({
      type: z.literal('turn.start'),
      sessionId: z.string(),
      text: z.string(),
      externalSource: externalSourceSchema.optional(),
      attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).default([]),
    })
    .superRefine(requiresTextOrAttachments),
  z
    .object({
      type: z.literal('message.enqueue'),
      sessionId: z.string(),
      text: z.string(),
      externalSource: externalSourceSchema.optional(),
      attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).default([]),
      /**
       * Delegated work: the message waits even when the session is idle, and
       * starts only when the root has a free child slot. It also survives a
       * non-completed settle, unlike a message the user sent.
       */
      hold: z.boolean().optional(),
      /** Human by default; the other values are legacy. */
      priority: wakePrioritySchema.optional(),
      /**
       * A person wrote it for the running turn: it goes in as soon as the agent
       * can take it. Absent, the message waits for a turn of its own.
       */
      live: z.boolean().optional(),
    })
    .superRefine(requiresTextOrAttachments),
  /**
   * Sends a message that is still pending: into the running turn, or as the
   * next one when the session is idle.
   */
  z.object({
    type: z.literal('message.steer'),
    sessionId: z.string(),
    messageId: z.string().optional(),
    text: z.string(),
    attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).default([]),
  }),
  /** Drops one pending message without running it. */
  z.object({
    type: z.literal('message.dequeue'),
    sessionId: z.string(),
    messageId: z.string().optional(),
    text: z.string(),
    attachments: z.array(attachmentRefSchema).max(MAX_ATTACHMENTS).default([]),
  }),
  z.object({
    type: z.literal('turn.interrupt'),
    sessionId: z.string(),
    /** End the reply only; agents it sent to the background keep working. */
    keepWorkers: z.boolean().optional(),
  }),
  /**
   * An approval is answered by naming the exact option the provider offered,
   * so two persistent grants sharing one kind stay distinguishable. `decision`
   * is the older, coarser vocabulary, still accepted while adapters migrate.
   */
  z
    .object({
      type: z.literal('approval.respond'),
      sessionId: z.string(),
      approvalId: z.string(),
      expectedTurnId: z.string().min(1).optional(),
      optionId: z.string().min(1).optional(),
      decision: z.enum(['allow', 'deny', 'always-allow']).optional(),
    })
    .superRefine((value, ctx) => {
      if (value.optionId === undefined && value.decision === undefined) {
        ctx.addIssue({ code: 'custom', message: 'optionId or decision required' })
      }
    }),
  z.object({
    type: z.literal('input.respond'),
    sessionId: z.string(),
    inputId: z.string(),
    value: z.string(),
    /** Coordination answers must not cross into a later turn reusing the same input id. */
    expectedTurnId: z.string().min(1).optional(),
  }),
  z.object({
    type: z.literal('checkpoint.revert'),
    sessionId: z.string(),
    turnId: z.string(),
  }),
  z.object({
    /** Aria and the project sessions it launched; a running turn keeps its original provider. */
    type: z.literal('session.provider.switch'),
    sessionId: z.string(),
    driverKind: driverKindSchema,
    modelId: z.string().nullable(),
    effort: z.string().min(1).nullable(),
  }),
  z.object({
    /** Starts the provider's conversation over from Ari's own history; the messages stay. */
    type: z.literal('session.provider.restart'),
    sessionId: z.string(),
  }),
  z.object({
    type: z.literal('session.update'),
    sessionId: z.string(),
    driverKind: driverKindSchema.optional(),
    modelId: z.string().nullable().optional(),
    permissionMode: permissionModeSchema.optional(),
    effort: z.string().min(1).nullable().optional(),
    speed: z.string().min(1).nullable().optional(),
    title: z.string().min(1).optional(),
    archived: z.boolean().optional(),
    pinned: z.boolean().optional(),
  }),
  z.object({
    type: z.literal('session.destroy'),
    sessionId: z.string(),
  }),
])
export type Command = z.infer<typeof commandSchema>

/** Timing captured from the serialized dispatch snapshot, before the accepted switch is written. */
export type ProviderSwitchTiming =
  { effective: 'ready'; afterTurnId: null } | { effective: 'next_turn'; afterTurnId: string }

/** Additive dispatch receipt; accepted provider switches include their exact active-turn fence. */
export interface CommandReceipt {
  accepted: boolean
  reason?: string
  switchTiming?: ProviderSwitchTiming
}

/** Unique key for idempotent command receipts. */
export function commandKey(command: Command): string {
  return `${command.type}:${'sessionId' in command ? command.sessionId : '-'}`
}
