import { open } from 'node:fs/promises'
import { basename } from 'node:path'
import type { Message } from '@ari/contracts/message'
import {
  MAX_REMOTE_SHARED_FILE_BYTES,
  REMOTE_SHARED_FILE_PIECE_BYTES,
  type RemoteSharedFile,
} from '@ari/contracts/remote'
import { createLogger } from '@ari/shared/logger'
import { fileKindOf } from '@ari/ui/file-kinds'
import { parseSharedFiles, splitVisualizations } from '@ari/ui/visualization-markdown'
import { resolveLocalFileTarget } from './local-file-link'
import { isCredentialPath } from './remote-files'

const log = createLogger('desktop:remote-shared-files')

const refuse = (error: string): RemoteSharedFile => ({ file: null, error })

/**
 * A reply's text as the chat draws it. It is saved in the small pieces it was
 * streamed in, so one share block usually spans many of them; whatever stands
 * between two texts keeps them apart.
 */
function drawnTexts(message: Message): string[] {
  const texts: string[] = []
  let joins = false
  for (const part of message.parts) {
    if (part.type === 'text') {
      if (joins) texts[texts.length - 1] += part.text
      else texts.push(part.text)
    }
    joins = part.type === 'text'
  }
  return texts
}

/** Whether an agent's reply in this chat shared exactly this path. */
export function sharedInChat(messages: readonly Message[], path: string): boolean {
  return messages.some(
    (message) =>
      message.role === 'assistant' &&
      drawnTexts(message).some((text) =>
        splitVisualizations(text).some(
          (piece) =>
            piece.kind === 'file' &&
            piece.complete &&
            parseSharedFiles(piece.source).some((file) => file.path === path),
        ),
      ),
  )
}

/**
 * One piece of a file an agent shared in a chat. The chat is the authority: a
 * phone names a path a reply already shared, never one of its own choosing.
 */
export async function readSharedFile(
  messages: readonly Message[],
  workspace: () => Promise<string | null>,
  request: { path: string; offset: number },
  /** The machine the chat's agent runs on, when that is another one. */
  machine?: string,
): Promise<RemoteSharedFile> {
  if (machine !== undefined) return refuse(`This file is on ${machine}.`)
  if (!sharedInChat(messages, request.path)) return refuse('This file was not shared in this chat.')
  const found = await resolveLocalFileTarget(request.path, workspace)
  if ('reason' in found) return refuse('This file is no longer on your computer.')
  if (!found.info.isFile()) return refuse('This is a folder. Open it on your computer.')
  if (isCredentialPath(found.path))
    return refuse('This file can hold passwords or keys, so it only opens on your computer.')
  try {
    const handle = await open(found.path, 'r')
    try {
      const info = await handle.stat()
      if (info.size > MAX_REMOTE_SHARED_FILE_BYTES)
        return refuse('This file is too large for your phone. Open it on your computer.')
      const offset = Math.min(request.offset, info.size)
      const buffer = Buffer.alloc(Math.min(REMOTE_SHARED_FILE_PIECE_BYTES, info.size - offset))
      const { bytesRead } = await handle.read(buffer, 0, buffer.length, offset)
      const end = offset + bytesRead
      return {
        file: {
          name: basename(found.path),
          mimeType: fileKindOf(found.path).mime,
          size: info.size,
          modifiedAt: info.mtimeMs,
          offset,
          dataBase64: buffer.subarray(0, bytesRead).toString('base64'),
          nextOffset: bytesRead > 0 && end < info.size ? end : null,
        },
        error: null,
      }
    } finally {
      await handle.close()
    }
  } catch {
    log.warn('shared file read unavailable')
    return refuse('Your computer could not read this file.')
  }
}
