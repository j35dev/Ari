import { useCallback, useEffect, useLayoutEffect, useRef, useState, type PointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion, useIsPresent } from 'motion/react'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  ExternalLink,
  FolderOpen,
  ImageOff,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react'
import { fileDisplayTitle } from '@ari/ui/file-kinds'
import { layerRoot } from '@ari/ui/layer-root'
import { EASE_OUT_EXPO, durations } from '@ari/ui/motion'
import { useOverlayFocus } from '@ari/ui/overlay-focus'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { cx } from '../../lib/recipes'
import { ScaledImage } from '../../lib/ScaledImage'
import { useWindowCaption } from '../../lib/window-caption'
import { openLocalFile } from '../shared-files/shared-file-store'
import {
  closeImageViewer,
  showImageAt,
  useImageViewer,
  type GalleryItem,
} from './media-viewer-store'
import { CLOSE_MS, flyImage, pictureInChat } from './image-flight'
import { forgetGalleryImages, loadGalleryImage, useGalleryImage } from './use-gallery-image'
import { useThumbnails, type Thumbnail } from './use-thumbnails'
import './media-viewer.css'

const MAX_SCALE = 8
const CLICK_SCALE = 2.5

interface View {
  scale: number
  x: number
  y: number
}

const FIT: View = { scale: 1, x: 0, y: 0 }

/**
 * Images from the chat, one at a time. The image grows out of its place in the
 * chat and goes back to it on closing, so it never loses its bearings. Arrows and the
 * filmstrip step through the rest of the chat's images; the wheel, a click on
 * the image and the zoom button look closer, and a zoomed image drags.
 */
export function ImageLightbox() {
  const gallery = useImageViewer()
  const open = gallery !== null
  useEffect(() => {
    if (!open) forgetGalleryImages()
  }, [open])
  return createPortal(
    <AnimatePresence>
      {gallery ? <Lightbox key="lightbox" items={gallery.items} index={gallery.index} /> : null}
    </AnimatePresence>,
    layerRoot(),
  )
}

function Lightbox({ items, index }: { items: GalleryItem[]; index: number }) {
  const item = items[index] ?? items[0]!
  const panelRef = useRef<HTMLDivElement | null>(null)
  const overlayRef = useOverlayRef()
  const stageRef = useRef<HTMLDivElement | null>(null)
  const [view, setView] = useState<View>(FIT)
  const zoomed = view.scale > 1
  const [direction, setDirection] = useState(0)
  const [natural, setNatural] = useState<{ width: number; height: number } | null>(null)
  const [dragging, setDragging] = useState(false)
  const image = useGalleryImage(item.source)
  const title = item.title ?? fileDisplayTitle(item.name)
  const many = items.length > 1
  // The viewer fills the window, so its top row has to clear the OS window
  // buttons that Electron draws over it: Windows caption buttons (plus the
  // overflow of a maximized window) on the right, macOS traffic lights on the left.
  const windowCaption = useWindowCaption()

  const imageRef = useRef<HTMLImageElement | null>(null)
  const flown = useRef(false)
  const present = useIsPresent()
  useLayoutEffect(() => {
    if (!present && imageRef.current) flyImage(imageRef.current, item.key, 'close')
    // Runs once, when the viewer starts to leave.
  }, [present])
  // The picture in the chat is the same object as the one on the stage.
  useLayoutEffect(() => {
    const picture = pictureInChat(item.key)
    if (!picture) return
    picture.style.visibility = 'hidden'
    return () => {
      picture.style.visibility = ''
    }
  }, [item.key])

  // The viewer opens no menus of its own, so Escape always closes it.
  useOverlayFocus({ active: true, panelRef, layer: null, onEscape: closeImageViewer })

  const go = useCallback(
    (step: number) => {
      const next = index + step
      if (next < 0 || next >= items.length) return
      setDirection(step)
      showImageAt(next)
    },
    [index, items.length],
  )

  // Each image opens fitted.
  useEffect(() => {
    setView(FIT)
    setNatural(null)
  }, [item.key])

  // The neighbours load while this one is looked at.
  useEffect(() => {
    for (const neighbour of [items[index - 1], items[index + 1]])
      if (neighbour)
        void loadGalleryImage(neighbour.source).then((loaded) => {
          if (loaded) new Image().src = loaded.url
        })
  }, [items, index])

  const zoomAt = useCallback((factor: number, clientX?: number, clientY?: number) => {
    const stage = stageRef.current
    setView((current) => {
      const scale = Math.min(MAX_SCALE, Math.max(1, current.scale * factor))
      if (scale === 1) return FIT
      if (!stage || clientX === undefined || clientY === undefined)
        return {
          ...current,
          scale,
          x: (current.x * scale) / current.scale,
          y: (current.y * scale) / current.scale,
        }
      // Keep the point under the cursor where it is.
      const box = stage.getBoundingClientRect()
      const px = clientX - (box.left + box.width / 2)
      const py = clientY - (box.top + box.height / 2)
      const ratio = scale / current.scale
      return { scale, x: px - (px - current.x) * ratio, y: py - (py - current.y) * ratio }
    })
  }, [])

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey) return
      if (event.key === 'ArrowLeft') go(-1)
      else if (event.key === 'ArrowRight') go(1)
      else if (event.key === '+' || event.key === '=') zoomAt(1.5)
      else if (event.key === '-') zoomAt(1 / 1.5)
      else if (event.key === '0') setView(FIT)
      else return
      event.preventDefault()
    }
    document.addEventListener('keydown', onKeyDown)
    return () => document.removeEventListener('keydown', onKeyDown)
  }, [go, zoomAt])

  // Not passive: the wheel zooms the image, never the page.
  useEffect(() => {
    const stage = stageRef.current
    if (!stage) return
    const onWheel = (event: WheelEvent) => {
      event.preventDefault()
      zoomAt(Math.exp(-event.deltaY * 0.0018), event.clientX, event.clientY)
    }
    stage.addEventListener('wheel', onWheel, { passive: false })
    return () => stage.removeEventListener('wheel', onWheel)
  }, [zoomAt])

  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null)
  const onPointerDown = (event: PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return
    drag.current = { x: event.clientX, y: event.clientY, moved: false }
    if (view.scale > 1) event.currentTarget.setPointerCapture(event.pointerId)
  }
  const onPointerMove = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    if (!start || view.scale === 1) return
    const dx = event.clientX - start.x
    const dy = event.clientY - start.y
    if (!start.moved && Math.hypot(dx, dy) < 3) return
    if (!start.moved) setDragging(true)
    start.moved = true
    start.x = event.clientX
    start.y = event.clientY
    setView((current) => ({ ...current, x: current.x + dx, y: current.y + dy }))
  }
  const onPointerUp = (event: PointerEvent<HTMLDivElement>) => {
    const start = drag.current
    drag.current = null
    setDragging(false)
    if (event.currentTarget.hasPointerCapture(event.pointerId))
      event.currentTarget.releasePointerCapture(event.pointerId)
    if (!start || start.moved) return
    // A click on the image looks closer or steps back; a click on the dark
    // around it closes. A drag never does either.
    const onImage = event.target instanceof HTMLImageElement
    if (onImage && !zoomed) zoomAt(CLICK_SCALE, event.clientX, event.clientY)
    else if (zoomed) setView(FIT)
    else closeImageViewer()
  }

  const loaded = typeof image === 'object' ? image : null
  const caption = [
    many ? `${index + 1} of ${items.length}` : null,
    natural ? `${natural.width} × ${natural.height}` : null,
    title !== item.name ? item.name : null,
  ]
    .filter(Boolean)
    .join('  ·  ')

  return (
    <motion.div
      ref={(node) => {
        panelRef.current = node
        overlayRef(node)
      }}
      role="dialog"
      aria-modal="true"
      aria-label={`Image: ${title}`}
      tabIndex={-1}
      data-ari-part="image-viewer"
      className="ari-lightbox fixed inset-0 z-overlay flex flex-col outline-none"
    >
      <motion.div
        aria-hidden
        className="ari-lightbox-ground absolute inset-0"
        initial={{ opacity: 0 }}
        animate={{ opacity: 1 }}
        exit={{ opacity: 0 }}
        transition={{ duration: CLOSE_MS / 1000, ease: 'easeOut' }}
      />
      <motion.div
        {...CHROME}
        data-ari-part="image-viewer-header"
        className="relative z-10 flex h-14 shrink-0 items-center gap-3"
        style={{
          paddingLeft: 20 + windowCaption.leading,
          paddingRight: 12 + windowCaption.trailing,
        }}
      >
        <div className="min-w-0 flex-1">
          <p className="truncate text-[14px] font-medium leading-5 text-fg" title={loaded?.path}>
            {title}
          </p>
          <p className="truncate text-xs leading-4 text-fg-subtle tabular-nums">
            {caption || '\u00a0'}
          </p>
        </div>
        <div className="flex shrink-0 items-center gap-1">
          <GlassButton
            label={zoomed ? 'Fit to screen' : 'Zoom in'}
            onClick={() => (zoomed ? setView(FIT) : zoomAt(CLICK_SCALE))}
            disabled={loaded === null}
          >
            {zoomed ? <ZoomOut size={16} aria-hidden /> : <ZoomIn size={16} aria-hidden />}
          </GlassButton>
          {loaded?.path ? (
            <>
              <GlassButton
                label="Open in its app"
                onClick={() => openLocalFile(loaded.path!, fileSessionId(item))}
              >
                <ExternalLink size={16} aria-hidden />
              </GlassButton>
              <GlassButton
                label="Show in folder"
                onClick={() => openLocalFile(loaded.path!, fileSessionId(item), true)}
              >
                <FolderOpen size={16} aria-hidden />
              </GlassButton>
            </>
          ) : loaded ? (
            <a
              href={loaded.url}
              download={item.name}
              aria-label="Download"
              title="Download"
              className={glassButton}
            >
              <Download size={16} aria-hidden />
            </a>
          ) : null}
          <span className="mx-1 h-5 w-px bg-border" aria-hidden />
          <GlassButton label="Close" onClick={closeImageViewer}>
            <X size={17} aria-hidden />
          </GlassButton>
        </div>
      </motion.div>

      <div
        ref={stageRef}
        className={cx(
          'relative min-h-0 flex-1 touch-none select-none overflow-hidden',
          zoomed && (dragging ? 'cursor-grabbing' : 'cursor-grab'),
        )}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onPointerUp={onPointerUp}
        onPointerCancel={() => {
          drag.current = null
          setDragging(false)
        }}
      >
        <AnimatePresence initial={false} custom={direction}>
          <motion.div
            key={item.key}
            custom={direction}
            className="pointer-events-none absolute inset-0 flex items-center justify-center px-20 py-4"
            initial={{ opacity: 0, x: direction * 56, scale: 0.98 }}
            animate={{ opacity: 1, x: 0, scale: 1 }}
            exit={{ opacity: 0, x: direction * -56, scale: 0.98 }}
            transition={{ duration: 0.22, ease: EASE_OUT_EXPO }}
          >
            {image === 'loading' ? (
              <div
                className="ari-lightbox-loading size-12 rounded-full"
                aria-label="Loading image"
              />
            ) : image === 'missing' ? (
              <div className="flex flex-col items-center gap-3 text-sm text-fg-subtle">
                <ImageOff size={28} strokeWidth={1.5} aria-hidden />
                This image is no longer available.
              </div>
            ) : (
              <ScaledImage
                ref={imageRef}
                src={image.url}
                name={item.name}
                full={zoomed}
                alt={title}
                draggable={false}
                onLoad={(event) => {
                  setNatural({
                    width: event.currentTarget.naturalWidth,
                    height: event.currentTarget.naturalHeight,
                  })
                  // Only the image that was clicked flies; the rest slide in.
                  if (!flown.current) flyImage(event.currentTarget, item.key, 'open')
                  flown.current = true
                }}
                data-dragging={dragging || undefined}
                className={cx(
                  'ari-lightbox-image pointer-events-auto max-h-full max-w-full rounded-[10px] object-contain',
                  !zoomed && 'cursor-zoom-in',
                )}
                style={{
                  transform: `translate3d(${view.x}px, ${view.y}px, 0) scale(${view.scale})`,
                }}
              />
            )}
          </motion.div>
        </AnimatePresence>

        {many ? (
          <>
            <NavButton side="left" disabled={index === 0} onClick={() => go(-1)} />
            <NavButton side="right" disabled={index === items.length - 1} onClick={() => go(1)} />
          </>
        ) : null}
      </div>

      {many ? (
        <Filmstrip
          items={items}
          index={index}
          onPick={(next) => {
            setDirection(Math.sign(next - index))
            showImageAt(next)
          }}
        />
      ) : (
        <div className="h-6 shrink-0" />
      )}
    </motion.div>
  )
}

function fileSessionId(item: GalleryItem): string | null {
  return item.source.kind === 'file' ? item.source.sessionId : null
}

const glassButton =
  'inline-flex size-9 shrink-0 items-center justify-center rounded-lg text-fg-muted transition-colors hover:bg-fg/8 hover:text-fg disabled:pointer-events-none disabled:opacity-35 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

/** The viewer's own controls arrive with the image and leave before it lands. */
const CHROME = {
  initial: { opacity: 0 },
  animate: { opacity: 1, transition: { duration: durations.panel, delay: 0.08 } },
  exit: { opacity: 0, transition: { duration: 0.1 } },
}

function GlassButton({
  label,
  onClick,
  disabled,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      disabled={disabled}
      className={glassButton}
    >
      {children}
    </button>
  )
}

function NavButton({
  side,
  disabled,
  onClick,
}: {
  side: 'left' | 'right'
  disabled: boolean
  onClick: () => void
}) {
  const Icon = side === 'left' ? ChevronLeft : ChevronRight
  return (
    <button
      type="button"
      aria-label={side === 'left' ? 'Previous image' : 'Next image'}
      title={side === 'left' ? 'Previous (←)' : 'Next (→)'}
      disabled={disabled}
      onPointerDown={(event) => event.stopPropagation()}
      onPointerUp={(event) => event.stopPropagation()}
      onClick={onClick}
      className={cx(
        glassButton,
        'absolute top-1/2 size-11 -translate-y-1/2',
        disabled && 'invisible',
        side === 'left' ? 'left-5' : 'right-5',
      )}
    >
      <Icon size={22} strokeWidth={1.75} aria-hidden />
    </button>
  )
}

/** A thumbnail's side in CSS pixels: `size-12` below. */
const THUMB_SIZE = 48

function Filmstrip({
  items,
  index,
  onPick,
}: {
  items: GalleryItem[]
  index: number
  onPick: (index: number) => void
}) {
  const strip = useRef<HTMLDivElement | null>(null)
  const thumbnails = useThumbnails(items, index, THUMB_SIZE)
  useEffect(() => {
    const active = strip.current?.querySelector<HTMLElement>('[aria-current="true"]')
    active?.scrollIntoView?.({ block: 'nearest', inline: 'center', behavior: 'smooth' })
  }, [index])
  return (
    <motion.div
      {...CHROME}
      className="relative flex h-[84px] shrink-0 items-center justify-center px-6 pb-4 pt-2"
    >
      <div
        ref={strip}
        role="toolbar"
        aria-label="Images in this chat"
        className="ari-lightbox-strip flex max-w-full items-center gap-2 overflow-x-auto p-1.5"
      >
        {items.map((entry, entryIndex) => (
          <Thumb
            key={entry.key}
            item={entry}
            thumbnail={thumbnails.get(entry.key)}
            active={entryIndex === index}
            onClick={() => onPick(entryIndex)}
          />
        ))}
      </div>
    </motion.div>
  )
}

function Thumb({
  item,
  thumbnail,
  active,
  onClick,
}: {
  item: GalleryItem
  /** Undefined until it is drawn. */
  thumbnail: Thumbnail | undefined
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      aria-label={item.title ?? item.name}
      aria-current={active}
      title={item.title ?? item.name}
      onClick={onClick}
      className={cx(
        'relative size-12 shrink-0 overflow-hidden rounded-lg bg-fg/6 transition-[opacity,box-shadow] duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
        active
          ? 'opacity-100 shadow-[0_0_0_2px_var(--ari-bg),0_0_0_4px_var(--ari-accent)]'
          : 'opacity-45 hover:opacity-85',
      )}
    >
      {thumbnail === 'missing' ? (
        <ImageOff size={14} className="m-auto text-fg-subtle" aria-hidden />
      ) : thumbnail && 'url' in thumbnail ? (
        <ScaledImage
          src={thumbnail.url}
          name={item.name}
          alt=""
          draggable={false}
          className="size-full object-cover"
        />
      ) : thumbnail ? (
        <Still bitmap={thumbnail} />
      ) : null}
    </button>
  )
}

function Still({ bitmap }: { bitmap: ImageBitmap }) {
  const ref = useRef<HTMLCanvasElement | null>(null)
  useLayoutEffect(() => {
    const canvas = ref.current!
    // Setting the size also clears it, so a transparent picture is never drawn twice.
    canvas.width = bitmap.width
    canvas.height = bitmap.height
    canvas.getContext('2d')?.drawImage(bitmap, 0, 0)
  }, [bitmap])
  return <canvas ref={ref} className="block size-full object-cover" />
}
