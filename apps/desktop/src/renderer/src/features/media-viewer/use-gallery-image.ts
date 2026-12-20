import { useEffect, useState } from 'react'
import { rpc } from '../../lib/rpc'
import { attachmentDataUrl } from '../transcript/attachment-urls'
import type { GallerySource } from './media-viewer-store'

/** An image ready to draw; `path` is set when it is a file on this computer. */
export interface LoadedImage {
  url: string
  path?: string
  size?: number
}

export type GalleryImageState = LoadedImage | 'loading' | 'missing'

/**
 * Answers per source while the viewer is open, so stepping back and forth or
 * drawing the filmstrip asks once. Files are looked up again on the next
 * open: an agent often rewrites an image it already shared.
 */
const answers = new Map<string, Promise<LoadedImage | null>>()

export function forgetGalleryImages(): void {
  answers.clear()
}

function sourceKey(source: GallerySource): string {
  switch (source.kind) {
    case 'attachment':
      return `a:${source.client.viewKey}:${source.attachmentId}`
    case 'file':
      return `f:${source.sessionId ?? ''}:${source.path}`
    case 'url':
      return `u:${source.url}`
  }
}

export function loadGalleryImage(source: GallerySource): Promise<LoadedImage | null> {
  const key = sourceKey(source)
  const cached = answers.get(key)
  if (cached) return cached
  let pending: Promise<LoadedImage | null>
  switch (source.kind) {
    case 'attachment':
      pending = attachmentDataUrl(source.attachmentId, source.client).then((url) =>
        url === null ? null : { url },
      )
      break
    case 'file':
      pending = rpc
        .invoke('sharedFile.resolve', {
          path: source.path,
          ...(source.sessionId ? { sessionId: source.sessionId } : {}),
        })
        .then((result) =>
          result.found ? { url: result.url, path: result.path, size: result.size } : null,
        )
        .catch(() => null)
      break
    case 'url':
      pending = Promise.resolve({ url: source.url })
      break
  }
  answers.set(key, pending)
  return pending
}

export function useGalleryImage(source: GallerySource): GalleryImageState {
  const [state, setState] = useState<GalleryImageState>('loading')
  useEffect(() => {
    let cancelled = false
    setState('loading')
    void loadGalleryImage(source).then((image) => {
      if (!cancelled) setState(image ?? 'missing')
    })
    return () => {
      cancelled = true
    }
  }, [source])
  return state
}
