import { randomUUID } from 'node:crypto'
import type { RpcResults } from '@ari/contracts/rpc'
import { buildShellSpawnArgs } from '@ari/providers/spawn-cli'
import { createLogger } from '@ari/shared/logger'
import type { AccountSignIn } from './provider-accounts'
import type { TerminalService } from './terminal-service'

function spawnEnv(extra: Record<string, string>, pathEnv?: string): Record<string, string> {
  const env: Record<string, string> = {}
  for (const [name, value] of Object.entries(process.env)) {
    if (pathEnv !== undefined && name.toUpperCase() === 'PATH') continue
    if (typeof value === 'string') env[name] = value
  }
  if (pathEnv !== undefined) env.PATH = pathEnv
  for (const [name, value] of Object.entries(extra)) {
    if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) env[name] = value
  }
  return env
}

const log = createLogger('desktop:provider-setup')

/** Opens only the provider's own login, in a host-chosen home, before any project is trusted. */
export async function openProviderSetupTerminal(deps: {
  signIn: () => Promise<AccountSignIn | null>
  terminals: Pick<TerminalService, 'spawn' | 'kill'>
  homeDir: string
  platform: string
  pathEnv?: string
}): Promise<RpcResults['providers.setupTerminal']> {
  let id: string | null = null
  try {
    const login = await deps.signIn()
    if (login === null)
      return { ok: false, error: 'Install and enable this agent before signing in.' }
    id = `setup_${randomUUID()}`
    const env = spawnEnv(login.env, deps.pathEnv)
    // Windows scripts need a wrapper that runs just the login command and exits.
    const launch =
      deps.platform === 'win32' && !/\.(com|exe)$/i.test(login.command)
        ? buildShellSpawnArgs(login.command, login.args)
        : { file: login.command, args: login.args, windowsVerbatimArguments: false }
    const args = launch.windowsVerbatimArguments ? launch.args.join(' ') : launch.args
    deps.terminals.spawn(id, launch.file, args, deps.homeDir, env)
    return { ok: true, id, cwd: deps.homeDir, title: login.title }
  } catch (error) {
    if (id !== null) await deps.terminals.kill(id)
    log.warn('provider setup terminal failed', { error: String(error) })
    return {
      ok: false,
      error: 'Could not open sign-in. Check the agent installation and try again.',
    }
  }
}
