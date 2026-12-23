import type { ProviderAccountRow } from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { MAIN_AGENTS, usable, type CliAgent, type Detection } from './agent-catalog'

const log = createLogger('onboarding:account')

export type AgentAccount = NonNullable<ProviderAccountRow['identity']>

/** Agents that can say for themselves who they are signed in as. */
export function canSayAccount(kind: string): boolean {
  return MAIN_AGENTS.includes(kind as CliAgent)
}

/**
 * Who Claude or Codex says it runs as. Files on disk only hint at it (Claude's
 * installer writes a settings file before anyone has signed in), so setup asks
 * the program. Null when it could not say, which is not the same as signed out.
 */
export async function askAccount(kind: CliAgent, fresh: boolean): Promise<AgentAccount | null> {
  try {
    const result = await rpc.invoke('providers.accounts', { kind, fresh })
    return result.accounts.find((row) => row.active)?.identity ?? null
  } catch (error) {
    log.warn('account check failed', { kind, error })
    return null
  }
}

/** True when a first message would reach the agent, as far as anyone can tell without sending one. */
export function signedIn(
  detection: Detection | undefined,
  account: AgentAccount | null | undefined,
): boolean {
  if (detection === undefined || !usable(detection)) return false
  if (account != null) return account.signedIn
  return detection.authStatus === 'authenticated'
}
