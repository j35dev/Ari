import type { McpServer, SecretField } from '@ari/contracts/bots'
import type { McpServerConfig } from '@ari/ari-core/mcp-servers'
import type { AcpMcpServer } from '@ari/providers/acp/connection'
import type { SessionMcpServer } from '@ari/providers/driver'
import { isMissingSecrets } from './mcp-servers'

/** Stands for the bot's home folder in a local server's arguments and variables. */
export const BOT_HOME_TOKEN = '${BOT_HOME}'

/**
 * Launchers that npm installs as `.cmd` shims on Windows. A provider starts an
 * MCP server without a shell, and Windows cannot start a `.cmd` that way, so
 * these run through `cmd /c` there.
 */
const WINDOWS_SHIMS = new Set(['npx', 'npm', 'pnpm', 'pnpx', 'yarn', 'bunx'])

function secretValue(field: SecretField, value: string): string {
  return field.format === undefined ? value : field.format.replace('{value}', value)
}

/**
 * One saved server as a session should receive it, with its secrets put where
 * they belong, or null when it cannot run: turned off, or still waiting for a
 * required secret. A half-configured server would only fail inside the turn.
 */
export function resolveSessionServer(
  server: McpServer,
  secrets: Readonly<Record<string, string>>,
  context: { home: string; platform?: NodeJS.Platform },
): SessionMcpServer | null {
  if (!server.enabled || isMissingSecrets(server)) return null
  const placed: Record<string, string> = {}
  for (const field of server.secrets) {
    const value = secrets[field.key]
    if (value === undefined || value === '') {
      // The store said this one is set but it no longer decrypts: treat as missing.
      if (field.optional !== true) return null
      continue
    }
    placed[field.key] = secretValue(field, value)
  }
  const home = (text: string): string => text.split(BOT_HOME_TOKEN).join(context.home)
  if (server.transport.kind === 'http') {
    return {
      kind: 'http',
      name: server.name,
      url: server.transport.url,
      headers: { ...(server.transport.headers ?? {}), ...placed },
    }
  }
  const env = Object.fromEntries(
    Object.entries(server.transport.env ?? {}).map(([key, value]) => [key, home(value)]),
  )
  const args = server.transport.args.map(home)
  const shim =
    (context.platform ?? process.platform) === 'win32' &&
    WINDOWS_SHIMS.has(server.transport.command.toLowerCase())
  return {
    kind: 'stdio',
    name: server.name,
    command: shim ? 'cmd' : server.transport.command,
    args: shim ? ['/c', server.transport.command, ...args] : args,
    env: { ...env, ...placed },
  }
}

// ───────── per-transport shapes ─────────
// Each driver takes MCP servers in its own shape. These are the only places a
// resolved server is reshaped; none of them logs or stores what it is given.

type ClaudeStyleServer =
  | { type: 'stdio'; command: string; args: string[]; env: Record<string, string> }
  | { type: 'http'; url: string; headers: Record<string, string> }

/** The Claude Agent SDK and the Qoder SDK share this shape: a map keyed by server name. */
export function toSdkMcpServers(
  servers: readonly SessionMcpServer[] | undefined,
): Record<string, ClaudeStyleServer> {
  return Object.fromEntries(
    (servers ?? []).map((server) => [
      server.name,
      server.kind === 'http'
        ? { type: 'http' as const, url: server.url, headers: server.headers }
        : { type: 'stdio' as const, command: server.command, args: server.args, env: server.env },
    ]),
  )
}

/** ACP `session/new` entries. The connection drops remote ones for agents without HTTP MCP. */
export function toAcpMcpServers(servers: readonly SessionMcpServer[] | undefined): AcpMcpServer[] {
  const pairs = (record: Record<string, string>): { name: string; value: string }[] =>
    Object.entries(record).map(([name, value]) => ({ name, value }))
  return (servers ?? []).map((server) =>
    server.kind === 'http'
      ? { type: 'http', name: server.name, url: server.url, headers: pairs(server.headers) }
      : { name: server.name, command: server.command, args: server.args, env: pairs(server.env) },
  )
}

/**
 * Pi registers servers through Ari's bridge extension, which is only known to
 * take remote ones (the shape the in-app browser already uses). Local servers
 * are left out rather than sent in a shape Pi may not accept.
 */
export function toPiMcpServers(
  servers: readonly SessionMcpServer[] | undefined,
): Record<string, { url: string; headers: Record<string, string>; exposure: 'direct' }> {
  return Object.fromEntries(
    (servers ?? []).flatMap((server) =>
      server.kind === 'http'
        ? [[server.name, { url: server.url, headers: server.headers, exposure: 'direct' as const }]]
        : [],
    ),
  )
}

/** Ari Core mounts local servers only; it has no remote MCP client. */
export function toCoreMcpServers(servers: readonly SessionMcpServer[] | undefined): McpServerConfig[] {
  return (servers ?? []).flatMap((server) =>
    server.kind === 'stdio'
      ? [
          {
            id: `bot:${server.name}`,
            name: server.name,
            command: server.command,
            args: server.args,
            env: server.env,
            disabled: false,
          },
        ]
      : [],
  )
}
