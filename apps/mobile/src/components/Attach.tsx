import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Camera, Images, LoaderCircle, Plus, X } from 'lucide-react'
import { BottomSheet } from './ui'
import { SheetRow } from './SheetRow'

/** The composer's plus: a photo taken now, or pictures from the phone. */
export function AttachButton({
  busy,
  disabled,
  onFiles,
}: {
  busy: boolean
  disabled: boolean
  onFiles: (files: File[]) => void
}): ReactNode {
  const [open, setOpen] = useState(false)
  const library = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  const picked = (input: HTMLInputElement): void => {
    const files = [...(input.files ?? [])]
    // Emptied, so the same picture can be picked again.
    input.value = ''
    if (files.length > 0) onFiles(files)
  }
  return (
    <>
      <input
        ref={library}
        type="file"
        accept="image/*"
        multiple
        className="hidden"
        aria-label="Attach image"
        onChange={(event) => picked(event.target)}
      />
      <input
        ref={camera}
        type="file"
        accept="image/*"
        capture="environment"
        className="hidden"
        aria-label="Take a photo"
        onChange={(event) => picked(event.target)}
      />
      <button
        type="button"
        className="composer-button text-fg-muted"
        aria-label="Attach"
        aria-haspopup="dialog"
        disabled={disabled || busy}
        onClick={() => setOpen(true)}
      >
        {busy ? (
          <LoaderCircle size={18} className="animate-spin" />
        ) : (
          <Plus size={21} strokeWidth={1.9} />
        )}
      </button>
      {open && (
        <BottomSheet title="Attach" onClose={() => setOpen(false)}>
          <ul className="pb-2">
            <SheetRow
              icon={Camera}
              label="Take a photo"
              onPress={() => {
                setOpen(false)
                camera.current?.click()
              }}
            />
            <SheetRow
              icon={Images}
              label="Photo library"
              onPress={() => {
                setOpen(false)
                library.current?.click()
              }}
            />
          </ul>
          <p className="pb-2 text-[13px] leading-relaxed text-fg-subtle">
            Up to four pictures. Large ones are made smaller before they are sent.
          </p>
        </BottomSheet>
      )}
    </>
  )
}

/** The pictures going with the next message, each with a way to take it out. */
export function AttachedPictures({
  items,
  disabled = false,
  onRemove,
}: {
  items: readonly { key: string; name: string; file: File | undefined }[]
  disabled?: boolean
  onRemove: (key: string) => void
}): ReactNode {
  if (items.length === 0) return null
  return (
    <ul aria-label="Attached pictures" className="flex gap-2.5 px-3 pt-3">
      {items.map(({ key, name, file }) => (
        <li key={key} className="relative size-16 shrink-0 rounded-[14px] bg-surface-2">
          <Thumbnail name={name} file={file} />
          <button
            type="button"
            className="absolute -right-2 -top-2 flex size-6 items-center justify-center rounded-full border border-border-strong bg-surface-3 text-fg after:absolute after:-inset-2"
            aria-label={`Remove ${name}`}
            disabled={disabled}
            onClick={() => onRemove(key)}
          >
            <X size={13} strokeWidth={2.4} />
          </button>
        </li>
      ))}
    </ul>
  )
}

function Thumbnail({ name, file }: { name: string; file: File | undefined }): ReactNode {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (file === undefined || typeof URL.createObjectURL !== 'function') return
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  return url === null ? (
    <span className="flex size-full items-center overflow-hidden break-all p-1.5 text-[11px] leading-tight text-fg-muted">
      {name}
    </span>
  ) : (
    <img src={url} alt={name} className="size-full rounded-[14px] object-cover" />
  )
}
