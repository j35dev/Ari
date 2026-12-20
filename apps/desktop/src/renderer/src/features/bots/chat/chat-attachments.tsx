import { useEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent } from 'react'
import { FileText, Plus, X } from 'lucide-react'
import { MAX_ATTACHMENT_BYTES, MAX_ATTACHMENTS } from '@ari/contracts/attachments'
import type { BotDocument } from '@ari/contracts/bots'
import { iconButton, rowAction } from '../../../lib/recipes'
import { AttachmentStrip } from '../../composer/AttachmentStrip'
import { osFilePath } from '../../composer/drag-file'
import { noteFileDropUse, registerFileDropTarget } from '../../../lib/file-drop'
import type { FileDropTarget } from '../../../lib/file-drop'
import { ChatNotice } from './chat-parts'

export interface ChatFiles {
  images: File[]
  documents: BotDocument[]
}

type FilePick = { image: File } | { document: BotDocument } | { error: string }

function pickFile(file: File): FilePick {
  if (file.type.startsWith('image/')) {
    if (file.size === 0) return { error: file.name + ' is empty.' }
    if (file.size > MAX_ATTACHMENT_BYTES)
      return { error: file.name + ' exceeds the 8 MB image limit.' }
    return { image: file }
  }
  const path = osFilePath(file)
  if (!path || path === file.name) {
    return {
      error:
        'Ari couldn’t find a local path for ' + file.name + '. Pick the file with Attach files.',
    }
  }
  return { document: { name: file.name, path } }
}

export function transferFiles(transfer: DataTransfer): File[] {
  const files = Array.from(transfer.files ?? [])
  return files.length > 0
    ? files
    : Array.from(transfer.items ?? []).flatMap((item) =>
        item.kind === 'file' ? (item.getAsFile() ?? []) : [],
      )
}

export function hasFileDrag(transfer: DataTransfer): boolean {
  return transfer.types.includes('Files')
}

export function useChatAttachments(disabled = false) {
  const [draft, setDraft] = useState<ChatFiles & { error: string | null }>({
    images: [],
    documents: [],
    error: null,
  })
  const [dragging, setDragging] = useState(false)
  const depth = useRef(0)
  const count = draft.images.length + draft.documents.length
  // Files dropped anywhere in the window come here when this chat is the nearest.
  const root = useRef<HTMLDivElement | null>(null)
  const addRef = useRef<(files: readonly File[]) => void>(() => undefined)
  const dropTarget = useMemo<FileDropTarget>(
    () => ({ element: () => root.current, receive: (files) => addRef.current(files) }),
    [],
  )
  useEffect(() => registerFileDropTarget(dropTarget), [dropTarget])

  const add = (files: FileList | readonly File[]): void => {
    if (disabled || files.length === 0) return
    const picks = Array.from(files, pickFile)
    setDraft((current) => {
      const images = [...current.images]
      const documents = [...current.documents]
      let error: string | null = null
      for (const pick of picks) {
        if ('error' in pick) {
          error ??= pick.error
          continue
        }
        if (images.length + documents.length >= MAX_ATTACHMENTS) {
          error ??= 'Attach up to ' + String(MAX_ATTACHMENTS) + ' files per message.'
          break
        }
        if ('image' in pick) images.push(pick.image)
        else documents.push(pick.document)
      }
      return { images, documents, error }
    })
  }

  addRef.current = add

  const removeSent = (sent: ChatFiles): void => {
    setDraft((current) => ({
      ...current,
      images: current.images.filter((file) => !sent.images.includes(file)),
      documents: current.documents.filter((file) => !sent.documents.includes(file)),
    }))
  }

  const onPaste = (event: ClipboardEvent<HTMLDivElement>): void => {
    const files = transferFiles(event.clipboardData)
    if (files.length === 0) return
    event.preventDefault()
    add(files)
  }

  const onDragEnter = (event: DragEvent<HTMLDivElement>): void => {
    if (disabled || !hasFileDrag(event.dataTransfer)) return
    depth.current++
    setDragging(true)
  }

  const onDragOver = (event: DragEvent<HTMLDivElement>): void => {
    if (!hasFileDrag(event.dataTransfer)) return
    event.preventDefault()
    event.dataTransfer.dropEffect = disabled ? 'none' : 'copy'
  }

  const onDragLeave = (): void => {
    depth.current = Math.max(0, depth.current - 1)
    if (depth.current === 0) setDragging(false)
  }

  const onDrop = (event: DragEvent<HTMLDivElement>): void => {
    const files = transferFiles(event.dataTransfer)
    if (files.length === 0 && !hasFileDrag(event.dataTransfer)) return
    event.preventDefault()
    depth.current = 0
    setDragging(false)
    add(files)
  }

  return {
    draft: { images: draft.images, documents: draft.documents },
    error: draft.error,
    count,
    dragging,
    add,
    removeSent,
    removeImage: (index: number) =>
      setDraft((current) => ({
        ...current,
        error: null,
        images: current.images.filter((_, at) => at !== index),
      })),
    removeDocument: (index: number) =>
      setDraft((current) => ({
        ...current,
        error: null,
        documents: current.documents.filter((_, at) => at !== index),
      })),
    events: {
      ref: root,
      onFocus: () => noteFileDropUse(dropTarget),
      onPaste,
      onDragEnter,
      onDragOver,
      onDragLeave,
      onDrop,
    },
  }
}

export function ChatAttachmentPreview({ files }: { files: ReturnType<typeof useChatAttachments> }) {
  const { draft, error, removeImage, removeDocument } = files
  return (
    <>
      <AttachmentStrip images={draft.images} onRemove={removeImage} />
      {draft.documents.length > 0 ? (
        <div
          role="list"
          aria-label="Attached documents"
          aria-live="polite"
          className="flex flex-wrap gap-1.5"
        >
          {draft.documents.map(({ name, path }, index) => (
            <div
              key={path + ':' + String(index)}
              role="listitem"
              className="flex h-9 min-w-0 max-w-56 items-center gap-2 rounded-md border border-border bg-surface-2/50 px-1.5 text-xs text-fg-muted"
            >
              <FileText size={15} aria-hidden className="shrink-0" />
              <span title={path} className="min-w-0 truncate">
                {name}
              </span>
              <button
                type="button"
                aria-label={'Remove ' + name}
                onClick={() => removeDocument(index)}
                className={rowAction}
              >
                <X size={12} strokeWidth={1.75} aria-hidden />
              </button>
            </div>
          ))}
        </div>
      ) : null}
      {error ? (
        <ChatNotice tone="error" alert>
          {error}
        </ChatNotice>
      ) : null}
    </>
  )
}

export function ChatAttachButton({
  files,
  disabled = false,
}: {
  files: ReturnType<typeof useChatAttachments>
  disabled?: boolean
}) {
  const picker = useRef<HTMLInputElement>(null)
  return (
    <>
      <input
        ref={picker}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          if (event.target.files) files.add(event.target.files)
          event.target.value = ''
        }}
      />
      <button
        type="button"
        aria-label="Attach files"
        title="Attach files"
        disabled={disabled || files.count >= MAX_ATTACHMENTS}
        onClick={() => picker.current?.click()}
        className={iconButton + ' bot-chat-attach-button'}
      >
        <Plus size={16} strokeWidth={1.7} aria-hidden />
      </button>
    </>
  )
}
