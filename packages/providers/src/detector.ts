import { accessSync, constants, existsSync, statSync } from 'node:fs'
import type { Stats } from 'node:fs'
import { stat } from 'node:fs/promises'
import { basename, delimiter, join, posix, win32 } from 'node:path'
import type { DriverKind } from '@ari/contracts/common'
import { createLogger } from '@ari/shared/logger'
import { err, ok } from '@ari/shared/result'
import type { Result } from '@ari/shared/result'
import { realDetectEnvironment } from './types'
import type { AuthProbe, DetectEnvironment, Detection } from './types'
import { emptyListings, findInFolder } from './folder-search'
import { runCaptured } from './off-thread'
import { findOpencode2Binaries } from './opencode/version'

const log = createLogger('providers:detector')

/** CLI binary names to search for, in priority order. */
const BINARY_NAMES: Record<DriverKind, string[]> = {
  claude: ['claude', 'claude.cmd', 'claude.exe', 'claude.ps1'],
  codex: ['codex', 'codex.cmd', 'codex.exe', 'codex.ps1'],
  opencode: ['opencode', 'opencode.cmd', 'opencode.exe', 'opencode.ps1'],
  grok: ['grok', 'grok.cmd', 'grok.exe', 'grok.ps1'],
  pi: ['pi', 'pi.cmd', 'pi.exe', 'pi.ps1'],
  hermes: ['hermes', 'hermes.cmd', 'hermes.exe', 'hermes.ps1'],
  qoder: [
    'qodercli',
    'qodercli.exe',
    'qodercli.cmd',
    'qodercli.ps1',
    'qoder',
    'qoder.cmd',
    'qoder.ps1',
  ],
  muse: ['muse', 'muse.cmd', 'muse.exe', 'muse.ps1'],
  antigravity: ['agy', 'agy.exe', 'agy.cmd', 'agy.ps1'],
  'ari-core': [],
}

/** Extra well-known install locations beyond PATH (PLAN §8), there or not. */
function installDirs(env: DetectEnvironment): string[] {
  const dirs: string[] = [
    join(env.homeDir, '.local', 'bin'),
    join(env.homeDir, '.grok', 'bin'),
    join(env.homeDir, '.bun', 'bin'),
    join(env.homeDir, '.pi', 'agent', 'bin'),
    join(env.homeDir, '.opencode', 'bin'),
  ]
  if (env.platform === 'win32') {
    if (env.localAppData) {
      dirs.push(
        join(env.localAppData, 'Programs'),
        join(env.localAppData, 'Programs', 'npm'),
        join(env.localAppData, 'pnpm'),
        join(env.localAppData, 'hermes', 'bin'),
        // Codex's own installer. Its PATH entry only reaches processes started later.
        join(env.localAppData, 'Programs', 'OpenAI', 'Codex', 'bin'),
      )
    }
    if (env.appData) dirs.push(join(env.appData, 'npm'))
  } else {
    dirs.push(join(env.homeDir, '.local', 'bin'), '/usr/local/bin', '/opt/homebrew/bin', '/usr/bin')
  }
  return dirs
}

/** The well-known install locations that exist; missing ones are skipped silently. */
export function wellKnownDirs(env: DetectEnvironment): string[] {
  return installDirs(env).filter((d) => d.length > 0 && existsSync(d))
}

/**
 * Where the vendors' desktop apps live or keep their data, per kind. A person
 * who uses one has the account the matching CLI signs in with, so setup can
 * offer it. Existence only: nothing in these folders is ever opened.
 */
function desktopAppPaths(kind: DriverKind, env: DetectEnvironment): { app: string; path: string }[] {
  const at = (app: string, base: string | undefined, ...paths: string[][]) =>
    base ? paths.map((parts) => ({ app, path: join(base, ...parts) })) : []
  if (kind === 'claude') {
    if (env.platform === 'win32')
      return [
        ...at('Claude', env.localAppData, ['AnthropicClaude'], ['Packages', 'Claude_pzs8sxrjxfjjc']),
        ...at('Claude', env.appData, ['Claude']),
      ]
    if (env.platform === 'darwin')
      return [
        ...at('Claude', '/Applications', ['Claude.app']),
        ...at('Claude', env.homeDir, ['Applications', 'Claude.app']),
      ]
    return at('Claude', env.homeDir, ['.config', 'Claude'])
  }
  if (kind === 'codex') {
    if (env.platform === 'win32')
      return [
        ...at('Codex', env.localAppData, ['Packages', 'OpenAI.Codex_2p2nqsd0c76g0']),
        ...at('ChatGPT', env.localAppData, ['Packages', 'OpenAI.ChatGPT-Desktop_2p2nqsd0c76g0']),
      ]
    if (env.platform === 'darwin')
      return ['/Applications', join(env.homeDir, 'Applications')].flatMap((base) => [
        ...at('Codex', base, ['Codex.app']),
        ...at('ChatGPT', base, ['ChatGPT.app']),
      ])
  }
  return []
}

/** The vendor's desktop app for a kind, by the name on its icon; null when there is none. */
export function findDesktopApp(kind: DriverKind, env: DetectEnvironment): string | null {
  return desktopAppPaths(kind, env).find(({ path }) => existsSync(path))?.app ?? null
}

/** Sort key for runnable Windows candidates: native first, .ps1 last. */
function windowsExtensionRank(name: string): number {
  if (/\.exe$/i.test(name)) return 0
  if (/\.cmd$/i.test(name)) return 1
  return 2
}

/** Resolves a binary across PATH plus platform-specific install dirs. */
export async function findBinary(kind: DriverKind, env: DetectEnvironment): Promise<string | null> {
  return (await findBinaries(kind, env))[0] ?? null
}

/**
 * The environment for detecting several providers at once: they share one look
 * into each folder. Made anew for every round, since a round that reused the
 * last one's would miss what was installed in between.
 */
export function detectionRound(env: DetectEnvironment): DetectEnvironment {
  return { ...env, folders: emptyListings() }
}

/**
 * Every install of a CLI the search finds, the one Ari would use first. A
 * machine often holds two (a native installer's and an npm shim), and which
 * one wins depends on PATH order the user never chose.
 *
 * Runs on Ari's main thread, so nothing here may wait on the disk: a PATH
 * easily holds 60 folders, and one on a lost network drive takes 10 s to fail.
 * One folder at a time, which leaves the file threads Ari shares free.
 */
export async function findBinaries(kind: DriverKind, env: DetectEnvironment): Promise<string[]> {
  if (kind === 'ari-core') return []
  // npm drops an extensionless sh shim next to the .cmd one, and Windows cannot
  // spawn it (ENOENT). Dropping those candidates outright, rather than merely
  // ranking them last, is what matters: the search is directory-first, so a
  // bare shim in an earlier PATH entry would still beat a runnable .cmd in a
  // later one. Nothing is lost — a Windows executable needs its extension.
  // Native executables win over shell shims, and .cmd over .ps1 (powershell
  // startup costs a full runtime per spawn): the extension rank below is the
  // whole ordering, not insertion order, so appending a name never promotes it.
  const names =
    env.platform === 'win32'
      ? [...BINARY_NAMES[kind]]
          .filter((name) => /\.(?:exe|cmd|ps1)$/i.test(name))
          .sort((a, b) => windowsExtensionRank(a) - windowsExtensionRank(b))
      : BINARY_NAMES[kind]
  const searchDirs = [
    ...env.pathEnv.split(delimiter).filter((p) => p.length > 0),
    ...(kind === 'qoder'
      ? [
          join(env.homeDir, '.qoder', 'bin', 'qodercli'),
          join(env.homeDir, '.qoder', 'bin'),
          join(env.homeDir, '.qoder', 'entry'),
        ]
      : []),
    ...(kind === 'muse' && env.platform === 'win32' && env.localAppData
      ? [join(env.vars?.['MUSE_INSTALL_DIR'] ?? join(env.localAppData, 'Programs', 'muse'))]
      : []),
    ...(kind === 'antigravity' && env.platform === 'win32' && env.localAppData
      ? [join(env.localAppData, 'agy', 'bin')]
      : []),
    ...installDirs(env),
  ]
  const listings = env.folders ?? emptyListings()
  const found: string[] = []
  const searched = new Set<string>()
  for (const dir of searchDirs) {
    // PATH often names a directory twice (user and system halves overlap).
    const trimmed = dir.replace(/(?<=.)[\\/]+$/, '')
    const key = env.platform === 'win32' ? trimmed.toLowerCase() : trimmed
    if (searched.has(key)) continue
    searched.add(key)
    // One per directory: a `.exe` beside its own `.cmd` is the same install.
    const hit = await findInFolder(dir, names, listings)
    if (hit !== null) found.push(hit)
  }
  // OpenCode 2 is preferred when both generations are installed. Its `opencode2`
  // launcher is the unambiguous one, so those installs go first.
  if (kind === 'opencode') {
    const key = (path: string) => (env.platform === 'win32' ? path.toLowerCase() : path)
    const v2 = await findOpencode2Binaries(env, listings)
    const preferred = new Set(v2.map(key))
    return [...v2, ...found.filter((path) => !preferred.has(key(path)))]
  }
  // Qoder's IDE and coding CLI can both provide a `qoder` launcher. The
  // unambiguous coding CLI wins over a dispatcher; a user-pinned path still
  // wins in detectDriver. Do not discover the IDE's generic qoder.exe.
  return kind === 'qoder'
    ? found.sort(
        (a, b) =>
          Number(!/^qodercli(?:\.|$)/i.test(basename(a))) -
          Number(!/^qodercli(?:\.|$)/i.test(basename(b))),
      )
    : found
}

/**
 * Vets a CLI path the user typed before anything is launched from it. Says
 * what is wrong in terms the user can act on, since the alternative is a
 * provider that looks configured and fails on its first turn.
 */
export function checkBinaryPath(raw: string, env: DetectEnvironment): Result<string, string> {
  const unquoted = raw.trim().replace(/^(["'])(.*)\1$/, '$2')
  const path = /^~(?=$|[\\/])/.test(unquoted) ? join(env.homeDir, unquoted.slice(1)) : unquoted
  const paths = env.platform === 'win32' ? win32 : posix
  if (!paths.isAbsolute(path)) {
    return err('Enter the full path to the executable.')
  }
  let stats: Stats | undefined
  try {
    stats = statSync(path, { throwIfNoEntry: false })
  } catch {
    stats = undefined
  }
  if (stats === undefined) return err('No file exists at this path.')
  if (stats.isDirectory()) {
    return err('This is a folder. Choose the executable inside it.')
  }
  if (!stats.isFile()) return err('This path is not a file.')
  if (env.platform === 'win32') {
    if (!/\.(?:exe|com|cmd|bat)$/i.test(path)) {
      return err('Windows cannot run this file. Choose the .exe or .cmd version.')
    }
  } else {
    try {
      accessSync(path, constants.X_OK)
    } catch {
      return err('This file is not executable.')
    }
  }
  return ok(path)
}

/**
 * Probes `<binary> --version` off the main thread (see off-thread.ts). On
 * Windows, .cmd shims are executed through an escaped cmd.exe wrapper and .ps1
 * scripts through powershell.exe -File (direct spawn is refused with EINVAL on
 * Node >=20).
 */
// Large single-file CLIs (opencode.exe is ~180 MB) can take >5s to answer when
// every provider is probed concurrently at startup, so allow a generous window.
async function probeVersion(binaryPath: string, timeoutMs = 15000): Promise<string | null> {
  const result = await runCaptured(binaryPath, ['--version'], { timeoutMs })
  if (result === null) return null
  if (result.error !== undefined) {
    // macOS refuses a file that is not a real executable (ENOEXEC) by
    // throwing at spawn, where Linux and Windows report it as an `error` event.
    log.debug('version probe could not start', { binaryPath, error: result.error })
    return null
  }
  const stdout = result.stdout ?? ''
  if (result.code !== 0 && stdout.length === 0) {
    log.debug('version probe failed', { binaryPath, code: result.code })
    return null
  }
  const firstLine = stdout.split('\n')[0]?.trim()
  return firstLine ? firstLine : null
}

/** Reads one env var from the injected map, treating '' as unset. */
function envVar(env: DetectEnvironment, name: string): string | null {
  const raw = env.vars?.[name]
  return raw != null && raw.length > 0 ? raw : null
}

/** Ways Claude Code is authorised without a stored sign-in. */
const CLAUDE_KEYLESS_VARS = [
  'ANTHROPIC_API_KEY',
  'ANTHROPIC_AUTH_TOKEN',
  'CLAUDE_CODE_OAUTH_TOKEN',
  'CLAUDE_CODE_USE_BEDROCK',
  'CLAUDE_CODE_USE_VERTEX',
] as const

const authenticated: AuthProbe = { status: 'authenticated' }
const unauthenticated: AuthProbe = { status: 'unauthenticated' }

function unknownAuth(reason: string): AuthProbe {
  return { status: 'unknown', reason }
}

/**
 * Credential-store locations per kind. Existence only — Ari never opens these
 * files, never writes them, and never logs their contents.
 */
function authCandidates(kind: DriverKind, env: DetectEnvironment): string[] {
  switch (kind) {
    case 'claude': {
      // A relocated home (another account's) proves a sign-in only by its
      // credentials file: `.claude.json` appears there on first run regardless.
      const moved = envVar(env, 'CLAUDE_CONFIG_DIR')
      if (moved !== null) return [join(moved, '.credentials.json')]
      return [join(env.homeDir, '.claude', '.credentials.json'), join(env.homeDir, '.claude.json')]
    }
    case 'codex': {
      // Codex auths either via auth.json (ChatGPT/OpenAI login) or via a
      // config.toml provider block (custom routers/API keys). A home Ari set
      // up for another account shares the default one's config.toml, so only
      // its own auth.json says anything about it.
      const moved = envVar(env, 'CODEX_HOME')
      if (moved !== null) {
        return env.separateAccount === true
          ? [join(moved, 'auth.json')]
          : [join(moved, 'auth.json'), join(moved, 'config.toml')]
      }
      return [join(env.homeDir, '.codex', 'auth.json'), join(env.homeDir, '.codex', 'config.toml')]
    }
    case 'opencode':
      return env.platform === 'win32' && env.localAppData
        ? [join(env.localAppData, 'opencode', 'auth.json')]
        : [
            join(env.homeDir, '.local', 'share', 'opencode', 'auth.json'),
            join(env.homeDir, '.config', 'opencode', 'auth.json'),
          ]
    case 'grok':
      return [join(env.homeDir, '.grok', 'auth.json'), join(env.homeDir, '.grok', 'config.toml')]
    case 'pi': {
      // PI_CODING_AGENT_DIR relocates the whole agent dir, auth.json included.
      const agentDir = envVar(env, 'PI_CODING_AGENT_DIR') ?? join(env.homeDir, '.pi', 'agent')
      return [join(agentDir, 'auth.json')]
    }
    case 'hermes': {
      const home = envVar(env, 'HERMES_HOME')
      if (home) return [join(home, 'auth.json')]
      return env.platform === 'win32' && env.localAppData
        ? [join(env.localAppData, 'hermes', 'auth.json')]
        : [join(env.homeDir, '.hermes', 'auth.json')]
    }
    default:
      return []
  }
}

/**
 * Read-only auth probes against each CLI's own credential store (PLAN §4.1).
 * Ari never mutates these files and never performs OAuth itself. An `unknown`
 * verdict always carries a reason — it means "Ari cannot tell", not "logged
 * out", so a missing store is never reported as `unauthenticated` unless the
 * CLI has no other way to authenticate.
 */
export function readAuthStatus(kind: DriverKind, env: DetectEnvironment): AuthProbe {
  if (kind === 'ari-core') return authenticated
  if (kind === 'grok' && envVar(env, 'XAI_API_KEY') !== null) return authenticated
  if (kind === 'qoder' && envVar(env, 'QODER_PERSONAL_ACCESS_TOKEN') !== null) return authenticated
  const candidates = authCandidates(kind, env)
  if (candidates.some((c) => existsSync(c))) return authenticated
  switch (kind) {
    case 'codex':
      // Codex has no alternative credential source: neither file present means
      // `codex login` has genuinely never run.
      return unauthenticated
    case 'claude':
      // A home Ari set up for another account keeps its sign-in, off macOS,
      // in that one file, so its absence is an answer. On macOS it is in the
      // Keychain, and a key or cloud provider in the environment needs no file
      // at all. A home the user relocated themselves may be authorised by
      // means Ari cannot see, and stays unknown.
      if (
        env.separateAccount === true &&
        envVar(env, 'CLAUDE_CONFIG_DIR') !== null &&
        env.platform !== 'darwin' &&
        CLAUDE_KEYLESS_VARS.every((name) => envVar(env, name) === null)
      ) {
        return { status: 'unauthenticated', reason: 'This account is not signed in.' }
      }
      return unknownAuth(
        'No ~/.claude credentials file; Claude Code may be using a subscription session or ANTHROPIC_API_KEY.',
      )
    case 'opencode':
      return unknownAuth(
        'No opencode auth.json found; opencode can also read provider keys from the environment.',
      )
    case 'grok':
      return unknownAuth('No ~/.grok/auth.json or config.toml and XAI_API_KEY is unset.')
    case 'pi':
      return unknownAuth('No auth.json under the pi agent dir (override with PI_CODING_AGENT_DIR).')
    case 'hermes':
      return unknownAuth(
        'No hermes auth.json in the platform config dir (override with HERMES_HOME).',
      )
    case 'antigravity':
      return unknownAuth(
        'Antigravity manages its own sign-in. Use the live check or agy acp --login.',
      )
    default:
      return unknownAuth('Ari has no credential-store layout for this CLI.')
  }
}

/** How the user configured one provider; absent fields mean on, and found on PATH. */
export interface DetectOptions {
  enabled?: boolean
  binaryPath?: string
  /** False to go by files alone: no program is started, and the version stays unread. */
  readVersion?: boolean
}

/**
 * Versions already read, per kind and binary, with the file stamp they were
 * read from. Starting a process blocks the calling thread on Windows (some
 * single-file CLIs take seconds), and detection runs on Ari's main thread
 * every time the cache behind `providers.detect` expires. A version only
 * changes when the binary does, so it is read again only then, or when a
 * caller asks for fresh versions (a rescan, or verifying an update whose
 * launcher stays the same while the install behind it changes).
 */
const versions = new Map<string, { stamp: string; version: string }>()

/** Makes the next detection of `kinds` (or of every kind) read versions again. */
export function forgetVersions(kinds?: readonly DriverKind[]): void {
  if (kinds === undefined) {
    versions.clear()
    return
  }
  for (const key of [...versions.keys()])
    if (kinds.some((kind) => key.startsWith(`${kind}\0`))) versions.delete(key)
}

async function stampOf(path: string): Promise<string | null> {
  try {
    const info = await stat(path)
    return `${info.size}:${info.mtimeMs}`
  } catch {
    return null
  }
}

async function versionOf(kind: DriverKind, binaryPath: string): Promise<string | null> {
  const key = `${kind}\0${binaryPath}`
  const stamp = await stampOf(binaryPath)
  const known = versions.get(key)
  if (stamp !== null && known?.stamp === stamp) return known.version
  const version = await probeVersion(binaryPath)
  // An unanswered probe is not remembered: the next detection tries again.
  if (stamp !== null && version !== null) versions.set(key, { stamp, version })
  else versions.delete(key)
  return version
}

export async function detectDriver(
  kind: DriverKind,
  env: DetectEnvironment = realDetectEnvironment(),
  options: DetectOptions = {},
): Promise<Detection> {
  if (kind === 'ari-core') {
    return {
      kind,
      // The built-in harness has no binary to find, but the user can still
      // turn it off; consumers gate on this like any other provider.
      enabled: options.enabled !== false,
      installed: true,
      binaryPath: null,
      version: null,
      authStatus: 'authenticated',
    }
  }
  const candidates = await findBinaries(kind, env)
  // Reported as absent rather than merely flagged, so nothing that reads a
  // detection can launch, probe or offer a provider the user turned off.
  const desktopApp = findDesktopApp(kind, env)
  const app = desktopApp === null ? {} : { desktopApp }
  const absent = {
    kind,
    installed: false,
    binaryPath: null,
    version: null,
    candidates,
    ...app,
  } as const
  if (options.enabled === false) {
    return {
      ...absent,
      enabled: false,
      authStatus: 'unknown',
      authReason: 'Turned off in Settings.',
    }
  }
  const configured = options.binaryPath?.trim() ?? ''
  let binaryPath = candidates[0] ?? null
  if (configured.length > 0) {
    // A path that does not hold up is an error to show, never a reason to
    // quietly run a different install than the one the user named.
    const check = checkBinaryPath(configured, env)
    if (!check.ok) {
      return {
        ...absent,
        enabled: true,
        pathSource: 'custom',
        pathProblem: check.error,
        authStatus: 'unknown',
        authReason: 'Ari cannot check credentials until the CLI path is fixed.',
      }
    }
    binaryPath = check.value
  }
  if (!binaryPath) {
    // Install state and auth state are independent axes: with no binary there
    // is nothing to be logged out of, so the auth verdict is honestly unknown.
    return {
      ...absent,
      enabled: true,
      authStatus: 'unknown',
      authReason: 'Not installed - Ari cannot check credentials until the CLI is present.',
    }
  }
  const readVersion = options.readVersion !== false
  const version = readVersion ? await versionOf(kind, binaryPath) : null
  const probe = readAuthStatus(kind, env)
  const custom = configured.length > 0
  return {
    kind,
    enabled: true,
    installed: true,
    binaryPath,
    version,
    candidates,
    pathSource: custom ? 'custom' : 'auto',
    ...app,
    ...(custom && readVersion && version === null
      ? { pathProblem: 'This file did not answer --version, so it may not be the right CLI.' }
      : {}),
    authStatus: probe.status,
    ...(probe.reason === undefined ? {} : { authReason: probe.reason }),
  }
}

export async function detectAll(
  kinds: DriverKind[],
  env: DetectEnvironment = realDetectEnvironment(),
): Promise<Detection[]> {
  return Promise.all(kinds.map((kind) => detectDriver(kind, env)))
}
