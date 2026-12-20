import { createContext, useCallback, useContext, useMemo, type ReactNode } from 'react'
import { writtenReply } from '@ari/contracts/aria-voice'
import { fileKindOf } from '@ari/ui/file-kinds'
import { parseSharedFiles, splitVisualizations } from '@ari/ui/visualization-markdown'
import type { SessionClient } from '../session/session-client'
import type { TranscriptBlock } from '../transcript/types'
import { attachmentKey, fileKey, openImageViewer, type GalleryItem } from './media-viewer-store'

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/**
 * Every image in a transcript, top to bottom: the ones staged on messages and
 * the image files agents shared. Read from the blocks rather than the page, so
 * rows not mounted yet still count.
 */
export function collectGallery(
  blocks: readonly TranscriptBlock[],
  client: SessionClient,
): GalleryItem[] {
  const sessionId = client.scope.kind === 'local' ? client.scope.sessionId || null : null
  const items: GalleryItem[] = []
  const seen = new Set<string>()
  const add = (item: GalleryItem): void => {
    if (seen.has(item.key)) return
    seen.add(item.key)
    items.push(item)
  }
  for (const block of blocks) {
    if (block.kind === 'image') {
      for (const image of block.images ?? [])
        if (image.mimeType.startsWith('image/'))
          add({
            key: attachmentKey(image.attachmentId),
            name: image.name,
            source: { kind: 'attachment', attachmentId: image.attachmentId, client },
          })
    } else if (block.kind === 'markdown' && block.role !== 'user' && block.text) {
      if (!block.text.includes('ari-file')) continue
      for (const part of splitVisualizations(writtenReply(block.text))) {
        if (part.kind !== 'file' || !part.complete) continue
        for (const ref of parseSharedFiles(part.source)) {
          const name = baseName(ref.path)
          if (fileKindOf(name).kind !== 'image') continue
          add({
            key: fileKey(ref.path),
            name,
            ...(ref.title ? { title: ref.title } : {}),
            source: { kind: 'file', path: ref.path, sessionId },
          })
        }
      }
    }
  }
  return items
}

type OpenImage = (item: GalleryItem) => void

const GalleryContext = createContext<OpenImage | null>(null)

/** Lets every image inside open the viewer with the whole chat's images around it. */
export function GalleryProvider({
  blocks,
  client,
  children,
}: {
  /** Read at click time, so a streaming transcript does not re-render the tree. */
  blocks: () => readonly TranscriptBlock[]
  client: SessionClient
  children: ReactNode
}) {
  const open = useCallback<OpenImage>(
    (item) => {
      const items = collectGallery(blocks(), client)
      const index = items.findIndex((entry) => entry.key === item.key)
      if (index === -1) openImageViewer([item])
      else openImageViewer(items, index)
    },
    [blocks, client],
  )
  return <GalleryContext.Provider value={open}>{children}</GalleryContext.Provider>
}

/** Opens an image in the viewer, among its chat's other images when it has one. */
export function useOpenImage(): OpenImage {
  const fromChat = useContext(GalleryContext)
  return useMemo(() => fromChat ?? ((item: GalleryItem) => openImageViewer([item])), [fromChat])
}
