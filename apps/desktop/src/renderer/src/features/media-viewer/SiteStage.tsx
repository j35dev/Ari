import { useEffect, useRef, useState, type ReactNode } from 'react'
import { AnimatePresence, motion } from 'motion/react'
import {
  ExternalLink,
  Monitor,
  PanelRight,
  RotateCw,
  Smartphone,
  Tablet,
  X,
  type LucideIcon,
} from 'lucide-react'
import { fileDisplayTitle, fileKindOf } from '@ari/ui/file-kinds'
import { EASE_OUT_EXPO } from '@ari/ui/motion'
import { openOverlays } from '@ari/ui/overlay-registry'
import { Tabs } from '@ari/ui/tabs'
import { cx, iconButton, iconButtonActive } from '../../lib/recipes'
import { FileKindIcon, fileTint } from '../shared-files/file-visuals'
import {
  openLocalFile,
  openSharedFile,
  type OpenedSharedFile,
} from '../shared-files/shared-file-store'
import { mockupUrl } from '../shared-files/mockup-devices'
import { useSharedFile } from '../shared-files/use-shared-file'
import { mockupProblem } from '../shared-files/MockupViewer'
import { closeSite, useOpenedSite } from './media-viewer-store'
import './media-viewer.css'

type Viewport = 'fill' | 'tablet' | 'phone'

const VIEWPORTS: { id: Viewport; label: string; icon: LucideIcon; width: number | null }[] = [
  { id: 'fill', label: 'Full width', icon: Monitor, width: null },
  { id: 'tablet', label: 'Tablet width', icon: Tablet, width: 820 },
  { id: 'phone', label: 'Phone width', icon: Smartphone, width: 390 },
]

/** How long the dock stays fully drawn before it steps back from the page. */
const DOCK_IDLE_MS = 2400

/**
 * A shared web page over the whole chat area: no frame, the page edge to edge,
 * and a small dock floating below it to resize, reload, move it to the side
 * panel or close it.
 */
export function SiteStage({ activeSessionId }: { activeSessionId: string | null }) {
  const site = useOpenedSite()
  // The page belongs to the chat it was opened from: moving to another
  // session or space puts it away.
  const opened = useRef(activeSessionId)
  useEffect(() => {
    if (opened.current !== activeSessionId) closeSite()
    opened.current = activeSessionId
  }, [activeSessionId])
  return (
    <AnimatePresence>
      {site ? (
        site.mockup ? (
          <MockupStage key={`${site.path}:${site.modifiedAt}`} file={site} mockup={site.mockup} />
        ) : (
          <Stage key={`${site.path}:${site.modifiedAt}`} file={site} />
        )
      ) : null}
    </AnimatePresence>
  )
}

/** One design of a set, with the others a button away in the dock. */
function MockupStage({
  file,
  mockup: { set, index: first, device },
}: {
  file: OpenedSharedFile
  mockup: NonNullable<OpenedSharedFile['mockup']>
}) {
  const [index, setIndex] = useState(first)
  const page = set.mockups[index]
  const path = page?.path ?? file.path
  const found = useSharedFile(path, file.sessionId ?? null)
  const name = page?.name ?? file.name
  return (
    <Stage
      file={{
        ...file,
        ...(found.found === true ? found : { path, name }),
        title: set.title ? `${set.title}: ${name}` : name,
      }}
      start={device === 'desktop' ? 'fill' : device}
      pageUrl={found.found === true ? mockupUrl(found.url) : null}
      problem={mockupProblem(path, found)}
      tabs={
        set.mockups.length > 1 ? (
          <Tabs
            value={String(index)}
            onValueChange={(value) => setIndex(Number(value))}
            className="ari-site-tabs min-w-0 overflow-x-auto"
          >
            <Tabs.List aria-label="Designs">
              {set.mockups.map((entry, at) => (
                <Tabs.Tab
                  key={at}
                  value={String(at)}
                  aria-controls={undefined}
                  className="rounded-full!"
                >
                  <span className="max-w-40 truncate">{entry.name}</span>
                </Tabs.Tab>
              ))}
            </Tabs.List>
          </Tabs>
        ) : null
      }
    />
  )
}

function Stage({
  file,
  start = 'fill',
  pageUrl = file.url,
  problem = null,
  tabs = null,
}: {
  file: OpenedSharedFile
  /** The width it opens at. */
  start?: Viewport
  /** Where the page runs, when not at the file's own address; null while unknown. */
  pageUrl?: string | null
  /** Why there is no page to show. */
  problem?: string | null
  /** Other pages to go to, in place of the title. */
  tabs?: ReactNode
}) {
  const title = file.title ?? fileDisplayTitle(file.name)
  const info = fileKindOf(file.name)
  const sessionId = file.sessionId ?? null
  const [viewport, setViewport] = useState<Viewport>(start)
  const [reloads, setReloads] = useState(0)
  const [loadedKey, setLoadedKey] = useState<string | null>(null)
  const [idle, setIdle] = useState(false)
  const closeRef = useRef<HTMLButtonElement | null>(null)
  const pageKey = `${pageUrl}:${reloads}`
  const loaded = loadedKey === pageKey || problem !== null
  const width = VIEWPORTS.find((entry) => entry.id === viewport)?.width ?? null

  useEffect(() => {
    closeRef.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    setIdle(false)
    const timer = setTimeout(() => setIdle(true), DOCK_IDLE_MS)
    return () => clearTimeout(timer)
  }, [viewport, reloads])

  // Escape closes, unless a menu or dialog above the stage is the one open.
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.defaultPrevented || openOverlays().length > 0) return
      event.preventDefault()
      closeSite()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [])

  return (
    <motion.section
      aria-label={`Web page: ${title}`}
      data-ari-part="site-stage"
      className="ari-site-stage absolute inset-0 z-pane-chrome overflow-hidden"
      initial={{ opacity: 0, y: 48 }}
      animate={{ opacity: 1, y: 0 }}
      exit={{ opacity: 0, y: 28 }}
      transition={{ duration: 0.24, ease: EASE_OUT_EXPO }}
    >
      <div
        className={cx(
          'absolute inset-0 flex justify-center',
          width === null ? '' : 'bg-fg/[0.03] px-5 pb-[76px] pt-5',
        )}
      >
        <div
          className="ari-site-device relative h-full max-w-full overflow-hidden bg-white"
          data-fill={width === null || undefined}
          style={{ width: width ?? '100%' }}
        >
          {problem !== null ? (
            <p
              role="status"
              className="absolute inset-0 grid place-items-center bg-bg px-6 text-center text-sm text-fg-subtle"
            >
              {problem}
            </p>
          ) : pageUrl !== null ? (
            <iframe
              key={pageKey}
              src={pageUrl}
              title={title}
              sandbox="allow-scripts allow-forms"
              onLoad={() => setLoadedKey(pageKey)}
              className="absolute inset-0 size-full border-0 bg-white"
              style={file.mockup ? { colorScheme: 'light' } : undefined}
            />
          ) : null}
          {!loaded ? (
            <div className="absolute inset-0 animate-pulse bg-fg/[0.04]" aria-hidden />
          ) : null}
        </div>
      </div>

      <div className="pointer-events-none absolute inset-x-4 bottom-4 flex justify-center">
        <motion.div
          role="toolbar"
          aria-label="Web page"
          data-idle={idle || undefined}
          className="ari-site-dock pointer-events-auto flex h-11 min-w-0 max-w-full items-center gap-1 rounded-full px-1.5"
          initial={{ opacity: 0, y: 14 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.28, delay: 0.08, ease: EASE_OUT_EXPO }}
          onPointerEnter={() => setIdle(false)}
          onPointerLeave={() => setIdle(true)}
        >
          {tabs ?? (
            <>
              <span
                className={cx(
                  'grid size-7 shrink-0 place-items-center rounded-full',
                  fileTint(info.kind),
                )}
              >
                <FileKindIcon kind={info.kind} size={14} />
              </span>
              <span
                className="min-w-0 max-w-[16rem] truncate pl-1 pr-2 text-[13px] font-medium text-fg"
                title={file.path}
              >
                {title}
              </span>
            </>
          )}
          <Divider />
          <div role="radiogroup" aria-label="Page width" className="flex items-center gap-0.5">
            {VIEWPORTS.map((entry) => (
              <button
                key={entry.id}
                type="button"
                role="radio"
                aria-checked={viewport === entry.id}
                aria-label={entry.label}
                title={entry.label}
                onClick={() => setViewport(entry.id)}
                className={cx(
                  iconButton,
                  'rounded-full',
                  viewport === entry.id && iconButtonActive,
                )}
              >
                <entry.icon size={15} strokeWidth={1.7} aria-hidden />
              </button>
            ))}
          </div>
          <Divider />
          <DockButton
            label="Reload"
            icon={RotateCw}
            onClick={() => setReloads((count) => count + 1)}
          />
          <DockButton
            label="Move to side panel"
            icon={PanelRight}
            onClick={() => {
              openSharedFile(file)
              closeSite()
            }}
          />
          <DockButton
            label="Open in browser"
            icon={ExternalLink}
            onClick={() => openLocalFile(file.path, sessionId)}
          />
          <Divider />
          <button
            ref={closeRef}
            type="button"
            aria-label="Close"
            title="Close (Esc)"
            onClick={closeSite}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-full bg-fg px-3 text-[12.5px] font-medium text-bg transition-colors hover:bg-fg/85 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <X size={14} strokeWidth={2} aria-hidden />
            Close
          </button>
        </motion.div>
      </div>
    </motion.section>
  )
}

function Divider() {
  return <span className="mx-0.5 h-5 w-px shrink-0 bg-fg/10" aria-hidden />
}

function DockButton({
  label,
  icon: Icon,
  onClick,
}: {
  label: string
  icon: LucideIcon
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={cx(iconButton, 'rounded-full')}
    >
      <Icon size={15} strokeWidth={1.7} aria-hidden />
    </button>
  )
}
