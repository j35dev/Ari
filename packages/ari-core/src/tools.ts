import { execFile } from 'node:child_process'
import { promises as fs } from 'node:fs'
import * as path from 'node:path'
import type { PermissionMode } from '@ari/contracts/common'
import { createLogger } from '@ari/shared/logger'
import { matchesAllowlist, type AllowRule } from './allowlist'
import { checkPermission } from './permissions'
import { resolveRipgrep, searchWithRipgrep } from './rg'
import { todoWriteTool } from './tools/todo'
import { GREP_MAX_LINE_CHARS, truncateHead, truncateTail } from './truncate'

const log = createLogger('ari-core:tools')

/**
 * Built-in tools for the Ari Core harness, named to match the tool vocabulary
 * frontier models are trained on (read/write/edit/grep/glob/bash). Every
 * path-touching tool is jailed to the workspace root; escapes are rejected,
 * never followed. Every result is size-capped so a single call can never
 * blow the context window.
 */

export interface ToolContext {
  workspacePath: string
  runtimeEnv?: Record<string, string | undefined>
  /**
   * Ari-side session id owning this turn. Tools with per-session side
   * effects (todo_write's plan file) scope their state by it so sibling
   * sessions sharing one workspace folder never see each other's state.
   */
  sessionId?: string
  /**
   * Session permission mode (`ask` | `allow-edits` | `full`). Bash and file
   * writes are gated by it — an absent mode is treated as `ask` (fail-closed).
   */
  permissionMode?: PermissionMode
  /**
   * Permission rules scoped per tool kind. When at least one rule exists for
   * a guarded tool (bash / write / edit), calls must match a rule to run.
   * Rules intersect with the permission mode: both must pass.
   */
  allowlist?: AllowRule[]
  /** Tool names cleared for the rest of the run via an `always-allow` decision. */
  approvedTools?: ReadonlySet<string>
  /**
   * Aborted when the user stops the turn. Bash stops its child
   * process; other tools may ignore it.
   */
  signal?: AbortSignal
  /**
   * Ripgrep binary for the grep tool: explicit path, `null` to force the JS
   * fallback, or absent to auto-detect on PATH.
   */
  rgPath?: string | null
  /**
   * Parks an `ask_user_question` call until the host answers. Absent in
   * headless unit tests that don't exercise that tool.
   */
  requestInput?: (request: {
    inputId: string
    prompt: string
    choicesJson: string
  }) => Promise<string>
}

/** One image a tool returns alongside its text, base64-encoded for the provider. */
export interface ToolImage {
  dataBase64: string
  mimeType: string
}

/** A tool result that is more than text; `text` is always what the model reads. */
export interface ToolOutput {
  text: string
  images?: ToolImage[]
}

export interface Tool {
  name: string
  description: string
  parameters: Record<string, unknown>
  /**
   * Declares the tool free of side effects, which lets the agent loop run it
   * concurrently with the other read-only calls in the same batch. The built-in
   * read/grep/glob/ls set it; anything mutating or external leaves it unset and
   * stays strictly ordered.
   */
  readOnly?: boolean
  execute(args: Record<string, unknown>, ctx: ToolContext): Promise<string | ToolOutput>
}

/** Resolves a user-supplied path inside the jail; throws on escape. */
async function jailed(ctx: ToolContext, input: unknown): Promise<string> {
  const rel = typeof input === 'string' ? input : ''
  const root = await fs.realpath(ctx.workspacePath)
  const resolved = path.resolve(root, rel)
  const contains = (target: string): boolean => {
    const relative = path.relative(root, target)
    return relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative)
  }
  if (!contains(resolved)) throw new Error(`path escapes workspace: ${rel}`)

  // A new file has no realpath yet; check its nearest existing ancestor
  // before mkdir/write can follow a directory link outside the workspace.
  let ancestor = resolved
  for (;;) {
    let real: string
    try {
      real = await fs.realpath(ancestor)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      const entry = await fs.lstat(ancestor).catch((statError: NodeJS.ErrnoException) => {
        if (statError.code !== 'ENOENT') throw statError
        return null
      })
      // A dangling link is not a missing path component we can safely create.
      if (entry !== null) throw error
      const parent = path.dirname(ancestor)
      if (parent === ancestor) throw error
      ancestor = parent
      continue
    }
    if (!contains(real)) throw new Error(`symlink escapes workspace: ${rel}`)
    return resolved
  }
}

function str(args: Record<string, unknown>, key: string): string {
  const v = args[key]
  return typeof v === 'string' ? v : ''
}

function num(args: Record<string, unknown>, key: string): number | undefined {
  const v = args[key]
  return typeof v === 'number' && Number.isFinite(v) ? v : undefined
}

/** Path-like args: models that never saw the schema often send `file`. */
function pathArg(args: Record<string, unknown>): string {
  return str(args, 'path') || str(args, 'file') || str(args, 'filepath') || str(args, 'filename')
}

const GUARDED_TOOLS = new Set(['bash', 'write', 'edit'])

/**
 * Throws when the call is not permitted: allowlist rules apply first, then
 * the permission mode (an explicit approval clears the mode gate only —
 * the allowlist still binds even approved calls).
 */
function assertAllowed(ctx: ToolContext, toolName: string, args: Record<string, unknown>): void {
  if (!GUARDED_TOOLS.has(toolName)) return
  const hasRules = (ctx.allowlist ?? []).some((r) => r.tool === toolName)
  if (hasRules && !matchesAllowlist(toolName, JSON.stringify(args), ctx.allowlist ?? [])) {
    throw new Error('blocked by permission allowlist')
  }
  if (ctx.approvedTools?.has(toolName)) return
  const decision = checkPermission(ctx.permissionMode, toolName)
  if (!decision.allowed) throw new Error(decision.reason)
}

// ---------------------------------------------------------------------------
// read
// ---------------------------------------------------------------------------

interface ReadArgs {
  path: string
  offset?: number
  limit?: number
}

/**
 * Reads a text file with pi-style pagination: 1-indexed `offset`, optional
 * `limit`, head-truncated to 2000 lines / 50KB, and an explicit
 * continuation footer so the model always knows how to read on. Every line is
 * prefixed with its 1-indexed file line number so the model can anchor edits
 * and pagination precisely instead of counting from unnumbered text.
 */
async function executeRead(args: ReadArgs, ctx: ToolContext): Promise<string> {
  const target = await jailed(ctx, args.path)
  const raw = await fs.readFile(target, 'utf8')
  // A trailing newline terminates the final line rather than opening an empty
  // one, so an unnumbered phantom line never pollutes the count or the output.
  const rawLines = raw.split('\n')
  const lastIndex = raw.endsWith('\n') ? rawLines.length - 1 : rawLines.length
  const start = Math.max(0, (args.offset ?? 1) - 1)
  if (raw.length === 0) return ''
  if (start >= lastIndex) {
    throw new Error(`offset ${args.offset} is beyond end of file (${lastIndex} lines)`)
  }
  const endIndex =
    args.limit !== undefined && args.limit > 0 ? Math.min(start + args.limit, lastIndex) : lastIndex
  const numbered = rawLines
    .slice(start, endIndex)
    .map((line, index) => `${start + index + 1}\t${line}`)
    .join('\n')
  const truncation = truncateHead(numbered)
  let text = truncation.content
  if (truncation.truncated) {
    const shown = start + truncation.outputLines
    text += `\n\n[Showing lines ${start + 1}-${shown} of ${lastIndex} total. Use offset=${shown + 1} to continue.]`
  } else if (args.limit !== undefined && endIndex < lastIndex) {
    text += `\n\n[${lastIndex - endIndex} more lines in file. Use offset=${endIndex + 1} to continue.]`
  }
  return text
}

// ---------------------------------------------------------------------------
// edit
// ---------------------------------------------------------------------------

interface SingleEdit {
  oldText: string
  newText: string
}

/** Accepts both the `edits[]` form and the legacy single oldString/newString. */
function parseEditArgs(args: Record<string, unknown>): { path: string; edits: SingleEdit[] } {
  const target = pathArg(args)
  const rawEdits = args['edits']
  const edits: SingleEdit[] = []
  if (Array.isArray(rawEdits)) {
    for (const entry of rawEdits) {
      if (typeof entry !== 'object' || entry === null) continue
      const record = entry as Record<string, unknown>
      edits.push({ oldText: str(record, 'oldText'), newText: str(record, 'newText') })
    }
  }
  if (edits.length === 0 && typeof args['oldString'] === 'string') {
    edits.push({ oldText: str(args, 'oldString'), newText: str(args, 'newString') })
  }
  return { path: target, edits }
}

/**
 * Exact-text replacement, pi-style: multiple disjoint edits in one call,
 * every `oldText` matched against the file as it stands after prior edits
 * and required to be unique. BOM and CRLF line endings are preserved.
 */
async function executeEdit(
  args: { path: string; edits: SingleEdit[] },
  ctx: ToolContext,
): Promise<string> {
  if (args.edits.length === 0) throw new Error('edit requires at least one {oldText, newText}')
  const target = await jailed(ctx, args.path)
  const raw = await fs.readFile(target, 'utf8')
  const bom = raw.startsWith('\uFEFF') ? '\uFEFF' : ''
  const content = bom !== '' ? raw.slice(1) : raw
  const crlf = content.includes('\r\n')
  let working = crlf ? content.replace(/\r\n/g, '\n') : content
  for (let i = 0; i < args.edits.length; i++) {
    const edit = args.edits[i] as SingleEdit
    const oldText = crlf ? edit.oldText.replace(/\r\n/g, '\n') : edit.oldText
    const newText = crlf ? edit.newText.replace(/\r\n/g, '\n') : edit.newText
    if (oldText.length === 0) throw new Error(`edits[${i}].oldText is empty`)
    const occurrences = working.split(oldText).length - 1
    if (occurrences === 0) {
      throw new Error(`edits[${i}].oldText not found in ${args.path}`)
    }
    if (occurrences > 1) {
      throw new Error(
        `edits[${i}].oldText matches ${occurrences} times in ${args.path}; it must be unique`,
      )
    }
    working = working.replace(oldText, newText)
  }
  const finalContent = bom + (crlf ? working.replace(/\n/g, '\r\n') : working)
  await fs.writeFile(target, finalContent, 'utf8')
  return `Applied ${args.edits.length} edit(s) to ${args.path}`
}

// ---------------------------------------------------------------------------
// grep / glob / ls
// ---------------------------------------------------------------------------

interface GrepArgs {
  pattern: string
  path?: string
  glob?: string
  ignoreCase?: boolean
  literal?: boolean
  limit?: number
}

const GREP_DEFAULT_LIMIT = 100

/** Searches file contents via ripgrep when available, JS walk otherwise. */
async function executeGrep(args: GrepArgs, ctx: ToolContext): Promise<string> {
  const pattern = args.pattern
  if (pattern.length === 0) throw new Error('grep requires a pattern')
  if (!args.literal) {
    // Validate the regex up front so the model gets a precise error instead
    // of a silent fallback-walk misbehaving on the same bad pattern.
    new RegExp(pattern)
  }
  const searchRoot =
    args.path === undefined || args.path === '' || args.path === '.'
      ? ctx.workspacePath
      : await jailed(ctx, args.path)
  const relative = (full: string): string =>
    path.relative(ctx.workspacePath, full).split(path.sep).join('/')
  const limit = Math.max(1, args.limit ?? GREP_DEFAULT_LIMIT)
  const matchLine = (line: string): string =>
    line.length > GREP_MAX_LINE_CHARS ? `${line.slice(0, GREP_MAX_LINE_CHARS)}…[truncated]` : line

  const rgPath = ctx.rgPath === undefined ? await resolveRipgrep() : ctx.rgPath
  if (rgPath) {
    try {
      return await searchWithRipgrep(rgPath, pattern, searchRoot, {
        glob: args.glob,
        ignoreCase: args.ignoreCase,
        literal: args.literal,
        maxMatches: limit,
        relativeTo: ctx.workspacePath,
      })
    } catch (e) {
      // ripgrep is an accelerator; a broken binary degrades to the walk.
      log.warn('ripgrep failed; falling back to JS grep', { error: String(e) })
    }
  }

  const flags = (args.ignoreCase ?? false) ? 'gi' : 'g'
  const regex =
    args.literal === true
      ? new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), flags)
      : new RegExp(pattern, flags)
  const out: string[] = []
  const walk = async (dir: string, depth: number): Promise<void> => {
    if (depth > 12 || out.length >= limit) return
    const entries = await fs.readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (out.length >= limit) return
      const full = path.join(dir, entry.name)
      if (entry.isDirectory()) {
        if (entry.name === 'node_modules' || entry.name.startsWith('.')) continue
        // Globs filter files, not directories — `*.ts` must still walk `src/`.
        await walk(full, depth + 1)
      } else if (entry.isFile()) {
        const rel = relative(full)
        if (args.glob !== undefined && !simpleGlobMatch(rel, args.glob)) continue
        try {
          const content = await fs.readFile(full, 'utf8')
          const lines = content.split('\n')
          for (let i = 0; i < lines.length && out.length < limit; i++) {
            regex.lastIndex = 0
            if (regex.test(lines[i] ?? '')) {
              out.push(`${rel}:${i + 1}:${matchLine((lines[i] ?? '').trim())}`)
            }
          }
        } catch {
          // binary or unreadable — skip
        }
      }
    }
  }
  await walk(searchRoot, 0)
  return out.join('\n') || '(no matches)'
}

/**
 * Tiny `*`-and-`**` glob matcher. A pattern with no slash is matched against
 * the basename only, matching ripgrep: `*.ts` hits `src/app.ts`.
 */
function simpleGlobMatch(candidate: string, pattern: string): boolean {
  const target = pattern.includes('/') ? candidate : (candidate.split('/').pop() ?? candidate)
  const re = pattern
    .replace(/[.+^${}()|[\]\\]/g, '\\$&')
    .replace(/\*\*/g, '\0')
    .replace(/\*/g, '[^/]*')
    .replace(/\0/g, '.*')
    .replace(/\?/g, '[^/]')
  return new RegExp(`^${re}$`).test(target)
}

const GLOB_MAX_RESULTS = 200

/** Lists workspace-relative paths matching a glob pattern. */
async function executeGlob(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const pattern = str(args, 'pattern')
  if (pattern.length === 0) throw new Error('glob requires a pattern')
  const rel = pathArg(args)
  const base = rel === '' || rel === '.' ? ctx.workspacePath : await jailed(ctx, rel)
  const { glob } = await import('node:fs/promises')
  const results: string[] = []
  for await (const entry of glob(pattern, { cwd: base })) {
    results.push(entry.split(path.sep).join('/'))
    if (results.length >= GLOB_MAX_RESULTS) break
  }
  if (results.length === 0) return '(no matches)'
  const suffix =
    results.length >= GLOB_MAX_RESULTS ? `\n[stopped at ${GLOB_MAX_RESULTS} results]` : ''
  return results.join('\n') + suffix
}

const LS_MAX_ENTRIES = 500

/** Lists one directory's entries; directories carry a trailing slash. */
async function executeLs(args: Record<string, unknown>, ctx: ToolContext): Promise<string> {
  const rel = pathArg(args) || '.'
  const target = await jailed(ctx, rel)
  const entries = await fs.readdir(target, { withFileTypes: true })
  entries.sort((a, b) => {
    const aDir = a.isDirectory() ? 0 : 1
    const bDir = b.isDirectory() ? 0 : 1
    return aDir !== bDir ? aDir - bDir : a.name.localeCompare(b.name)
  })
  const lines = entries
    .slice(0, LS_MAX_ENTRIES)
    .map((e) => (e.isDirectory() ? `${e.name}/` : e.name))
  if (lines.length === 0) return '(empty directory)'
  const suffix =
    entries.length > LS_MAX_ENTRIES ? `\n[${entries.length - LS_MAX_ENTRIES} more entries]` : ''
  return lines.join('\n') + suffix
}

// ---------------------------------------------------------------------------
// bash
// ---------------------------------------------------------------------------

interface BashArgs {
  command: string
  timeout?: number
}

const BASH_DEFAULT_TIMEOUT_SECONDS = 600
const BASH_MAX_TIMEOUT_SECONDS = 1_800

/**
 * Runs a shell command in the workspace. Output is tail-truncated (errors
 * live at the end), non-zero exit codes are reported explicitly instead of
 * being swallowed, and `timeout` is model-controlled within a hard cap.
 */
async function executeBash(args: BashArgs, ctx: ToolContext): Promise<string> {
  if (ctx.signal?.aborted === true) {
    return 'Stopped: the user stopped the turn before the command started.'
  }
  const requested = args.timeout ?? BASH_DEFAULT_TIMEOUT_SECONDS
  const timeoutMs = Math.min(Math.max(1, requested), BASH_MAX_TIMEOUT_SECONDS) * 1000
  const outcome = await new Promise<{
    text: string
    exitCode: number | null
    timedOut: boolean
    stopped: boolean
  }>((resolve) => {
    const command = args.command
    const windows = process.platform === 'win32'
    const shell = windows ? 'cmd.exe' : '/bin/sh'
    // Handed over as written: Node would escape inner quotes in a way cmd does not
    // read, so quoted words came apart.
    const shellArg = windows ? ['/d', '/s', '/c', `"${command}"`] : ['-c', command]
    execFile(
      shell,
      shellArg,
      {
        cwd: ctx.workspacePath,
        env: ctx.runtimeEnv,
        timeout: timeoutMs,
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true,
        windowsVerbatimArguments: windows,
        signal: ctx.signal,
      },
      (error, stdout, stderr) => {
        const raw = [stdout.toString(), stderr.toString()].filter(Boolean).join('\n')
        const truncation = truncateTail(raw)
        let text = truncation.content || '(no output)'
        if (truncation.truncated) {
          text += `\n\n[Showing lines ${truncation.firstLine}-${truncation.totalLines} of ${truncation.totalLines} (output truncated)]`
        }
        const stopped = ctx.signal?.aborted === true
        const timedOut = !stopped && error instanceof Error && error.killed === true
        const code =
          error && typeof (error as NodeJS.ErrnoException).code === 'number'
            ? ((error as NodeJS.ErrnoException).code as unknown as number)
            : timedOut || stopped
              ? null
              : error
                ? 1
                : 0
        resolve({ text, exitCode: error ? code : 0, timedOut, stopped })
      },
    )
  })
  let text = outcome.text
  if (outcome.stopped) {
    text += '\n\n[Command stopped because the user stopped the turn]'
  } else if (outcome.timedOut) {
    text += `\n\n[Command timed out after ${timeoutMs / 1000} seconds and was killed]`
  } else if (outcome.exitCode !== null && outcome.exitCode !== 0) {
    text += `\n\n[Command exited with code ${outcome.exitCode}]`
  }
  return text
}

export const BUILT_IN_TOOLS: Tool[] = [
  {
    name: 'read',
    readOnly: true,
    description:
      'Read the contents of a file. Output is capped at 2000 lines / 50KB and every line is prefixed with its 1-indexed file line number, so offsets and edit anchors are exact. Use offset (1-indexed) and limit for large files, and follow the continuation footer to read on. Prefer this over cat or sed.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, relative to the workspace (or absolute)' },
        offset: { type: 'number', description: 'Line number to start reading from (1-indexed)' },
        limit: { type: 'number', description: 'Maximum number of lines to read' },
      },
      required: ['path'],
    },
    execute: async (args, ctx) =>
      await executeRead(
        {
          path: pathArg(args),
          offset: num(args, 'offset'),
          limit: num(args, 'limit'),
        },
        ctx,
      ),
  },
  {
    name: 'write',
    description:
      'Create or overwrite a text file. Parent directories are created automatically. Prefer edit for modifying existing files.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, relative to the workspace (or absolute)' },
        content: { type: 'string', description: 'Full file contents to write' },
      },
      required: ['path', 'content'],
    },
    execute: async (args, ctx) => {
      assertAllowed(ctx, 'write', args)
      const rel = pathArg(args)
      const target = await jailed(ctx, rel)
      await fs.mkdir(path.dirname(target), { recursive: true })
      await fs.writeFile(target, str(args, 'content'), 'utf8')
      return `Wrote ${Buffer.byteLength(str(args, 'content'), 'utf8')} bytes to ${rel}`
    },
  },
  {
    name: 'edit',
    description:
      'Edit a file with exact text replacement. Pass edits: [{oldText, newText}]; each oldText must match exactly one region of the file. Combine multiple changes to one file into a single call. Keep oldText minimal but unique.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'File path, relative to the workspace (or absolute)' },
        edits: {
          type: 'array',
          description: 'One or more exact replacements, each matched uniquely against the file',
          items: {
            type: 'object',
            properties: {
              oldText: { type: 'string', description: 'Exact text to replace (must be unique)' },
              newText: { type: 'string', description: 'Replacement text' },
            },
            required: ['oldText', 'newText'],
          },
        },
        oldString: { type: 'string', description: 'Single-replacement form: text to replace' },
        newString: { type: 'string', description: 'Single-replacement form: replacement text' },
      },
      required: ['path'],
    },
    execute: async (args, ctx) => {
      assertAllowed(ctx, 'edit', args)
      return await executeEdit(parseEditArgs(args), ctx)
    },
  },
  {
    name: 'glob',
    readOnly: true,
    description:
      'List file paths matching a glob pattern (e.g. "src/**/*.ts"). Use grep to find content matches. Respects .gitignore via the filesystem walker.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Glob pattern, relative to the workspace' },
        path: { type: 'string', description: 'Optional subdirectory to search under' },
      },
      required: ['pattern'],
    },
    execute: async (args, ctx) => await executeGlob(args, ctx),
  },
  {
    name: 'grep',
    readOnly: true,
    description:
      'Search file contents with a regex. Returns path:line:text matches, capped at 100 by default. Supports a glob file filter, case-insensitive search, and literal (non-regex) matching. Respects .gitignore.',
    parameters: {
      type: 'object',
      properties: {
        pattern: { type: 'string', description: 'Regex pattern to search for' },
        path: {
          type: 'string',
          description: 'Directory or file to search (default: workspace root)',
        },
        glob: { type: 'string', description: "Filter files by glob, e.g. '*.ts'" },
        ignoreCase: { type: 'boolean', description: 'Case-insensitive search' },
        literal: {
          type: 'boolean',
          description: 'Treat the pattern as a literal string, not a regex',
        },
        limit: { type: 'number', description: 'Maximum number of matches (default 100)' },
      },
      required: ['pattern'],
    },
    execute: async (args, ctx) =>
      await executeGrep(
        {
          pattern: str(args, 'pattern'),
          path: pathArg(args) || undefined,
          glob: str(args, 'glob') || undefined,
          ignoreCase: args['ignoreCase'] === true,
          literal: args['literal'] === true,
          limit: num(args, 'limit'),
        },
        ctx,
      ),
  },
  {
    name: 'ls',
    readOnly: true,
    description:
      'List the entries of a directory. Directories carry a trailing slash. Use this to explore the workspace structure.',
    parameters: {
      type: 'object',
      properties: {
        path: { type: 'string', description: 'Directory to list (default: workspace root)' },
      },
      required: [],
    },
    execute: async (args, ctx) => await executeLs(args, ctx),
  },
  {
    name: 'bash',
    description:
      'Run a shell command in the workspace root. Output is capped (tail kept, where errors live); non-zero exits are reported. Optional timeout in seconds (default 600, max 1800).',
    parameters: {
      type: 'object',
      properties: {
        command: { type: 'string', description: 'Shell command to execute' },
        timeout: { type: 'number', description: 'Timeout in seconds (default 600, max 1800)' },
      },
      required: ['command'],
    },
    execute: async (args, ctx) => {
      assertAllowed(ctx, 'bash', args)
      return await executeBash(
        { command: str(args, 'command') || str(args, 'cmd'), timeout: num(args, 'timeout') },
        ctx,
      )
    },
  },
  {
    name: 'ask_user_question',
    description:
      'Ask the user one or more structured questions with selectable options. Always use this instead of posing multiple-choice questions in the message body. The user can pick a listed option or choose Other to type a custom answer.',
    parameters: {
      type: 'object',
      properties: {
        questions: {
          type: 'array',
          description: 'Questions to present (1-4). Each has a prompt and optional choices.',
          items: {
            type: 'object',
            properties: {
              question: { type: 'string', description: 'The question to ask' },
              header: { type: 'string', description: 'Short section title' },
              options: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    label: { type: 'string' },
                    description: { type: 'string' },
                  },
                  required: ['label'],
                },
              },
              multiSelect: {
                type: 'boolean',
                description: 'Allow more than one option to be selected',
              },
            },
            required: ['question'],
          },
        },
      },
      required: ['questions'],
    },
    execute: async (args, ctx) => {
      if (ctx.requestInput === undefined) {
        throw new Error('ask_user_question requires a host that can prompt the user')
      }
      const parsed = parseAskUserToolArgs(args)
      const value = await ctx.requestInput({
        inputId: 'direct',
        prompt: parsed.prompt,
        choicesJson: parsed.choicesJson,
      })
      return formatAskUserResult(parsed.questions, value)
    },
  },
  todoWriteTool,
]

/** Looks up a built-in tool by name. */
export function findTool(name: string): Tool | undefined {
  return BUILT_IN_TOOLS.find((t) => t.name === name)
}

export interface AskUserToolQuestion {
  id: string
  question: string
  header?: string
  options: { label: string; description?: string }[]
  multiSelect: boolean
}

export interface AskUserToolParsed {
  prompt: string
  choicesJson: string
  questions: AskUserToolQuestion[]
}

/** Projects tool args onto the questionnaire payload the QuestionPanel reads. */
export function parseAskUserToolArgs(args: Record<string, unknown>): AskUserToolParsed {
  const raw = args['questions']
  const questions: AskUserToolQuestion[] = []
  if (Array.isArray(raw)) {
    for (const [i, item] of raw.entries()) {
      if (typeof item === 'string' && item.trim().length > 0) {
        questions.push({ id: String(i), question: item.trim(), options: [], multiSelect: false })
        continue
      }
      if (item === null || typeof item !== 'object') continue
      const obj = item as Record<string, unknown>
      const question =
        (typeof obj['question'] === 'string' ? obj['question'] : '') ||
        (typeof obj['prompt'] === 'string' ? obj['prompt'] : '')
      if (question.trim().length === 0) continue
      const header = typeof obj['header'] === 'string' ? obj['header'].trim() : ''
      const options = parseToolOptions(obj['options'] ?? obj['choices'])
      questions.push({
        id: typeof obj['id'] === 'string' && obj['id'].length > 0 ? obj['id'] : String(i),
        question: question.trim(),
        ...(header.length > 0 ? { header } : {}),
        options,
        multiSelect: obj['multiSelect'] === true || obj['multi_select'] === true,
      })
    }
  }
  if (questions.length === 0) {
    const fallback = str(args, 'question') || str(args, 'prompt')
    if (fallback.length > 0) {
      questions.push({ id: '0', question: fallback, options: [], multiSelect: false })
    }
  }
  const prompt =
    questions.length === 0
      ? 'Question'
      : questions.length === 1
        ? (questions[0]?.question ?? 'Question')
        : `${questions.length} questions`
  return {
    prompt,
    choicesJson: JSON.stringify({ kind: 'questionnaire', questions }),
    questions,
  }
}

export function formatAskUserResult(questions: AskUserToolQuestion[], value: string): string {
  // An empty value is the host's dismissal (the user skipped the question or
  // stopped the turn while it was parked). Say so explicitly: a bare
  // "question: " reads as a rendering glitch and invites the model to re-ask.
  if (value.trim().length === 0) {
    const lines = questions.map(
      (q) => `${q.question}: (dismissed by the user — proceed with your best judgment)`,
    )
    return lines.length > 0
      ? lines.join('\n')
      : '(dismissed by the user — proceed with your best judgment)'
  }
  let answers: Record<string, string> = {}
  try {
    const parsed: unknown = JSON.parse(value)
    if (parsed !== null && typeof parsed === 'object' && !Array.isArray(parsed)) {
      const obj = parsed as Record<string, unknown>
      const inner = obj['answers']
      const source =
        inner !== null && typeof inner === 'object' && !Array.isArray(inner)
          ? (inner as Record<string, unknown>)
          : obj
      for (const [k, v] of Object.entries(source)) {
        if (typeof v === 'string') answers[k] = v
      }
    }
  } catch {
    answers =
      questions.length === 1 && questions[0] !== undefined ? { [questions[0].id]: value } : {}
  }
  const lines = questions.map((q) => {
    const answer =
      answers[q.id] ?? answers[q.question] ?? (questions.length === 1 ? value : '(no answer)')
    return `${q.question}: ${answer}`
  })
  return lines.length > 0 ? lines.join('\n') : value
}

function parseToolOptions(raw: unknown): { label: string; description?: string }[] {
  if (!Array.isArray(raw)) return []
  const out: { label: string; description?: string }[] = []
  for (const item of raw) {
    if (typeof item === 'string' && item.trim().length > 0) {
      out.push({ label: item.trim() })
      continue
    }
    if (item === null || typeof item !== 'object') continue
    const obj = item as Record<string, unknown>
    const label =
      (typeof obj['label'] === 'string' ? obj['label'] : '') ||
      (typeof obj['name'] === 'string' ? obj['name'] : '')
    if (label.trim().length === 0) continue
    const description = typeof obj['description'] === 'string' ? obj['description'].trim() : ''
    out.push({ label: label.trim(), ...(description.length > 0 ? { description } : {}) })
  }
  return out
}
