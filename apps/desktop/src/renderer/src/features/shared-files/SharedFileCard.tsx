import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { ExternalLink, FolderOpen, Pause, Play } from 'lucide-react'
import { fileDisplayTitle, fileKindOf, type FileKindInfo } from '@ari/ui/file-kinds'
import { parseMockups, parseSharedFiles, type SharedFileRef } from '@ari/ui/visualization-markdown'
import { cx, pictureEdge, rowAction } from '../../lib/recipes'
import { ScaledImage } from '../../lib/ScaledImage'
import { useOpenImage } from '../media-viewer/gallery'
import { fileKey, openSite } from '../media-viewer/media-viewer-store'
import { useSessionClient } from '../session/session-client'
import { useAudioTrack } from './audio-tracks'
import { FileKindIcon, fileCaption, fileTint, formatDuration } from './file-visuals'
import {
  openLocalFile,
  openSharedFile as openWorkspaceFile,
  SharedFileOpener,
  type ResolvedSharedFile,
} from './shared-file-store'
import { LivePage } from './LivePage'
import { MockupPlaceholder, MockupViewer, pendingMockupDevice } from './MockupViewer'
import './shared-files.css'
import { useSharedFile } from './use-shared-file'

function baseName(path: string): string {
  return path.split(/[\\/]/).filter(Boolean).at(-1) ?? path
}

/**
 * The files of one `ari-file` block, as cards in the reply. While the block is
 * still being written, only its finished lines count.
 */
export function SharedFiles({ source, pending }: { source: string; pending: boolean }) {
  const refs = useMemo(() => {
    const settled = pending ? source.slice(0, source.lastIndexOf('\n') + 1) : source
    return parseSharedFiles(settled)
  }, [source, pending])
  const { scope } = useSessionClient()
  const opener = useContext(SharedFileOpener)
  // Another computer's files are not here to run: its mockups are listed below.
  const mockups = useMemo(
    () => (scope.kind === 'local' && !pending ? parseMockups(source) : null),
    [source, pending, scope.kind],
  )
  if (mockups)
    return (
      <div role="list" aria-label="Mockups">
        <MockupViewer
          set={mockups}
          sessionId={scope.sessionId || null}
          onOpen={opener === openWorkspaceFile ? openSite : opener}
        />
      </div>
    )
  const device = pending && scope.kind === 'local' ? pendingMockupDevice(source) : null
  if (device) return <MockupPlaceholder device={device} />
  const pictures = refs.filter((ref) => fileKindOf(ref.path).kind === 'image').length
  if (refs.length === 0)
    return pending ? <Placeholder live={/"live"\s*:\s*true/.test(source)} /> : null
  return (
    <div role="list" aria-label="Shared files" className="flex flex-wrap gap-2">
      {refs.map((ref, index) => (
        <SharedFileCard key={`${index}:${ref.path}`} file={ref} alone={pictures === 1} />
      ))}
    </div>
  )
}

/** Holds a file's place, at about its size, until it is known. */
function Placeholder({ live }: { live: boolean }) {
  return (
    <div
      className={cx(
        'w-full animate-pulse bg-fg/[0.045]',
        live ? 'h-56 rounded-[var(--ari-radius-lg)]' : 'my-1 h-[68px] max-w-[40rem] rounded-xl',
      )}
    />
  )
}

function SharedFileCard({
  file,
  alone,
}: {
  file: SharedFileRef
  /** The only picture in its block gets the full column. */
  alone: boolean
}) {
  const client = useSessionClient()
  const openSharedFile = useContext(SharedFileOpener)
  const local = client.scope.kind === 'local'
  const sessionId = local && client.scope.sessionId ? client.scope.sessionId : null
  const name = baseName(file.path)
  const info = fileKindOf(name)
  const title = file.title ?? fileDisplayTitle(name)
  const resolution = useSharedFile(file.path, sessionId, local)
  const found = resolution.found === true ? resolution : null
  const problem = resolution.found === false ? resolution.reason : null

  const openImage = useOpenImage()
  // Images and web pages want the room: the viewer over the app, the stage
  // over the chat. Everything else reads fine in the side panel. A surface
  // with its own opener (a bot's chat) keeps every kind in its own panel.
  const ownOpener = openSharedFile !== openWorkspaceFile
  const open = found
    ? () => {
        const opened = {
          ...found,
          ...(file.title ? { title: file.title } : {}),
          ...(sessionId ? { sessionId } : {}),
        }
        if (ownOpener) openSharedFile(opened)
        else if (info.kind === 'image')
          openImage({
            key: fileKey(file.path),
            name,
            ...(file.title ? { title: file.title } : {}),
            source: { kind: 'file', path: file.path, sessionId },
          })
        else if (info.kind === 'html') openSite(opened)
        else openSharedFile(opened)
      }
    : undefined
  const [broken, setBroken] = useState(false)
  useEffect(() => setBroken(false), [found?.url])

  const actions = found ? (
    <>
      <button
        type="button"
        aria-label={`Open ${name} in its app`}
        title="Open in its app"
        onClick={() => openLocalFile(found.path, sessionId)}
        className={rowAction}
      >
        <ExternalLink size={13} strokeWidth={1.8} aria-hidden />
      </button>
      <button
        type="button"
        aria-label={`Show ${name} in folder`}
        title="Show in folder"
        onClick={() => openLocalFile(found.path, sessionId, true)}
        className={rowAction}
      >
        <FolderOpen size={13} strokeWidth={1.8} aria-hidden />
      </button>
    </>
  ) : null

  if (file.live && info.kind === 'html' && !problem)
    return found ? <LivePage file={found} title={title} actions={actions} /> : <Placeholder live />

  // A picture is shown, not listed: it is what the reply is about.
  if (info.kind === 'image' && found && open && !broken)
    return (
      <figure
        role="listitem"
        data-shared-file="image"
        className={cx(
          'group m-0 min-w-0',
          alone ? 'w-full max-w-[40rem]' : 'w-[calc(50%-0.25rem)] max-w-[19.75rem]',
        )}
      >
        <button
          type="button"
          onClick={open}
          aria-label={`Open ${title}`}
          data-gallery-frame
          className={cx(
            'relative block cursor-zoom-in overflow-hidden rounded-xl bg-fg/[0.03] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
            pictureEdge,
            alone ? 'w-fit max-w-full' : 'aspect-[4/3] w-full',
          )}
        >
          <ScaledImage
            src={found.url}
            name={name}
            alt={title}
            draggable={false}
            data-gallery={fileKey(file.path)}
            onError={() => setBroken(true)}
            className={alone ? 'max-h-[26rem] max-w-full object-contain' : 'size-full object-cover'}
          />
        </button>
        <figcaption className="flex h-7 items-center gap-2 text-[12.5px] text-fg-subtle">
          <span className="min-w-0 truncate" title={found.path}>
            {title}
          </span>
          <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            {actions}
          </span>
        </figcaption>
      </figure>
    )

  return (
    <div
      role="listitem"
      data-shared-file={info.kind}
      title={problem ?? found?.path ?? file.path}
      className={cx(
        'group relative flex w-full max-w-[40rem] items-center gap-3.5 rounded-xl bg-fg/[0.045] px-3.5 py-3 transition-colors',
        open && 'hover:bg-fg/[0.07]',
      )}
    >
      {info.kind === 'audio' ? (
        <AudioBody file={found} info={info} title={title} onOpen={open} problem={problem} />
      ) : (
        <>
          <Tile info={info} url={found?.url ?? null} muted={problem !== null} />
          <div className="min-w-0 flex-1">
            <TitleButton title={title} onOpen={open} />
            <p className="truncate text-[13px] leading-5 text-fg-subtle">
              {problem !== null ? 'Not available' : fileCaption(info)}
            </p>
          </div>
        </>
      )}
      {found ? (
        <div className="relative z-10 flex shrink-0 items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
          {actions}
        </div>
      ) : null}
    </div>
  )
}

/** The whole card is the target; the inner actions sit above it. */
function TitleButton({ title, onOpen }: { title: string; onOpen: (() => void) | undefined }) {
  const text = (
    <span className="block truncate text-[15px] font-medium leading-6 text-fg">{title}</span>
  )
  if (!onOpen) return text
  return (
    <button
      type="button"
      onClick={onOpen}
      className="block w-full min-w-0 text-left after:absolute after:inset-0 after:rounded-xl focus-visible:outline-none focus-visible:after:ring-2 focus-visible:after:ring-accent-ring"
    >
      {text}
    </button>
  )
}

function Tile({
  info,
  url,
  muted,
  children,
}: {
  info: FileKindInfo
  url: string | null
  muted: boolean
  children?: ReactNode
}) {
  return (
    <span
      className={cx(
        'relative grid size-10 shrink-0 place-items-center overflow-hidden rounded-lg',
        muted ? 'bg-fg/6 text-fg-subtle' : fileTint(info.kind),
      )}
    >
      {children ??
        (info.kind === 'image' && url !== null ? (
          <ScaledImage
            src={url}
            name={url}
            alt=""
            className="size-full object-cover"
            draggable={false}
          />
        ) : (
          <FileKindIcon kind={info.kind} />
        ))}
    </span>
  )
}

function AudioBody({
  file,
  info,
  title,
  onOpen,
  problem,
}: {
  file: ResolvedSharedFile | null
  info: FileKindInfo
  title: string
  onOpen: (() => void) | undefined
  problem: string | null
}) {
  const track = useAudioTrack(file?.url ?? null)
  const known = Number.isFinite(track.duration) && track.duration > 0
  const progress = known ? Math.min(1, track.current / track.duration) : 0
  return (
    <>
      <button
        type="button"
        disabled={file === null || track.failed}
        onClick={track.toggle}
        aria-label={track.playing ? `Pause ${title}` : `Play ${title}`}
        className={cx(
          'relative z-10 grid size-10 shrink-0 place-items-center rounded-lg transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:opacity-60',
          file === null ? 'bg-fg/6 text-fg-subtle' : 'bg-accent/14 text-accent hover:bg-accent/22',
        )}
      >
        {track.playing ? (
          <Pause size={17} strokeWidth={0} fill="currentColor" aria-hidden />
        ) : (
          <Play
            size={17}
            strokeWidth={0}
            fill="currentColor"
            className="translate-x-px"
            aria-hidden
          />
        )}
      </button>
      <div className="min-w-0 flex-1">
        <TitleButton title={title} onOpen={onOpen} />
        {problem !== null || track.failed ? (
          <p className="truncate text-[13px] leading-5 text-fg-subtle">
            {problem !== null ? 'Not available' : `${fileCaption(info)} · can't play here`}
          </p>
        ) : (
          <div className="relative z-10 flex h-5 items-center gap-2.5">
            <input
              type="range"
              aria-label={`Seek ${title}`}
              min={0}
              max={known ? track.duration : 1}
              step="any"
              value={known ? track.current : 0}
              disabled={!known}
              onChange={(event) => track.seek(Number(event.currentTarget.value))}
              className="ari-audio-seek min-w-0 flex-1"
              style={{ '--ari-seek': `${progress * 100}%` } as React.CSSProperties}
            />
            <span className="shrink-0 text-xs tabular-nums text-fg-subtle">
              {track.playing || track.current > 0
                ? `${formatDuration(track.current)} / ${known ? formatDuration(track.duration) : '–:––'}`
                : known
                  ? formatDuration(track.duration)
                  : info.extension.toUpperCase()}
            </span>
          </div>
        )}
      </div>
    </>
  )
}
