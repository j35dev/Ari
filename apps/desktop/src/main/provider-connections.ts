import type { DriverKind } from '@ari/contracts/common'
import { cliKindSchema } from '@ari/contracts/settings'
import type { Settings } from '@ari/contracts/settings'
import { describeTransport } from '@ari/providers/acp/launches'
import { detectDriver } from '@ari/providers/detector'
import { opencodeTransportLabel } from '@ari/providers/opencode/catalog'
import { resolveOpencodeTransport } from '@ari/providers/opencode/sdk'
import type { DetectEnvironment, Detection, ProviderTransport } from '@ari/providers/types'

const LABELS: Record<DriverKind, string> = {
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

export function driverLabelOf(kind: DriverKind): string {
  return LABELS[kind]
}

/**
 * Detects one provider the way the user set it up: turned off, pinned to a
 * path, or found on PATH. Everything in the main process that needs a
 * provider's binary goes through here, so a setting cannot be honoured by the
 * settings page and ignored by a model probe or a turn.
 */
export async function detectConnection(
  kind: DriverKind,
  env: DetectEnvironment,
  settings: Pick<Settings, 'providers' | 'ariCore'>,
  detect: typeof detectDriver = detectDriver,
  describe: (kind: DriverKind, binaryPath: string) => ProviderTransport = describeTransport,
): Promise<Detection> {
  const cli = cliKindSchema.safeParse(kind)
  // Ari Core has no connection block; its on/off switch lives beside it.
  const options = cli.success
    ? settings.providers[cli.data]
    : kind === 'ari-core'
      ? { enabled: settings.ariCore.enabled }
      : {}
  const detection = await detect(kind, env, options)
  if (detection.binaryPath === null) return detection
  if (kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp')
    return { ...detection, transport: { mode: 'cli', label: 'Claude Agent SDK', available: true } }
  if (
    kind === 'opencode' &&
    resolveOpencodeTransport(process.env['ARI_OPENCODE_TRANSPORT']) === 'sdk'
  )
    return {
      ...detection,
      transport: {
        mode: 'sdk',
        label: opencodeTransportLabel(detection.version, detection.binaryPath),
        available: true,
      },
    }
  // Described against the process environment, as the launch itself resolves.
  return { ...detection, transport: describe(kind, detection.binaryPath) }
}

/**
 * Why a turn on this provider cannot start, worded for the transcript, or null
 * when detection has nothing against it. `enabled` is the stored setting: it
 * is known at once, where the detection that would say the same may be
 * seconds away.
 */
export function unavailableReason(
  kind: DriverKind,
  detection: Detection | undefined,
  enabled = true,
): string | null {
  const name = LABELS[kind]
  if (!enabled || detection?.enabled === false) {
    return `${name} is turned off. Turn it on in Settings > Providers to use this session.`
  }
  if (detection?.transport?.available === false) {
    return `${name} cannot start: ${detection.transport.note ?? detection.transport.label}`
  }
  if (detection === undefined || detection.binaryPath !== null) return null
  if (detection.pathProblem !== undefined) {
    return `${name} cannot start from the path set in Settings > Providers: ${detection.pathProblem}`
  }
  return `${name} is not installed. Install it or set its path in Settings > Providers.`
}
