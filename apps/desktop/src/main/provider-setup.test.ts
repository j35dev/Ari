// @vitest-environment node
import { describe, expect, it, vi } from 'vitest'
import type { AccountSignIn } from './provider-accounts'
import { openProviderSetupTerminal } from './provider-setup'

function setup() {
  return {
    signIn: vi.fn(async (): Promise<AccountSignIn> => ({
      title: 'Sign in',
      command: 'C:\\Agent Folder\\codex.cmd',
      args: ['login'],
      env: { CODEX_HOME: 'C:\\Account' },
    })),
    terminals: { spawn: vi.fn(), kill: vi.fn(async () => {}) },
    homeDir: 'C:\\Users\\person',
    platform: 'win32',
    pathEnv: 'C:\\Agent Tools',
  }
}

describe('provider setup terminal', () => {
  it('starts the native login in the host-selected home with literal quoting', async () => {
    const deps = setup()
    const result = await openProviderSetupTerminal(deps)
    expect(result).toMatchObject({ ok: true, cwd: deps.homeDir, title: 'Sign in' })
    if (!result.ok) throw new Error('expected setup terminal')
    expect(deps.terminals.spawn).toHaveBeenCalledWith(
      result.id,
      process.env['ComSpec'] ?? 'cmd.exe',
      '/d /s /c "C:\\Agent^ Folder\\codex.cmd ^"login^""',
      deps.homeDir,
      expect.objectContaining({ CODEX_HOME: 'C:\\Account', PATH: deps.pathEnv }),
    )
  })

  it('runs a native Claude binary directly with the selected account environment on Windows', async () => {
    const deps = setup()
    deps.signIn.mockResolvedValue({
      title: 'Work sign-in',
      command: 'C:\\Agent Folder\\claude.exe',
      args: ['auth', 'login'],
      env: { CLAUDE_CONFIG_DIR: 'C:\\Accounts\\work' },
    })
    const result = await openProviderSetupTerminal(deps)
    if (!result.ok) throw new Error('expected setup terminal')
    expect(deps.terminals.spawn).toHaveBeenCalledWith(
      result.id,
      'C:\\Agent Folder\\claude.exe',
      ['auth', 'login'],
      deps.homeDir,
      expect.objectContaining({ CLAUDE_CONFIG_DIR: 'C:\\Accounts\\work' }),
    )
  })

  it('never creates an unrestricted terminal when login is unavailable', async () => {
    const deps = setup()
    const result = await openProviderSetupTerminal({ ...deps, signIn: async () => null })
    expect(result.ok).toBe(false)
    expect(deps.terminals.spawn).not.toHaveBeenCalled()
  })

  it('disposes a half-created terminal on failure', async () => {
    const deps = setup()
    deps.terminals.spawn.mockImplementation(() => {
      throw new Error('pty exited')
    })
    let releaseCleanup!: () => void
    const cleanup = new Promise<void>((resolve) => {
      releaseCleanup = resolve
    })
    deps.terminals.kill.mockReturnValue(cleanup)
    let finished = false
    const result = openProviderSetupTerminal(deps).then((value) => {
      finished = true
      return value
    })
    await vi.waitFor(() => expect(deps.terminals.kill).toHaveBeenCalledOnce())
    expect(finished).toBe(false)
    releaseCleanup()
    expect((await result).ok).toBe(false)
    expect(deps.terminals.kill).toHaveBeenCalledOnce()
  })
})
