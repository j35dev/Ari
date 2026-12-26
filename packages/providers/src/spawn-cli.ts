import { spawn } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { basename, isAbsolute } from 'node:path'
import type { SpawnOptions, ChildProcessWithoutNullStreams } from 'node:child_process'
import type { Writable } from 'node:stream'
import { createLogger } from '@ari/shared/logger'
import type { AdapterSession } from './driver'
import { trackShellWrapper } from './teardown'

const log = createLogger('providers:spawn-cli')

/**
 * Windows CLI spawn support.
 *
 * Node refuses to spawn `.cmd`/`.bat` files directly without a shell (EINVAL,
 * a deliberate hardening), and `shell: true` would concatenate raw user text
 * into cmd.exe. Instead we wrap the invocation in cmd.exe ourselves with
 * explicit escaping — the algorithm is ported verbatim from cross-spawn v7
 * (MIT, moxystudio/node-cross-spawn), which is built on https://qntm.org/cmd.
 *
 * PowerShell scripts (`.ps1`, e.g. the Pi agent's Windows installer layout)
 * cannot run through cmd.exe at all, so they are spawned via
 * powershell.exe instead — argv stays literal, never re-parsed.
 */

// See http://www.robvanderwoude.com/escapechars.php
const metaCharsRegExp = /([()\][%!^"`<>&|;, *?])/g

/** npm-style cmd shims re-parse arguments through a second cmd layer. */
const isCmdShimRegExp = /node_modules[\\/]\.bin[\\/][^\\/]+\.cmd$/i

function isNpmCmdShim(binaryPath: string): boolean {
  if (!/\.cmd$/i.test(binaryPath)) return false
  try {
    const source = readFileSync(binaryPath, 'utf8')
    return (
      /%\*/.test(source) && /\bnode(?:\.exe)?\b/i.test(source) && /%(?:~dp0|dp0%)/i.test(source)
    )
  } catch {
    return false
  }
}

function escapeCommand(command: string): string {
  return command.replace(metaCharsRegExp, '^$1')
}

function escapeArgument(arg: string, doubleEscapeMetaChars: boolean): string {
  arg = `${arg}`

  // Sequence of backslashes followed by a double quote:
  // double up all the backslashes and escape the double quote.
  arg = arg.replace(/(\\*)"/g, '$1$1\\"')

  // Sequence of backslashes followed by the end of the string (which will
  // become a double quote later): double up all the backslashes.
  arg = arg.replace(/(\\*)$/, '$1$1')

  // Quote the whole thing.
  arg = `"${arg}"`

  // Escape meta chars.
  arg = arg.replace(metaCharsRegExp, '^$1')

  // When the target is a node_modules/.bin cmd shim, the metachar escaping is
  // interpreted once more by the shim's own cmd layer — escape twice.
  if (doubleEscapeMetaChars) {
    arg = arg.replace(metaCharsRegExp, '^$1')
  }

  return arg
}

/**
 * True when the binary is a PowerShell script: cmd.exe cannot execute it, so
 * it must go through powershell.exe rather than the cmd wrapper.
 */
export function isPowershellScript(binaryPath: string): boolean {
  return /\.ps1$/i.test(binaryPath)
}

/**
 * True when spawning this binary needs the cmd.exe wrapper on Windows
 * (anything that is not a native .com/.exe executable).
 */
export function needsWindowsShell(binaryPath: string): boolean {
  return process.platform === 'win32' && !/\.(?:com|exe)$/i.test(binaryPath)
}

/**
 * PowerShell script arguments stay literal. Piped stdin must bypass -File's
 * text pipeline, which decodes bytes and normalizes newlines in npm shims.
 */
export function buildPowershellSpawnArgs(
  binaryPath: string,
  args: string[],
  pipedStdin = false,
): { file: string; args: string[] } {
  if (pipedStdin || args.includes('-')) {
    // Windows PowerShell's -File parser rejects a standalone dash before the
    // script sees it. Splat literal strings so Codex's stdin marker survives.
    const literal = (value: string): string => `'${value.replaceAll("'", "''")}'`
    const command = `$ErrorActionPreference = 'Stop'; try { $LASTEXITCODE = $null; $cliArgs = @(${args.map(literal).join(', ')}); & ${literal(binaryPath)} @cliArgs; if ($null -eq $LASTEXITCODE) { exit 0 }; exit $LASTEXITCODE } catch { [Console]::Error.WriteLine($_); exit 1 }`
    return {
      file: 'powershell.exe',
      args: [
        '-NoProfile',
        '-NonInteractive',
        '-ExecutionPolicy',
        'Bypass',
        '-EncodedCommand',
        Buffer.from(command, 'utf16le').toString('base64'),
      ],
    }
  }
  return {
    file: 'powershell.exe',
    args: [
      '-NoProfile',
      '-NonInteractive',
      '-ExecutionPolicy',
      'Bypass',
      '-File',
      binaryPath,
      ...args,
    ],
  }
}

/**
 * Windows shell dispatch: `.ps1` goes through powershell.exe, everything
 * else needing a shell through the escaped cmd.exe wrapper. Callers that
 * branch on {@link needsWindowsShell} should use this instead of calling
 * {@link buildCmdSpawnArgs} directly, or a detected `.ps1` CLI will be
 * reported as installed and then fail on use. Pass the returned
 * `windowsVerbatimArguments` through: the cmd wrapper quotes its own command
 * line, while powershell.exe needs Node's normal quoting or a prompt with
 * spaces arrives as separate words.
 */
export function buildShellSpawnArgs(
  binaryPath: string,
  args: string[],
  pipedStdin = false,
): { file: string; args: string[]; windowsVerbatimArguments: boolean } {
  if (isPowershellScript(binaryPath)) {
    return {
      ...buildPowershellSpawnArgs(binaryPath, args, pipedStdin),
      windowsVerbatimArguments: false,
    }
  }
  return buildCmdSpawnArgs(binaryPath, args)
}

/**
 * Builds the argv for spawning via cmd.exe: ['/d', '/s', '/c', '"<escaped>"'].
 * The caller must pass `windowsVerbatimArguments: true`.
 */
export function buildCmdSpawnArgs(
  binaryPath: string,
  args: string[],
): { file: string; args: string[]; windowsVerbatimArguments: true } {
  const doubleEscapeMetaChars = isCmdShimRegExp.test(binaryPath)
  const shellCommand = [
    escapeCommand(binaryPath),
    ...args.map((a) => escapeArgument(a, doubleEscapeMetaChars)),
  ].join(' ')
  return {
    file: process.env['ComSpec'] ?? 'cmd.exe',
    args: ['/d', '/s', '/c', `"${shellCommand}"`],
    windowsVerbatimArguments: true,
  }
}

/** cmd.exe takes a shorter command line than Windows itself does. */
const CMD_LINE_LIMIT = 8_191

/**
 * The cmd.exe command line that starts a native Windows CLI, or null when it
 * has to be started directly.
 *
 * Windows blocks the thread that starts a process until it has checked the
 * executable: seconds, on every start, for some single-file CLIs (grok.exe,
 * qodercli.exe). On Ari's main thread that freezes the window and every
 * running session. cmd.exe starts in milliseconds and does the waiting in its
 * own process, and the CLI inherits the same pipes from it.
 *
 * Null wherever cmd.exe would start something else than was asked for.
 */
export function buildCmdLauncherArgs(
  binaryPath: string,
  args: string[],
  cwd: string | undefined,
): { file: string; args: string[] } | null {
  if (process.platform !== 'win32' || needsWindowsShell(binaryPath)) return null
  // Node starts at once, so there is no wait to move.
  if (/^node\.exe$/i.test(basename(binaryPath))) return null
  // cmd.exe runs in C:\Windows instead of a network folder.
  if (cwd !== undefined && /^[\\/]{2}/.test(cwd)) return null
  // It would hide the ENOENT of a missing file, and blame itself for a missing folder.
  if (!isAbsolute(binaryPath) || !existsSync(binaryPath)) return null
  if (cwd !== undefined && !existsSync(cwd)) return null
  // It expands these even inside quotes, and ends the command at a newline.
  if (/[%!"]/.test(binaryPath) || args.some((arg) => /[\r\n]/.test(arg))) return null
  // Quoted rather than caret-escaped: the CLI reads its own path from this line.
  const command = [`"${binaryPath}"`, ...args.map((arg) => escapeArgument(arg, false))].join(' ')
  const file = process.env['ComSpec'] ?? 'cmd.exe'
  if (file.length + command.length + 20 > CMD_LINE_LIMIT) return null
  return { file, args: ['/d', '/s', '/c', `"${command}"`] }
}

/** Only argv-only CLIs need to budget history against cmd.exe's length limit. */
export function argsWithWindowsHandoffBudget(
  binaryPath: string,
  session: AdapterSession,
  buildArgs: (session: AdapterSession) => string[],
): string[] {
  const original = buildArgs(session)
  const handoff = session.handoff
  if (!handoff || !needsWindowsShell(binaryPath) || isPowershellScript(binaryPath)) return original
  // Generated npm shims prepend node and script paths when expanding %*.
  const shimMargin = isNpmCmdShim(binaryPath) ? Math.max(512, binaryPath.length * 2 + 128) : 0
  const fits = (args: string[]): boolean => {
    const wrapped = buildCmdSpawnArgs(binaryPath, args)
    return wrapped.file.length + 1 + wrapped.args.join(' ').length <= CMD_LINE_LIMIT - shimMargin
  }
  if (fits(original)) return original
  const header = handoff.split('\n\n', 1)[0] ?? ''
  const argsAt = (budget: number): string[] => {
    const bodyChars = budget - header.length - 2
    const reduced = bodyChars > 0 ? `${header}\n\n${handoff.slice(-bodyChars)}` : ''
    const prompt = reduced
      ? session.prompt.replace(handoff, () => reduced)
      : session.prompt.replace(`${handoff}\n\n`, '').replace(handoff, '')
    return buildArgs({ ...session, prompt })
  }
  let low = 0
  let high = handoff.length
  let best = argsAt(0)
  // The user's prompt, preamble and live state are preserved. If they alone
  // exceed the limit, adding carried history must not make that worse.
  if (!fits(best)) return best
  while (low <= high) {
    const middle = Math.floor((low + high) / 2)
    const candidate = argsAt(middle)
    if (fits(candidate)) {
      best = candidate
      low = middle + 1
    } else high = middle - 1
  }
  return best
}

/**
 * Spawns an external CLI safely on every platform: direct argv elsewhere,
 * a fully-escaped cmd.exe wrapper for .cmd/.bat scripts on Windows, and
 * powershell.exe for .ps1 scripts — so arbitrary prompt text can
 * never be parsed as a command line.
 *
 * `PWD` follows `cwd`: Node leaves it at whatever shell started Ari, and some
 * CLIs (OpenCode) believe it over their real working directory.
 *
 * `launcher` is what {@link buildCmdLauncherArgs} answered for these arguments.
 *
 * Returns the non-null-stream shape every driver uses (callers pass pipe
 * stdio); the wrapped paths are cast to match since they spawn the same way.
 */
export function spawnCli(
  binaryPath: string,
  args: string[],
  spawnOptions: SpawnOptions,
  launcher: { file: string; args: string[] } | null = null,
): ChildProcessWithoutNullStreams {
  const options =
    spawnOptions.cwd === undefined
      ? spawnOptions
      : {
          ...spawnOptions,
          env: { ...(spawnOptions.env ?? process.env), PWD: String(spawnOptions.cwd) },
        }
  if (launcher === null && !needsWindowsShell(binaryPath)) {
    // Callers always pass pipe stdio; the non-null-stream overload applies.
    return spawn(binaryPath, args, options) as ChildProcessWithoutNullStreams
  }
  const stdin = Array.isArray(options.stdio) ? options.stdio[0] : options.stdio
  const pipedStdin = stdin == null || stdin === 'pipe' || stdin === 'overlapped'
  const wrapped = launcher
    ? { ...launcher, windowsVerbatimArguments: true }
    : buildShellSpawnArgs(binaryPath, args, pipedStdin)
  const child = spawn(wrapped.file, wrapped.args, {
    ...options,
    windowsVerbatimArguments: wrapped.windowsVerbatimArguments,
  }) as ChildProcessWithoutNullStreams
  // The real CLI is the wrapper's child: stop it with `teardownChild`, never a bare kill().
  trackShellWrapper(child)
  return child
}

/** One-shot CLIs read through EOF; no shell ever parses these prompt bytes. */
export function writeCliPrompt(stdin: Writable, prompt: string): void {
  // A CLI may exit for login or argument errors before accepting the prompt.
  // Its exit/stderr pump reports that failure; EPIPE must not crash the host.
  stdin.on('error', (error: Error) => log.debug('CLI stdin error', { message: error.message }))
  stdin.end(prompt, 'utf8')
}
