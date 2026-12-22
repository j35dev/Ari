import { useEffect, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { Download, FolderOpen, Paperclip, X } from 'lucide-react'
import { Dialog } from '@ari/ui/dialog'
import { fileKindOf } from '@ari/ui/file-kinds'
import { COWORK_FILES_MAX, COWORK_FILE_MAX, type CoworkFile } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, iconButton, quietButton, rowAction } from '../../lib/recipes'
import { ScaledImage } from '../../lib/ScaledImage'
import { hasFileDrag, transferFiles } from '../bots/chat/chat-attachments'
import { FileKindIcon, fileCaption, fileTint, formatBytes } from '../shared-files/file-visuals'
import { base64ObjectUrl } from '../session/image-blobs'
import { errorText } from './cowork-store'

// ── choosing files ──

/** Files waiting to go out with a message. Nothing is uploaded until it is sent. */
export function useDraftFiles(disabled = false) {
  const [files, setFiles] = useState<File[]>([])
  const [error, setError] = useState<string | null>(null)
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)

  const add = (incoming: FileList | readonly File[]) => {
    if (disabled || incoming.length === 0) return
    const problems: string[] = []
    const fits = Array.from(incoming).filter((file) => {
      if (file.size === 0) problems.push(`${file.name} is empty, or a folder.`)
      else if (file.size > COWORK_FILE_MAX) problems.push(`${file.name} is larger than 20 MB.`)
      else return true
      return false
    })
    if (files.length + fits.length > COWORK_FILES_MAX)
      problems.push(`One message can carry ${String(COWORK_FILES_MAX)} files.`)
    setFiles([...files, ...fits].slice(0, COWORK_FILES_MAX))
    setError(problems[0] ?? null)
  }

  return {
    files,
    error,
    dragging,
    add,
    remove: (index: number) => {
      setFiles(files.filter((_, at) => at !== index))
      setError(null)
    },
    clear: () => {
      setFiles([])
      setError(null)
    },
    /** For the box around the message field. */
    events: {
      onPaste: (event: ClipboardEvent<HTMLElement>) => {
        // Copied cells and documents bring a picture of themselves along with their text.
        if (event.clipboardData.getData('text/plain')) return
        const pasted = transferFiles(event.clipboardData)
        if (pasted.length === 0) return
        event.preventDefault()
        add(pasted)
      },
      onDragEnter: (event: DragEvent<HTMLElement>) => {
        if (disabled || !hasFileDrag(event.dataTransfer)) return
        depth.current++
        setDragging(true)
      },
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (!hasFileDrag(event.dataTransfer)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
      },
      onDragLeave: () => {
        depth.current = Math.max(0, depth.current - 1)
        if (depth.current === 0) setDragging(false)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        if (!hasFileDrag(event.dataTransfer)) return
        event.preventDefault()
        depth.current = 0
        setDragging(false)
        add(transferFiles(event.dataTransfer))
      },
    },
  }
}
export type DraftFiles = ReturnType<typeof useDraftFiles>

export function AttachFiles({ draft, disabled }: { draft: DraftFiles; disabled?: boolean }) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        data-testid="cowork-file-input"
        onChange={(event) => {
          if (event.target.files) draft.add(event.target.files)
          event.target.value = ''
        }}
      />
      <button
        type="button"
        aria-label="Attach files"
        title="Attach files"
        disabled={disabled || draft.files.length >= COWORK_FILES_MAX}
        onClick={() => picker.current?.click()}
        className={cx(iconButton, '-ml-1.5 size-7')}
      >
        <Paperclip size={15} strokeWidth={1.7} aria-hidden />
      </button>
    </>
  )
}

function DraftThumb({ file }: { file: File }) {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    if (!/^image\/(png|jpeg|gif|webp)$/.test(file.type)) return
    const next = URL.createObjectURL(file)
    setUrl(next)
    return () => URL.revokeObjectURL(next)
  }, [file])
  const info = fileKindOf(file.name)
  return (
    <span
      className={cx(
        'grid size-7 shrink-0 place-items-center overflow-hidden rounded-md',
        fileTint(info.kind),
      )}
    >
      {url ? (
        <ScaledImage
          src={url}
          name={file.name}
          alt=""
          draggable={false}
          className="size-full object-cover"
        />
      ) : (
        <FileKindIcon kind={info.kind} size={15} />
      )}
    </span>
  )
}

export function DraftFileList({ draft }: { draft: DraftFiles }) {
  return (
    <>
      {draft.files.length > 0 ? (
        <ul aria-label="Attached files" className="mb-2 flex flex-wrap gap-1.5">
          {draft.files.map((file, index) => (
            <li
              key={`${file.name}:${String(index)}`}
              className="flex h-9 min-w-0 max-w-60 items-center gap-2 rounded-lg border border-border bg-fg/[0.03] pl-1 pr-1.5 text-[12.5px] text-fg-muted"
            >
              <DraftThumb file={file} />
              <span title={file.name} className="min-w-0 truncate">
                {file.name}
              </span>
              <button
                type="button"
                aria-label={`Remove ${file.name}`}
                onClick={() => draft.remove(index)}
                className={rowAction}
              >
                <X size={12} strokeWidth={1.75} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {draft.error ? (
        <p role="alert" className="mb-1.5 text-[12.5px] text-danger">
          {draft.error}
        </p>
      ) : null}
    </>
  )
}

/** Uploaded already, so a message that failed to send does not send its files twice. */
const uploads = new WeakMap<File, Map<string, Promise<CoworkFile>>>()

function base64Of(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader()
    reader.onload = () =>
      resolve(typeof reader.result === 'string' ? reader.result.replace(/^[^,]*,/, '') : '')
    reader.onerror = () => reject(new Error(`${file.name} could not be read.`))
    reader.readAsDataURL(file)
  })
}

export function uploadFile(teamId: string, file: File): Promise<CoworkFile> {
  const teams = uploads.get(file) ?? new Map<string, Promise<CoworkFile>>()
  uploads.set(file, teams)
  const known = teams.get(teamId)
  if (known) return known
  const next = base64Of(file).then((dataBase64) =>
    rpc.invoke('cowork.file.add', { teamId, name: file.name || 'image.png', dataBase64 }),
  )
  teams.set(teamId, next)
  next.catch(() => teams.delete(teamId))
  return next
}

/** Called once a message is out: the same file can then be attached to another. */
export function forgetUpload(file: File): void {
  uploads.delete(file)
}

// ── files in messages ──

/** One picture is one blob for the life of the window, however often it is drawn. */
const pictures = new Map<string, Promise<string | null>>()

function pictureUrl(teamId: string, file: CoworkFile): Promise<string | null> {
  const known = pictures.get(file.sha256)
  if (known) return known
  const next = rpc
    .invoke('cowork.file.image', { teamId, file })
    .then((image) => (image ? base64ObjectUrl(image.dataBase64, image.mimeType) : null))
  pictures.set(file.sha256, next)
  next.catch(() => pictures.delete(file.sha256))
  return next
}

/** A picture's URL; undefined while it loads and null when it cannot be shown. */
function usePicture(teamId: string, file: CoworkFile): string | null | undefined {
  const [url, setUrl] = useState<string | null | undefined>(file.image ? undefined : null)
  useEffect(() => {
    if (!file.image) return
    let live = true
    void pictureUrl(teamId, file)
      .catch(() => null)
      .then((next) => live && setUrl(next))
    return () => {
      live = false
    }
    // The hash says which picture it is; the object is new with every event.
  }, [teamId, file.sha256])
  return url
}

function useOpenFile(teamId: string, file: CoworkFile) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const open = (reveal = false) => {
    setBusy(true)
    setError(null)
    rpc
      .invoke('cowork.file.open', { teamId, file, reveal })
      .then((result) => {
        if (!result.opened) setError(result.reason)
      })
      .catch((reason: unknown) => setError(errorText(reason, 'That file could not be opened.')))
      .finally(() => setBusy(false))
  }
  return { open, busy, error }
}

function Picture({ teamId, file }: { teamId: string; file: CoworkFile }) {
  const url = usePicture(teamId, file)
  const [large, setLarge] = useState(false)
  const { open, busy, error } = useOpenFile(teamId, file)
  if (url === null) return <FileRow teamId={teamId} file={file} />
  return (
    <>
      <button
        type="button"
        aria-label={`Open ${file.name}`}
        title={file.name}
        disabled={url === undefined}
        onClick={() => setLarge(true)}
        // A fixed height, so the thread does not jump when the picture arrives.
        className="h-44 min-w-24 max-w-full overflow-hidden rounded-xl border border-border bg-fg/[0.04] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        {url ? (
          <img
            src={url}
            alt={file.name}
            draggable={false}
            className="h-full max-w-full object-cover"
          />
        ) : null}
      </button>
      {large && url ? (
        <Dialog open onOpenChange={setLarge}>
          <Dialog.Content className="!w-fit max-w-[90vw] !p-3">
            <div className="mb-2 flex items-center gap-2 pl-1.5">
              <Dialog.Title className="min-w-0 truncate !text-[13px]">{file.name}</Dialog.Title>
              <span className="flex-1" />
              <button
                type="button"
                disabled={busy}
                onClick={() => open(true)}
                className={quietButton}
              >
                Show in folder
              </button>
              <Dialog.Close aria-label="Close" className={iconButton}>
                <X size={15} strokeWidth={1.7} aria-hidden />
              </Dialog.Close>
            </div>
            <img
              src={url}
              alt={file.name}
              className="mx-auto block max-h-[calc(88vh-4.5rem)] max-w-full rounded-lg"
            />
            {error ? <p className="mt-2 text-[12.5px] text-danger">{error}</p> : null}
          </Dialog.Content>
        </Dialog>
      ) : null}
    </>
  )
}

export function FileRow({
  teamId,
  file,
  slim = false,
}: {
  teamId: string
  file: CoworkFile
  slim?: boolean
}) {
  const { open, busy, error } = useOpenFile(teamId, file)
  const info = fileKindOf(file.name)
  return (
    <div
      className={cx(
        'group relative flex min-w-0 items-center transition-colors hover:bg-fg/[0.06]',
        slim
          ? '-mx-2 gap-2 rounded-lg px-2 py-1'
          : 'w-full max-w-[22rem] gap-3 rounded-xl border border-border bg-fg/[0.025] px-2.5 py-2',
      )}
    >
      <span
        className={cx(
          'grid shrink-0 place-items-center',
          slim ? 'size-5 text-fg-subtle' : cx('size-8 rounded-lg', fileTint(info.kind)),
        )}
      >
        <FileKindIcon kind={info.kind} size={slim ? 14 : 16} />
      </span>
      <span className="min-w-0 flex-1">
        <button
          type="button"
          disabled={busy}
          aria-label={`Open ${file.name}`}
          title={file.name}
          onClick={() => open()}
          className="block w-full truncate text-left text-[13px] text-fg after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-ring"
        >
          {file.name}
        </button>
        {slim && !error ? null : (
          <span
            className={cx('block truncate text-[12px]', error ? 'text-danger' : 'text-fg-subtle')}
          >
            {error ?? `${fileCaption(info)} · ${formatBytes(file.size)}`}
          </span>
        )}
      </span>
      {busy ? (
        <Download size={13} aria-label="Downloading" className="shrink-0 text-fg-subtle" />
      ) : (
        <button
          type="button"
          aria-label={`Show ${file.name} in folder`}
          title="Show in folder"
          onClick={() => open(true)}
          className={cx(
            rowAction,
            'relative z-10 opacity-0 focus-visible:opacity-100 group-focus-within:opacity-100 group-hover:opacity-100',
          )}
        >
          <FolderOpen size={13} strokeWidth={1.8} aria-hidden />
        </button>
      )}
    </div>
  )
}

/** What a message carries: pictures side by side, then everything else as rows. */
export function MessageFiles({ teamId, files }: { teamId: string; files: readonly CoworkFile[] }) {
  const shown = files.filter((file) => file.image)
  const rows = files.filter((file) => !file.image)
  return (
    <div role="group" aria-label="Files" className="mt-1.5 flex flex-col gap-1.5">
      {shown.length > 0 ? (
        <div className="flex flex-wrap gap-1.5">
          {shown.map((file) => (
            <Picture key={file.id} teamId={teamId} file={file} />
          ))}
        </div>
      ) : null}
      {rows.map((file) => (
        <FileRow key={file.id} teamId={teamId} file={file} />
      ))}
    </div>
  )
}
