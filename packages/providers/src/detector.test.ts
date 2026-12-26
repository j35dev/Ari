import { existsSync } from 'node:fs'
import { mkdtemp, mkdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { delimiter, join, sep } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  checkBinaryPath,
  detectDriver,
  findBinaries,
  findBinary,
  findDesktopApp,
  forgetVersions,
  readAuthStatus,
  wellKnownDirs,
} from './detector'
import type { DetectEnvironment } from './types'

let dir: string

beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), 'ari-detector-'))
})

afterEach(async () => {
  await rm(dir, { recursive: true, force: true })
})

function makeEnv(overrides: Partial<DetectEnvironment> = {}): DetectEnvironment {
  return {
    platform: process.platform,
    pathEnv: '',
    homeDir: join(dir, 'home'),
    ...overrides,
  }
}

describe('findDesktopApp', () => {
  it('names the vendor app whose folder is on this computer, and nothing else', async () => {
    const localAppData = join(dir, 'localappdata')
    const env = makeEnv({ platform: 'win32', localAppData, appData: join(dir, 'roaming') })
    expect(findDesktopApp('claude', env)).toBeNull()
    expect(findDesktopApp('codex', env)).toBeNull()
    await mkdir(join(localAppData, 'AnthropicClaude'), { recursive: true })
    await mkdir(join(localAppData, 'Packages', 'OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0'), {
      recursive: true,
    })
    expect(findDesktopApp('claude', env)).toBe('Claude')
    expect(findDesktopApp('codex', env)).toBe('ChatGPT')
    expect(findDesktopApp('grok', env)).toBeNull()
  })

  it('travels with a detection whose CLI is missing', async () => {
    const localAppData = join(dir, 'localappdata')
    await mkdir(join(localAppData, 'AnthropicClaude'), { recursive: true })
    const row = await detectDriver('claude', makeEnv({ platform: 'win32', localAppData }))
    expect(row).toMatchObject({ installed: false, desktopApp: 'Claude' })
  })
})

describe('findBinary', () => {
  it('finds Codex where its own Windows installer puts it, before PATH is updated', async () => {
    const localAppData = join(dir, 'localappdata')
    const binDir = join(localAppData, 'Programs', 'OpenAI', 'Codex', 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'codex.exe'), '')
    expect(await findBinary('codex', makeEnv({ platform: 'win32', localAppData }))).toBe(
      join(binDir, 'codex.exe'),
    )
  })

  it('finds Antigravity in its Windows installer directory without confusing it with the IDE', async () => {
    const localAppData = join(dir, 'localappdata')
    const binDir = join(localAppData, 'agy', 'bin')
    const ideDir = join(dir, 'antigravity-ide')
    await mkdir(binDir, { recursive: true })
    await mkdir(ideDir, { recursive: true })
    await writeFileSafe(join(binDir, 'agy.exe'), '')
    await writeFileSafe(join(ideDir, 'antigravity.exe'), '')
    expect(
      await findBinary(
        'antigravity',
        makeEnv({ platform: 'win32', localAppData, pathEnv: ideDir }),
      ),
    ).toBe(join(binDir, 'agy.exe'))
  })

  it('finds the Antigravity CLI on a Unix PATH', async () => {
    const binDir = join(dir, 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'agy'), '')
    expect(await findBinary('antigravity', makeEnv({ platform: 'linux', pathEnv: binDir }))).toBe(
      join(binDir, 'agy'),
    )
  })

  it('finds Qoder native CLI installs beyond PATH and prefers them over the dispatcher', async () => {
    const homeDir = join(dir, 'home')
    const cliDir = join(homeDir, '.qoder', 'bin', 'qodercli')
    const entryDir = join(homeDir, '.qoder', 'entry')
    await mkdir(cliDir, { recursive: true })
    await mkdir(entryDir, { recursive: true })
    await writeFileSafe(join(cliDir, 'qodercli.exe'), '')
    await writeFileSafe(join(entryDir, 'qoder.cmd'), '')
    const env = makeEnv({ platform: 'win32', homeDir, pathEnv: entryDir })
    expect(await findBinaries('qoder', env)).toEqual([
      join(cliDir, 'qodercli.exe'),
      join(entryDir, 'qoder.cmd'),
    ])
  })

  it('does not mistake the Qoder IDE executable for the coding CLI', async () => {
    const binDir = join(dir, 'ide-bin')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'qoder.exe'), '')
    expect(await findBinary('qoder', makeEnv({ platform: 'win32', pathEnv: binDir }))).toBeNull()
  })

  it('finds native Muse launchers on Windows', async () => {
    const binDir = join(dir, 'muse-bin')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'muse.cmd'), '')
    expect(await findBinary('muse', makeEnv({ platform: 'win32', pathEnv: binDir }))).toBe(
      join(binDir, 'muse.cmd'),
    )
  })

  it('resolves a binary on PATH honoring extension priority', async () => {
    const binDir = join(dir, 'bin')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'claude'), '')
    // Pinned to posix: on win32 the bare name is not a runnable candidate at
    // all, which the cases below cover.
    const env: DetectEnvironment = { ...makeEnv(), platform: 'linux', pathEnv: binDir }
    expect(await findBinary('claude', env)).toBe(join(binDir, 'claude'))
  })

  it('searches well-known dirs when PATH misses', async () => {
    const install = join(dir, 'localappdata', 'Programs')
    await mkdir(install, { recursive: true })
    await writeFileSafe(join(install, 'codex.cmd'), '')
    const env: DetectEnvironment = {
      ...makeEnv(),
      platform: 'win32',
      localAppData: join(dir, 'localappdata'),
    }
    // PATH points at an empty dir so the well-known dir wins.
    const empty = join(dir, 'empty')
    await mkdir(empty, { recursive: true })
    const withPath: DetectEnvironment = { ...env, pathEnv: empty }
    expect(await findBinary('codex', withPath)).toBe(join(install, 'codex.cmd'))
  })

  it('prefers runnable .exe/.cmd over the extensionless npm shim on win32', async () => {
    const npmDir = join(dir, 'npm')
    await mkdir(npmDir, { recursive: true })
    await writeFileSafe(join(npmDir, 'opencode'), '')
    await writeFileSafe(join(npmDir, 'opencode.cmd'), '')
    const env: DetectEnvironment = { ...makeEnv(), pathEnv: npmDir }
    expect(await findBinary('opencode', { ...env, platform: 'win32' })).toBe(
      join(npmDir, 'opencode.cmd'),
    )
    await writeFileSafe(join(npmDir, 'opencode.exe'), '')
    expect(await findBinary('opencode', { ...env, platform: 'win32' })).toBe(
      join(npmDir, 'opencode.exe'),
    )
    expect(await findBinary('opencode', { ...env, platform: 'linux' })).toBe(
      join(npmDir, 'opencode'),
    )
  })

  it('skips a bare shim in an earlier PATH entry for a runnable one later', async () => {
    // The scan is directory-first, so ranking extensions inside a directory is
    // not enough: an unrunnable bare shim earlier on PATH would end the search
    // before the .cmd that actually works is ever reached.
    const stale = join(dir, 'stale')
    const npmDir = join(dir, 'npm-later')
    await mkdir(stale, { recursive: true })
    await mkdir(npmDir, { recursive: true })
    await writeFileSafe(join(stale, 'opencode'), '')
    await writeFileSafe(join(npmDir, 'opencode.cmd'), '')
    const env: DetectEnvironment = {
      ...makeEnv(),
      platform: 'win32',
      pathEnv: [stale, npmDir].join(delimiter),
    }
    expect(await findBinary('opencode', env)).toBe(join(npmDir, 'opencode.cmd'))
  })

  it('finds nothing on win32 when only the bare shim exists', async () => {
    // Honest over hopeful: reporting a path Windows cannot spawn produced a
    // provider that looked installed and failed on use.
    const npmDir = join(dir, 'bare-only')
    await mkdir(npmDir, { recursive: true })
    await writeFileSafe(join(npmDir, 'opencode'), '')
    expect(
      await findBinary('opencode', { ...makeEnv(), platform: 'win32', pathEnv: npmDir }),
    ).toBeNull()
  })

  it('finds a .ps1 script on win32 when nothing runnable precedes it', async () => {
    // The Pi agent's Windows installer lays down pi.ps1 next to pi.cmd; a
    // machine with only the script must still detect the provider, since
    // spawnCli runs it through powershell.exe -File.
    const binDir = join(dir, 'ps1-only')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'pi.ps1'), '')
    expect(await findBinary('pi', { ...makeEnv(), platform: 'win32', pathEnv: binDir })).toBe(
      join(binDir, 'pi.ps1'),
    )
  })

  it('prefers .exe over .cmd over .ps1 on win32', async () => {
    const binDir = join(dir, 'ps1-rank')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, 'pi.ps1'), '')
    await writeFileSafe(join(binDir, 'pi.cmd'), '')
    const env = { ...makeEnv(), platform: 'win32' as const, pathEnv: binDir }
    expect(await findBinary('pi', env)).toBe(join(binDir, 'pi.cmd'))
    await writeFileSafe(join(binDir, 'pi.exe'), '')
    expect(await findBinary('pi', env)).toBe(join(binDir, 'pi.exe'))
  })

  it('returns null for missing binaries and for ari-core', async () => {
    expect(await findBinary('hermes', makeEnv())).toBeNull()
    expect(await findBinary('ari-core', makeEnv())).toBeNull()
  })

  it('ignores a directory named like the binary', async () => {
    // A project folder called `codex` on PATH used to be reported as an
    // installed CLI, which put a fully-populated Codex rail in the picker.
    const binDir = join(dir, 'phantom')
    await mkdir(join(binDir, 'codex'), { recursive: true })
    expect(await findBinary('codex', { ...makeEnv(), pathEnv: binDir })).toBeNull()
  })

  it('prefers a real file over a same-named directory earlier on PATH', async () => {
    const early = join(dir, 'early')
    const later = join(dir, 'later')
    await mkdir(join(early, 'codex'), { recursive: true })
    await mkdir(later, { recursive: true })
    await writeFileSafe(join(later, 'codex'), '')
    // Pinned to posix: on win32 the bare name is not a runnable candidate.
    const env: DetectEnvironment = {
      ...makeEnv(),
      platform: 'linux',
      pathEnv: [early, later].join(delimiter),
    }
    expect(await findBinary('codex', env)).toBe(join(later, 'codex'))
  })

  it('skips a PATH entry that cannot be read rather than aborting the scan', async () => {
    // A PATH entry that is a file, not a directory: resolving a candidate
    // under it raises ENOTDIR instead of reporting that candidate missing,
    // so one unusable entry used to abort detection before the directories
    // after it were searched — hiding a provider that is installed.
    const notADir = join(dir, 'not-a-dir')
    await writeFileSafe(notADir, '')
    const later = join(dir, 'later-readable')
    await mkdir(later, { recursive: true })
    await writeFileSafe(join(later, 'codex'), '')
    // Pinned to posix so the later candidate is the bare name this case writes.
    const env: DetectEnvironment = {
      ...makeEnv(),
      platform: 'linux',
      pathEnv: [notADir, later].join(delimiter),
    }
    expect(await findBinary('codex', env)).toBe(join(later, 'codex'))
  })

  it('skips nonexistent well-known dirs without throwing', () => {
    const env: DetectEnvironment = { ...makeEnv(), homeDir: join(dir, 'nope') }
    const dirs = wellKnownDirs({ ...env, platform: 'linux' })
    // Host bin dirs (/usr/bin, /usr/local/bin) exist on CI; the missing
    // home-relative path must still be omitted, and the scan must not throw.
    expect(dirs).not.toContain(join(env.homeDir, '.local', 'bin'))
  })
})

describe('readAuthStatus for an account in a home of its own', () => {
  it('judges Claude by that home’s sign-in, not the default one’s', async () => {
    const home = join(dir, 'user')
    const account = join(dir, 'accounts', 'work')
    await mkdir(join(home, '.claude'), { recursive: true })
    await mkdir(account, { recursive: true })
    await writeFileSafe(join(home, '.claude', '.credentials.json'), '{}')
    // Claude writes this on first run, signed in or not.
    await writeFileSafe(join(account, '.claude.json'), '{}')
    const env = (extra: Record<string, string> = {}, platform: NodeJS.Platform = 'linux') => ({
      ...makeEnv(),
      platform,
      homeDir: home,
      separateAccount: true,
      vars: { CLAUDE_CONFIG_DIR: account, ...extra },
    })

    expect(readAuthStatus('claude', env())).toEqual({
      status: 'unauthenticated',
      reason: 'This account is not signed in.',
    })
    // The Keychain and a key in the environment are sign-ins no file shows.
    expect(readAuthStatus('claude', env({}, 'darwin')).status).toBe('unknown')
    expect(readAuthStatus('claude', env({ ANTHROPIC_API_KEY: 'k' })).status).toBe('unknown')

    // A home the user moved themselves may be authorised in ways no file shows.
    expect(readAuthStatus('claude', { ...env(), separateAccount: false }).status).toBe('unknown')

    await writeFileSafe(join(account, '.credentials.json'), '{}')
    expect(readAuthStatus('claude', env()).status).toBe('authenticated')
  })

  it('judges Codex by that home’s auth.json even though it shares config.toml', async () => {
    const home = join(dir, 'user')
    const account = join(dir, 'accounts', 'codex-work')
    await mkdir(join(home, '.codex'), { recursive: true })
    await mkdir(account, { recursive: true })
    await writeFileSafe(join(home, '.codex', 'auth.json'), '{}')
    await writeFileSafe(join(account, 'config.toml'), '')
    const env = {
      ...makeEnv(),
      homeDir: home,
      separateAccount: true,
      vars: { CODEX_HOME: account },
    }

    expect(readAuthStatus('codex', env).status).toBe('unauthenticated')
    // In a home the user moved themselves, config.toml can be the whole sign-in.
    expect(readAuthStatus('codex', { ...env, separateAccount: false }).status).toBe('authenticated')
    await writeFileSafe(join(account, 'auth.json'), '{}')
    expect(readAuthStatus('codex', env).status).toBe('authenticated')
  })
})

describe('readAuthStatus', () => {
  it('detects codex auth.json presence', async () => {
    const home = join(dir, 'home2')
    await mkdir(join(home, '.codex'), { recursive: true })
    await writeFileSafe(join(home, '.codex', 'auth.json'), '{"tokens":{}}')
    expect(readAuthStatus('codex', { ...makeEnv(), homeDir: home }).status).toBe('authenticated')
    expect(readAuthStatus('codex', { ...makeEnv(), homeDir: join(dir, 'none') }).status).toBe(
      'unauthenticated',
    )
  })

  it('detects claude credential files', async () => {
    const home = join(dir, 'home3')
    await mkdir(join(home, '.claude'), { recursive: true })
    await writeFileSafe(join(home, '.claude', '.credentials.json'), '{}')
    expect(readAuthStatus('claude', { ...makeEnv(), homeDir: home }).status).toBe('authenticated')
  })

  it('detects grok auth.json and config.toml', async () => {
    const home = join(dir, 'grok-auth')
    await mkdir(join(home, '.grok'), { recursive: true })
    await writeFileSafe(join(home, '.grok', 'auth.json'), '{}')
    expect(readAuthStatus('grok', { ...makeEnv(), homeDir: home }).status).toBe('authenticated')

    const tomlHome = join(dir, 'grok-toml')
    await mkdir(join(tomlHome, '.grok'), { recursive: true })
    await writeFileSafe(join(tomlHome, '.grok', 'config.toml'), '')
    expect(readAuthStatus('grok', { ...makeEnv(), homeDir: tomlHome }).status).toBe('authenticated')
  })

  it('accepts XAI_API_KEY for grok without any file', () => {
    const env = { ...makeEnv(), homeDir: join(dir, 'nowhere'), vars: { XAI_API_KEY: 'x' } }
    expect(readAuthStatus('grok', env).status).toBe('authenticated')
    expect(readAuthStatus('grok', { ...env, vars: { XAI_API_KEY: '' } }).status).toBe('unknown')
  })

  it('detects pi auth.json under the default agent dir', async () => {
    const home = join(dir, 'pi-home')
    await mkdir(join(home, '.pi', 'agent'), { recursive: true })
    await writeFileSafe(join(home, '.pi', 'agent', 'auth.json'), '{}')
    expect(readAuthStatus('pi', { ...makeEnv(), homeDir: home }).status).toBe('authenticated')
  })

  it('honors PI_CODING_AGENT_DIR over the default pi dir', async () => {
    const custom = join(dir, 'pi-custom')
    await mkdir(custom, { recursive: true })
    await writeFileSafe(join(custom, 'auth.json'), '{}')
    const home = join(dir, 'pi-empty')
    await mkdir(join(home, '.pi', 'agent'), { recursive: true })
    const env = { ...makeEnv(), homeDir: home, vars: { PI_CODING_AGENT_DIR: custom } }
    expect(readAuthStatus('pi', env).status).toBe('authenticated')
    // Override points elsewhere: the default location is not consulted.
    await writeFileSafe(join(home, '.pi', 'agent', 'auth.json'), '{}')
    const missing = { ...env, vars: { PI_CODING_AGENT_DIR: join(dir, 'pi-void') } }
    expect(readAuthStatus('pi', missing).status).toBe('unknown')
  })

  it('resolves hermes auth per platform and honors HERMES_HOME', async () => {
    const localAppData = join(dir, 'lad')
    await mkdir(join(localAppData, 'hermes'), { recursive: true })
    await writeFileSafe(join(localAppData, 'hermes', 'auth.json'), '{}')
    expect(readAuthStatus('hermes', { ...makeEnv(), platform: 'win32', localAppData }).status).toBe(
      'authenticated',
    )

    const posixHome = join(dir, 'hermes-posix')
    await mkdir(join(posixHome, '.hermes'), { recursive: true })
    await writeFileSafe(join(posixHome, '.hermes', 'auth.json'), '{}')
    expect(
      readAuthStatus('hermes', { ...makeEnv(), platform: 'linux', homeDir: posixHome }).status,
    ).toBe('authenticated')

    const override = join(dir, 'hermes-override')
    await mkdir(override, { recursive: true })
    await writeFileSafe(join(override, 'auth.json'), '{}')
    expect(
      readAuthStatus('hermes', {
        ...makeEnv(),
        platform: 'linux',
        homeDir: join(dir, 'no-home'),
        vars: { HERMES_HOME: override },
      }).status,
    ).toBe('authenticated')
  })

  it('returns unknown with an honest reason when nothing resolves', () => {
    for (const kind of ['grok', 'pi', 'hermes'] as const) {
      const probe = readAuthStatus(kind, { ...makeEnv(), homeDir: join(dir, 'void') })
      expect(probe.status).toBe('unknown')
      expect(probe.reason).toBeTruthy()
    }
  })
})

describe('detectDriver', () => {
  it('reports a missing binary as not installed and never unauthenticated', async () => {
    const empty = join(dir, 'empty-path')
    await mkdir(empty, { recursive: true })
    const detection = await detectDriver('hermes', { ...makeEnv(), pathEnv: empty })
    expect(detection.installed).toBe(false)
    expect(detection.binaryPath).toBeNull()
    expect(detection.authStatus).toBe('unknown')
    expect(detection.authStatus).not.toBe('unauthenticated')
    expect(detection.authReason).toBeTruthy()
  })

  it('does not report a directory named like a binary as installed', async () => {
    const binDir = join(dir, 'phantom-driver')
    await mkdir(join(binDir, 'codex'), { recursive: true })
    const detection = await detectDriver('codex', { ...makeEnv(), pathEnv: binDir })
    expect(detection.installed).toBe(false)
    expect(detection.binaryPath).toBeNull()
    expect(detection.authStatus).toBe('unknown')
  })

  it('treats ari-core as installed and authenticated', async () => {
    const detection = await detectDriver('ari-core', makeEnv())
    expect(detection.installed).toBe(true)
    expect(detection.authStatus).toBe('authenticated')
  })

  it('reports a provider that is turned off as absent without running it', async () => {
    const binDir = join(dir, 'off')
    await mkdir(binDir, { recursive: true })
    // Leaves a file behind if anything starts it.
    const ran = join(binDir, 'ran.txt')
    await writeExecutable(
      join(binDir, cliName('codex')),
      process.platform === 'win32'
        ? '@echo ran > "%~dp0ran.txt"'
        : '#!/bin/sh\necho ran > "$(dirname "$0")/ran.txt"\n',
    )
    const detection = await detectDriver(
      'codex',
      { ...makeEnv(), pathEnv: binDir },
      { enabled: false },
    )
    expect(detection).toMatchObject({
      enabled: false,
      installed: false,
      binaryPath: null,
      version: null,
      authStatus: 'unknown',
    })
    // Still listed, so the settings page can show where it is.
    expect(detection.candidates?.[0]).toBe(join(binDir, cliName('codex')))
    expect(existsSync(ran)).toBe(false)

    // The same file does run once the provider is on, so the check above means something.
    await detectDriver('codex', { ...makeEnv(), pathEnv: binDir })
    expect(existsSync(ran)).toBe(true)
  })

  it('starts nothing when versions are not asked for', async () => {
    const binDir = join(dir, 'brief')
    await mkdir(binDir, { recursive: true })
    const mark = join(binDir, 'ran.txt')
    const script =
      process.platform === 'win32'
        ? `@echo off\r\necho ran>"${mark}"\r\necho codex-cli 9.9.9\r\n`
        : `#!/bin/sh\necho ran > "${mark}"\necho codex-cli 9.9.9\n`
    const binaryPath = join(binDir, cliName('codex'))
    await writeExecutable(binaryPath, script)
    const detection = await detectDriver('codex', makeEnv({ pathEnv: binDir }), {
      binaryPath,
      readVersion: false,
    })
    expect(detection).toMatchObject({ installed: true, binaryPath, version: null })
    expect(detection.pathProblem).toBeUndefined()
    expect(existsSync(mark)).toBe(false)
  })

  it('reads a version once per binary and again only when it changes or is forgotten', async () => {
    const binDir = join(dir, 'versioned')
    await mkdir(binDir, { recursive: true })
    const cli = join(binDir, cliName('codex'))
    const runs = join(binDir, 'runs.txt')
    // Prints a version and leaves one line behind per run.
    const script = (version: string, padding = ''): string =>
      process.platform === 'win32'
        ? `@echo off\r\necho run>>"%~dp0runs.txt"\r\necho codex-cli ${version}\r\n${padding}`
        : `#!/bin/sh\necho run >> "$(dirname "$0")/runs.txt"\necho codex-cli ${version}\n${padding}`
    const count = async (): Promise<number> => {
      const { readFile } = await import('node:fs/promises')
      return existsSync(runs) ? (await readFile(runs, 'utf8')).trim().split(/\r?\n/).length : 0
    }
    await writeExecutable(cli, script('1.0.0'))
    const env = { ...makeEnv(), pathEnv: binDir }

    expect((await detectDriver('codex', env)).version).toBe('codex-cli 1.0.0')
    expect((await detectDriver('codex', env)).version).toBe('codex-cli 1.0.0')
    // Starting a CLI blocks Ari's main thread, so an unchanged binary is not run again.
    expect(await count()).toBe(1)

    // A new binary (an update replaced the file) is read again.
    await writeExecutable(cli, script('1.1.0', process.platform === 'win32' ? 'rem\r\n' : '#\n'))
    expect((await detectDriver('codex', env)).version).toBe('codex-cli 1.1.0')
    expect(await count()).toBe(2)

    // A launcher that stays the same while the install behind it changes is
    // read again when a rescan or an update's verification asks for it.
    forgetVersions(['codex'])
    await detectDriver('codex', env)
    expect(await count()).toBe(3)
  })

  it('uses the path the user chose over the one on PATH', async () => {
    const onPath = join(dir, 'on-path')
    const chosen = join(dir, 'chosen')
    await mkdir(onPath, { recursive: true })
    await mkdir(chosen, { recursive: true })
    await writeFileSafe(join(onPath, cliName('grok')), '')
    await writeExecutable(join(chosen, cliName('grok')))
    const detection = await detectDriver(
      'grok',
      { ...makeEnv(), pathEnv: onPath },
      { binaryPath: join(chosen, cliName('grok')) },
    )
    expect(detection).toMatchObject({
      enabled: true,
      installed: true,
      binaryPath: join(chosen, cliName('grok')),
      pathSource: 'custom',
    })
    expect(detection.candidates?.[0]).toBe(join(onPath, cliName('grok')))
    // An empty file answers nothing, which is worth saying about a chosen path.
    expect(detection.pathProblem).toMatch(/--version/)
  })

  it('refuses a chosen path that is wrong instead of falling back to PATH', async () => {
    const onPath = join(dir, 'fallback')
    await mkdir(onPath, { recursive: true })
    await writeFileSafe(join(onPath, cliName('claude')), '')
    const detection = await detectDriver(
      'claude',
      { ...makeEnv(), pathEnv: onPath },
      { binaryPath: join(dir, 'gone', cliName('claude')) },
    )
    expect(detection).toMatchObject({
      enabled: true,
      installed: false,
      binaryPath: null,
      pathSource: 'custom',
      pathProblem: 'No file exists at this path.',
    })
    expect(detection.candidates?.[0]).toBe(join(onPath, cliName('claude')))
  })

  it('marks a PATH result as found automatically', async () => {
    const binDir = join(dir, 'auto')
    await mkdir(binDir, { recursive: true })
    await writeFileSafe(join(binDir, cliName('pi')), '')
    const detection = await detectDriver('pi', { ...makeEnv(), pathEnv: binDir })
    expect(detection.pathSource).toBe('auto')
    expect(detection.pathProblem).toBeUndefined()
  })
})

describe('findBinaries', () => {
  it('lists every install in search order, one per directory', async () => {
    const native = join(dir, 'native')
    const npm = join(dir, 'npm')
    await mkdir(native, { recursive: true })
    await mkdir(npm, { recursive: true })
    await writeFileSafe(join(native, 'claude.exe'), '')
    await writeFileSafe(join(npm, 'claude.cmd'), '')
    await writeFileSafe(join(npm, 'claude.exe'), '')
    await writeFileSafe(join(npm, 'claude'), '')
    const env: DetectEnvironment = {
      ...makeEnv(),
      platform: 'win32',
      // Directories repeated, as real PATHs often have them. The second visit
      // to `npm` must not list the `.cmd` beside the `.exe` already found.
      pathEnv: [native, npm, native, npm, `${npm}${sep}`].join(delimiter),
    }
    expect(await findBinaries('claude', env)).toEqual([
      join(native, 'claude.exe'),
      join(npm, 'claude.exe'),
    ])
    expect(await findBinary('claude', env)).toBe(join(native, 'claude.exe'))
  })

  it('finds nothing for ari-core, which has no binary', async () => {
    expect(await findBinaries('ari-core', makeEnv())).toEqual([])
  })
})

describe('checkBinaryPath', () => {
  it('accepts an existing runnable file and strips pasted quotes', async () => {
    const file = join(dir, cliName('codex'))
    await writeExecutable(file)
    expect(checkBinaryPath(`"${file}"`, makeEnv())).toEqual({ ok: true, value: file })
    expect(checkBinaryPath(`  ${file}  `, makeEnv())).toEqual({ ok: true, value: file })
  })

  it('expands a leading ~ to the home directory', async () => {
    const home = join(dir, 'home')
    await mkdir(join(home, 'bin'), { recursive: true })
    await writeExecutable(join(home, 'bin', cliName('pi')))
    const expected = join(home, 'bin', cliName('pi'))
    expect(checkBinaryPath(`~/bin/${cliName('pi')}`, makeEnv())).toEqual({
      ok: true,
      value: expected,
    })
  })

  it('says what is wrong with a path it will not use', async () => {
    const folder = join(dir, 'a-folder')
    await mkdir(folder, { recursive: true })
    const reasonFor = (path: string): string => {
      const check = checkBinaryPath(path, makeEnv())
      return check.ok ? 'accepted' : check.error
    }
    expect(reasonFor('claude')).toBe('Enter the full path to the executable.')
    expect(reasonFor(join(dir, 'missing', cliName('claude')))).toBe('No file exists at this path.')
    expect(reasonFor(folder)).toBe('This is a folder. Choose the executable inside it.')
  })

  // The bare npm shim beside `claude.cmd` is the file a user is most likely to
  // pick by mistake. Needs a real Windows path to get past the absolute check.
  it.skipIf(process.platform !== 'win32')('rejects a file Windows cannot launch', async () => {
    const shim = join(dir, 'claude')
    await writeFileSafe(shim, '#!/bin/sh')
    expect(checkBinaryPath(shim, makeEnv())).toEqual({
      ok: false,
      error: 'Windows cannot run this file. Choose the .exe or .cmd version.',
    })
  })

  it.skipIf(process.platform === 'win32')('rejects a file without the execute bit', async () => {
    const file = join(dir, 'plain')
    await writeFileSafe(file, '')
    expect(checkBinaryPath(file, makeEnv())).toEqual({
      ok: false,
      error: 'This file is not executable.',
    })
  })
})

/** The name a CLI has on this platform; bare names are not runnable on Windows. */
function cliName(kind: string): string {
  return process.platform === 'win32' ? `${kind}.cmd` : kind
}

async function writeExecutable(path: string, content = ''): Promise<void> {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(path, content, { encoding: 'utf8', mode: 0o755 })
}

async function writeFileSafe(path: string, content: string): Promise<void> {
  const { writeFile } = await import('node:fs/promises')
  await writeFile(path, content, 'utf8')
}
