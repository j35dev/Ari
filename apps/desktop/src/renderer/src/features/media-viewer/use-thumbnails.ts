import { useEffect, useRef, useState } from 'react'
import { mayRedraw } from '../../lib/ScaledImage'
import type { GalleryItem } from './media-viewer-store'
import { loadGalleryImage, type LoadedImage } from './use-gallery-image'

/** A small copy; the image itself, where a still copy would not do; or 'missing'. */
export type Thumbnail = ImageBitmap | LoadedImage | 'missing'

/** Every image is decoded in full to shrink it, so few of them are in memory at once. */
const AT_ONCE = 4
/** Another computer's images are also asked for early: each one costs a round trip. */
const ASK_AHEAD = 8

/** A copy that just covers a square of `side` pixels. Decoded off the main thread. */
async function shrink(url: string, side: number): Promise<ImageBitmap> {
  const image = await createImageBitmap(await (await fetch(url)).blob())
  const scale = Math.max(side / image.width, side / image.height)
  if (scale > 0.8) return image
  try {
    return await createImageBitmap(image, {
      resizeWidth: Math.ceil(image.width * scale),
      resizeQuality: 'high',
    })
  } finally {
    image.close()
  }
}

function isRemote({ source }: GalleryItem): boolean {
  return source.kind === 'attachment' && source.client.scope.kind === 'remote'
}

async function thumbnail({ source, name }: GalleryItem, side: number): Promise<Thumbnail> {
  const image = await loadGalleryImage(source)
  if (!image) return 'missing'
  if (!mayRedraw(image.url, name)) return image
  return shrink(image.url, side).catch(() => image)
}

/**
 * Small copies of a gallery's images by key, each `size` CSS pixels a side. The
 * ones nearest the image on show come first, and closing the viewer drops the
 * rest. Showing the images themselves kept every one decoded at full size.
 */
export function useThumbnails(
  items: GalleryItem[],
  index: number,
  size: number,
): ReadonlyMap<string, Thumbnail> {
  const [thumbnails, setThumbnails] = useState<ReadonlyMap<string, Thumbnail>>(new Map())
  const shown = useRef(index)
  shown.current = index
  useEffect(() => {
    let live = true
    const left = items.map((item, at) => ({ item, at }))
    const draw = async (): Promise<void> => {
      while (live && left.length > 0) {
        left.sort((a, b) => Math.abs(a.at - shown.current) - Math.abs(b.at - shown.current))
        const { item } = left.shift()!
        for (const { item: next } of left.slice(0, ASK_AHEAD))
          if (isRemote(next)) void loadGalleryImage(next.source)
        const made = await thumbnail(item, size * window.devicePixelRatio)
        if (live) setThumbnails((known) => new Map(known).set(item.key, made))
      }
    }
    for (let i = 0; i < AT_ONCE; i++) void draw()
    return () => {
      live = false
    }
  }, [items, size])
  return thumbnails
}
