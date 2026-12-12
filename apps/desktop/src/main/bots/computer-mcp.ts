import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createLogger } from '@ari/shared/logger'
import type { BotComputerView } from '@ari/contracts/bot-computer'

const log = createLogger('desktop:computer-mcp')

/** The part of a cloud desktop the tools drive. */
export interface DesktopControls {
  screenshot(): Promise<Uint8Array>
  leftClick(x?: number, y?: number): Promise<void>
  rightClick(x?: number, y?: number): Promise<void>
  middleClick(x?: number, y?: number): Promise<void>
  doubleClick(x?: number, y?: number): Promise<void>
  moveMouse(x: number, y: number): Promise<void>
  drag(from: [number, number], to: [number, number]): Promise<void>
  scroll(direction?: 'up' | 'down', amount?: number): Promise<void>
  write(text: string): Promise<void>
  press(key: string | string[]): Promise<void>
  open(fileOrUrl: string): Promise<void>
  commands: {
    run(
      cmd: string,
      opts?: { timeoutMs?: number },
    ): Promise<{ exitCode: number; stdout: string; stderr: string; error?: string }>
  }
}

/** What the server asks of the computer service: a desktop that is up, and its status. */
export interface ComputerMcpTarget {
  /** Starts or resumes the bot's desktop as needed and counts it as used. */
  desktop(botId: string): Promise<DesktopControls>
  view(botId: string): Promise<BotComputerView>
}

export interface ComputerMcpHandle {
  url: string
  /** A bearer token whose calls drive this bot's desktop. */
  tokenFor: (botId: string) => string
  /** Forgets a bot's token. */
  revoke: (botId: string) => void
  close: () => void
}

type Content = { type: 'text'; text: string } | { type: 'image'; data: string; mimeType: string }
interface ToolResult {
  content: Content[]
  isError?: boolean
}

interface JsonRpc {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
}

const RUN_DEFAULT_TIMEOUT_MS = 60_000
const RUN_MAX_TIMEOUT_MS = 10 * 60_000
/** stdout and stderr are each cut to this many characters. */
const MAX_OUTPUT_CHARS = 20_000

export const COMPUTER_MCP_INSTRUCTIONS =
  "You have your own cloud computer: an Ubuntu desktop with Chrome, running on the user's boat.dev account. You work as `user` with passwordless sudo. " +
  'It is yours alone and it persists: files, installed apps and sign-ins are still there next time. ' +
  'Ari stops it when it has been idle for a while and resumes it on your next computer_* call, so never worry about starting or stopping it. ' +
  'Take a computer_screenshot before you click; coordinates are screen pixels from that screenshot. ' +
  'Use computer_run for shell commands, computer_open_url to open a page in the desktop browser, and computer_type / computer_key for keyboard input. ' +
  "For quick web reading Ari's in-app browser tools are lighter; use this computer for desktop apps, long jobs, and sites that need a real desktop. " +
  'If a sign-in, 2FA prompt or CAPTCHA needs the user, say so: they can take over from your Computer panel and hand it back.'

const point = {
  x: { type: 'number', description: 'Screen x in pixels' },
  y: { type: 'number', description: 'Screen y in pixels' },
} as const

const NO_ARGS = { type: 'object', properties: {}, additionalProperties: false } as const

export const COMPUTER_MCP_TOOLS = [
  {
    name: 'computer_screenshot',
    description: 'A PNG of your cloud desktop, at screen pixels.',
    inputSchema: NO_ARGS,
  },
  {
    name: 'computer_click',
    description: 'Click at a point on your cloud desktop.',
    inputSchema: {
      type: 'object',
      properties: {
        ...point,
        button: { type: 'string', enum: ['left', 'right', 'middle'] },
        double: { type: 'boolean', description: 'Double-click (left button only)' },
      },
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_move',
    description: 'Move the mouse to a point on your cloud desktop.',
    inputSchema: {
      type: 'object',
      properties: point,
      required: ['x', 'y'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_drag',
    description: 'Drag with the left button from one point to another.',
    inputSchema: {
      type: 'object',
      properties: {
        fromX: { type: 'number' },
        fromY: { type: 'number' },
        toX: { type: 'number' },
        toY: { type: 'number' },
      },
      required: ['fromX', 'fromY', 'toX', 'toY'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_scroll',
    description: 'Scroll the mouse wheel where the pointer is.',
    inputSchema: {
      type: 'object',
      properties: {
        direction: { type: 'string', enum: ['up', 'down'] },
        amount: { type: 'integer', minimum: 1, maximum: 50, description: 'Wheel clicks' },
      },
      required: ['direction'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_type',
    description: 'Type text at the keyboard focus.',
    inputSchema: {
      type: 'object',
      properties: { text: { type: 'string' } },
      required: ['text'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_key',
    description:
      'Press a key or a chord, e.g. "enter", "tab", "escape", or ["ctrl", "l"] pressed together.',
    inputSchema: {
      type: 'object',
      properties: {
        keys: {
          anyOf: [{ type: 'string' }, { type: 'array', items: { type: 'string' }, minItems: 1 }],
        },
      },
      required: ['keys'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_open_url',
    description: "Open an http(s) URL in your cloud desktop's browser.",
    inputSchema: {
      type: 'object',
      properties: { url: { type: 'string' } },
      required: ['url'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_run',
    description:
      'Run a shell command (bash) on your cloud desktop and get its stdout, stderr and exit code.',
    inputSchema: {
      type: 'object',
      properties: {
        command: { type: 'string' },
        timeoutMs: {
          type: 'integer',
          minimum: 1000,
          maximum: RUN_MAX_TIMEOUT_MS,
          description: `Default ${String(RUN_DEFAULT_TIMEOUT_MS)}`,
        },
      },
      required: ['command'],
      additionalProperties: false,
    },
  },
  {
    name: 'computer_status',
    description: 'Whether your cloud desktop is off, starting, running or paused. Starts nothing.',
    inputSchema: NO_ARGS,
  },
] as const

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

function text(value: string, isError = false): ToolResult {
  return { content: [{ type: 'text', text: value }], ...(isError ? { isError: true } : {}) }
}

function finite(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? Math.round(value) : null
}

function cut(output: string): string {
  if (output.length <= MAX_OUTPUT_CHARS) return output
  return `${output.slice(0, MAX_OUTPUT_CHARS)}…[cut ${String(output.length - MAX_OUTPUT_CHARS)} chars]`
}

/** A command's result, from its return value or the error a non-zero exit throws. */
function runOutput(result: unknown): string | null {
  const record = asRecord(result)
  if (typeof record['exitCode'] !== 'number') return null
  const stdout = typeof record['stdout'] === 'string' ? record['stdout'] : ''
  const stderr = typeof record['stderr'] === 'string' ? record['stderr'] : ''
  return [
    `exit code ${String(record['exitCode'])}`,
    stdout ? `stdout:\n${cut(stdout)}` : 'stdout: (empty)',
    stderr ? `stderr:\n${cut(stderr)}` : 'stderr: (empty)',
  ].join('\n')
}

export async function dispatchComputerTool(
  target: ComputerMcpTarget,
  botId: string,
  name: string,
  args: Record<string, unknown>,
): Promise<ToolResult> {
  try {
    if (name === 'computer_status') return text(JSON.stringify(await target.view(botId)))
    if (!COMPUTER_MCP_TOOLS.some((tool) => tool.name === name))
      return text(`unknown tool ${name}`, true)
    // Checked before the desktop starts, so a bad call never wakes it.
    const invalid = invalidArgs(name, args)
    if (invalid !== null) return text(invalid, true)
    const desktop = await target.desktop(botId)
    if (name === 'computer_screenshot') {
      const png = await desktop.screenshot()
      return {
        content: [
          { type: 'image', data: Buffer.from(png).toString('base64'), mimeType: 'image/png' },
        ],
      }
    }
    if (name === 'computer_click') {
      const x = finite(args['x']) as number
      const y = finite(args['y']) as number
      const button = args['button'] ?? 'left'
      if (args['double'] === true) await desktop.doubleClick(x, y)
      else if (button === 'right') await desktop.rightClick(x, y)
      else if (button === 'middle') await desktop.middleClick(x, y)
      else await desktop.leftClick(x, y)
      return text(`clicked ${String(x)},${String(y)}`)
    }
    if (name === 'computer_move') {
      const x = finite(args['x']) as number
      const y = finite(args['y']) as number
      await desktop.moveMouse(x, y)
      return text(`moved to ${String(x)},${String(y)}`)
    }
    if (name === 'computer_drag') {
      const from: [number, number] = [
        finite(args['fromX']) as number,
        finite(args['fromY']) as number,
      ]
      const to: [number, number] = [finite(args['toX']) as number, finite(args['toY']) as number]
      await desktop.drag(from, to)
      return text(`dragged ${from.join(',')} to ${to.join(',')}`)
    }
    if (name === 'computer_scroll') {
      const direction = args['direction'] as 'up' | 'down'
      const amount = finite(args['amount']) ?? 3
      await desktop.scroll(direction, amount)
      return text(`scrolled ${direction} ${String(amount)}`)
    }
    if (name === 'computer_type') {
      await desktop.write(args['text'] as string)
      return text('typed')
    }
    if (name === 'computer_key') {
      const keys = args['keys'] as string | string[]
      await desktop.press(keys)
      return text(`pressed ${Array.isArray(keys) ? keys.join('+') : keys}`)
    }
    if (name === 'computer_open_url') {
      const url = args['url'] as string
      await desktop.open(url)
      return text(`opened ${url}`)
    }
    // computer_run
    const timeoutMs = finite(args['timeoutMs']) ?? RUN_DEFAULT_TIMEOUT_MS
    try {
      const result = await desktop.commands.run(args['command'] as string, { timeoutMs })
      return text(runOutput(result) ?? 'exit code 0')
    } catch (error: unknown) {
      // A non-zero exit throws an error that carries the whole result.
      const output = runOutput(error)
      if (output !== null) return text(output, true)
      throw error
    }
  } catch (error: unknown) {
    return text(error instanceof Error ? error.message : String(error), true)
  }
}

/** Why a call's arguments are unusable, or null when they are fine. */
function invalidArgs(name: string, args: Record<string, unknown>): string | null {
  const numbers = (...keys: string[]): string | null =>
    keys.every((key) => finite(args[key]) !== null && (finite(args[key]) as number) >= 0)
      ? null
      : `${keys.join(', ')} must be non-negative numbers`
  switch (name) {
    case 'computer_click': {
      const button = args['button']
      if (button !== undefined && button !== 'left' && button !== 'right' && button !== 'middle')
        return 'button must be left, right or middle'
      return numbers('x', 'y')
    }
    case 'computer_move':
      return numbers('x', 'y')
    case 'computer_drag':
      return numbers('fromX', 'fromY', 'toX', 'toY')
    case 'computer_scroll': {
      if (args['direction'] !== 'up' && args['direction'] !== 'down')
        return 'direction must be up or down'
      const amount = args['amount']
      if (amount === undefined) return null
      const value = finite(amount)
      return value !== null && value >= 1 && value <= 50 ? null : 'amount must be 1 to 50'
    }
    case 'computer_type':
      return typeof args['text'] === 'string' && args['text'] !== '' ? null : 'text is required'
    case 'computer_key': {
      const keys = args['keys']
      if (typeof keys === 'string' && keys.trim() !== '') return null
      if (
        Array.isArray(keys) &&
        keys.length > 0 &&
        keys.every((key) => typeof key === 'string' && key.trim() !== '')
      )
        return null
      return 'keys must be a key name or a list of key names'
    }
    case 'computer_open_url': {
      const url = args['url']
      if (typeof url !== 'string') return 'url is required'
      try {
        const parsed = new URL(url)
        return parsed.protocol === 'http:' || parsed.protocol === 'https:'
          ? null
          : 'url must be http or https'
      } catch {
        return 'url must be an absolute http(s) URL'
      }
    }
    case 'computer_run': {
      if (typeof args['command'] !== 'string' || args['command'].trim() === '')
        return 'command is required'
      const timeout = args['timeoutMs']
      if (timeout === undefined) return null
      const value = finite(timeout)
      return value !== null && value >= 1000 && value <= RUN_MAX_TIMEOUT_MS
        ? null
        : `timeoutMs must be 1000 to ${String(RUN_MAX_TIMEOUT_MS)}`
    }
    default:
      return null
  }
}

async function handleRpc(
  target: ComputerMcpTarget,
  botId: string,
  message: JsonRpc,
): Promise<{
  jsonrpc: '2.0'
  id?: number | string
  result?: unknown
  error?: { code: number; message: string }
}> {
  const id = message.id
  const method = message.method ?? ''
  if (method === 'initialize') {
    return {
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: '2024-11-05',
        capabilities: { tools: {} },
        serverInfo: { name: 'ari-computer', version: '0.1.0' },
        instructions: COMPUTER_MCP_INSTRUCTIONS,
      },
    }
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled')
    return { jsonrpc: '2.0', id }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: COMPUTER_MCP_TOOLS } }
  if (method === 'tools/call') {
    const params = asRecord(message.params)
    const name = typeof params['name'] === 'string' ? params['name'] : ''
    const result = await dispatchComputerTool(target, botId, name, asRecord(params['arguments']))
    return { jsonrpc: '2.0', id, result }
  }
  return { jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } }
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json',
    'content-length': Buffer.byteLength(payload),
  })
  res.end(payload)
}

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = []
    req.on('data', (chunk: Buffer) => chunks.push(chunk))
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')))
    req.on('error', reject)
  })
}

/**
 * Loopback Streamable HTTP MCP for bots' cloud desktops, shaped like the
 * browser's (`browser-mcp.ts`). Each bot has its own bearer token, and a
 * token only ever drives its own bot's desktop.
 */
export function startComputerMcpServer(target: ComputerMcpTarget): Promise<ComputerMcpHandle> {
  const bots = new Map<string, string>() // token -> botId
  const tokens = new Map<string, string>() // botId -> token
  const tokenFor = (botId: string): string => {
    const existing = tokens.get(botId)
    if (existing !== undefined) return existing
    const next = randomBytes(24).toString('base64url')
    bots.set(next, botId)
    tokens.set(botId, next)
    return next
  }
  const revoke = (botId: string): void => {
    const token = tokens.get(botId)
    if (token === undefined) return
    bots.delete(token)
    tokens.delete(botId)
  }
  const authorized = (req: IncomingMessage): string | null => {
    const header = req.headers['authorization']
    if (typeof header !== 'string' || !header.startsWith('Bearer ')) return null
    return bots.get(header.slice('Bearer '.length)) ?? null
  }
  const server = createServer((req, res) => {
    void (async () => {
      const botId = authorized(req)
      if (botId === null) {
        json(res, 401, { error: 'unauthorized' })
        return
      }
      if (req.method !== 'POST') {
        json(res, 405, { error: 'POST required' })
        return
      }
      let parsed: JsonRpc
      try {
        parsed = JSON.parse(await readBody(req)) as JsonRpc
      } catch {
        json(res, 400, { error: 'invalid json' })
        return
      }
      if (authorized(req) !== botId) {
        json(res, 401, { error: 'unauthorized' })
        return
      }
      if (parsed.id === undefined) {
        void handleRpc(target, botId, parsed)
        res.writeHead(202)
        res.end()
        return
      }
      json(res, 200, await handleRpc(target, botId, parsed))
    })().catch((error: unknown) => {
      log.warn('computer mcp request failed', { error: String(error) })
      if (!res.headersSent) json(res, 500, { error: 'internal' })
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('computer mcp failed to bind'))
        return
      }
      resolve({
        url: `http://127.0.0.1:${String(address.port)}/mcp`,
        tokenFor,
        revoke,
        close: () => server.close(),
      })
    })
  })
}
