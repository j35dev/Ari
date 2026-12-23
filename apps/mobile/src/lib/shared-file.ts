import {
  MAX_REMOTE_SHARED_FILE_BYTES,
  REMOTE_SHARED_FILE_PIECE_BYTES,
  type RemoteSharedFile,
} from '@ari/contracts/remote'
import type { MobileSession } from './session'

type Asker = Pick<MobileSession, 'query'>
type Piece = NonNullable<RemoteSharedFile['file']>

/** Pieces asked for at once: enough to fill a slow line, few enough to stop quickly. */
const AT_ONCE = 3
/** A file written to while it is read is started again this often before giving up. */
const RESTARTS = 3

/** The file is larger than the caller wanted without being asked. */
export class LargerThanAsked extends Error {
  readonly size: number
  constructor(size: number) {
    super('This file is larger than this phone fetches by itself.')
    this.name = 'LargerThanAsked'
    this.size = size
  }
}

class Rewritten extends Error {}

export interface FetchedFile {
  name: string
  size: number
  bytes: Uint8Array<ArrayBuffer>[]
}

export function fromBase64(data: string): Uint8Array<ArrayBuffer> {
  const text = atob(data)
  const bytes = new Uint8Array(text.length)
  for (let index = 0; index < text.length; index++) bytes[index] = text.charCodeAt(index)
  return bytes
}

/**
 * A file an agent shared, piece by piece. A file that changed between two
 * pieces is read again from the start, so what arrives is never half of each.
 */
export async function fetchSharedFile(
  session: Asker,
  request: { sessionId: string; path: string },
  options: {
    signal?: AbortSignal
    onProgress?: (share: number) => void
    /** Stops after the first piece when the file is larger than this. */
    upTo?: number
  } = {},
): Promise<FetchedFile> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await readWhole(session, request, options)
    } catch (error) {
      if (!(error instanceof Rewritten)) throw error
      if (attempt >= RESTARTS)
        throw new Error('This file keeps changing on your computer. Try again in a moment.', {
          cause: error,
        })
    }
  }
}

async function readWhole(
  session: Asker,
  request: { sessionId: string; path: string },
  options: { signal?: AbortSignal; onProgress?: (share: number) => void; upTo?: number },
): Promise<FetchedFile> {
  const ask = async (offset: number): Promise<Piece> => {
    options.signal?.throwIfAborted()
    const answer = await session.query<RemoteSharedFile | null>('sharedFile.read', {
      ...request,
      offset,
    })
    options.signal?.throwIfAborted()
    if (answer === null) throw new Error('This phone cannot open files from this chat.')
    if (answer.file === null)
      throw new Error(answer.error ?? 'Your computer could not read this file.')
    return answer.file
  }
  const first = await ask(0)
  if (first.size > MAX_REMOTE_SHARED_FILE_BYTES)
    throw new Error('This file is too large for your phone. Open it on your computer.')
  if (options.upTo !== undefined && first.size > options.upTo) throw new LargerThanAsked(first.size)
  const pieces = new Map<number, Uint8Array<ArrayBuffer>>([[0, fromBase64(first.dataBase64)]])
  let held = pieces.get(0)!.length
  const report = (): void => options.onProgress?.(first.size === 0 ? 1 : held / first.size)
  report()
  const step = first.nextOffset ?? REMOTE_SHARED_FILE_PIECE_BYTES
  const waiting: number[] = []
  if (first.nextOffset !== null)
    for (let offset = first.nextOffset; offset < first.size; offset += step) waiting.push(offset)
  const work = async (): Promise<void> => {
    for (let offset = waiting.shift(); offset !== undefined; offset = waiting.shift()) {
      const piece = await ask(offset)
      const bytes = fromBase64(piece.dataBase64)
      if (
        piece.modifiedAt !== first.modifiedAt ||
        piece.size !== first.size ||
        bytes.length !== Math.min(step, first.size - offset)
      )
        throw new Rewritten()
      pieces.set(offset, bytes)
      held += bytes.length
      report()
    }
  }
  try {
    await Promise.all(Array.from({ length: AT_ONCE }, work))
  } finally {
    waiting.length = 0
  }
  const bytes = [...pieces].sort(([a], [b]) => a - b).map(([, piece]) => piece)
  return { name: first.name, size: first.size, bytes }
}

/** "240 KB", "3.1 MB". */
export function fileSize(bytes: number): string {
  if (bytes < 1024) return `${bytes} bytes`
  if (bytes < 1024 * 1024) return `${Math.round(bytes / 1024)} KB`
  return `${(bytes / 1024 / 1024).toFixed(1)} MB`
}

export function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}
