import { randomBytes } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import { basename } from 'node:path'
import { Readable } from 'node:stream'
import { protocol } from 'electron'
import {
  LIVE_PAGE_POLICY,
  livePageDocument,
  MOCKUP_BYTES_MAX,
  mockupDocument,
} from '@ari/contracts/widgets'
import { fileKindOf } from '@ari/ui/file-kinds'

/**
 * Files an agent shares in chat reach the preview panel through this scheme.
 * An address names a random token, never a path: only `sharedFile.resolve`,
 * called by the app window, hands tokens out.
 */
export const SHARED_FILE_SCHEME = 'ari-shared-file'

export const sharedFileSchemePrivileges = {
  scheme: SHARED_FILE_SCHEME,
  // `stream` lets audio and video seek with range requests.
  privileges: {
    standard: true,
    secure: true,
    supportFetchAPI: true,
    corsEnabled: true,
    stream: true,
  },
}

/**
 * An agent-made page runs its own script in an opaque-origin frame. It may load
 * public libraries and assets, but cannot frame anything, submit forms, or
 * reach Ari's own schemes.
 */
export const SHARED_PAGE_POLICY =
  "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' https:; style-src 'unsafe-inline' https:; img-src data: blob: https:; font-src data: https:; media-src data: blob: https:; connect-src https:; frame-src 'none'; form-action 'none'; base-uri 'none'; sandbox allow-scripts"

/** Everything else is data; opened as a page it runs nothing. */
const SHARED_DATA_POLICY = "default-src 'none'; img-src data:; style-src 'unsafe-inline'; sandbox"

const MAX_TOKENS = 2_000
/** A page drawn inside a reply is a small visual, not an app. */
const MAX_LIVE_BYTES = 2 * 1024 * 1024
const tokenByPath = new Map<string, string>()
const pathByToken = new Map<string, string>()

/** A stable address for one real file path, for the life of the app. */
export function sharedFileUrl(path: string): string {
  let token = tokenByPath.get(path)
  if (token === undefined) {
    token = randomBytes(18).toString('base64url')
    tokenByPath.set(path, token)
    pathByToken.set(token, path)
    if (tokenByPath.size > MAX_TOKENS) {
      const [oldestPath, oldestToken] = tokenByPath.entries().next().value as [string, string]
      tokenByPath.delete(oldestPath)
      pathByToken.delete(oldestToken)
    }
  }
  return `${SHARED_FILE_SCHEME}://f/${token}/${encodeURIComponent(basename(path))}`
}

function parseRange(header: string | null, size: number): { start: number; end: number } | null {
  const match = header === null ? null : /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!match || (match[1] === '' && match[2] === '')) return null
  if (match[1] === '') {
    const suffix = Number(match[2])
    return { start: Math.max(0, size - suffix), end: size - 1 }
  }
  const start = Number(match[1])
  const end = match[2] === '' ? size - 1 : Math.min(Number(match[2]), size - 1)
  return start <= end ? { start, end } : { start: size, end: size - 1 }
}

export async function sharedFileResponse(request: Request): Promise<Response> {
  let token: string | undefined
  let live = false
  let mockup = false
  try {
    const url = new URL(request.url)
    if (url.host === 'f') token = url.pathname.split('/')[1]
    live = url.searchParams.has('live')
    mockup = url.searchParams.has('mockup')
  } catch {
    token = undefined
  }
  const path = token === undefined ? undefined : pathByToken.get(token)
  if (path === undefined) return new Response(null, { status: 404 })
  const info = await stat(path).catch(() => null)
  if (!info?.isFile()) return new Response(null, { status: 404 })

  const { kind, mime } = fileKindOf(path)
  if (live || mockup) {
    if (kind !== 'html' || info.size > (mockup ? MOCKUP_BYTES_MAX : MAX_LIVE_BYTES))
      return new Response(null, { status: 415 })
    const draw = mockup ? mockupDocument : livePageDocument
    return new Response(draw(await readFile(path, 'utf8')), {
      headers: {
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Content-Security-Policy': LIVE_PAGE_POLICY,
      },
    })
  }
  const textual = mime.startsWith('text/') || mime === 'image/svg+xml'
  const headers: Record<string, string> = {
    'Content-Type': textual ? `${mime}; charset=utf-8` : mime,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Access-Control-Allow-Origin': '*',
    'Accept-Ranges': 'bytes',
  }
  headers['Content-Security-Policy'] = kind === 'html' ? SHARED_PAGE_POLICY : SHARED_DATA_POLICY

  const range = parseRange(request.headers.get('range'), info.size)
  if (range !== null && range.start >= info.size)
    return new Response(null, {
      status: 416,
      headers: { ...headers, 'Content-Range': `bytes */${info.size}` },
    })
  const start = range?.start ?? 0
  const end = range?.end ?? info.size - 1
  const body =
    request.method === 'HEAD' || info.size === 0
      ? null
      : (Readable.toWeb(createReadStream(path, { start, end })) as ReadableStream<Uint8Array>)
  headers['Content-Length'] = String(info.size === 0 ? 0 : end - start + 1)
  if (range !== null) headers['Content-Range'] = `bytes ${start}-${end}/${info.size}`
  return new Response(body, { status: range === null ? 200 : 206, headers })
}

export function handleSharedFiles(): void {
  protocol.handle(SHARED_FILE_SCHEME, sharedFileResponse)
}
