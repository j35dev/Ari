import { useEffect, useState, type ReactNode } from 'react'
import { ChevronLeft, ChevronRight } from 'lucide-react'
import type { RemoteChangeFile, RemoteChanges } from '@ari/contracts/remote'
import { useApp } from '../../lib/app-state'

type ListedFile = RemoteChanges['files'][number]

/** What a session changed: a list of files, then one file's diff at a time. */
export function Changes({ sessionId }: { sessionId: string }): ReactNode {
  const app = useApp()
  const supported = app.session?.supports('changes.files') ?? false
  const [listing, setListing] = useState<RemoteChanges | null>(null)
  const [failure, setFailure] = useState<string | null>(null)
  const [openPath, setOpenPath] = useState<string | null>(null)
  const [openFile, setOpenFile] = useState<RemoteChangeFile | null>(null)
  const [openFailure, setOpenFailure] = useState<string | null>(null)
  const [loadingFile, setLoadingFile] = useState(false)

  useEffect(() => {
    if (!supported || app.session === null) return
    const session = app.session
    let cancelled = false
    setListing(null)
    setFailure(null)
    setOpenPath(null)
    void session
      .query<RemoteChanges>('changes.files', { sessionId })
      .then((next) => {
        if (!cancelled) setListing(next)
      })
      .catch((error: unknown) => {
        if (!cancelled) setFailure(messageOf(error))
      })
    return () => {
      cancelled = true
    }
  }, [sessionId, app.session, supported])

  if (!supported) {
    return (
      <p className="text-sm text-fg-muted">
        This desktop does not offer a per-file change list for a session. Read the conversation for
        what the agent did, or review the changes on the computer.
      </p>
    )
  }

  async function open(path: string): Promise<void> {
    if (app.session === null) return
    setOpenPath(path)
    setOpenFile(null)
    setOpenFailure(null)
    setLoadingFile(true)
    try {
      const next = await app.session.query<{
        file: RemoteChangeFile | null
        error: string | null
      }>('changes.diff', { sessionId, path })
      if (next.error !== null) setOpenFailure(next.error)
      else if (next.file === null) setOpenFailure('that file is no longer in the change list')
      else setOpenFile(next.file)
    } catch (error) {
      setOpenFailure(messageOf(error))
    } finally {
      setLoadingFile(false)
    }
  }

  function close(): void {
    setOpenPath(null)
    setOpenFile(null)
    setOpenFailure(null)
  }

  if (openPath !== null) {
    const counts = openFile === null ? null : countLines(openFile)
    return (
      <div>
        <button
          type="button"
          onClick={close}
          aria-label="Back to changed files"
          className="-ml-1.5 flex min-h-11 items-center gap-1 text-sm text-fg-muted"
        >
          <ChevronLeft size={18} aria-hidden />
          Files
        </button>
        <div className="mt-1 flex items-baseline gap-3">
          <h3 className="min-w-0 flex-1 break-words font-mono text-[13px] font-medium">
            {openPath}
          </h3>
          {counts !== null && counts.added + counts.removed > 0 && (
            <p className="shrink-0 font-mono text-xs tabular-nums">
              <span className="text-success">+{counts.added}</span>{' '}
              <span className="text-danger">-{counts.removed}</span>
            </p>
          )}
        </div>
        {loadingFile && <p className="mt-2 text-sm text-fg-muted">Reading that file…</p>}
        {openFailure !== null && (
          <p role="alert" className="mt-2 text-sm text-danger">
            {openFailure}
          </p>
        )}
        {openFile !== null && <FileDiff file={openFile} />}
      </div>
    )
  }

  if (failure !== null) {
    return (
      <div>
        <p role="alert" className="text-sm text-danger">
          {failure}
        </p>
        <button
          type="button"
          onClick={() => {
            setFailure(null)
            setListing(null)
            void app.session
              ?.query<RemoteChanges>('changes.files', { sessionId })
              .then(setListing)
              .catch((error: unknown) => setFailure(messageOf(error)))
          }}
          className="secondary-button mt-3"
        >
          Try again
        </button>
      </div>
    )
  }

  if (listing === null) {
    return <p className="text-sm text-fg-muted">Reading changes…</p>
  }

  if (listing.error !== null) {
    return <p className="text-sm text-fg-muted">{listing.error}</p>
  }

  if (listing.files.length === 0) {
    return <p className="text-sm text-fg-muted">Nothing has changed in this session yet.</p>
  }

  return (
    <div>
      <p className="mb-2.5 px-1 text-[13px] text-fg-subtle">
        {listing.files.length} {listing.files.length === 1 ? 'file' : 'files'}{' '}
        {listing.base === 'session-base'
          ? 'changed since this session began'
          : 'changed in the project, not committed yet'}
      </p>
      <ol className="list-group">
        {listing.files.map((file) => {
          const slash = file.path.lastIndexOf('/')
          return (
            <li key={file.path}>
              <button
                type="button"
                onClick={() => void open(file.path).catch(() => undefined)}
                aria-label={`Show changes in ${file.path}, ${fileStatus(file)}`}
                className="flex min-h-14 w-full items-center gap-3 px-3.5 py-2.5 text-left"
              >
                <StatusLetter file={file} />
                <span className="min-w-0 flex-1">
                  <span className="block break-words font-mono text-[13px]">
                    {file.path.slice(slash + 1)}
                  </span>
                  <span className="mt-0.5 block truncate text-[13px] text-fg-subtle">
                    {file.isBinary === true || file.oldPath !== undefined
                      ? fileStatus(file)
                      : file.path.slice(0, Math.max(0, slash))}
                  </span>
                </span>
                <ChevronRight size={15} aria-hidden className="shrink-0 text-fg-subtle" />
              </button>
            </li>
          )
        })}
      </ol>
    </div>
  )
}

/** The change kind as git's own letter; the row's name says it in words. */
function StatusLetter({ file }: { file: ListedFile }): ReactNode {
  const [letter, tone] =
    file.isNew === true
      ? ['A', 'text-success']
      : file.isDeleted === true
        ? ['D', 'text-danger']
        : file.oldPath !== undefined
          ? ['R', 'text-info']
          : ['M', 'text-warning']
  return (
    <span
      aria-hidden
      className={`flex size-6 shrink-0 items-center justify-center rounded-md bg-surface-2 font-mono text-[11px] font-semibold ${tone}`}
    >
      {letter}
    </span>
  )
}

/** A file's change kind in words, never color alone. */
function fileStatus(file: {
  oldPath?: string | undefined
  isNew?: boolean | undefined
  isDeleted?: boolean | undefined
  isBinary?: boolean | undefined
}): string {
  if (file.isBinary === true) return 'Binary file'
  if (file.isNew === true) return 'Added'
  if (file.isDeleted === true) return 'Deleted'
  if (file.oldPath !== undefined) return `Renamed from ${file.oldPath}`
  return 'Modified'
}

function countLines(file: RemoteChangeFile): { added: number; removed: number } {
  let added = 0
  let removed = 0
  for (const hunk of file.hunks)
    for (const line of hunk.lines) {
      if (line.type === 'add') added++
      else if (line.type === 'del') removed++
    }
  return { added, removed }
}

/** One file's hunks, with `+`/`-` markers in text rather than color alone. */
function FileDiff({ file }: { file: RemoteChangeFile }): ReactNode {
  if (file.isBinary === true) {
    return <p className="mt-2 text-sm text-fg-muted">This kind of file cannot be shown here.</p>
  }
  if (file.hunks.length === 0) {
    return (
      <p className="mt-2 text-sm text-fg-muted">
        {file.isNew === true
          ? 'This new file has no preview here. Read it on your computer.'
          : 'This file cannot be shown here. Read it on your computer.'}
      </p>
    )
  }
  return (
    <div className="mt-3 space-y-3">
      {file.hunks.map((hunk, index) => (
        <section
          key={`${hunk.header}-${index}`}
          aria-label={`Change ${index + 1}`}
          className="overflow-hidden rounded-xl bg-surface-1"
        >
          <p className="truncate border-b border-border px-3 py-1.5 font-mono text-[11px] text-fg-subtle">
            {hunk.header}
          </p>
          <pre className="overflow-x-auto py-1.5 font-mono text-xs leading-[1.6]">
            {hunk.lines.map((line, lineIndex) => (
              <div
                key={lineIndex}
                className={`diff-line ${
                  line.type === 'add'
                    ? 'bg-success-subtle'
                    : line.type === 'del'
                      ? 'bg-danger-subtle'
                      : ''
                }`}
              >
                <span className="diff-gutter">
                  {line.type === 'del' ? (line.oldLineNo ?? '') : (line.newLineNo ?? '')}
                </span>
                <span
                  className={`w-4 shrink-0 select-none ${
                    line.type === 'add'
                      ? 'text-success'
                      : line.type === 'del'
                        ? 'text-danger'
                        : 'text-fg-subtle'
                  }`}
                >
                  {line.type === 'add' ? '+' : line.type === 'del' ? '-' : ' '}
                </span>
                <span className="pr-3">{line.content}</span>
              </div>
            ))}
          </pre>
        </section>
      ))}
    </div>
  )
}

function messageOf(failure: unknown): string {
  return failure instanceof Error ? failure.message : 'Your computer refused that.'
}
