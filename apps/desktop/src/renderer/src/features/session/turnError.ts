import { needsFreshConversation } from '@ari/contracts/missing-conversation'

/**
 * Turns raw agent failure text into a short headline plus an actionable hint.
 * The engine already decodes the deep failure modes (npm exit codes, handshake
 * timeouts, ACP stalls) into legible prose; this layer pattern-matches that
 * prose into the few families users actually act on. Anything unmatched falls
 * through with no hint — the raw message is shown verbatim instead.
 */

export interface TurnErrorView {
  /** Short family headline, e.g. "Authentication required". */
  title: string
  /** What to do about it; null when the family has no canned advice. */
  hint: string | null
}

/** The family a usage or rate limit lands in; the banner offers to resume these at reset. */
export const THROTTLED_TITLE = 'Provider is throttling'

/** Ordered families — the first match wins. */
const PATTERNS: ReadonlyArray<
  readonly [RegExp | ((message: string) => boolean), string, string | null]
> = [
  [
    // Ari Core reports an over-long request in these words because the status
    // it arrives with (a plain 400) says nothing useful. Matched first: the
    // quoted endpoint body often also mentions tokens or limits.
    /longer than this model|context length|context window/i,
    'Conversation too long',
    'The transcript no longer fits the model’s context window — start a new session, or pick a model with a larger window in the model selector.',
  ],
  [
    // Ari Core's own transport prefix, matched before the families below so an
    // endpoint's quoted error body cannot relabel the failure — a gateway that
    // returns "invalid api key" inside a 500 is still a failing gateway, and a
    // real 401 carries its own status here.
    /endpoint error 5\d\d|endpoint stream interrupted/i,
    'Endpoint is failing',
    'The endpoint returned a server error after several retries — it or the provider behind it is down or overloaded. Retry, or switch endpoints in Settings › Endpoints.',
  ],
  [
    // Deliberately excludes the bare word "login": the ACP stall watchdog's
    // message ends "…may be wedged or waiting for login", and that is a stall
    // failure, not an auth one — matching it here used to relabel wedged
    // agents as "Authentication required" and send users to a terminal for
    // a login they did not need.
    /not authenticated|unauthorized|401|invalid api key|invalid apikey|api key|apikey|oauth|login flow|sign in/i,
    'Authentication required',
    'Run the agent’s login flow once in a terminal, then retry.',
  ],
  [
    /rate limit|429|quota|billing|credit|too many requests|overloaded|capacity|529|usage limit/i,
    THROTTLED_TITLE,
    'The provider is rate-limiting or out of quota — wait a moment or check your plan’s billing, then retry.',
  ],
  [
    /enoent|is not recognized|command not found|no such file|cannot find|spawn.*fail|not a valid win32/i,
    'Agent could not start',
    'The CLI may not be installed or is missing from PATH — install it and confirm it runs in a terminal, then retry.',
  ],
  [
    // "went silent" is the stall watchdog's exact phrasing; "waiting for
    // login" in its message must land here, not in the auth family above.
    /timed? ?out|no output within|went silent|stall|wedged|handshake|agent stopped responding/i,
    'Agent timed out',
    'The agent stopped responding. Retry to reconnect.',
  ],
  [
    /econnrefused|enotfound|econnreset|getaddrinfo|network|fetch failed/i,
    'Network error',
    'Ari could not reach the provider — check your connection or proxy settings, then retry.',
  ],
  [
    // Ari Core's own loop guards: the per-turn step ceiling and the
    // repeated-tool-call detector. Both stop a turn on purpose and keep the
    // transcript, so the fix is to continue, not to retry from scratch.
    /step limit|repeating the same tool call/i,
    'Turn stopped early',
    'Ari Core stopped the turn itself and kept everything it had done — send another message to carry on from there.',
  ],
  // Last, so a fresh conversation that failed for a reason above keeps that reason.
  [needsFreshConversation, 'Chat could not continue', null],
]

/**
 * Headline used when no family matched. Callers compare against it to avoid
 * printing it twice ("Turn failed — Turn failed."); the raw message is the
 * only real information in that case.
 */
export const UNCLASSIFIED_TITLE = 'Turn failed'

const FALLBACK: TurnErrorView = { title: UNCLASSIFIED_TITLE, hint: null }

/** Classifies one raw failure message into a headline + hint. */
export function classifyTurnError(message: string): TurnErrorView {
  for (const [pattern, title, hint] of PATTERNS) {
    if (typeof pattern === 'function' ? pattern(message) : pattern.test(message))
      return { title, hint }
  }
  return FALLBACK
}
