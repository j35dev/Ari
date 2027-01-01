import type { ApprovalOption } from '@ari/contracts/common'

/**
 * `ari` subcommands act inside limits the control service enforces on its own
 * (scope, depth, concurrency, the configured delegation approval). Only
 * `skill install` keeps its permission prompt because it writes the user's
 * agent configuration.
 */
const TOP_LEVEL = new Set(['env', 'agents', 'providers', 'machines', 'projects', 'sessions', '--skill'])
const SESSION = new Set([
  'get',
  'children',
  'status',
  'spawn',
  'prompt',
  'switch',
  'message',
  'answer',
  'delivery',
  'inbox',
  'ack',
  'read',
  'wait',
  'stop',
  'diff',
  'integrate',
  'destroy',
  'delete',
])
const ROUTINE = new Set(['add', 'list', 'ls', 'rm', 'remove'])
/**
 * A bot editing its own memory and routines, or Aria managing bots; the
 * service holds a bot to itself and keeps the rest to Aria. Deleting a bot or
 * a bot team cannot be undone, so it keeps the usual prompt.
 */
const BOT = new Set(['list', 'memory', 'remember', 'forget', 'create', 'update', 'ask'])
const BOT_ROUTINE = new Set(['add', 'list', 'ls', 'pause', 'resume', 'rm', 'remove'])
const BOT_TEAM = new Set(['list', 'show', 'create', 'update', 'ask', 'wait', 'stop'])
/**
 * Reading Chiefs, or Aria managing them; the service keeps the changes to Aria.
 * Removing one keeps the usual prompt, as deleting a bot does.
 */
const CHIEF = new Set(['list', 'create', 'update', 'ask'])
const COMMAND_WORDS = new Set(['ari', 'ari.cmd', '$ARI_CLI', '"$ARI_CLI"'])
const ORCHESTRATION = new Set([
  'view',
  'inbox',
  'routine.list',
  'routine.add',
  'routine.remove',
  'launch',
  'retry',
  'update',
  'review',
  'result',
  'context',
  'context.get',
  'diff',
  'integrate',
  'verify',
  'answer',
  'stop',
  'compare',
])
/** What agents habitually append to keep output short; neither can do harm. */
const OUTPUT_TRIM = / \| (?:head|tail)(?: -n)?(?: -?\d+)?$/

/** Splits one simple command into words, or null when it is not simple. */
function words(segment: string): string[] | null {
  const out: string[] = []
  let current: string | null = null
  let quote: '"' | "'" | null = null
  for (let i = 0; i < segment.length; i++) {
    const char = segment[i] as string
    // The shell expands and substitutes everywhere except inside single quotes.
    if ((char === '$' || char === '`') && quote !== "'") return null
    if (quote !== null) {
      const next = segment[i + 1]
      if (char === quote) quote = null
      else if (char === '\\' && quote === '"' && (next === '"' || next === '\\')) {
        current += next
        i++
      } else current += char
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      current ??= ''
    } else if (char === ' ') {
      if (current !== null) out.push(current)
      current = null
    } else if (/[\w./:=@,+%-]/.test(char)) current = (current ?? '') + char
    else return null
  }
  if (quote !== null) return null
  if (current !== null) out.push(current)
  return out
}

function isSafeInvocation(segment: string): boolean {
  const trimmed = segment
    .trim()
    .replace(OUTPUT_TRIM, '')
    .replace(/ 2>&1$/, '')
  const space = trimmed.indexOf(' ')
  const head = space === -1 ? trimmed : trimmed.slice(0, space)
  if (!COMMAND_WORDS.has(head)) return false
  const args = words(space === -1 ? '' : trimmed.slice(space + 1))
  return args !== null && isSafeControlArgs(args)
}

/** The same check for an `ari` command already split into its arguments. */
export function isSafeControlArgs(args: readonly string[]): boolean {
  const [first, second] = args
  if (first === undefined) return false
  if (TOP_LEVEL.has(first)) return true
  // Previewing changes what the user sees and a screenshot captures the whole window,
  // so those ask. Installing only adds to the library; remove and reset only undo.
  if (first === 'theme')
    return (
      ['schema', 'list', 'validate', 'remove', 'reset'].includes(second ?? '') ||
      (second === 'install' && !args.includes('--preview'))
    )
  // Building runs a source copy's tooling, and using one puts code in the window that can
  // do what Ari can, so both ask. Going back to Ari's own window only undoes.
  if (first === 'frontend') return ['guide', 'list', 'restore'].includes(second ?? '')
  // Installing a widget puts a running page in the window, so that asks.
  if (first === 'widget') return ['schema', 'list', 'validate', 'remove'].includes(second ?? '')
  if (first === 'session') return second !== undefined && SESSION.has(second)
  if (first === 'project') return ['ask', 'create', 'default', 'lead'].includes(second ?? '')
  if (first === 'routine') return second !== undefined && ROUTINE.has(second)
  if (first === 'bot' && second === 'team') return args[2] !== undefined && BOT_TEAM.has(args[2])
  if (first === 'bot')
    return second === 'routine'
      ? args[2] !== undefined && BOT_ROUTINE.has(args[2])
      : second !== undefined && BOT.has(second)
  if (first === 'chief') return second !== undefined && CHIEF.has(second)
  if (first === 'task' || first === 'orchestration')
    return second !== undefined && ORCHESTRATION.has(second)
  return first === 'parent' && second === 'message'
}

/**
 * True when a shell command line is nothing but safe `ari` invocations,
 * optionally chained with `&&` or `||`. Anything it cannot fully account for
 * (redirections, pipes to other programs, substitutions, a second command) is
 * not safe, so the user is asked as usual.
 */
export function isSafeControlCommand(command: string): boolean {
  // A line break inside quotes is part of a prompt; outside them it starts
  // another command, which the word splitter refuses like any other separator.
  if (command.length === 0 || command.length > 70_000) return false
  return command.split(/ (?:&&|\|\|) /).every(isSafeInvocation)
}

/**
 * The option to answer a permission request with when it asks to run a safe
 * `ari` command through a POSIX shell tool, or null to leave it to the user.
 * Only the `Bash` tool qualifies: it resolves `ari` through PATH, where Ari's
 * launcher comes first, whereas `cmd.exe` would run an `ari.cmd` from the
 * project folder.
 */
export function controlCliApproval(request: {
  toolName: string
  summaryJson: string
  options: readonly ApprovalOption[]
}): string | null {
  if (request.toolName !== 'Bash') return null
  let command: unknown
  try {
    command = (JSON.parse(request.summaryJson) as { command?: unknown }).command
  } catch {
    return null
  }
  if (typeof command !== 'string' || !isSafeControlCommand(command)) return null
  return request.options.find((option) => option.kind === 'allow_once')?.optionId ?? null
}
