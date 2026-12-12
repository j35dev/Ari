// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  createWebTools,
  SEARCH_CACHE_MS,
  SEARCH_COOLDOWN_MS,
  startWebMcpServer,
  WEB_MCP_INSTRUCTIONS,
  WEB_MCP_TOOLS,
  webSessionServer,
  webStdioServers,
  type WebMcpHandle,
} from './web-mcp'

type Fetch = typeof globalThis.fetch

function respond(body: string, type: string, status = 200, url = ''): Response {
  const response = new Response(body, { status, headers: { 'content-type': type } })
  if (url) Object.defineProperty(response, 'url', { value: url })
  return response
}

function urlOf(input: Parameters<Fetch>[0]): string {
  return typeof input === 'string' ? input : input instanceof URL ? input.href : input.url
}

function dispatchWebMcpTool(name: string, args: Record<string, unknown>, fetchImpl?: Fetch) {
  return createWebTools(fetchImpl ? { fetch: fetchImpl } : {}).dispatch(name, args)
}

function texts(result: { content: { text: string }[] }): string[] {
  return result.content.map((item) => item.text)
}

describe('web_fetch', () => {
  it('reads every URL at once and reports a failed one in its place', async () => {
    let inFlight = 0
    let peak = 0
    const fetchImpl = vi.fn<Fetch>(async (input) => {
      const url = urlOf(input)
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 20))
      inFlight -= 1
      if (url.includes('broken')) throw new TypeError('fetch failed')
      if (url.includes('api'))
        return respond('{"a":[1,2]}', 'application/json; charset=utf-8', 200, url)
      return respond(
        '<html><head><title>Hello</title><meta property="article:published_time" content="2026-12-11"></head><body><p>Readable body.</p></body></html>',
        'text/html',
        200,
        'https://example.com/final',
      )
    })
    const result = await dispatchWebMcpTool(
      'web_fetch',
      { urls: ['https://example.com/page', 'https://broken.example/', 'https://example.com/api'] },
      fetchImpl,
    )
    expect(peak).toBe(3)
    expect(result.isError).toBeUndefined()
    const [page, broken, api] = texts(result)
    expect(page).toBe(
      [
        'url: https://example.com/page',
        'finalUrl: https://example.com/final',
        'status: 200',
        'title: Hello',
        'published: 2026-12-11',
        '',
        'Readable body.',
      ].join('\n'),
    )
    expect(broken).toBe('url: https://broken.example/\nerror: fetch failed')
    expect(api).toContain('{\n  "a": [\n    1,\n    2\n  ]\n}')
  })

  it('sends a desktop browser user agent and follows redirects', async () => {
    const fetchImpl = vi.fn<Fetch>(async () => respond('plain', 'text/plain'))
    await dispatchWebMcpTool('web_fetch', { urls: ['https://example.com/'] }, fetchImpl)
    const init = fetchImpl.mock.calls[0]?.[1]
    expect(init?.redirect).toBe('follow')
    expect((init?.headers as Record<string, string>)['user-agent']).toContain('Chrome/')
    expect(init?.signal).toBeInstanceOf(AbortSignal)
  })

  it('truncates text with a marker and refuses non-web URLs', async () => {
    const fetchImpl = vi.fn<Fetch>(async () => respond('x'.repeat(2000), 'text/plain'))
    const result = await dispatchWebMcpTool(
      'web_fetch',
      { urls: ['https://example.com/long', 'file:///etc/passwd'], maxChars: 500 },
      fetchImpl,
    )
    const [long, file] = texts(result)
    expect(long).toContain(`${'x'.repeat(500)}\n…[truncated 1500 of 2000 chars]`)
    expect(file).toBe('url: file:///etc/passwd\nerror: only http and https URLs can be read')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
  })

  it('validates its arguments', async () => {
    const none = await dispatchWebMcpTool('web_fetch', { urls: [] })
    expect(none.isError).toBe(true)
    const many = await dispatchWebMcpTool('web_fetch', {
      urls: Array.from({ length: 9 }, (_, i) => `https://example.com/${String(i)}`),
    })
    expect(texts(many)[0]).toBe('at most 8 URLs per call')
  })
})

describe('web_search', () => {
  const ddg =
    '<div class="result results_links web-result"><a class="result__a" href="https://a.example/">A</a><a class="result__snippet">About A</a></div>'

  it('searches DuckDuckGo with a form post', async () => {
    const fetchImpl = vi.fn<Fetch>(async () => respond(ddg, 'text/html'))
    const result = await dispatchWebMcpTool('web_search', { query: 'news' }, fetchImpl)
    expect(texts(result)[0]).toBe('Results for "news":\n\n1. A\n   https://a.example/\n   About A')
    const [url, init] = fetchImpl.mock.calls[0] ?? []
    expect(url).toBe('https://html.duckduckgo.com/html/')
    expect(init?.method).toBe('POST')
    expect(init?.body).toBe('q=news')
  })

  it('answers a repeated query from its cache', async () => {
    let now = 0
    const fetchImpl = vi.fn<Fetch>(async () => respond(ddg, 'text/html'))
    const tools = createWebTools({ fetch: fetchImpl, now: () => now })
    await tools.dispatch('web_search', { query: 'News' })
    const again = await tools.dispatch('web_search', { query: 'news ' })
    expect(texts(again)[0]).toContain('https://a.example/')
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    now += SEARCH_CACHE_MS
    await tools.dispatch('web_search', { query: 'news' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('sends the agent to the browser while DuckDuckGo refuses, without asking again', async () => {
    let now = 0
    const fetchImpl = vi.fn<Fetch>(async () =>
      respond('<div class="anomaly-modal"></div>', 'text/html', 202),
    )
    const tools = createWebTools({ fetch: fetchImpl, now: () => now })
    const first = await tools.dispatch('web_search', { query: 'a' })
    expect(first.isError).toBe(true)
    expect(texts(first)[0]).toContain('ari-browser')
    await tools.dispatch('web_search', { query: 'b' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    now += SEARCH_COOLDOWN_MS
    await tools.dispatch('web_search', { query: 'c' })
    expect(fetchImpl).toHaveBeenCalledTimes(2)
  })

  it('searches in a browser page while DuckDuckGo refuses plain requests', async () => {
    const fetchImpl = vi.fn<Fetch>(async () =>
      respond('<div class="anomaly-modal"></div>', 'text/html', 202),
    )
    const pageSearch = vi.fn(async (query: string) => [
      { title: `About ${query}`, url: 'https://b.example/', snippet: 'From the page' },
    ])
    const tools = createWebTools({ fetch: fetchImpl, now: () => 0, pageSearch })
    const first = await tools.dispatch('web_search', { query: 'a' })
    expect(first.isError).toBeUndefined()
    expect(texts(first)[0]).toContain('https://b.example/')
    // The cooldown skips straight to the page.
    await tools.dispatch('web_search', { query: 'b' })
    expect(fetchImpl).toHaveBeenCalledTimes(1)
    expect(pageSearch.mock.calls.map(([query]) => query)).toEqual(['a', 'b'])
  })

  it('reports a network failure and an empty page as errors', async () => {
    const down = await dispatchWebMcpTool(
      'web_search',
      { query: 'news' },
      vi.fn<Fetch>(async () => {
        throw new TypeError('fetch failed')
      }),
    )
    expect(down.isError).toBe(true)
    expect(texts(down)[0]).toContain('fetch failed')
    const empty = await dispatchWebMcpTool(
      'web_search',
      { query: 'zzz' },
      vi.fn<Fetch>(async () => respond('<p>No results.</p>', 'text/html')),
    )
    expect(texts(empty)[0]).toContain('No results for "zzz"')
  })
})

describe('startWebMcpServer', () => {
  let handle: WebMcpHandle | null = null
  afterEach(() => handle?.close())

  async function post(token: string | null, body: unknown): Promise<Response> {
    if (!handle) throw new Error('no server')
    return fetch(handle.url, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      },
      body: JSON.stringify(body),
    })
  }

  it('answers initialize and tools/list for a session token, and nothing after revoke', async () => {
    handle = await startWebMcpServer({ fetch: vi.fn<Fetch>() })
    expect(handle.url).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/mcp$/)
    const token = handle.tokenFor('sess-a')
    expect(handle.tokenFor('sess-a')).toBe(token)
    expect((await post(null, { jsonrpc: '2.0', id: 1, method: 'tools/list' })).status).toBe(401)
    const init = (await (
      await post(token, { jsonrpc: '2.0', id: 1, method: 'initialize' })
    ).json()) as { result: { instructions: string; serverInfo: { name: string } } }
    expect(init.result.serverInfo.name).toBe('ari-web')
    expect(init.result.instructions).toBe(WEB_MCP_INSTRUCTIONS)
    const list = (await (
      await post(token, { jsonrpc: '2.0', id: 2, method: 'tools/list' })
    ).json()) as { result: { tools: { name: string }[] } }
    expect(list.result.tools.map((tool) => tool.name)).toEqual(
      WEB_MCP_TOOLS.map((tool) => tool.name),
    )
    expect(
      (await post(token, { jsonrpc: '2.0', method: 'notifications/initialized' })).status,
    ).toBe(202)
    handle.revoke('sess-a')
    expect((await post(token, { jsonrpc: '2.0', id: 3, method: 'tools/list' })).status).toBe(401)
  })

  it('runs tools/call through the given fetch', async () => {
    const fetchImpl = vi.fn<Fetch>(async () => respond('hello', 'text/plain'))
    handle = await startWebMcpServer({ fetch: fetchImpl })
    const reply = (await (
      await post(handle.tokenFor('s'), {
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'web_fetch', arguments: { urls: ['https://example.com/'] } },
      })
    ).json()) as { result: { content: { text: string }[] } }
    expect(reply.result.content[0]?.text).toBe('url: https://example.com/\nstatus: 200\n\nhello')
  })
})

describe('session entries', () => {
  it('gives a session its own bearer, and a stdio twin through the proxy', () => {
    const handle: WebMcpHandle = {
      url: 'http://127.0.0.1:1234/mcp',
      tokenFor: (sessionId) => `token-${sessionId}`,
      revoke: vi.fn(),
      close: vi.fn(),
    }
    const http = webSessionServer(handle, 'chat')
    expect(http).toEqual({
      kind: 'http',
      name: 'ari-web',
      url: 'http://127.0.0.1:1234/mcp',
      headers: { Authorization: 'Bearer token-chat' },
    })
    const other = { kind: 'http' as const, name: 'github', url: 'https://x', headers: {} }
    expect(webStdioServers([other, http], { path: '/p/proxy.mjs', execPath: '/ari' })).toEqual([
      {
        kind: 'stdio',
        name: 'ari-web',
        command: '/ari',
        args: ['/p/proxy.mjs'],
        env: {
          ELECTRON_RUN_AS_NODE: '1',
          ARI_BROWSER_MCP_URL: 'http://127.0.0.1:1234/mcp',
          ARI_BROWSER_MCP_TOKEN: 'token-chat',
        },
      },
    ])
    expect(webStdioServers(undefined, { path: '/p', execPath: '/ari' })).toEqual([])
  })
})
