import { describe, expect, it } from 'vitest'
import { CodexDriver } from './codex-driver'

describe('codex app-server env', () => {
  it('threads session.runtimeEnv through CodexDriver', async () => {
    let seen: Record<string, string | undefined> | undefined
    const driver = new CodexDriver('codex', {
      probe: { supportsAppServer: () => Promise.resolve(true) },
      spawnAppServer: (_binary, _cwd, env) => {
        seen = env
        throw new Error('stop')
      },
      spawnLegacy: () => {
        throw new Error('legacy')
      },
    })
    await expect(
      driver.create({
        sessionId: 's',
        workspacePath: 'D:\\proj',
        prompt: 'hi',
        modelId: null,
        permissionMode: 'ask',
        resumeOf: null,
        runtimeEnv: { CODEX_HOME: 'D:\\home\\.codex' },
      }),
    ).rejects.toThrow('legacy')
    expect(seen).toEqual({ CODEX_HOME: 'D:\\home\\.codex' })
  })
})
