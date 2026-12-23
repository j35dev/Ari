import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { ChevronLeft, Download, Share } from 'lucide-react'
import { parseDelimited } from '@ari/ui/delimited'
import { extensionOf, fileKindOf, type FileKind } from '@ari/ui/file-kinds'
import { Markdown } from '../../components/Markdown'
import { useApp } from '../../lib/app-state'
import { canShareFile, giveFile } from '../../lib/save-file'
import { baseName, fetchSharedFile, fileSize } from '../../lib/shared-file'
import type { OpenedFile } from './chat-files'
import { contained } from './contained-page'

/** More than this many characters is not reading, and stops a phone from scrolling. */
const MOST_CHARS = 400_000
const MOST_ROWS = 500
const NUMBER = /^-?[\d.,]+%?$/

interface Loaded {
  kind: FileKind
  file: File
  /** The words of a file made of them; null for everything else. */
  text: string | null
}

/** A file an agent shared, on a page of its own. */
export function FileScreen({
  opened,
  onBack,
}: {
  opened: OpenedFile
  onBack: () => void
}): ReactNode {
  const { session, connection } = useApp()
  const { sessionId, path } = opened
  const [loaded, setLoaded] = useState<Loaded | null>(null)
  const [share, setShare] = useState(0)
  const [failure, setFailure] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const away = connection !== 'connected'
  useEffect(() => {
    if (session === null || away || loaded !== null) return
    const life = new AbortController()
    setFailure(null)
    setShare(0)
    void fetchSharedFile(
      session,
      { sessionId, path },
      {
        signal: life.signal,
        onProgress: (part) => {
          if (!life.signal.aborted) setShare(part)
        },
      },
    )
      .then(async (fetched) => {
        // The name decides the type, so a file can never call itself a web page.
        const { kind, mime } = fileKindOf(path)
        const file = new File(fetched.bytes, fetched.name, { type: mime })
        const text = await wordsOf(kind, file)
        if (!life.signal.aborted)
          setLoaded({ kind: kind === 'file' && text !== null ? 'text' : kind, file, text })
      })
      .catch((error: unknown) => {
        if (!life.signal.aborted)
          setFailure(error instanceof Error ? error.message : 'This file could not be opened.')
      })
    return () => life.abort()
  }, [session, away, sessionId, path, attempt, loaded])
  const name = baseName(path)
  const file = loaded?.file ?? null
  const sharable = file !== null && canShareFile(file)
  return (
    <div className="mobile-shell">
      <header className="flex h-[calc(3rem+max(0.25rem,env(safe-area-inset-top)))] shrink-0 items-center border-b border-border bg-bg px-1.5 pt-[max(0.25rem,env(safe-area-inset-top))]">
        <button type="button" className="icon-button" aria-label="Back to chat" onClick={onBack}>
          <ChevronLeft size={24} strokeWidth={1.9} />
        </button>
        <h1 className="min-w-0 flex-1 truncate text-[16px] font-semibold tracking-[-0.02em]">
          {opened.title ?? name}
        </h1>
        {file !== null && (
          <button
            type="button"
            className="icon-button text-fg-muted"
            aria-label={sharable ? 'Share or save' : 'Save'}
            onClick={() => void giveFile(file)}
          >
            {sharable ? (
              <Share size={20} strokeWidth={1.9} />
            ) : (
              <Download size={20} strokeWidth={1.9} />
            )}
          </button>
        )}
      </header>
      {loaded !== null ? (
        <Contents loaded={loaded} sharable={sharable} />
      ) : failure !== null ? (
        <div className="px-4 pt-6">
          <p role="alert" className="max-w-[20rem] text-[16px] leading-relaxed text-fg-muted">
            {failure}
          </p>
          <button
            type="button"
            className="answer-button mt-5 px-6"
            onClick={() => setAttempt((value) => value + 1)}
          >
            Try again
          </button>
        </div>
      ) : (
        <div className="px-4 pt-6">
          <p role="status" className="text-[15px] tabular-nums text-fg-muted">
            {away
              ? 'Opens once your computer is back'
              : share > 0
                ? `Loading, ${Math.round(share * 100)}%`
                : 'Loading'}
          </p>
          <div aria-hidden className="file-progress mt-3">
            <span style={{ transform: `scaleX(${share})` }} />
          </div>
        </div>
      )}
    </div>
  )
}

/** The text of a file that holds text, whatever it is called. */
async function wordsOf(kind: FileKind, file: File): Promise<string | null> {
  const extension = extensionOf(file.name)
  const known =
    ['markdown', 'text', 'code', 'html'].includes(kind) || ['csv', 'tsv'].includes(extension)
  if (!known && kind !== 'file') return null
  if (known) return file.text()
  // No ending to go by: it is text if it reads as text.
  const bytes = new Uint8Array(await file.arrayBuffer())
  if (bytes.subarray(0, 8192).includes(0)) return null
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}

function Contents({ loaded, sharable }: { loaded: Loaded; sharable: boolean }): ReactNode {
  const { kind, file, text } = loaded
  if (text !== null && kind === 'html') return <Page html={text} name={file.name} />
  if (text !== null && kind === 'spreadsheet') return <Table text={text} name={file.name} />
  if (text !== null) return <Words kind={kind} text={text} />
  if (kind === 'video' || kind === 'audio') return <Player kind={kind} file={file} />
  return <Handover kind={kind} file={file} sharable={sharable} />
}

const SCROLLER =
  'min-h-0 flex-1 overflow-auto overscroll-contain px-4 pb-[max(1.5rem,env(safe-area-inset-bottom))] pt-4'

function Words({ kind, text }: { kind: FileKind; text: string }): ReactNode {
  const shown = text.length > MOST_CHARS ? text.slice(0, MOST_CHARS) : text
  return (
    <div className={SCROLLER}>
      {kind === 'markdown' ? (
        <Markdown text={shown} />
      ) : (
        <pre
          className={`font-mono text-[13px] leading-[1.6] ${kind === 'code' ? 'w-max min-w-full' : 'whitespace-pre-wrap [overflow-wrap:anywhere]'}`}
        >
          {shown}
        </pre>
      )}
      {shown.length < text.length && (
        <p className="mt-4 text-[13px] text-fg-subtle">
          This is the first part of a long file. Save it to read the rest.
        </p>
      )}
    </div>
  )
}

function Table({ text, name }: { text: string; name: string }): ReactNode {
  const rows = useMemo(
    () => parseDelimited(text.slice(0, MOST_CHARS * 5), extensionOf(name) === 'tsv' ? '\t' : ','),
    [text, name],
  )
  const [head = [], ...body] = rows
  return (
    <div className="min-h-0 flex-1 overflow-auto overscroll-contain pb-[max(1.5rem,env(safe-area-inset-bottom))]">
      <table className="file-table">
        <thead>
          <tr>
            {head.map((cell, index) => (
              <th
                key={index}
                scope="col"
                className={NUMBER.test(body[0]?.[index] ?? '') ? 'text-right!' : ''}
              >
                {cell}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {body.slice(0, MOST_ROWS).map((row, index) => (
            <tr key={index}>
              {row.map((cell, column) => (
                <td key={column} className={NUMBER.test(cell) ? 'text-right' : ''}>
                  {cell}
                </td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {body.length > MOST_ROWS && (
        <p className="sticky left-0 px-4 pt-4 text-[13px] text-fg-subtle">
          The first {MOST_ROWS} of {body.length.toLocaleString()} rows. Save the file to see the
          rest.
        </p>
      )}
    </div>
  )
}

/** A web page an agent made, kept apart from this app and from the internet. */
function Page({ html, name }: { html: string; name: string }): ReactNode {
  const page = useMemo(() => contained(html), [html])
  return (
    <>
      <iframe
        title={name}
        // Never `allow-same-origin`: this app's keys live in its own origin.
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={page.html}
        // A page says nothing about dark: it is drawn on the light paper it was made for.
        className="min-h-0 w-full flex-1 border-0 bg-[Canvas] [color-scheme:light]"
      />
      {page.reachesOut && (
        <p className="shrink-0 border-t border-border px-4 pb-[max(0.6rem,env(safe-area-inset-bottom))] pt-2.5 text-[13px] text-fg-subtle">
          Parts that load from the internet are left out here.
        </p>
      )}
    </>
  )
}

/** An address for a file held on this phone, let go when the page closes. */
function useBlobUrl(file: File): string | null {
  const [url, setUrl] = useState<string | null>(null)
  useEffect(() => {
    const made = URL.createObjectURL(file)
    setUrl(made)
    return () => URL.revokeObjectURL(made)
  }, [file])
  return url
}

function Player({ kind, file }: { kind: 'video' | 'audio'; file: File }): ReactNode {
  const url = useBlobUrl(file)
  const [broken, setBroken] = useState(false)
  if (broken)
    return (
      <p role="alert" className="max-w-[21rem] px-4 pt-6 text-[16px] leading-relaxed text-fg-muted">
        This phone cannot play this kind of file. Save it, or open it on your computer.
      </p>
    )
  if (url === null) return null
  return (
    <div className="flex min-h-0 flex-1 items-center justify-center px-4 pb-10">
      {kind === 'video' ? (
        <video
          src={url}
          controls
          playsInline
          autoPlay
          onError={() => setBroken(true)}
          className="max-h-full w-full rounded-xl"
        />
      ) : (
        <audio
          src={url}
          controls
          autoPlay
          onError={() => setBroken(true)}
          className="w-full max-w-md"
        />
      )}
    </div>
  )
}

const inOwnWindow = (): boolean =>
  (navigator as Navigator & { standalone?: boolean }).standalone === true

/** A file another app on the phone reads: a PDF in the phone's viewer, the rest where it belongs. */
function Handover({
  kind,
  file,
  sharable,
}: {
  kind: FileKind
  file: File
  sharable: boolean
}): ReactNode {
  const url = useBlobUrl(file)
  // An app on an iPhone's home screen cannot open a file in a tab; its share sheet shows it.
  const inTab = kind === 'pdf' && !(inOwnWindow() && sharable)
  const extension = extensionOf(file.name).toUpperCase()
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-8 pb-16 text-center">
      <span aria-hidden className="file-sheet">
        {extension.slice(0, 4) || 'File'}
      </span>
      <p className="mt-5 max-w-full break-words text-[17px] font-semibold tracking-[-0.02em]">
        {file.name}
      </p>
      <p className="mt-1 text-[14px] text-fg-muted">{fileSize(file.size)}</p>
      {inTab && url !== null ? (
        <a
          href={url}
          target="_blank"
          rel="noopener noreferrer"
          className="answer-button answer-primary mt-6 px-8"
        >
          Open
        </a>
      ) : (
        <button
          type="button"
          className="answer-button answer-primary mt-6 px-8"
          onClick={() => void giveFile(file)}
        >
          {sharable ? 'Open in another app' : 'Save'}
        </button>
      )}
    </div>
  )
}
