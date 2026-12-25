import { editFilePath } from './edit-diff'
import {
  classifyToolCall,
  effectiveToolName,
  isImageGenerationCall,
  isQuestionCall,
  parseToolArgs,
  pathTail,
  stringArg,
  type ToolKind,
} from './toolLabels'
import type { TranscriptBlock } from './types'

/**
 * What the clean chat view says about work: plain words for someone who does
 * not read shell. A raw command never appears here; the detailed rows keep it.
 */

const MAX_NAME_CHARS = 44
const MAX_DESCRIPTION_CHARS = 64

const PATH_KEYS = [
  'file_path',
  'filePath',
  'target_file',
  'targetFile',
  'filename',
  'filepath',
  'notebook_path',
  'absolute_path',
  'path',
  'file',
] as const
const COMMAND_KEYS = ['command', 'cmd', 'script'] as const

interface Phrase {
  live: string
  past: string
  /** Said of a step that failed, when `past` would claim it worked. */
  failed?: string
}

/** Whether the call with this id ended in an error. */
export type Failed = (callId: string | undefined) => boolean
const noneFailed: Failed = () => false

/** What a command is for, by the program it starts. Earlier entries win over later ones. */
const COMMANDS: ReadonlyArray<readonly [RegExp, Phrase]> = [
  [
    /^(?:vitest|jest|pytest|mocha|rspec|phpunit|ctest|playwright test|(?:cargo|go|dotnet|deno|bun|swift) test)\b/,
    { live: 'Running tests', past: 'Ran tests' },
  ],
  [
    /^(?:tsc|vue-tsc|mypy|pyright|eslint|prettier|ruff|biome|oxlint|cargo (?:check|clippy|fmt)|go vet)\b/,
    { live: 'Checking the code', past: 'Checked the code' },
  ],
  [
    /^(?:(?:npm|pnpm|yarn|bun) (?:i|ci|install|add)|pip3? install|uv (?:add|sync)|brew install|apt(?:-get)? install|winget install|cargo add)\b/,
    {
      live: 'Installing packages',
      past: 'Installed packages',
      failed: 'Tried to install packages',
    },
  ],
  [
    /^(?:vite build|webpack|rollup|esbuild|make|cmake|electron-builder|(?:cargo|go|dotnet|next) build)\b/,
    {
      live: 'Building the project',
      past: 'Built the project',
      failed: 'Tried to build the project',
    },
  ],
  [
    /^git(?: -\S+(?: \S+)?)* commit\b/,
    { live: 'Saving changes', past: 'Saved changes', failed: 'Tried to save changes' },
  ],
  [
    /^git(?: -\S+(?: \S+)?)* push\b/,
    { live: 'Uploading changes', past: 'Uploaded changes', failed: 'Tried to upload changes' },
  ],
  [
    /^git(?: -\S+(?: \S+)?)* (?:fetch|pull|clone)\b/,
    {
      live: 'Getting the latest code',
      past: 'Got the latest code',
      failed: 'Tried to get the latest code',
    },
  ],
  [/^git\b/, { live: 'Checking the project history', past: 'Checked the project history' }],
  [/^gh\b/, { live: 'Checking GitHub', past: 'Checked GitHub' }],
  [
    /^(?:curl|wget|invoke-webrequest|invoke-restmethod|iwr|irm)\b/,
    {
      live: 'Fetching from the web',
      past: 'Fetched from the web',
      failed: 'Tried to fetch from the web',
    },
  ],
  [
    /^(?:mkdir|mv|cp|rm|touch|new-item|move-item|copy-item|remove-item)\b/,
    { live: 'Organizing files', past: 'Organized files', failed: 'Tried to organize files' },
  ],
  [
    /^(?:rg|grep|find|fd|findstr|select-string|ls|dir|tree|get-childitem|cat|bat|head|tail|sed|awk|less|wc|type|get-content)\b/,
    { live: 'Looking through the project', past: 'Looked through the project' },
  ],
  [
    /^(?:node|deno|bun|python3?|py|ruby|php|tsx|ts-node|bash|sh|pwsh|powershell)\b/,
    { live: 'Running a script', past: 'Ran a script' },
  ],
]

/** What a package script is for, by its name: `pnpm run lint:fix`, `npm test`. */
const SCRIPTS: ReadonlyArray<readonly [RegExp, Phrase]> = [
  [/\b(?:test|e2e)\b/, { live: 'Running tests', past: 'Ran tests' }],
  [
    /\b(?:lint|typecheck|type-check|format|verify|check)\b/,
    { live: 'Checking the code', past: 'Checked the code' },
  ],
  [
    /\bbuild\b/,
    {
      live: 'Building the project',
      past: 'Built the project',
      failed: 'Tried to build the project',
    },
  ],
  [
    /\b(?:dev|start|serve|preview)\b/,
    { live: 'Starting the app', past: 'Started the app', failed: 'Tried to start the app' },
  ],
]

const RUNNER =
  /^(?:npx|bunx|pnpm\b[^|;&]*?\s(?:exec|dlx)|yarn (?:exec|dlx)|uv run|poetry run|python3? -m)\s+(?:--?\S+\s+)*/

/** A command's plain purpose, or null when nothing in it is recognised. */
function commandPhrase(command: string): Phrase | null {
  let best: { rank: number; phrase: Phrase } | null = null
  for (const raw of command.split(/&&|\|\||[;|\n]/)) {
    const part = raw
      .trim()
      .toLowerCase()
      .replace(/^(?:[a-z_]\w*=\S*\s+)+/, '')
      .replace(/^(?:sudo|time|env|nice|timeout \S+)\s+/, '')
      .replace(RUNNER, '')
    // `pnpm vitest run` starts vitest just as `pnpm exec vitest run` does.
    const direct = part.replace(/^(?:pnpm|yarn|bun)\s+(?:--?\S+\s+)*/, '')
    const known = COMMANDS.findIndex(([probe]) => probe.test(part) || probe.test(direct))
    if (known >= 0) {
      if (best === null || known < best.rank) best = { rank: known, phrase: COMMANDS[known]![1] }
      continue
    }
    if (!/^(?:npm|pnpm|yarn|bun)\b/.test(part)) continue
    const script = SCRIPTS.find(([probe]) => probe.test(part))
    if (script) best = { rank: -1, phrase: script[1] }
  }
  return best?.phrase ?? null
}

/** An argument of the call, wherever the provider nested it. */
function argument(call: TranscriptBlock, keys: readonly string[]): string | null {
  const parsed = parseToolArgs(call.argsJson)
  if (parsed === null) return null
  return stringArg(parsed.payload, keys) ?? stringArg(parsed.args, keys)
}

/** The agent's own words for a command, unless they are shell too. */
function description(call: TranscriptBlock): string | null {
  const text = argument(call, ['description'])?.replace(/\s+/g, ' ').trim()
  if (!text || text.length > MAX_DESCRIPTION_CHARS || /[|&;$`<>\\{}]|(?:^|\s)--?\w/.test(text))
    return null
  return text
}

function clip(text: string): string {
  return text.length > MAX_NAME_CHARS ? `${text.slice(0, MAX_NAME_CHARS - 1)}…` : text
}

function hostOf(url: string): string | null {
  try {
    return new URL(url).hostname.replace(/^www\./, '') || null
  } catch {
    return null
  }
}

function filePath(call: TranscriptBlock): string | null {
  const parsed = parseToolArgs(call.argsJson)
  if (parsed === null) return null
  return editFilePath(parsed.payload) ?? argument(call, PATH_KEYS)
}

/** `use` is a tool from a connected service: its name says nothing about files or commands. */
type StepKind = ToolKind | 'use'

function connectedService(call: TranscriptBlock): string | null {
  const server = /^mcp__(.+?)__/.exec(effectiveToolName(call.name, call.argsJson))?.[1]
  if (server === undefined) return null
  return server
    .replace(/^(?:claude_ai|plugin)_/, '')
    .replace(/[_-]+/g, ' ')
    .trim()
}

function stepKind(call: TranscriptBlock): StepKind {
  return connectedService(call) === null ? classifyToolCall(call) : 'use'
}

function stepPhrase(call: TranscriptBlock): Phrase {
  const service = connectedService(call)
  if (isImageGenerationCall(call))
    return {
      live: 'Creating an image',
      past: 'Created an image',
      failed: 'Tried to create an image',
    }
  if (service !== null) {
    if (/browser/i.test(service)) return { live: 'Using the browser', past: 'Used the browser' }
    return { live: `Using ${clip(service)}`, past: `Used ${clip(service)}` }
  }
  if (isQuestionCall(call)) return { live: 'Asking you a question', past: 'Asked you a question' }
  switch (classifyToolCall(call)) {
    case 'edit': {
      const path = filePath(call)
      const name = path === null ? 'a file' : clip(pathTail(path))
      return { live: `Editing ${name}`, past: `Edited ${name}`, failed: `Tried to edit ${name}` }
    }
    case 'read': {
      const path = filePath(call)
      const name = path === null ? 'files' : clip(pathTail(path))
      return { live: `Reading ${name}`, past: `Read ${name}` }
    }
    case 'search': {
      const host = hostOf(argument(call, ['url']) ?? '')
      if (host !== null) return { live: `Reading ${clip(host)}`, past: `Read ${clip(host)}` }
      if (/web/i.test(call.name ?? ''))
        return { live: 'Searching the web', past: 'Searched the web' }
      return { live: 'Searching the project', past: 'Searched the project' }
    }
    case 'todo':
      return { live: 'Updating the plan', past: 'Updated the plan' }
    case 'run': {
      const name = effectiveToolName(call.name, call.argsJson).toLowerCase()
      if (name === 'skill') return { live: 'Using a skill', past: 'Used a skill' }
      const command = argument(call, COMMAND_KEYS)
      const known = command === null ? null : commandPhrase(command)
      if (known !== null) return known
      const words = description(call)
      if (words !== null) return { live: words, past: words }
      return { live: 'Running a command', past: 'Ran a command' }
    }
  }
}

/** What the turn is doing right now, from the blocks of the stretch it is on. */
export function liveWorkLabel(
  blocks: readonly TranscriptBlock[],
  answered: (callId: string) => boolean,
): string {
  const newest = blocks.at(-1)
  if (newest === undefined || newest.kind === 'thinking') {
    const waiting = blocks.findLast(
      (block) =>
        block.kind === 'tool-call' && block.callId !== undefined && !answered(block.callId),
    )
    return waiting === undefined ? 'Thinking' : stepPhrase(waiting).live
  }
  const calls = blocks.filter((block) => block.kind === 'tool-call')
  // A long command keeps the line while quicker steps finish beside it.
  const call =
    calls.findLast((block) => block.callId !== undefined && !answered(block.callId)) ?? calls.at(-1)
  if (call === undefined) return 'Working'
  if (stepKind(call) === 'read') {
    const files = new Set<string>()
    for (let i = calls.length - 1; i >= 0 && stepKind(calls[i]!) === 'read'; i--)
      files.add(filePath(calls[i]!) ?? calls[i]!.key)
    if (files.size > 1) return `Reading ${files.size} files`
  }
  return stepPhrase(call).live
}

const count = (n: number, noun: string): string => `${n} ${noun}${n === 1 ? '' : 's'}`

/** How many different files the calls edited. */
function filesChanged(calls: readonly TranscriptBlock[], failed: Failed): number {
  const paths = new Set<string>()
  for (const call of calls) {
    if (stepKind(call) !== 'edit' || failed(call.callId)) continue
    const path = filePath(call)
    if (path !== null) paths.add(path.replaceAll('\\', '/').toLowerCase())
  }
  return paths.size
}

const ORDER: readonly StepKind[] = ['edit', 'run', 'use', 'search', 'read', 'todo']
const MAX_PHRASES = 2

/** One finished stretch inside a turn still running: "Edited App.tsx, ran 2 commands". */
export function stretchSummary(
  calls: readonly TranscriptBlock[],
  failed: Failed = noneFailed,
): string {
  if (calls.length === 0) return 'Thought'
  const outcome = (call: TranscriptBlock): string => {
    const phrase = stepPhrase(call)
    return failed(call.callId) ? (phrase.failed ?? phrase.past) : phrase.past
  }
  const phrases = ORDER.flatMap((kind) => {
    const same = calls.filter((call) => stepKind(call) === kind)
    if (same.length === 0) return []
    const each = new Set(same.map(outcome))
    if (each.size === 1) return [...each]
    if (kind === 'edit') {
      const files = filesChanged(same, failed)
      return [files > 0 ? `Edited ${count(files, 'file')}` : 'Tried to edit files']
    }
    if (kind === 'read') return [`Read ${count(each.size, 'file')}`]
    if (kind === 'run') return [`Ran ${count(same.length, 'command')}`]
    if (kind === 'use') return [`Used ${count(each.size, 'service')}`]
    return ['Searched the project']
  })
  return phrases
    .slice(0, MAX_PHRASES)
    .map((phrase, i) => (i === 0 ? phrase : phrase[0]!.toLowerCase() + phrase.slice(1)))
    .join(', ')
}

function duration(ms: number): string {
  const s = Math.max(1, Math.round(ms / 1000))
  if (s < 60) return `${s}s`
  const m = Math.floor(s / 60)
  if (m < 60) return s % 60 === 0 ? `${m}m` : `${m}m ${s % 60}s`
  return m % 60 === 0 ? `${m / 60}h` : `${Math.floor(m / 60)}h ${m % 60}m`
}

/** A finished turn's work: "Worked for 2m · 14 steps · 3 files changed". */
export function turnSummary(
  calls: readonly TranscriptBlock[],
  ms: number | null,
  stopped: boolean,
  failed: Failed = noneFailed,
): string {
  const parts: string[] = []
  if (ms !== null)
    parts.push(
      `${stopped ? 'Stopped after' : calls.length === 0 ? 'Thought for' : 'Worked for'} ${duration(ms)}`,
    )
  else if (stopped) parts.push('Stopped')
  else if (calls.length === 0) parts.push('Thought')
  if (calls.length > 0) parts.push(count(calls.length, 'step'))
  const files = filesChanged(calls, failed)
  if (files > 0) parts.push(`${count(files, 'file')} changed`)
  return parts.join(' · ')
}
