import { useEffect, useState } from 'react'
import { FileText, X } from 'lucide-react'
import { rowAction } from '../../lib/recipes'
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

/**
 * Pending image attachments as quiet chips: thumbnail, file name, remove
 * (M6.6). Each file gets an object URL for its preview; URLs are revoked
 * whenever the file set changes or the strip unmounts. Renders nothing while
 * empty.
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

  return (
    <div
      role="list"
      aria-label={files.length > 0 ? 'Attachments' : 'Attached images'}
      aria-live="polite"
      className="flex flex-wrap gap-1.5"
    >
      {images.map((file, index) => (
        <div
          key={`${file.name}:${index}`}
          role="listitem"
          className="flex h-9 min-w-0 max-w-56 items-center gap-2 rounded-md border border-border bg-surface-2/50 pl-1 pr-1.5 text-xs text-fg-muted"
        >
          <SnapshotThumbnail file={file} src={urls[index]} />
          {/* The image already carries the name for assistive tech. */}
          <span aria-hidden className="min-w-0 truncate">
            {file.name}
          </span>
          <button
            type="button"
            aria-label={`Remove ${file.name}`}
            onClick={() => onRemove?.(index)}
            className={rowAction}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
      {files.map((path, index) => (
        <div
          key={path}
          role="listitem"
          title={path}
          className="flex h-9 min-w-0 max-w-56 items-center gap-2 rounded-md border border-border bg-surface-2/50 pl-2 pr-1.5 text-xs text-fg-muted"
        >
          <FileText size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-fg-subtle" />
          <span className="min-w-0 truncate">{baseName(path)}</span>
          <button
            type="button"
            aria-label={`Remove ${baseName(path)}`}
            onClick={() => onRemoveFile?.(index)}
            className={rowAction}
          >
            <X size={12} strokeWidth={1.75} aria-hidden />
          </button>
        </div>
      ))}
    </div>
  )
}
