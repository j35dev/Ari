import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import { Check, Copy, ExternalLink, FolderOpen, Maximize2, Pause, Play, Square } from 'lucide-react'
import { fileDisplayTitle, fileKindOf, type FileKindInfo } from '@ari/ui/file-kinds'
import { cx, iconButton, outlineButton } from '../../lib/recipes'
import { MarkdownBlock } from '../transcript/MarkdownBlock'
import { useAudioTrack } from './audio-tracks'
import { FileKindIcon, fileCaption, fileTint, formatBytes, formatDuration } from './file-visuals'
import { openImageViewer, openSite } from '../media-viewer/media-viewer-store'
import { openLocalFile, type OpenedSharedFile } from './shared-file-store'
import { parseDelimited } from '@ari/ui/delimited'
import { PdfView } from './PdfView'

/** Past this a text file is shown cut, so the panel stays responsive. */
const MAX_TEXT_CHARS = 400_000
/** Code past this is shown plain: highlighting it would stall the window. */
const MAX_HIGHLIGHT_CHARS = 120_000
const MAX_TABLE_ROWS = 2_000
const MAX_TABLE_COLUMNS = 200
const MAX_BINARY_BYTES = 64 * 1024 * 1024

/** The side panel's Preview tab: one shared file, drawn by the viewer its type needs. */
export function SharedFilePreview({ file }: { file: OpenedSharedFile }) {
  const info = fileKindOf(file.name)
  const title = file.title ?? fileDisplayTitle(file.name)
  const sessionId = file.sessionId ?? null
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!copied) return
    const timer = setTimeout(() => setCopied(false), 1500)
    return () => clearTimeout(timer)
  }, [copied])

  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="flex shrink-0 items-center gap-3 border-b border-border px-3 py-2.5">
        <span
          className={cx('grid size-8 shrink-0 place-items-center rounded-lg', fileTint(info.kind))}
        >
          <FileKindIcon kind={info.kind} size={16} />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[13.5px] font-medium text-fg" title={file.path}>
            {title}
          </p>
          <p className="truncate text-xs text-fg-subtle">
            {fileCaption(info)} · {formatBytes(file.size)}
          </p>
        </div>
        {info.kind === 'html' || info.kind === 'image' ? (
          <button
            type="button"
            aria-label="Expand"
            title="Expand"
            onClick={() =>
              info.kind === 'html'
                ? openSite(file)
                : openImageViewer([
                    {
                      key: `file:${file.path}`,
                      name: file.name,
                      ...(file.title ? { title: file.title } : {}),
                      source: { kind: 'file', path: file.path, sessionId },
                    },
                  ])
            }
            className={iconButton}
          >
            <Maximize2 size={15} strokeWidth={1.7} aria-hidden />
          </button>
        ) : null}
        <button
          type="button"
          aria-label="Open in its app"
          title="Open in its app"
          onClick={() => openLocalFile(file.path, sessionId)}
          className={iconButton}
        >
          <ExternalLink size={15} strokeWidth={1.7} aria-hidden />
        </button>
        <button
          type="button"
          aria-label="Show in folder"
          title="Show in folder"
          onClick={() => openLocalFile(file.path, sessionId, true)}
          className={iconButton}
        >
          <FolderOpen size={15} strokeWidth={1.7} aria-hidden />
        </button>
        <button
          type="button"
          aria-label={copied ? 'Path copied' : 'Copy path'}
          title="Copy path"
          onClick={() => {
            void navigator.clipboard.writeText(file.path).then(() => setCopied(true))
          }}
          className={iconButton}
        >
          {copied ? (
            <Check size={15} strokeWidth={1.7} aria-hidden />
          ) : (
            <Copy size={15} strokeWidth={1.7} aria-hidden />
          )}
        </button>
      </div>
      <div className="relative min-h-0 flex-1">
        <Viewer key={`${file.url}:${file.modifiedAt}`} file={file} info={info} title={title} />
      </div>
    </div>
  )
}

function Viewer({
  file,
  info,
  title,
}: {
  file: OpenedSharedFile
  info: FileKindInfo
  title: string
}) {
  switch (info.kind) {
    case 'pdf':
      return <PdfView url={file.url} title={title} />
    case 'html':
      return (
        <iframe
          src={file.url}
          title={title}
          sandbox="allow-scripts"
          className="absolute inset-0 size-full border-0 bg-white"
        />
      )
    case 'image':
      return (
        <div className="absolute inset-0 flex items-center justify-center overflow-auto bg-surface-0 p-4">
          <img src={file.url} alt={title} className="max-h-full max-w-full object-contain" />
        </div>
      )
    case 'video':
      return (
        <div className="absolute inset-0 flex items-center justify-center bg-black">
          <video src={file.url} controls className="max-h-full max-w-full" aria-label={title} />
        </div>
      )
    case 'audio':
      return <AudioStage file={file} info={info} title={title} />
    case 'markdown':
      return <TextViewer file={file} render={(text) => <MarkdownBlock text={text} />} />
    case 'text':
      return (
        <TextViewer
          file={file}
          render={(text) => (
            <pre className="whitespace-pre-wrap break-words font-mono text-[12.5px] leading-relaxed text-fg">
              {text}
            </pre>
          )}
        />
      )
    case 'code':
      return <TextViewer file={file} render={(text) => <CodeView text={text} info={info} />} />
    case 'spreadsheet':
      if (info.extension === 'csv' || info.extension === 'tsv')
        return (
          <Loaded file={file} read={(response) => response.text()}>
            {(text) => (
              <SheetView
                sheets={[
                  {
                    name: file.name,
                    rows: parseDelimited(text, info.extension === 'tsv' ? '\t' : ','),
                  },
                ]}
              />
            )}
          </Loaded>
        )
      if (info.extension === 'xlsx' || info.extension === 'xlsm')
        return (
          <Loaded file={file} read={readWorkbook}>
            {(sheets) => <SheetView sheets={sheets} />}
          </Loaded>
        )
      return <NoPreview file={file} info={info} />
    case 'document':
      if (info.extension === 'docx' || info.extension === 'docm' || info.extension === 'dotx')
        return <DocxView file={file} />
      return <NoPreview file={file} info={info} />
    default:
      return <NoPreview file={file} info={info} />
  }
}

/** Fetches the file once and hands the result to `children`; failures say so. */
function Loaded<T>({
  file,
  read,
  children,
}: {
  file: OpenedSharedFile
  read: (response: Response) => Promise<T>
  children: (value: T) => ReactNode
}) {
  const [state, setState] = useState<{ value: T } | { error: string } | null>(null)
  useEffect(() => {
    let cancelled = false
    if (file.size > MAX_BINARY_BYTES) {
      setState({ error: 'This file is too large to preview here.' })
      return
    }
    fetch(file.url)
      .then((response) => {
        if (!response.ok) throw new Error('The file is no longer there.')
        return read(response)
      })
      .then(
        (value) => !cancelled && setState({ value }),
        (error: unknown) =>
          !cancelled &&
          setState({
            error: error instanceof Error ? error.message : 'Ari could not read this file.',
          }),
      )
    return () => {
      cancelled = true
    }
    // `read` is fixed per viewer.
  }, [file.url, file.size])
  if (state === null) return <Centered>Loading…</Centered>
  if ('error' in state) return <Centered>{state.error}</Centered>
  return <>{children(state.value)}</>
}

function Centered({ children }: { children: ReactNode }) {
  return (
    <div className="absolute inset-0 flex items-center justify-center p-8 text-center text-sm text-fg-subtle">
      {children}
    </div>
  )
}

function TextViewer({
  file,
  render,
}: {
  file: OpenedSharedFile
  render: (text: string) => ReactNode
}) {
  return (
    <Loaded file={file} read={(response) => response.text()}>
      {(text) => (
        <div className="absolute inset-0 overflow-auto px-5 py-4">
          {render(text.length > MAX_TEXT_CHARS ? text.slice(0, MAX_TEXT_CHARS) : text)}
          {text.length > MAX_TEXT_CHARS ? (
            <p className="mt-4 text-xs text-fg-subtle">
              Showing the first {MAX_TEXT_CHARS.toLocaleString()} characters. Open the file to see
              the rest.
            </p>
          ) : null}
        </div>
      )}
    </Loaded>
  )
}

/** Highlighted through the transcript's own code fences, so it matches the chat. */
function CodeView({ text, info }: { text: string; info: FileKindInfo }) {
  if (text.length > MAX_HIGHLIGHT_CHARS)
    return (
      <pre className="whitespace-pre font-mono text-[12.5px] leading-relaxed text-fg">{text}</pre>
    )
  const longest = Math.max(2, ...[...text.matchAll(/`+/g)].map((match) => match[0].length))
  const fence = '`'.repeat(longest + 1)
  const lang = info.extension === 'ipynb' ? 'json' : info.extension
  return <MarkdownBlock text={`${fence}${lang}\n${text}\n${fence}`} />
}

interface Sheet {
  name: string
  rows: string[][]
}

async function readWorkbook(response: Response): Promise<Sheet[]> {
  const { default: readXlsxFile } = await import('read-excel-file/browser')
  const sheets = await readXlsxFile(await response.blob())
  return sheets.map((sheet) => ({
    name: sheet.sheet,
    rows: sheet.data.map((row) =>
      row.map((cell) =>
        cell === null ? '' : cell instanceof Date ? cell.toLocaleString() : String(cell),
      ),
    ),
  }))
}

function SheetView({ sheets }: { sheets: Sheet[] }) {
  const [index, setIndex] = useState(0)
  const sheet = sheets[Math.min(index, sheets.length - 1)]
  if (!sheet || sheet.rows.length === 0) return <Centered>This sheet is empty.</Centered>
  const rows = sheet.rows.slice(0, MAX_TABLE_ROWS)
  const width = Math.min(
    MAX_TABLE_COLUMNS,
    rows.reduce((max, row) => Math.max(max, row.length), 0),
  )
  const [head, ...body] = rows
  return (
    <div className="absolute inset-0 flex flex-col">
      <div className="min-h-0 flex-1 overflow-auto">
        <table className="ari-sheet border-separate border-spacing-0 text-[12.5px] text-fg">
          <thead>
            <tr>
              <th className="ari-sheet-index" />
              {Array.from({ length: width }, (_, column) => (
                <th key={column}>{head?.[column] ?? ''}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {body.map((row, rowIndex) => (
              <tr key={rowIndex}>
                <td className="ari-sheet-index">{rowIndex + 2}</td>
                {Array.from({ length: width }, (_, column) => (
                  <td key={column}>{row[column] ?? ''}</td>
                ))}
              </tr>
            ))}
          </tbody>
        </table>
        {sheet.rows.length > MAX_TABLE_ROWS ? (
          <p className="px-3 py-2 text-xs text-fg-subtle">
            Showing the first {MAX_TABLE_ROWS.toLocaleString()} rows.
          </p>
        ) : null}
      </div>
      {sheets.length > 1 ? (
        <div
          role="tablist"
          aria-label="Sheets"
          className="flex shrink-0 gap-0.5 overflow-x-auto border-t border-border px-2 py-1.5"
        >
          {sheets.map((entry, sheetIndex) => (
            <button
              key={entry.name}
              type="button"
              role="tab"
              aria-selected={sheetIndex === index}
              onClick={() => setIndex(sheetIndex)}
              className={cx(
                'h-7 shrink-0 rounded-md px-2.5 text-[13px] transition-colors',
                sheetIndex === index ? 'bg-fg/9 text-fg' : 'text-fg-subtle hover:text-fg',
              )}
            >
              {entry.name}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}

/** Paper stays paper in every theme; the page is scaled to the panel's width. */
const DOCX_STYLES = `
:host { display: block; color: #000; }
.docx-wrapper { background: transparent !important; padding: 16px !important; }
.docx-wrapper > section.docx {
  box-shadow: 0 1px 3px rgb(0 0 0 / 0.25), 0 8px 24px rgb(0 0 0 / 0.12) !important;
  margin-bottom: 16px !important;
  border-radius: 2px;
}
`

function DocxView({ file }: { file: OpenedSharedFile }) {
  const scroller = useRef<HTMLDivElement>(null)
  const host = useRef<HTMLDivElement>(null)
  /** null while it loads; then 'ready' or the reason it could not be drawn. */
  const [state, setState] = useState<{ ready: true } | { error: string } | null>(null)

  useEffect(() => {
    const element = host.current
    if (!element) return
    let cancelled = false
    const root = element.shadowRoot ?? element.attachShadow({ mode: 'open' })
    // The library empties the element it writes its styles into, so that is its own.
    const libraryStyles = document.createElement('div')
    const style = document.createElement('style')
    style.textContent = DOCX_STYLES
    const body = document.createElement('div')
    root.replaceChildren()
    void (async () => {
      try {
        if (file.size > MAX_BINARY_BYTES) throw new Error('This file is too large to preview here.')
        const response = await fetch(file.url)
        if (!response.ok) throw new Error('The file is no longer there.')
        const blob = await response.blob()
        const { renderAsync } = await import('docx-preview')
        if (cancelled) return
        await renderAsync(blob, body, libraryStyles, {
          inWrapper: true,
          ignoreFonts: true,
          ignoreLastRenderedPageBreak: true,
          renderHeaders: true,
          renderFooters: true,
          // Word can embed HTML parts. The document viewer only renders Word content.
          renderAltChunks: false,
        })
        if (cancelled) return
        for (const link of body.querySelectorAll('a[href]')) {
          const href = link.getAttribute('href')?.trim() ?? ''
          if (!href.startsWith('#') && !/^(https?:|mailto:)/i.test(href))
            link.removeAttribute('href')
        }
        root.replaceChildren(libraryStyles, style, body)
        setState({ ready: true })
      } catch (error) {
        if (!cancelled)
          setState({
            error:
              error instanceof Error && error.message
                ? error.message
                : 'Ari could not read this document.',
          })
      }
    })()
    return () => {
      cancelled = true
    }
  }, [file.url, file.size])

  // Fit the widest page to the panel, never enlarging past its real size.
  useLayoutEffect(() => {
    const outer = scroller.current
    const inner = host.current
    if (!outer || !inner || state === null || 'error' in state) return
    // Measured once, unzoomed: the pages' own width does not change.
    inner.style.zoom = '1'
    const pages = inner.shadowRoot?.querySelectorAll<HTMLElement>('section.docx') ?? []
    const widest = Math.max(0, ...Array.from(pages, (page) => page.offsetWidth))
    if (widest === 0) return
    const fit = (): void => {
      const scale = Math.min(1, (outer.clientWidth - 32) / widest)
      inner.style.zoom = String(Math.max(0.25, scale))
    }
    fit()
    const observer = new ResizeObserver(fit)
    observer.observe(outer)
    return () => observer.disconnect()
  }, [state])

  return (
    <div ref={scroller} className="absolute inset-0 overflow-auto bg-surface-0">
      {state === null ? (
        <Centered>Loading…</Centered>
      ) : 'error' in state ? (
        <Centered>{state.error}</Centered>
      ) : null}
      <div ref={host} className={state !== null && 'ready' in state ? undefined : 'invisible'} />
    </div>
  )
}

function AudioStage({
  file,
  info,
  title,
}: {
  file: OpenedSharedFile
  info: FileKindInfo
  title: string
}) {
  const track = useAudioTrack(file.url)
  const known = Number.isFinite(track.duration) && track.duration > 0
  const progress = known ? Math.min(1, track.current / track.duration) : 0
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-6 p-8">
      <span className={cx('grid size-24 place-items-center rounded-2xl', fileTint(info.kind))}>
        <FileKindIcon kind={info.kind} size={40} />
      </span>
      <p className="max-w-full truncate text-base font-medium text-fg">{title}</p>
      {track.failed ? (
        <p className="text-sm text-fg-subtle">Ari can't play this audio format.</p>
      ) : (
        <div className="flex w-full max-w-sm flex-col gap-3">
          <input
            type="range"
            aria-label={`Seek ${title}`}
            min={0}
            max={known ? track.duration : 1}
            step="any"
            value={known ? track.current : 0}
            disabled={!known}
            onChange={(event) => track.seek(Number(event.currentTarget.value))}
            className="ari-audio-seek w-full"
            style={{ '--ari-seek': `${progress * 100}%` } as React.CSSProperties}
          />
          <div className="flex items-center justify-between text-xs tabular-nums text-fg-subtle">
            <span>{formatDuration(track.current)}</span>
            <span>{known ? formatDuration(track.duration) : '–:––'}</span>
          </div>
          <div className="flex items-center justify-center gap-3">
            <button
              type="button"
              aria-label={`Stop ${title}`}
              onClick={track.stop}
              className={iconButton}
            >
              <Square size={14} strokeWidth={0} fill="currentColor" aria-hidden />
            </button>
            <button
              type="button"
              onClick={track.toggle}
              aria-label={track.playing ? `Pause ${title}` : `Play ${title}`}
              className="grid size-12 place-items-center rounded-full bg-fg text-bg transition-colors hover:bg-fg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
            >
              {track.playing ? (
                <Pause size={20} strokeWidth={0} fill="currentColor" aria-hidden />
              ) : (
                <Play
                  size={20}
                  strokeWidth={0}
                  fill="currentColor"
                  className="translate-x-px"
                  aria-hidden
                />
              )}
            </button>
            <span className="size-7" aria-hidden />
          </div>
        </div>
      )}
    </div>
  )
}

function NoPreview({ file, info }: { file: OpenedSharedFile; info: FileKindInfo }) {
  const sessionId = file.sessionId ?? null
  return (
    <div className="absolute inset-0 flex flex-col items-center justify-center gap-4 p-8 text-center">
      <span className={cx('grid size-16 place-items-center rounded-2xl', fileTint(info.kind))}>
        <FileKindIcon kind={info.kind} size={28} />
      </span>
      <p className="max-w-xs text-sm text-fg-subtle">
        Ari can't show {info.extension ? `.${info.extension} files` : 'this file'} here yet.
      </p>
      <div className="flex gap-2">
        <button
          type="button"
          onClick={() => openLocalFile(file.path, sessionId)}
          className={outlineButton}
        >
          <ExternalLink size={14} aria-hidden />
          Open in its app
        </button>
        <button
          type="button"
          onClick={() => openLocalFile(file.path, sessionId, true)}
          className={outlineButton}
        >
          <FolderOpen size={14} aria-hidden />
          Show in folder
        </button>
      </div>
    </div>
  )
}
