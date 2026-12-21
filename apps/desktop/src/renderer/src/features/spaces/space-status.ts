import type { SessionActivityPhase } from '../session/session-activity'
import { leaves } from '../split/split-layout'
import type { Space } from './spaces'

/** The mark a space tab shows: busy, needs the user, finished, or nothing in particular. */
export type SpaceStatus = 'working' | 'attention' | 'done' | null

/**
 * Folds a space's live sessions into one tab mark. "Attention" is kept for what
 * the user has to act on: a paused approval or an error. It outranks "done", a
 * finished turn nobody has read yet, because a background space quietly
 * finishing is worth a mark; both outrank "working". A space with nothing
 * notable on its panes gets no mark at all.
 */
export function spaceStatus(
  space: Space,
  phaseOf: (sessionId: string) => SessionActivityPhase | undefined,
): SpaceStatus {
  let working = false
  let done = false
  for (const leaf of leaves(space.layout.root)) {
    if (leaf.sessionId === null) continue
    const phase = phaseOf(leaf.sessionId)
    if (phase === 'paused' || phase === 'error') return 'attention'
    if (phase === 'done') done = true
    if (phase === 'working') working = true
  }
  if (done) return 'done'
  return working ? 'working' : null
}
