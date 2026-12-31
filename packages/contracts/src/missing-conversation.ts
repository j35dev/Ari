/**
 * What Ari says when a provider no longer has a chat's saved conversation. The
 * words are shared so a chat can offer to start over next to the failure.
 */
export const CONVERSATION_MISSING_NOTICE =
  'The provider’s saved conversation was missing, so Ari continued from its own history.'

const MISSING = 'The provider’s saved conversation is missing'
const RESTART_FAILED = `${MISSING}, and a fresh one could not be started:`

export const CONVERSATION_MISSING_FAILURE = `${MISSING}. Start a fresh conversation to continue. Your messages stay here.`

/** A failure of the fresh conversation that was to replace the missing one. */
export function restartFailure(reason: string): string {
  return `${RESTART_FAILED} ${reason}`
}

/** Claude's own words, in chats that failed before Ari recovered by itself. */
const NATIVE = /\bno conversation found with session id\b/i

/**
 * Whether starting a fresh conversation is the way out of this failure. After
 * {@link restartFailure} it is not: that has been done, and a retry uses it.
 */
export function needsFreshConversation(error: string): boolean {
  return error.includes(MISSING) ? !error.includes(RESTART_FAILED) : NATIVE.test(error)
}

/** The failure without a provider's raw conversation id. */
export function readableFailure(error: string): string {
  return NATIVE.test(error) && !error.includes(MISSING) ? CONVERSATION_MISSING_FAILURE : error
}
