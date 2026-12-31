import { isSafeControlArgs, isSafeControlCommand } from './control-cli'

/**
 * "A Chief never codes", as a decision about one tool call. Everything is
 * refused unless it is known to only read: a new or renamed tool stays blocked
 * until someone adds it here.
 */

export type Shell = 'posix' | 'powershell' | 'cmd'
const SHELLS: readonly Shell[] = ['posix', 'powershell', 'cmd']

const BLOCKED =
  'Blocked by Ari: a Chief does not change the project itself. Give this work to an agent with ari session spawn or ari task launch. You can still read files, search, and use ari.'
const BLOCKED_COMMAND = `${BLOCKED} For shell commands, use plain read commands such as ls, cat, rg, git log, git diff or gh pr view, without redirects or substitutions.`

const POWERSHELL_QUOTES =
  'In PowerShell, leave double quotes out of the text you pass on; it hands them to a program in pieces.'

/** Tool names lowercased with `_`, `-` and spaces removed. */
const READ_TOOLS = new Set([
  'read',
  'readfile',
  'readmanyfiles',
  'view',
  'viewimage',
  'notebookread',
  'grep',
  'glob',
  'find',
  'ls',
  'list',
  'listdirectory',
  'search',
  'codesearch',
  'lsp',
  'webfetch',
  'websearch',
  'toolsearch',
  'askuserquestion',
  'askuser',
  'question',
  // The agent's own to-do list and plan, which live outside the project.
  'todowrite',
  'todoread',
  'updateplan',
  'taskcreate',
  'taskget',
  'tasklist',
  'taskupdate',
  'taskoutput',
  'taskstop',
  'bashoutput',
  'killshell',
  'enterplanmode',
  'exitplanmode',
  'listmcpresources',
  'listmcpresourcestool',
  'readmcpresource',
  'readmcpresourcetool',
  'readmcpresourcedir',
  'readmcpresourcedirtool',
])
const POSIX_TOOLS = new Set(['bash', 'shell'])
const POWERSHELL_TOOLS = new Set(['powershell', 'pwsh'])
/** Ari's own browser pages, under each provider's way of naming a server's tools. */
const BROWSER_TOOL = /^(?:mcp_{1,2})?ari[-_]browser(?:_{1,2}|[./:])browser_[a-z_]+$/

/** Null lets the call go on; a string blocks it and is the reason the Chief reads. */
export function chiefToolGuard({
  tool,
  input,
  shell: runsIn,
}: {
  tool: string
  input: unknown
  /** The shell behind the tool, when its name does not tell. */
  shell?: Shell | 'unknown'
}): string | null {
  const lower = tool.toLowerCase()
  const name = lower.replace(/[-_ ]/g, '')
  if (READ_TOOLS.has(name) || BROWSER_TOOL.test(lower)) return null
  const named = POSIX_TOOLS.has(name) ? 'posix' : POWERSHELL_TOOLS.has(name) ? 'powershell' : null
  if (named === null) return BLOCKED
  const shells = runsIn === 'unknown' ? SHELLS : [runsIn ?? named]
  const command = (input as { command?: unknown } | null)?.command
  if (typeof command === 'string' && shells.every((shell) => isReadOnlyCommand(command, shell)))
    return null
  return shells.includes('powershell') ? `${BLOCKED_COMMAND} ${POWERSHELL_QUOTES}` : BLOCKED_COMMAND
}

/** True when a command line only reads, or only drives Ari through `ari`. */
export function isReadOnlyCommand(command: string, shell: Shell): boolean {
  if (command.length > 70_000) return false
  if (shell === 'posix' && isSafeControlCommand(command)) return true
  const segments = split(command, shell)
  return segments !== null && segments.length > 0 && segments.every(isReadOnlySegment)
}

interface Word {
  text: string
  /** Starts with an unquoted `*`, `?` or `[`, so a file's name could become an option. */
  openGlob: boolean
}

/**
 * Splits a command line into simple commands, or null when any part of it could
 * do something these words do not show: a write redirect, a substitution, a
 * group, a comment, a background job.
 */
function split(command: string, shell: Shell): Word[][] | null {
  const segments: Word[][] = []
  let words: Word[] = []
  let current: Word | null = null
  let quote: '"' | "'" | null = null
  let regrouped = false
  const endWord = (): void => {
    // PowerShell 5.1 hands a program its words unescaped: an empty one is lost,
    // and an inner quote or a last backslash makes it read the words differently.
    if (current !== null && shell === 'powershell' && /^$|"|\s.*\\$/s.test(current.text))
      regrouped = true
    if (current !== null) words.push(current)
    current = null
  }
  const endSegment = (): void => {
    endWord()
    if (words.length > 0) segments.push(words)
    words = []
  }
  const add = (text: string): void => {
    current ??= { text: '', openGlob: false }
    current.text += text
  }
  // PowerShell reads curly quotes as quotes, so a string could end early.
  if (shell === 'powershell' && /[\u2018-\u201f]/.test(command)) return null
  // cmd.exe expands and escapes inside quotes too, and has no single quotes. A
  // backslash does not protect a quote there, though the program may think so.
  if (shell === 'cmd' && /['%^!]|\\"/.test(command)) return null
  for (let i = 0; i < command.length; i++) {
    const char = command[i] as string
    const next = command[i + 1]
    if ((char === '$' || char === '`') && quote !== "'") return null
    if (quote !== null) {
      if (char === quote) {
        // A doubled quote is an escaped one in PowerShell and a join in a POSIX shell.
        if (shell === 'powershell' && next === quote) {
          add(char)
          i++
        } else quote = null
      } else if (char === '\\' && quote === '"' && shell === 'posix') {
        if (next === '\n') return null
        if (next === '"' || next === '\\') {
          add(next)
          i++
        } else add(char)
      } else add(char)
      continue
    }
    if (char === '"' || char === "'") {
      quote = char
      add('')
      continue
    }
    if (char === ' ' || char === '\t') {
      endWord()
      continue
    }
    if (current === null) {
      // Joining the two outputs, or dropping one, writes nothing.
      const redirect =
        shell === 'posix'
          ? /^(?:2>&1|(?:[12&])?> ?\/dev\/null)(?=[\s;|&]|$)/.exec(command.slice(i))
          : (shell === 'cmd' ? /^2>(?:&1|nul)(?=[\s|&]|$)/ : /^2>&1(?=[\s;|]|$)/).exec(
              command.slice(i),
            )
      if (redirect) {
        i += redirect[0].length - 1
        continue
      }
    }
    if (shell === 'cmd' && (char === ';' || char === '\n')) return null
    if (char === '\n' || char === ';' || char === '|') {
      if (char === '|' && next === '|') i++
      endSegment()
      continue
    }
    if (char === '&' && next === '&') {
      i++
      endSegment()
      continue
    }
    if (char === '*' || char === '?' || char === '[') {
      if (current === null) current = { text: '', openGlob: true }
      add(char)
      continue
    }
    if (char === '\r' && next === '\n') continue
    if (!/[\w./:=@,+%~^\]-]/.test(char) && !(shell !== 'posix' && char === '\\')) return null
    add(char)
  }
  if (quote !== null) return null
  endSegment()
  return regrouped ? null : segments
}

/** Commands that only print. None of their options write a file or start a program. */
const READERS = new Set([
  'ls',
  'dir',
  'type',
  'findstr',
  'cat',
  'head',
  'tail',
  'wc',
  'grep',
  'pwd',
  'cd',
  'echo',
  'stat',
  'du',
  'jq',
  'basename',
  'dirname',
  'realpath',
  'which',
  'get-content',
  'get-childitem',
  'get-item',
  'get-location',
  'set-location',
  'select-string',
  'select-object',
  'measure-object',
  'test-path',
  'resolve-path',
])

function isReadOnlySegment(words: readonly Word[]): boolean {
  const [head, ...rest] = words
  if (!head || head.openGlob) return false
  const args = rest.map((word) => word.text)
  // Hands the rest of the line to the program as it is, whatever its quotes say.
  if (args.includes('--%')) return false
  const name = head.text.toLowerCase().replace(/\.exe$/, '')
  if (READERS.has(name)) return true
  if (rest.some((word) => word.openGlob)) return false
  switch (name) {
    case 'ari':
      return isSafeControlArgs(args) || (args[0] === 'image' && args[1] === 'show')
    case 'rg':
      return !args.some((arg) => /^--(?:pre|hostname-bin)/.test(arg))
    case 'find':
      return !args.some((arg) => /^-(?:exec|ok|delete|fprint|fls)/.test(arg))
    case 'git':
      return isReadOnlyGit(args)
    case 'gh':
      return isReadOnlyGh(args)
    default:
      return false
  }
}

const GIT_READERS = new Set([
  'status',
  'log',
  'diff',
  'show',
  'blame',
  'grep',
  'shortlog',
  'describe',
  'rev-parse',
  'rev-list',
  'merge-base',
  'ls-files',
  'ls-tree',
  'cat-file',
  'name-rev',
  'for-each-ref',
])
/**
 * Options that write a file or start a program. Git accepts any unambiguous
 * start of a long option, so these match beginnings.
 */
const GIT_UNSAFE_OPTION = /^(?:--ou|--op|--ext|--textc|--filters|--exec|--upload|-O)/
const GIT_LISTING =
  /^(?:-a|-r|-v|-vv|-l|-n\d*|--all|--remotes|--list|--verbose|--show-current|--(?:no-)?column|--(?:no-)?color|--(?:contains|no-contains|merged|no-merged|points-at|sort|format)(?:=.*)?)$/

function isReadOnlyGit(all: readonly string[]): boolean {
  let args = [...all]
  while (args[0] === '--no-pager' || args[0] === '-C') args = args.slice(args[0] === '-C' ? 2 : 1)
  const [verb, ...rest] = args
  if (verb === undefined || rest.some((arg) => GIT_UNSAFE_OPTION.test(arg))) return false
  // `git grep -O` opens matches in a program, also in a cluster such as -lO.
  if (verb === 'grep' && rest.some((arg) => /^-[A-Za-z0-9]*O/.test(arg))) return false
  if (GIT_READERS.has(verb)) return true
  switch (verb) {
    case 'branch':
    case 'tag': {
      const options = rest.filter((arg) => arg.startsWith('-'))
      // A bare name would create a branch or tag; with a filter it is a pattern.
      const filtered = options.some((arg) =>
        /^(?:-l|--list|--(?:no-)?(?:contains|merged)|--points-at)(?:=|$)/.test(arg),
      )
      return (
        options.every((arg) => GIT_LISTING.test(arg)) &&
        (filtered || options.length === rest.length)
      )
    }
    case 'remote':
      return (
        rest.length === 0 ||
        (rest.length === 1 && rest[0] === '-v') ||
        ['get-url', 'show'].includes(rest[0] as string)
      )
    case 'stash':
      return rest[0] === 'list' || rest[0] === 'show'
    case 'worktree':
      return rest[0] === 'list'
    case 'reflog':
      return rest.length === 0 || rest[0] === 'show'
    case 'config':
      return ['--get', '--get-all', '--get-regexp', '--list', '-l'].includes(rest[0] as string)
    default:
      return false
  }
}

/** Opening a pull request is the Chief's to do; merging and releasing are not here on purpose. */
const GH: Record<string, readonly string[]> = {
  pr: ['view', 'list', 'diff', 'checks', 'status', 'create'],
  issue: ['view', 'list', 'status'],
  run: ['view', 'list', 'watch'],
  release: ['view', 'list'],
  repo: ['view'],
}

function isReadOnlyGh([group, verb]: readonly string[]): boolean {
  return group !== undefined && verb !== undefined && (GH[group]?.includes(verb) ?? false)
}
