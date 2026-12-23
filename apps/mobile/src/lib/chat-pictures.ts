import type { z } from 'zod'
import type { Message } from '@ari/contracts/message'
import type { remoteAttachmentSchema } from '@ari/contracts/remote'
import { fileKindOf } from '@ari/ui/file-kinds'
import { parseSharedFiles, splitVisualizations } from '@ari/ui/visualization-markdown'
import { conversationParts } from './conversation-parts'
import type { MobileSession } from './session'
import { baseName, fetchSharedFile, fromBase64, LargerThanAsked } from './shared-file'

/** A picture in a chat: one attached to a message, or a file an agent shared. */
export interface Picture {
  key: string
  name: string
  source: { kind: 'attachment'; id: string } | { kind: 'file'; path: string }
}

export const attachedPicture = (id: string, name: string): Picture => ({
  key: `attachment:${id}`,
  name,
  source: { kind: 'attachment', id },
})
export const sharedPicture = (path: string, title?: string): Picture => ({
  key: `file:${path}`,
  name: title ?? baseName(path),
  source: { kind: 'file', path },
})

/** Every picture in the chat, top to bottom: what a swipe in the viewer goes through. */
export function chatPictures(messages: readonly Message[]): Picture[] {
  const found = new Map<string, Picture>()
  const add = (picture: Picture): void => {
    if (!found.has(picture.key)) found.set(picture.key, picture)
  }
  for (const message of messages)
    for (const { part } of conversationParts(message.parts).parts) {
      if (part.type === 'image') add(attachedPicture(part.attachmentId, part.name))
      if (part.type !== 'text' || message.role !== 'assistant' || !part.text.includes('ari-file'))
        continue
      for (const piece of splitVisualizations(part.text))
        if (piece.kind === 'file' && piece.complete)
          for (const file of parseSharedFiles(piece.source))
            if (fileKindOf(file.path).kind === 'image') add(sharedPicture(file.path, file.title))
    }
  return [...found.values()]
}

/** What a phone's `<img>` can draw; the type comes from here, never from the file. */
const RASTER = ['image/png', 'image/jpeg', 'image/gif', 'image/webp', 'image/avif', 'image/bmp']
/** A shared picture this small is fetched without being asked. */
const UNASKED_BYTES = 1.5 * 1024 * 1024

export type PictureState =
  | { is: 'idle' }
  | { is: 'loading'; share: number | null }
  | { is: 'ready'; url: string; file: File; width?: number; height?: number }
  /** Too large to fetch unasked. */
  | { is: 'large'; size: number }
  | { is: 'failed'; reason: string }

const IDLE: PictureState = { is: 'idle' }

/** Pictures picked on this phone, drawn from here instead of fetched back from the computer. */
const picked = new Map<string, File>()
export function keepPicked(id: string, file: File): void {
  picked.set(id, file)
  // Only what is still on its way needs keeping; anything older is on the computer.
  if (picked.size > 12) picked.delete(picked.keys().next().value!)
}

/** The picture itself, while this phone still holds it. */
export const pickedPicture = (id: string): File | undefined => picked.get(id)

/** The pictures of one open chat, each fetched once and let go when the chat closes. */
export class PictureShelf {
  readonly #states = new Map<string, PictureState>()
  readonly #watchers = new Set<() => void>()
  #life = new AbortController()

  state = (key: string): PictureState => this.#states.get(key) ?? IDLE

  watch = (watcher: () => void): (() => void) => {
    this.#watchers.add(watcher)
    return () => this.#watchers.delete(watcher)
  }

  #set(key: string, state: PictureState): void {
    this.#states.set(key, state)
    for (const watcher of this.#watchers) watcher()
  }

  /** Fetches a picture unless it is here or on its way. Unasked, a large file waits for a tap. */
  async load(
    session: MobileSession,
    sessionId: string,
    picture: Picture,
    asked: boolean,
  ): Promise<void> {
    const now = this.state(picture.key).is
    if (now === 'loading' || now === 'ready' || (now === 'large' && !asked)) return
    const { signal } = this.#life
    this.#set(picture.key, { is: 'loading', share: null })
    try {
      const file = await this.#fetch(session, sessionId, picture, asked, signal)
      if (signal.aborted) return
      const url = await urlFor(file)
      const size = await measured(url)
      if (signal.aborted) {
        if (url.startsWith('blob:')) URL.revokeObjectURL(url)
        return
      }
      this.#set(picture.key, { is: 'ready', url, file, ...size })
    } catch (error) {
      if (signal.aborted) return
      this.#set(
        picture.key,
        error instanceof LargerThanAsked
          ? { is: 'large', size: error.size }
          : {
              is: 'failed',
              reason: error instanceof Error ? error.message : 'This picture could not be opened.',
            },
      )
    }
  }

  async #fetch(
    session: MobileSession,
    sessionId: string,
    { key, name, source }: Picture,
    asked: boolean,
    signal: AbortSignal,
  ): Promise<File> {
    if (source.kind === 'file') {
      const mime = fileKindOf(source.path).mime
      if (!RASTER.includes(mime) && mime !== 'image/svg+xml')
        throw new Error('This phone cannot show this kind of picture.')
      const fetched = await fetchSharedFile(
        session,
        { sessionId, path: source.path },
        {
          signal,
          ...(asked ? {} : { upTo: UNASKED_BYTES }),
          onProgress: (share) => {
            if (!signal.aborted) this.#set(key, { is: 'loading', share })
          },
        },
      )
      return new File(fetched.bytes, fetched.name, { type: mime })
    }
    const kept = picked.get(source.id)
    if (kept !== undefined) return kept
    const result = await session.query<z.infer<typeof remoteAttachmentSchema>>('attachments.read', {
      sessionId,
      attachmentId: source.id,
    })
    if (result.attachment === null)
      throw new Error(result.error ?? 'This picture is no longer on your computer.')
    if (!RASTER.includes(result.attachment.mimeType))
      throw new Error('This phone cannot show this kind of picture.')
    return new File([fromBase64(result.attachment.dataBase64)], name, {
      type: result.attachment.mimeType,
    })
  }

  /** Lets go of everything; the shelf can be filled again. */
  clear(): void {
    this.#life.abort()
    this.#life = new AbortController()
    for (const state of this.#states.values())
      if (state.is === 'ready' && state.url.startsWith('blob:')) URL.revokeObjectURL(state.url)
    this.#states.clear()
  }
}

/** Decodes a picture before it is drawn and says its size, so its place is right at once. */
async function measured(url: string): Promise<{ width?: number; height?: number }> {
  const image = new Image()
  if (typeof image.decode !== 'function') return {}
  image.src = url
  await image.decode().catch(() => {
    throw new Error('This phone cannot show this picture.')
  })
  // A drawing without a size of its own has none to give.
  return image.naturalWidth === 0 ? {} : { width: image.naturalWidth, height: image.naturalHeight }
}

/**
 * An address for `<img>`. A drawing (SVG) can carry a script, and opened on its
 * own from a blob address it would run as this app, next to this phone's keys.
 * A data address never opens that way.
 */
async function urlFor(file: File): Promise<string> {
  if (file.type !== 'image/svg+xml') return URL.createObjectURL(file)
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(await file.text())}`
}
