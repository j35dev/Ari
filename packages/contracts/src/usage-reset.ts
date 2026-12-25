import { z } from 'zod'

/**
 * What a banked reset refills. `session` is the 5-hour limit, `fable` gives
 * back only what Fable used this week, `full` is both the 5-hour and weekly
 * limits, and `provider` is whatever limits the provider applies to itself.
 */
export const resetKindSchema = z.enum(['session', 'weekly', 'fable', 'full', 'provider'])
export type ResetKind = z.infer<typeof resetKindSchema>

/** One banked reset as a screen shows it; the ids that spend it are not here. */
export const bankedResetSchema = z.object({
  /** Epoch ms, or null when this reset has no reported expiry. */
  expiresAt: z.number().finite().nullable(),
  /** Omitted when the provider did not say what it refills. */
  kind: resetKindSchema.optional(),
  /** The provider's own name for it. */
  title: z.string().max(80).optional(),
  /** The one the provider spends first, when it says which. */
  next: z.literal(true).optional(),
  /** This very reset can be asked for. Absent where the provider picks for itself. */
  pick: z.literal(true).optional(),
})
export type BankedReset = z.infer<typeof bankedResetSchema>

/** Names one banked reset by what a screen shows of it, since its id stays on the desktop. */
export const resetChoiceSchema = z
  .object({ kind: resetKindSchema.optional(), expiresAt: z.number().finite().nullable() })
  .strict()
export type ResetChoice = z.infer<typeof resetChoiceSchema>
