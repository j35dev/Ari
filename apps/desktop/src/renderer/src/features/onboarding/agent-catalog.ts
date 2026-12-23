import type { DriverKind } from '@ari/contracts/common'
import type { RpcResults } from '@ari/contracts/rpc'
import { driverLabel } from '../composer/agent-mark'

export type Detection = RpcResults['providers.detect'][number]
export type CliAgent = Exclude<DriverKind, 'ari-core'>

/** What people call the thing they already use, which is not always the agent's own name. */
const PRODUCTS: Partial<Record<DriverKind, string>> = {
  claude: 'Claude',
  codex: 'ChatGPT or Codex',
}

/** The account each agent signs in with, and what it costs, said plainly. */
const ACCOUNTS: Partial<Record<DriverKind, string>> = {
  claude: 'Sign in with your Claude account. Needs a paid plan.',
  codex: 'Sign in with your ChatGPT account. The free plan works.',
  grok: 'Sign in with your xAI account.',
  opencode: 'Works with many model companies.',
  pi: 'Works with many model companies.',
  qoder: 'Sign in with your Qoder account.',
  hermes: 'Sign in with your Nous account.',
  muse: 'Sign in with your Meta account.',
  antigravity: 'Sign in with your Google account.',
}

/** Who makes the thing Ari downloads, for the line that says so before it happens. */
const MAKERS: Partial<Record<DriverKind, string>> = {
  claude: 'Anthropic',
  codex: 'OpenAI',
  grok: 'xAI',
}

/** The two the first question always offers. */
export const MAIN_AGENTS: readonly CliAgent[] = ['claude', 'codex']

/** Installable agents beyond the main two, most familiar first. */
export const OTHER_AGENTS: readonly CliAgent[] = ['grok', 'opencode', 'pi', 'qoder', 'antigravity']

/** Preference when several agents are ready: the order Ari picks in. */
const PREFERENCE: readonly DriverKind[] = ['claude', 'codex', 'opencode', 'grok', 'pi', 'qoder']

/** The program Ari runs: `Claude Code`. */
export function agentName(kind: string): string {
  if (kind === 'claude') return 'Claude Code'
  if (kind === 'ari-core') return 'Your key'
  return driverLabel(kind)
}

/** The product a person knows: `Claude`. `short` where a sentence needs one name. */
export function productName(kind: string, short = false): string {
  if (short && kind === 'codex') return 'ChatGPT'
  return PRODUCTS[kind as DriverKind] ?? agentName(kind)
}

export function agentAccount(kind: string): string {
  return ACCOUNTS[kind as DriverKind] ?? 'Signs in with its own account.'
}

export function agentMaker(kind: string): string | null {
  return MAKERS[kind as DriverKind] ?? null
}

/** Installed, switched on and reachable: an agent Ari can start a turn with. */
export function usable(detection: Detection | undefined): boolean {
  return (
    detection !== undefined &&
    detection.kind !== 'ari-core' &&
    detection.installed &&
    detection.enabled !== false &&
    detection.transport?.available !== false
  )
}

function preferenceOf(kind: string): number {
  const index = PREFERENCE.indexOf(kind as DriverKind)
  return index === -1 ? PREFERENCE.length : index
}

/** Usable agents, signed-in ones first, then by {@link PREFERENCE}. */
export function usableAgents(detections: readonly Detection[] | null): Detection[] {
  return (detections ?? [])
    .filter(usable)
    .sort(
      (a, b) =>
        Number(b.authStatus === 'authenticated') - Number(a.authStatus === 'authenticated') ||
        preferenceOf(a.kind) - preferenceOf(b.kind),
    )
}
