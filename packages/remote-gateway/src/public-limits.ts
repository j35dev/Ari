/**
 * What one listener on the public internet lets strangers cost it.
 *
 * Every request reaches the gateway from 127.0.0.1, because a tunnel is in
 * front of it, and the forwarded-for headers are whatever the visitor or the
 * tunnel wrote. So nothing here counts by address. A request is counted by the
 * unguessable id it names, a paired device's or an open invitation's, and
 * every request that names neither shares one budget. A flood of guesses then
 * empties the strangers' budget and leaves a paired phone's own untouched.
 */

/** Anonymous bodies are ids, a public key and a signature. */
export const PUBLIC_ANONYMOUS_BODY_BYTES = 8 * 1024
/** Anonymous bodies being received at once, so slow senders cannot hold every connection. */
const MAX_ANONYMOUS_BODIES = 32

interface Rule {
  burst: number
  perSecond: number
}
const STRANGERS: Rule = { burst: 30, perSecond: 1 }
/** A waiting phone polls for its answer, so an id that exists gets more room. */
const NAMED: Rule = { burst: 60, perSecond: 4 }
const MAX_BUCKETS = 512

export class PublicLimits {
  readonly #now: () => number
  readonly #buckets = new Map<string, { tokens: number; at: number }>()
  #bodies = 0

  constructor(now: () => number = Date.now) {
    this.#now = now
  }

  /** Spends one request. `subject` is an id the caller has checked exists, or null for a stranger. */
  allow(subject: string | null): boolean {
    const rule = subject === null ? STRANGERS : NAMED
    const key = subject ?? ''
    const now = this.#now()
    const bucket = this.#buckets.get(key)
    const tokens =
      bucket === undefined
        ? rule.burst
        : Math.min(
            rule.burst,
            bucket.tokens + (Math.max(0, now - bucket.at) / 1000) * rule.perSecond,
          )
    this.#buckets.delete(key)
    this.#buckets.set(key, { tokens: tokens < 1 ? tokens : tokens - 1, at: now })
    // Ids come and go with invitations; the least recently used is dropped first.
    while (this.#buckets.size > MAX_BUCKETS) {
      const oldest = this.#buckets.keys().next()
      if (oldest.done === true) break
      this.#buckets.delete(oldest.value)
    }
    return tokens >= 1
  }

  /** Reserves room to receive one anonymous body, or null when too many are arriving. */
  receive(): (() => void) | null {
    if (this.#bodies >= MAX_ANONYMOUS_BODIES) return null
    this.#bodies++
    let released = false
    return () => {
      if (released) return
      released = true
      this.#bodies--
    }
  }
}
