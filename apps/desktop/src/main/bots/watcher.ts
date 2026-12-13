import { exec } from 'node:child_process'
import { createHash } from 'node:crypto'
import { readdir, readFile, stat } from 'node:fs/promises'
import { promisify } from 'node:util'
import type { BotWatcher } from '@ari/contracts/bots'

const execAsync = promisify(exec)
const WATCH_TIMEOUT_MS = 15_000
const WATCH_MAX_BUFFER = 512 * 1024

export interface WatchResult {
  changed: boolean
  hash: string
  detail: string
}

function sha256(content: string | Buffer): string {
  return createHash('sha256').update(content).digest('hex')
}

/** Strips script/style tags and collapses whitespace so trivial HTML churn does not false-trigger. */
function normalizeWebText(raw: string): string {
  return raw
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
}

/**
 * Evaluates a routine's zero-token change watcher locally before waking the
 * model. Returns `changed: true` on the very first run (no baseline hash yet)
 * or whenever the observed content hash differs from `lastHash`.
 */
export async function evaluateWatcher(
  watch: BotWatcher,
  lastHash: string | null | undefined,
  cwd: string,
  fetchImpl: typeof fetch = fetch,
): Promise<WatchResult> {
  let payload: string | Buffer
  if (watch.kind === 'url') {
    const response = await fetchImpl(watch.target, {
      signal: AbortSignal.timeout(WATCH_TIMEOUT_MS),
      headers: {
        'User-Agent': 'AriBotWatcher/1.0',
        Accept: 'text/html,application/xml,application/rss+xml,application/json,text/plain,*/*',
      },
    })
    if (!response.ok) {
      throw new Error(`Watcher HTTP ${String(response.status)} for ${watch.target}`)
    }
    const text = await response.text()
    const contentType = response.headers.get('content-type') ?? ''
    payload = contentType.includes('html') ? normalizeWebText(text) : text.trim()
  } else if (watch.kind === 'file') {
    const info = await stat(watch.target)
    if (info.isDirectory()) {
      const entries = (await readdir(watch.target)).sort()
      const lines = await Promise.all(
        entries.slice(0, 500).map(async (entry) => {
          const item = await stat(`${watch.target}/${entry}`).catch(() => null)
          return `${entry}:${item ? `${item.size}:${Math.round(item.mtimeMs)}` : 'missing'}`
        }),
      )
      payload = lines.join('\n')
    } else {
      payload = await readFile(watch.target)
    }
  } else {
    const { stdout, stderr } = await execAsync(watch.target, {
      cwd,
      timeout: WATCH_TIMEOUT_MS,
      maxBuffer: WATCH_MAX_BUFFER,
      windowsHide: true,
    })
    payload = `${stdout}\n${stderr}`.trim()
  }

  const hash = sha256(payload)
  if (!lastHash) {
    return { changed: true, hash, detail: 'Initial watcher baseline captured.' }
  }
  if (hash === lastHash) {
    return { changed: false, hash, detail: 'No change detected (0 tokens).' }
  }
  return { changed: true, hash, detail: 'Change detected.' }
}
