import type { ConnectionState } from '../../lib/session'

export interface Headline {
  /** The part that matters now. */
  loud: string
  /** The rest of the sentence, said quietly. */
  quiet: string | null
}

/** The state of everything on the computer, in one short line. */
export function headline(
  counts: { needsYou: number; working: number; sessions: number },
  connection: ConnectionState,
  computer: string,
): Headline {
  const { needsYou, working, sessions } = counts
  if (connection !== 'connected' && sessions === 0)
    return connection === 'connecting' || connection === 'reconnecting'
      ? { loud: `Reaching ${computer}`, quiet: null }
      : { loud: `Can’t reach ${computer}`, quiet: null }
  if (needsYou > 0)
    return {
      loud: `${needsYou} need${needsYou === 1 ? 's' : ''} you`,
      quiet: working > 0 ? `${working} working` : null,
    }
  if (working > 0) return { loud: `${working} working`, quiet: 'Nothing needs you' }
  if (sessions === 0) return { loud: 'Ready when you are', quiet: null }
  return { loud: 'All quiet', quiet: 'Nothing needs you' }
}
