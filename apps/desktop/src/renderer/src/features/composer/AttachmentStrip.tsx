import { useEffect, useState } from 'react'
import { X } from 'lucide-react'
import { fileKindOf } from '@ari/ui/file-kinds'
import { cx, pictureEdge } from '../../lib/recipes'
import { openImageViewer } from '../media-viewer/media-viewer-store'
import { FileKindIcon, fileCaption, fileTint } from '../shared-files/file-visuals'
import { SnapshotThumbnail } from '../snapshots/SnapshotThumbnail'

export interface AttachmentStripProps {
  /** Pending images to preview, in arrival order. */
  images: readonly File[]
  /** Called with the clicked thumbnail's index. */
  onRemove?: (index: number) => void
  /** Attached files from this PC, by absolute path. */
  files?: readonly string[]
  onRemoveFile?: (index: number) => void
}

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/** Sits on the tile's corner; always there for touch and keyboard, clear on hover. */
const removeButton =
  'absolute -right-1.5 -top-1.5 grid size-5 place-items-center rounded-full border border-border-strong bg-surface-1 text-fg-muted opacity-0 shadow-1 transition-opacity hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring group-hover:opacity-100 [@media(hover:none)]:opacity-100'

/**
 * What goes with the message: pictures as pictures, which open in the viewer,
 * and files as cards naming what they are. Each file gets an object URL for its
 * preview; URLs are revoked whenever the file set changes or the strip
 * unmounts. Renders nothing while empty.
 */
export function AttachmentStrip({
  images,
  onRemove,
  files = [],
  onRemoveFile,
}: AttachmentStripProps) {
  const [urls, setUrls] = useState<string[]>([])

  useEffect(() => {
    const next = images.map((file) => URL.createObjectURL(file))
    setUrls(next)
    return () => {
      for (const url of next) URL.revokeObjectURL(url)
    }
  }, [images])

  if (images.length === 0 && files.length === 0) return null

  const view = (index: number): void =>
    openImageViewer(
      images.flatMap((file, at) => {
        const url = urls[at]
        return url ? [{ key: `draft:${url}`, name: file.name, source: { kind: 'url', url } }] : []
      }),
      index,
    )

  return (
    <div
      role="list"
      aria-label={files.length > 0 ? 'Attachments' : 'Attached images'}
      aria-live="polite"
      className="flex flex-wrap gap-2 pb-0.5"
    >
      {images.map((file, index) => (
        <div key={`${file.name}:${index}`} role="listitem" className="group relative">
          <button
            type="button"
            aria-label={`Open ${file.name}`}
            onClick={() => view(index)}
            data-gallery-frame
            className={cx(
              'relative block size-14 cursor-zoom-in overflow-hidden rounded-lg bg-fg/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
              pictureEdge,
            )}
          >
            <SnapshotThumbnail
              file={file}
              src={urls[index]}
              gallery={urls[index] ? `draft:${urls[index]}` : undefined}
              className="size-full object-cover"
            />
          </button>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove?.(index)}
            className={removeButton}
          >
            <X size={11} strokeWidth={2} aria-hidden />
          </button>
        </div>
      ))}
      {files.map((path, index) => {
        const info = fileKindOf(path)
        return (
          <div
            key={path}
            role="listitem"
            title={path}
            className="group relative flex h-14 min-w-0 max-w-60 items-center gap-2.5 rounded-lg bg-fg/[0.045] pl-2 pr-3.5"
          >
            <span
              className={cx(
                'grid size-10 shrink-0 place-items-center rounded-md',
                fileTint(info.kind),
              )}
            >
              <FileKindIcon kind={info.kind} />
            </span>
            <span className="min-w-0">
              <span className="block truncate text-[13px] font-medium leading-5 text-fg">
                {baseName(path)}
              </span>
              <span className="block truncate text-xs leading-4 text-fg-subtle">
                {fileCaption(info)}
              </span>
            </span>
            <button
              type="button"
              aria-label={`Remove ${baseName(path)}`}
              onClick={() => onRemoveFile?.(index)}
              className={removeButton}
            >
              <X size={11} strokeWidth={2} aria-hidden />
            </button>
          </div>
        )
      })}
    </div>
  )
}
