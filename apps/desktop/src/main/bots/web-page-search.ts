import { BrowserWindow } from 'electron'
import type { SearchResult } from './web-html'

/** How long one search may take before it gives up. */
const SEARCH_TIMEOUT_MS = 12_000
/** Results render a moment after load; this is how often the page is checked. */
const POLL_MS = 150
/** The hidden page is kept this long after the last search, then closed. */
const IDLE_CLOSE_MS = 2 * 60_000

// Runs in the results page. DuckDuckGo's own page links results directly.
const READ_RESULTS = `(() => {
  const rows = [...document.querySelectorAll('article[data-testid="result"]')]
  return rows.map((row) => {
    const link = row.querySelector('a[data-testid="result-title-a"]')
    const snippet = row.querySelector('[data-result="snippet"]')
    return {
      title: (link?.textContent ?? '').trim(),
      url: link?.href ?? '',
      snippet: (snippet?.textContent ?? '').replace(/\\s+/g, ' ').trim(),
    }
  })
})()`

/**
 * Web search in a hidden Chromium page, for when DuckDuckGo turns plain HTTP
 * searches away: a real browser keeps getting results for a while after the
 * HTML endpoint starts asking for a bot check. One page, one search at a time,
 * in a partition of its own so it never touches a bot's logins.
 */
export function createPageSearch(): {
  search(query: string): Promise<SearchResult[]>
  close(): void
} {
  let window: BrowserWindow | null = null
  let idle: ReturnType<typeof setTimeout> | null = null
  let queue: Promise<unknown> = Promise.resolve()

  const page = (): BrowserWindow => {
    if (window !== null && !window.isDestroyed()) return window
    window = new BrowserWindow({
      show: false,
      webPreferences: { partition: 'ari-web-search', sandbox: true, contextIsolation: true },
    })
    const contents = window.webContents
    // A plain Chrome user agent; the Electron and app tokens draw bot checks.
    contents.setUserAgent(contents.getUserAgent().replace(/ (Electron|ari|Ari)\/\S+/g, ''))
    contents.setAudioMuted(true)
    contents.setWindowOpenHandler(() => ({ action: 'deny' }))
    return window
  }

  const close = (): void => {
    if (idle !== null) clearTimeout(idle)
    idle = null
    if (window !== null && !window.isDestroyed()) window.destroy()
    window = null
  }

  const run = async (query: string): Promise<SearchResult[]> => {
    if (idle !== null) clearTimeout(idle)
    const contents = page().webContents
    const deadline = Date.now() + SEARCH_TIMEOUT_MS
    const url = `https://duckduckgo.com/?ia=web&kp=-2&q=${encodeURIComponent(query)}`
    // A redirect inside the page aborts the first load; the page still arrives.
    await contents.loadURL(url).catch(() => undefined)
    try {
      while (Date.now() < deadline) {
        const rows = (await contents.executeJavaScript(READ_RESULTS)) as SearchResult[]
        const found = rows.filter((row) => row.title !== '' && /^https?:/.test(row.url))
        if (found.length > 0) return found
        await new Promise((resolve) => setTimeout(resolve, POLL_MS))
      }
      throw new Error('the search page showed no results')
    } finally {
      idle = setTimeout(close, IDLE_CLOSE_MS)
    }
  }

  return {
    search: (query) => {
      const next = queue.then(() => run(query))
      queue = next.catch(() => undefined)
      return next
    },
    close,
  }
}
