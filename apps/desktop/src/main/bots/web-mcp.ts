import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { randomBytes } from 'node:crypto'
import { createLogger } from '@ari/shared/logger'
import type { SessionMcpServer } from '@ari/providers/driver'
import {
  htmlToText,
  pagePublished,
  pageTitle,
  parseDuckDuckGo,
  type SearchResult,
} from './web-html'

const log = createLogger('desktop:web-mcp')

/** The server's name in every transport's MCP config. */
export const WEB_MCP_NAME = 'ari-web'

/** A desktop Chrome; some sites serve bots a stub or nothing at all. */
const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36'
export const FETCH_TIMEOUT_MS = 15_000
/** A response body is read up to this many bytes and the rest dropped. */
export const MAX_RESPONSE_BYTES = 3 * 1024 * 1024
export const MAX_FETCH_URLS = 8
export const DEFAULT_MAX_CHARS = 12_000
const MIN_MAX_CHARS = 500
const MAX_MAX_CHARS = 60_000
export const DEFAULT_SEARCH_LIMIT = 8
const MAX_SEARCH_LIMIT = 20

export const WEB_MCP_INSTRUCTIONS =
  'Fast web reading without a browser. For reading and research, call web_search, then one web_fetch with several of the result URLs at once; it is much faster than the browser. Use the ari-browser tools only for pages that need a login, clicking, typing or forms.'

export const WEB_MCP_TOOLS = [
  {
    name: 'web_search',
    description:
      'Search the web. Returns titles, URLs and snippets. Follow up with one web_fetch call holding several of the URLs.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'What to search for' },
        limit: {
          type: 'number',
          description: `Results to return, 1-${String(MAX_SEARCH_LIMIT)} (default ${String(DEFAULT_SEARCH_LIMIT)})`,
        },
      },
      required: ['query'],
      additionalProperties: false,
    },
  },
  {
    name: 'web_fetch',
    description: `Read up to ${String(MAX_FETCH_URLS)} web pages at once, in parallel. Returns each page's title, publish date when known, and readable text with links. Pass every URL you need in one call. Pages that need a login or JavaScript may come back thin; open those with the ari-browser tools.`,
    inputSchema: {
      type: 'object',
      properties: {
        urls: {
          type: 'array',
          items: { type: 'string' },
          minItems: 1,
          maxItems: MAX_FETCH_URLS,
          description: 'http(s) URLs to read',
        },
        maxChars: {
          type: 'number',
          description: `Text kept per page, ${String(MIN_MAX_CHARS)}-${String(MAX_MAX_CHARS)} (default ${String(DEFAULT_MAX_CHARS)})`,
        },
      },
      required: ['urls'],
      additionalProperties: false,
    },
  },
] as const

type Fetch = typeof globalThis.fetch

interface WebMcpResult {
  content: { type: 'text'; text: string }[]
  isError?: boolean
}

function textResult(text: string, isError = false): WebMcpResult {
  return { content: [{ type: 'text', text }], ...(isError ? { isError: true } : {}) }
}

function clamp(value: unknown, min: number, max: number, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(max, Math.max(min, Math.round(value)))
    : fallback
}

const BROWSER_HEADERS = {
  'user-agent': USER_AGENT,
  accept: 'text/html,application/xhtml+xml,application/xml;q=0.9,application/json;q=0.8,*/*;q=0.7',
  'accept-language': 'en-US,en;q=0.9',
}

/** Reads a body up to the cap; a longer one is cut there rather than refused. */
async function readCapped(response: Response): Promise<{ bytes: Uint8Array; cut: boolean }> {
  const reader = response.body?.getReader()
  if (reader === undefined) return { bytes: new Uint8Array(), cut: false }
  const chunks: Uint8Array[] = []
  let size = 0
  let cut = false
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    const room = MAX_RESPONSE_BYTES - size
    if (value.byteLength >= room) {
      chunks.push(value.subarray(0, room))
      size += room
      cut = true
      await reader.cancel().catch(() => undefined)
      break
    }
    chunks.push(value)
    size += value.byteLength
  }
  const bytes = new Uint8Array(size)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return { bytes, cut }
}

/** The body as text, in the charset the header or the page's own meta tag names. */
function decode(bytes: Uint8Array, contentType: string): string {
  const declared = /charset\s*=\s*["']?([\w-]+)/i.exec(contentType)?.[1]
  const sniffed = declared
    ? undefined
    : /<meta[^>]+charset\s*=\s*["']?([\w-]+)/i.exec(
        new TextDecoder('latin1').decode(bytes.subarray(0, 4096)),
      )?.[1]
  try {
    return new TextDecoder(declared ?? sniffed ?? 'utf-8').decode(bytes)
  } catch {
    return new TextDecoder('utf-8').decode(bytes)
  }
}

async function get(
  fetchImpl: Fetch,
  url: string,
  init: RequestInit = {},
): Promise<{ response: Response; text: string; cut: boolean }> {
  const response = await fetchImpl(url, {
    redirect: 'follow',
    ...init,
    headers: { ...BROWSER_HEADERS, ...(init.headers as Record<string, string> | undefined) },
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
  })
  const { bytes, cut } = await readCapped(response)
  return { response, text: decode(bytes, response.headers.get('content-type') ?? ''), cut }
}

function errorText(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'TimeoutError' || error.name === 'AbortError')
      return `timed out after ${String(FETCH_TIMEOUT_MS / 1000)} s`
    const cause = (error as { cause?: unknown }).cause
    return cause instanceof Error ? `${error.message}: ${cause.message}` : error.message
  }
  return String(error)
}

/** A search answer is reused for this long; a bot often repeats a query within a task. */
export const SEARCH_CACHE_MS = 10 * 60_000
const SEARCH_CACHE_MAX = 100
/**
 * After DuckDuckGo turns a search away, searches fail fast for this long.
 * Asking again while it limits this address only keeps the limit in place.
 */
export const SEARCH_COOLDOWN_MS = 3 * 60_000

class SearchRefused extends Error {}

/**
 * DuckDuckGo's HTML page, the one keyless search that returns relevant
 * results to a plain HTTP client (Bing answers those with unrelated pages).
 * It takes a form POST; when it limits an address it answers 202 or 403 with
 * a bot check instead of results.
 */
async function searchDuckDuckGo(fetchImpl: Fetch, query: string): Promise<SearchResult[]> {
  const { response, text } = await get(fetchImpl, 'https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ q: query }).toString(),
  })
  if ([202, 403, 429].includes(response.status) || text.includes('anomaly-modal'))
    throw new SearchRefused(`HTTP ${String(response.status)}`)
  if (!response.ok) throw new Error(`HTTP ${String(response.status)}`)
  return parseDuckDuckGo(text)
}

const REFUSED =
  'DuckDuckGo is limiting searches from this computer for a few minutes. Search with the ari-browser tools meanwhile, then read the result pages with one web_fetch.'

function searchText(query: string, results: readonly SearchResult[]): string {
  const lines = results.map(
    (result, index) =>
      `${String(index + 1)}. ${result.title || result.url}\n   ${result.url}${result.snippet ? `\n   ${result.snippet}` : ''}`,
  )
  return `Results for "${query}":\n\n${lines.join('\n\n')}`
}

/** Cuts text to `maxChars`, saying how much was dropped. */
function truncate(text: string, maxChars: number): string {
  if (text.length <= maxChars) return text
  return `${text.slice(0, maxChars)}\n…[truncated ${String(text.length - maxChars)} of ${String(text.length)} chars]`
}

interface PageRead {
  url: string
  finalUrl?: string
  status?: number
  title?: string | null
  published?: string | null
  text?: string
  error?: string
}

export async function readPage(fetchImpl: Fetch, url: string, maxChars: number): Promise<PageRead> {
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return { url, error: 'not a valid URL' }
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:')
    return { url, error: 'only http and https URLs can be read' }
  try {
    const { response, text, cut } = await get(fetchImpl, parsed.href)
    const finalUrl = response.url || parsed.href
    const type = (response.headers.get('content-type') ?? '').toLowerCase()
    const base = { url, finalUrl, status: response.status }
    const note = cut ? `\n…[response cut at ${String(MAX_RESPONSE_BYTES / 1024 / 1024)} MB]` : ''
    if (type.includes('json')) {
      let pretty = text
      try {
        pretty = JSON.stringify(JSON.parse(text), null, 2)
      } catch {
        // Not valid JSON after all (or cut short): pass it through as sent.
      }
      return { ...base, text: truncate(pretty, maxChars) + note }
    }
    const html = type.includes('html') || (type === '' && /^\s*</.test(text))
    if (!html) {
      if (type.startsWith('text/') || type.includes('xml'))
        return { ...base, text: truncate(text.trim(), maxChars) + note }
      return { ...base, error: `unsupported content type ${type || 'unknown'}` }
    }
    return {
      ...base,
      title: pageTitle(text),
      published: pagePublished(text),
      text: truncate(htmlToText(text, finalUrl), maxChars) + note,
    }
  } catch (error: unknown) {
    return { url, error: errorText(error) }
  }
}

function pageText(page: PageRead): string {
  const lines = [`url: ${page.url}`]
  if (page.finalUrl !== undefined && page.finalUrl !== page.url)
    lines.push(`finalUrl: ${page.finalUrl}`)
  if (page.status !== undefined) lines.push(`status: ${String(page.status)}`)
  if (page.title) lines.push(`title: ${page.title}`)
  if (page.published) lines.push(`published: ${page.published}`)
  if (page.error !== undefined) lines.push(`error: ${page.error}`)
  return page.text === undefined ? lines.join('\n') : `${lines.join('\n')}\n\n${page.text}`
}

/** Reads every URL at once; one failure is reported in its place, never fails the rest. */
export async function webFetch(
  fetchImpl: Fetch,
  urls: readonly string[],
  maxChars: number,
): Promise<WebMcpResult> {
  const pages = await Promise.all(urls.map((url) => readPage(fetchImpl, url, maxChars)))
  return {
    content: pages.map((page) => ({ type: 'text' as const, text: pageText(page) })),
    ...(pages.every((page) => page.error !== undefined) ? { isError: true } : {}),
  }
}

export interface WebToolsOptions {
  fetch?: Fetch
  now?: () => number
  /** Searches in a real browser page when DuckDuckGo turns plain HTTP away. */
  pageSearch?: (query: string) => Promise<SearchResult[]>
}

export interface WebTools {
  dispatch(name: string, args: Record<string, unknown>): Promise<WebMcpResult>
}

/** `web_search` and `web_fetch`, with the search cache and cooldown they share. */
export function createWebTools(options: WebToolsOptions = {}): WebTools {
  const fetchImpl = options.fetch ?? globalThis.fetch
  const now = options.now ?? Date.now
  const cache = new Map<string, { at: number; results: SearchResult[] }>()
  let refusedUntil = 0

  const search = async (query: string, limit: number): Promise<WebMcpResult> => {
    const key = query.toLowerCase()
    const cached = cache.get(key)
    if (cached !== undefined && now() - cached.at < SEARCH_CACHE_MS)
      return textResult(searchText(query, cached.results.slice(0, limit)))
    const lookup = async (): Promise<SearchResult[]> => {
      if (now() >= refusedUntil) {
        try {
          return await searchDuckDuckGo(fetchImpl, query)
        } catch (error: unknown) {
          if (!(error instanceof SearchRefused)) throw error
          refusedUntil = now() + SEARCH_COOLDOWN_MS
          log.info('web search refused; cooling down', { reason: error.message })
        }
      }
      if (options.pageSearch === undefined) throw new SearchRefused('cooling down')
      return options.pageSearch(query)
    }
    try {
      const seen = new Set<string>()
      const results = (await lookup()).filter(
        (result) => !seen.has(result.url) && seen.add(result.url),
      )
      if (results.length === 0)
        return textResult(
          `No results for "${query}". Try other words, or search with the ari-browser tools.`,
          true,
        )
      if (cache.size >= SEARCH_CACHE_MAX) cache.delete(cache.keys().next().value ?? '')
      cache.set(key, { at: now(), results })
      return textResult(searchText(query, results.slice(0, limit)))
    } catch (error: unknown) {
      if (error instanceof SearchRefused) return textResult(REFUSED, true)
      return textResult(
        `Web search failed (${errorText(error)}). Search with the ari-browser tools instead.`,
        true,
      )
    }
  }

  return {
    dispatch: async (name, args) => {
      if (name === 'web_search') {
        const query = typeof args['query'] === 'string' ? args['query'].trim() : ''
        if (!query) return textResult('query is required', true)
        return search(query, clamp(args['limit'], 1, MAX_SEARCH_LIMIT, DEFAULT_SEARCH_LIMIT))
      }
      if (name === 'web_fetch') {
        const raw = args['urls']
        const urls = Array.isArray(raw)
          ? [...new Set(raw.filter((url): url is string => typeof url === 'string' && url !== ''))]
          : []
        if (urls.length === 0) return textResult('urls must hold at least one URL', true)
        if (urls.length > MAX_FETCH_URLS)
          return textResult(`at most ${String(MAX_FETCH_URLS)} URLs per call`, true)
        const maxChars = clamp(args['maxChars'], MIN_MAX_CHARS, MAX_MAX_CHARS, DEFAULT_MAX_CHARS)
        return webFetch(fetchImpl, urls, maxChars)
      }
      return textResult(`unknown tool ${name}`, true)
    },
  }
}

// ───────── loopback MCP server ─────────

interface JsonRpc {
  jsonrpc?: string
  id?: number | string
  method?: string
  params?: unknown
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {}
}

async function handleRpc(
  message: JsonRpc,
  tools: WebTools,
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
        serverInfo: { name: WEB_MCP_NAME, version: '0.1.0' },
        instructions: WEB_MCP_INSTRUCTIONS,
      },
    }
  }
  if (method === 'notifications/initialized' || method === 'notifications/cancelled')
    return { jsonrpc: '2.0', id }
  if (method === 'ping') return { jsonrpc: '2.0', id, result: {} }
  if (method === 'tools/list') return { jsonrpc: '2.0', id, result: { tools: WEB_MCP_TOOLS } }
  if (method === 'tools/call') {
    const params = asRecord(message.params)
    const name = typeof params['name'] === 'string' ? params['name'] : ''
    const result = await tools.dispatch(name, asRecord(params['arguments']))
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

function bearer(req: IncomingMessage): string | null {
  const header = req.headers['authorization']
  return typeof header === 'string' && header.startsWith('Bearer ')
    ? header.slice('Bearer '.length)
    : null
}

export interface WebMcpHandle {
  url: string
  /** The bearer one session's calls carry. */
  tokenFor: (sessionId: string) => string
  revoke: (sessionId: string) => void
  close: () => void
}

/**
 * Loopback Streamable HTTP MCP with `web_search` and `web_fetch`, for bots.
 * Everything runs in Ari's main process; no API key, no paid service.
 */
export function startWebMcpServer(options: WebToolsOptions = {}): Promise<WebMcpHandle> {
  const tools = createWebTools(options)
  const sessions = new Map<string, string>()
  const tokens = new Map<string, string>()
  const tokenFor = (sessionId: string): string => {
    const existing = tokens.get(sessionId)
    if (existing !== undefined) return existing
    const next = randomBytes(24).toString('base64url')
    tokens.set(sessionId, next)
    sessions.set(next, sessionId)
    return next
  }
  const revoke = (sessionId: string): void => {
    const token = tokens.get(sessionId)
    if (token === undefined) return
    tokens.delete(sessionId)
    sessions.delete(token)
  }
  const server = createServer((req, res) => {
    void (async () => {
      const token = bearer(req)
      if (token === null || !sessions.has(token)) {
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
      if (parsed.id === undefined) {
        res.writeHead(202)
        res.end()
        return
      }
      json(res, 200, await handleRpc(parsed, tools))
    })().catch((error: unknown) => {
      log.warn('web mcp request failed', { error: String(error) })
      if (!res.headersSent) json(res, 500, { error: 'internal' })
    })
  })
  return new Promise((resolve, reject) => {
    server.once('error', reject)
    server.listen(0, '127.0.0.1', () => {
      const address = server.address()
      if (address === null || typeof address === 'string') {
        reject(new Error('web mcp failed to bind'))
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

/** A bot session's `ari-web` entry, carrying that session's own bearer. */
export function webSessionServer(handle: WebMcpHandle, sessionId: string): SessionMcpServer {
  return {
    kind: 'http',
    name: WEB_MCP_NAME,
    url: handle.url,
    headers: { Authorization: `Bearer ${handle.tokenFor(sessionId)}` },
  }
}

/**
 * `ari-web` once more as a stdio entry through the loopback proxy (the one the
 * in-app browser uses), for transports without remote MCP: Ari Core, and ACP
 * agents that never advertised HTTP. An ACP connection offered both sends only
 * one, over HTTP when the agent takes it.
 */
export function webStdioServers(
  servers: readonly SessionMcpServer[] | undefined,
  proxy: { path: string; execPath: string },
): SessionMcpServer[] {
  return (servers ?? []).flatMap((server) => {
    if (server.kind !== 'http' || server.name !== WEB_MCP_NAME) return []
    const token = server.headers['Authorization']?.replace(/^Bearer /, '') ?? ''
    return [
      {
        kind: 'stdio' as const,
        name: WEB_MCP_NAME,
        command: proxy.execPath,
        args: [proxy.path],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          ARI_BROWSER_MCP_URL: server.url,
          ARI_BROWSER_MCP_TOKEN: token,
        },
      },
    ]
  })
}
