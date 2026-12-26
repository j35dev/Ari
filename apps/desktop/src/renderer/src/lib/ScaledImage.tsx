import { useEffect, useRef, useState, type ComponentPropsWithRef } from 'react'

/** Animated or vector pictures: one drawn frame would freeze or blur them. */
const KEEP = /\.(gif|webp|apng|avif|svg)$/i

/** Whether a still copy may stand in for the picture. `name` is its file's. */
export function mayRedraw(src: string, name: string): boolean {
  return !(KEEP.test(name) || KEEP.test(src) || /^data:image\/(gif|webp|svg)/.test(src))
}

/** A copy of the picture `width` pixels wide, drawn with a proper filter. */
async function scaledCopy(
  image: HTMLImageElement,
  src: string,
  width: number,
): Promise<string | null> {
  // A picture served by Ari's own protocol would taint the canvas; its bytes do not.
  const source = /^(?:blob|data):/.test(src)
    ? image
    : await fetch(src).then((reply) => reply.blob())
  const bitmap = await createImageBitmap(source, { resizeWidth: width, resizeQuality: 'high' })
  try {
    const canvas = document.createElement('canvas')
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
    const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done))
    return blob && URL.createObjectURL(blob)
  } finally {
    bitmap.close()
  }
}

/**
 * An `<img>` that stays sharp when it is shown much smaller than it is. The
 * window scales pictures with a cheap filter, which turns a screenshot in a
 * thumbnail into dots; this draws a copy at the size it is shown instead. The
 * copy goes in `srcSet` with its density, so the picture keeps its own size to
 * layout and to anything that reads it.
 */
export function ScaledImage({
  src,
  name = '',
  full = false,
  ref,
  onLoad,
  ...props
}: Omit<ComponentPropsWithRef<'img'>, 'src' | 'srcSet'> & {
  src: string | undefined
  /** The file's name, which says whether the picture may be redrawn. */
  name?: string
  /** Shows the original, for looking at its own pixels. */
  full?: boolean
}) {
  const node = useRef<HTMLImageElement | null>(null)
  const [copy, setCopy] = useState<{ of: string; url: string; density: number } | null>(null)
  const [loaded, setLoaded] = useState<string | null>(null)

  useEffect(() => {
    const image = node.current
    if (!image || !src || loaded !== src || typeof createImageBitmap !== 'function') return
    if (!mayRedraw(src, name)) return
    const natural = { width: image.naturalWidth, height: image.naturalHeight }
    let live = true
    let drawn = 0
    let url: string | null = null
    const draw = (): void => {
      if (!natural.width || !image.clientWidth) return
      // A cropped picture is drawn as large as the side that fills its frame.
      const cover = getComputedStyle(image).objectFit === 'cover'
      const across = image.clientWidth / natural.width
      const down = image.clientHeight / natural.height
      const shown = cover ? Math.max(across, down) : Math.min(across, down || across)
      const width = Math.ceil(natural.width * shown * window.devicePixelRatio)
      if (width * 1.25 > natural.width || width <= drawn * 1.1) return
      drawn = width
      void scaledCopy(image, src, width)
        .then((next) => {
          if (!next) return
          if (!live || width !== drawn) return URL.revokeObjectURL(next)
          const old = url
          url = next
          setCopy({ of: src, url: next, density: width / natural.width })
          if (old) URL.revokeObjectURL(old)
        })
        .catch(() => undefined)
    }
    const watch = new ResizeObserver(draw)
    watch.observe(image)
    return () => {
      live = false
      watch.disconnect()
      setCopy(null)
      if (url) URL.revokeObjectURL(url)
    }
  }, [src, loaded, name])

  const small = !full && copy?.of === src ? copy : null
  return (
    <img
      {...props}
      ref={(image) => {
        node.current = image
        if (typeof ref === 'function') ref(image)
        else if (ref) ref.current = image
      }}
      // Beside a candidate, `src` counts as 1x and would always win.
      src={small ? undefined : src}
      srcSet={small ? `${small.url} ${small.density}x` : undefined}
      onLoad={(event) => {
        if (src) setLoaded(src)
        onLoad?.(event)
      }}
    />
  )
}
