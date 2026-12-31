/**
 * The provider no longer has the conversation a turn asked it to resume: its
 * transcript was cleaned up, or the user moved computers or accounts. Drivers
 * throw this from `create` only when nothing was sent to the provider, so the
 * same turn can run again in a fresh conversation. A driver that learns it from
 * its stream marks the `error` event with `reason: 'conversation-missing'`.
 */
export class ConversationMissingError extends Error {
  constructor(readonly ref: string) {
    super('The provider no longer has the saved conversation for this chat.')
    this.name = 'ConversationMissingError'
  }
}

const WORDS = [
  // Claude Code, Pi, Codex.
  /\bno (?:conversation|session|rollout) found (?:with|matching|for)\b/i,
  // ACP agents, OpenCode, Hermes, Codex: "Session not found: <id>", "thread <id> not found".
  /\b(?:session|conversation|thread)(?: (?:id )?["'\w-]+)? (?:was )?(?:not found|does not exist)\b/i,
  // Qoder.
  /\binvalid session identifier\b|\bhas no resumable content\b/i,
]
/** Sign-in failures can speak of a missing session too, and starting over cannot fix them. */
const SIGN_IN =
  /\b(?:log(?:ged)?[ -]?in|sign(?:ed)?[ -]?in|authenticat\w*|unauthori[sz]ed|credentials?|api key|token)\b/i

/** Whether a provider's own words say the resumed conversation is gone. */
export function saysConversationMissing(text: string): boolean {
  return WORDS.some((words) => words.test(text)) && !SIGN_IN.test(text)
}
