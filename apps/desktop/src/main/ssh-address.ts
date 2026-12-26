/** What `ssh://` may name: an alias or host, with an optional user and port. */
export interface SshAddress {
  /** `ssh://[user@]host[:port]`, exactly as saved. */
  origin: string
  host: string
  user?: string
  port?: number
}

// The first character keeps a name from being read as an option; the rest keeps
// shells, ssh_config tokens (`%h`) and URL parts out of it.
const ADDRESS =
  /^ssh:\/\/(?:([A-Za-z0-9_][A-Za-z0-9._-]{0,63})@)?([A-Za-z0-9][A-Za-z0-9._-]{0,252})(?::([1-9]\d{0,4}))?$/i

export function isSshAddress(address: string): boolean {
  return /^ssh:/i.test(address.trim())
}

export function parseSshAddress(address: string): SshAddress {
  const [, user, host, digits] = ADDRESS.exec(address.trim()) ?? []
  const port = digits === undefined ? undefined : Number(digits)
  if (host === undefined || (port !== undefined && port > 65_535))
    throw new Error(
      'Enter an SSH address like ssh://my-server or ssh://user@host:22, using only letters, digits, dots, dashes and underscores.',
    )
  return {
    // Aliases are case-sensitive in an SSH config, so the case is kept.
    origin: `ssh://${user === undefined ? '' : `${user}@`}${host}${port === undefined ? '' : `:${port}`}`,
    host,
    ...(user === undefined ? {} : { user }),
    ...(port === undefined ? {} : { port }),
  }
}

/** Constant text: nothing the user typed is ever part of the remote command. */
const REMOTE_CLI =
  'env ELECTRON_RUN_AS_NODE=1 /opt/Ari/ari /opt/Ari/resources/agent-cli/ari.cjs host'
export const REMOTE_BRIDGE = `${REMOTE_CLI} bridge`
export const REMOTE_PAIR = `${REMOTE_CLI} pair --json`

/**
 * Everything else, host key checking above all, is left to the user's own SSH
 * config. Command-line options win over that config, so these hold for any alias.
 */
export function sshArguments(address: SshAddress, command: string): string[] {
  const options = {
    BatchMode: 'yes',
    ConnectTimeout: '15',
    ConnectionAttempts: '1',
    ServerAliveInterval: '15',
    ServerAliveCountMax: '3',
    // Ari forwards nothing. A forward saved for this alias must not open again
    // here, and one that cannot be cleared must fail loudly.
    ClearAllForwardings: 'yes',
    ExitOnForwardFailure: 'yes',
    // The process has to end with Ari, so it never becomes a shared master.
    ControlMaster: 'no',
    RemoteCommand: 'none',
  }
  return [
    '-T',
    '-a',
    '-x',
    ...Object.entries(options).flatMap(([name, value]) => ['-o', `${name}=${value}`]),
    ...(address.user === undefined ? [] : ['-l', address.user]),
    ...(address.port === undefined ? [] : ['-p', String(address.port)]),
    '--',
    address.host,
    command,
  ]
}
