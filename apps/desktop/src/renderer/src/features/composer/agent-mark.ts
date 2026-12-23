import type { DriverKind } from '@ari/contracts/common'

export { agentMark } from '@ari/ui/provider-logo'

const DRIVER_LABEL: Record<DriverKind, string> = {
  claude: 'Claude',
  codex: 'Codex',
  opencode: 'OpenCode',
  grok: 'Grok',
  pi: 'Pi',
  hermes: 'Hermes',
  qoder: 'Qoder',
  muse: 'Muse Code',
  antigravity: 'Antigravity',
  'ari-core': 'Ari Core',
}

/** Display name for a driver kind; unknown kinds keep their raw id. */
export function driverLabel(kind: string): string {
  return DRIVER_LABEL[kind as DriverKind] ?? kind
}

/** Map a picker group label back to a driver kind for the letter mark. */
export function kindFromGroup(group: string): string {
  const known = Object.entries(DRIVER_LABEL).find(([, label]) => label === group)
  if (known !== undefined) return known[0]
  return group.toLowerCase()
}
