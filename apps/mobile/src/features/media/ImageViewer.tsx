import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { Download, Share, X } from 'lucide-react'
import type { Picture } from '../../lib/chat-pictures'
import { motionAllowed } from '../../lib/fold'
import { useBackCloses } from '../../lib/overlay-history'
import { canShareFile, giveFile } from '../../lib/save-file'
import { usePicture, type ChatFiles } from './chat-files'
import {
  clampPan,
  dragAim,
  pinched,
  settleZoom,
  turnBy,
  zoomAt,
  AT_REST,
  DOUBLE_TAP_MS,
  LEAVE_PX,
  type Placed,
  type Point,
} from './viewer-moves'

const SETTLE = 'transform 280ms cubic-bezier(0.22, 1, 0.36, 1)'
const FLY_MS = 280

/** Where the picture sits in the chat, when it can be seen there. */
function inChat(key: string): DOMRect | null {
  for (const image of document.querySelectorAll<HTMLImageElement>('img[data-picture]')) {
    if (image.dataset['picture'] !== key) continue
    const box = image.getBoundingClientRect()
    if (box.width > 0 && box.bottom > 0 && box.top < window.innerHeight) return box
  }
  return null
}

/** The move that lays `image` exactly over `target`. */
function onto(image: HTMLElement, target: DOMRect): string {
  const box = image.getBoundingClientRect()
  const x = target.x + target.width / 2 - (box.x + box.width / 2)
  const y = target.y + target.height / 2 - (box.y + box.height / 2)
  return `translate(${x}px, ${y}px) scale(${target.width / (box.width || 1)})`
}

/**
 * One picture filling the screen: pinch or tap twice to look closer, swipe to
 * the chat's next one, pull down to put it back where it came from.
 */
export function ImageViewer({
  files,
  pictures,
  start,
  onClose,
}: {
  files: ChatFiles
  pictures: readonly Picture[]
  start: number
  onClose: () => void
}): ReactNode {
  const [index, setIndex] = useState(start)
  const [plain, setPlain] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const ground = useRef<HTMLDivElement>(null)
  const strip = useRef<HTMLDivElement>(null)
  const images = useRef(new Map<number, HTMLImageElement>())
  const placed = useRef<Placed>(AT_REST)
  const leaving = useRef(false)
  const current = pictures[index]!
  const { state } = usePicture(files, current, true)
  const file = state.is === 'ready' ? state.file : null
  const sharable = file !== null && canShareFile(file)
  useBackCloses(onClose)

  const place = useCallback((next: Placed, settle: boolean): void => {
    placed.current = next
    const image = images.current.get(indexNow.current)
    if (image === undefined) return
    image.style.transition = settle && motionAllowed() ? SETTLE : 'none'
    image.style.transform = `translate(${next.x}px, ${next.y}px) scale(${next.scale})`
  }, [])
  const slip = useCallback((by: number, settle: boolean): void => {
    if (strip.current === null) return
    strip.current.style.transition = settle && motionAllowed() ? SETTLE : 'none'
    strip.current.style.transform = `translateX(calc(${-indexNow.current * 100}% + ${by}px))`
  }, [])
  const indexNow = useRef(index)
  useLayoutEffect(() => {
    if (indexNow.current === index) {
      slip(0, false)
      return
    }
    // The one left behind is put back to its whole size for the next look.
    place(AT_REST, true)
    indexNow.current = index
    placed.current = AT_REST
    slip(0, true)
  }, [index, place, slip])

  const close = useCallback((): void => {
    if (leaving.current) return
    leaving.current = true
    const image = images.current.get(indexNow.current)
    const box = inChat(current.key)
    if (image === undefined || !motionAllowed()) {
      onClose()
      return
    }
    const from = image.style.transform || 'none'
    image.style.transition = 'none'
    image.style.transform = 'none'
    const to = box === null ? `${from === 'none' ? '' : from} scale(0.92)` : onto(image, box)
    const timing: KeyframeAnimationOptions = {
      duration: FLY_MS,
      easing: 'cubic-bezier(0.3, 0, 0.1, 1)',
      fill: 'forwards',
    }
    ground.current?.animate(
      [{ opacity: ground.current.style.opacity || 1 }, { opacity: 0 }],
      timing,
    )
    root.current?.setAttribute('data-plain', '')
    void image
      .animate(
        [
          { transform: from, opacity: 1 },
          { transform: to, opacity: box === null ? 0 : 1 },
        ],
        timing,
      )
      .finished.catch(() => undefined)
      .then(onClose)
  }, [current.key, onClose])

  // The picture grows out of the chat once, the first time it can be drawn.
  const flown = useRef(false)
  const arrive = (image: HTMLImageElement, at: number): void => {
    if (flown.current || at !== start) return
    flown.current = true
    const box = inChat(current.key)
    if (box === null || !motionAllowed()) return
    image.animate([{ transform: onto(image, box) }, { transform: 'none' }], {
      duration: 340,
      easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
    })
  }

  const step = (by: number): void =>
    setIndex((held) => Math.min(pictures.length - 1, Math.max(0, held + by)))
  const key = useEffectEvent((event: KeyboardEvent): void => {
    if (event.key === 'Escape') close()
    else if (event.key === 'ArrowRight') step(1)
    else if (event.key === 'ArrowLeft') step(-1)
    else return
    event.preventDefault()
  })
  useEffect(() => {
    const before = document.activeElement
    root.current?.focus()
    const listener = (event: KeyboardEvent): void => key(event)
    document.addEventListener('keydown', listener)
    return () => {
      document.removeEventListener('keydown', listener)
      if (before instanceof HTMLElement) before.focus({ preventScroll: true })
    }
  }, [])

  const fingers = useRef(new Map<number, Point>())
  const drag = useRef<{
    from: Point
    was: Placed
    at: number
    aim: 'none' | 'pan' | 'turn' | 'drop'
    last: Point
    speed: Point
    /** The two fingers as they landed, while there are two. */
    pinch: [Point, Point] | null
  } | null>(null)
  const tapped = useRef<{ at: number; point: Point; timer: ReturnType<typeof setTimeout> } | null>(
    null,
  )
  useEffect(
    () => () => {
      if (tapped.current !== null) clearTimeout(tapped.current.timer)
    },
    [],
  )
  /** From the middle of the screen, which is what the picture grows around. */
  const pointOf = (event: ReactPointerEvent): Point => ({
    x: event.clientX - window.innerWidth / 2,
    y: event.clientY - window.innerHeight / 2,
  })
  const drawn = (): { width: number; height: number } => {
    const image = images.current.get(indexNow.current)
    return { width: image?.offsetWidth ?? 0, height: image?.offsetHeight ?? 0 }
  }
  const screenSize = (): { width: number; height: number } => ({
    width: window.innerWidth,
    height: window.innerHeight,
  })
  const begin = (event: ReactPointerEvent, point: Point): void => {
    const held = [...fingers.current.values()]
    drag.current = {
      from: point,
      was: placed.current,
      at: event.timeStamp,
      aim: held.length > 1 || placed.current.scale > 1 ? 'pan' : 'none',
      last: point,
      speed: { x: 0, y: 0 },
      pinch: held.length > 1 ? [held[0]!, held[1]!] : null,
    }
  }
  const down = (event: ReactPointerEvent): void => {
    if (leaving.current || fingers.current.size > 1) return
    if (event.pointerType === 'mouse' && event.button !== 0) return
    event.currentTarget.setPointerCapture?.(event.pointerId)
    fingers.current.set(event.pointerId, pointOf(event))
    if (drag.current?.aim === 'turn') slip(0, false)
    begin(event, pointOf(event))
  }
  const move = (event: ReactPointerEvent): void => {
    const held = drag.current
    if (held === null || !fingers.current.has(event.pointerId)) return
    const point = pointOf(event)
    fingers.current.set(event.pointerId, point)
    if (held.pinch !== null) {
      const [a, b] = [...fingers.current.values()]
      if (a !== undefined && b !== undefined) place(pinched(held.was, held.pinch, [a, b]), false)
      return
    }
    const by = { x: point.x - held.from.x, y: point.y - held.from.y }
    if (held.aim === 'none') held.aim = dragAim(by)
    const passed = event.timeStamp - held.at
    if (passed > 0)
      held.speed = { x: (point.x - held.last.x) / passed, y: (point.y - held.last.y) / passed }
    held.at = event.timeStamp
    held.last = point
    if (held.aim === 'pan')
      place(
        clampPan(
          { ...held.was, x: held.was.x + by.x, y: held.was.y + by.y },
          drawn(),
          screenSize(),
          24,
        ),
        false,
      )
    else if (held.aim === 'turn') {
      const edge = (index === 0 && by.x > 0) || (index === pictures.length - 1 && by.x < 0)
      slip(edge ? by.x / 3 : by.x, false)
    } else if (held.aim === 'drop') {
      const gone = Math.min(1, Math.abs(by.y) / 420)
      place({ x: by.x, y: by.y, scale: 1 - gone * 0.25 }, false)
      if (ground.current !== null) ground.current.style.opacity = String(1 - gone * 0.8)
    }
  }
  const up = (event: ReactPointerEvent): void => {
    const held = drag.current
    if (!fingers.current.delete(event.pointerId) || held === null) return
    if (held.pinch !== null) {
      place(settleZoom(placed.current, drawn(), screenSize()), true)
      const rest = [...fingers.current.values()][0]
      // One finger stays down after a pinch: it goes on moving the picture.
      if (rest !== undefined) begin(event, rest)
      else drag.current = null
      return
    }
    drag.current = null
    const by = { x: held.last.x - held.from.x, y: held.last.y - held.from.y }
    const cancelled = event.type === 'pointercancel'
    if (held.aim === 'turn') {
      const turn = cancelled ? 0 : turnBy(by.x, held.speed.x, window.innerWidth)
      const next = Math.min(pictures.length - 1, Math.max(0, index + turn))
      if (next === index) slip(0, true)
      else setIndex(next)
      return
    }
    if (held.aim === 'drop') {
      if (!cancelled && (Math.abs(by.y) > LEAVE_PX || Math.abs(held.speed.y) > 0.6)) close()
      else {
        place(AT_REST, true)
        if (ground.current !== null) ground.current.style.opacity = ''
      }
      return
    }
    if (held.aim === 'pan' && Math.hypot(by.x, by.y) > 8) {
      place(settleZoom(placed.current, drawn(), screenSize()), true)
      return
    }
    if (cancelled) return
    const point = pointOf(event)
    const last = tapped.current
    if (last !== null) {
      clearTimeout(last.timer)
      tapped.current = null
      if (Math.hypot(point.x - last.point.x, point.y - last.point.y) < 40) {
        place(
          placed.current.scale > 1
            ? AT_REST
            : settleZoom(zoomAt(placed.current, point, 2.5), drawn(), screenSize()),
          true,
        )
        return
      }
    }
    const timer = setTimeout(() => {
      tapped.current = null
      setPlain((value) => !value)
    }, DOUBLE_TAP_MS)
    tapped.current = { at: event.timeStamp, point, timer }
  }

  return createPortal(
    <div
      ref={root}
      role="dialog"
      aria-modal="true"
      aria-label={current.name}
      tabIndex={-1}
      className="viewer"
      data-plain={plain ? '' : undefined}
      // React hands these to the screen underneath, which would start its swipe back.
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
    >
      <div ref={ground} aria-hidden className="viewer-ground" />
      <div
        className="viewer-stage"
        data-testid="viewer-stage"
        onPointerDown={down}
        onPointerMove={move}
        onPointerUp={up}
        onPointerCancel={up}
      >
        <div ref={strip} className="viewer-strip">
          {pictures.map((picture, at) =>
            Math.abs(at - index) > 1 ? null : (
              <div
                key={picture.key}
                className="viewer-slide"
                style={{ transform: `translateX(${at * 100}%)` }}
                aria-hidden={at !== index}
              >
                <Slide
                  files={files}
                  picture={picture}
                  hold={(image) => {
                    if (image === null) images.current.delete(at)
                    else images.current.set(at, image)
                  }}
                  onDrawn={(image) => arrive(image, at)}
                />
              </div>
            ),
          )}
        </div>
      </div>
      <div className="viewer-bar">
        <button type="button" className="icon-button" aria-label="Close" onClick={close}>
          <X size={22} strokeWidth={1.9} />
        </button>
        <div className="min-w-0 flex-1 text-center">
          <p className="truncate text-[15px] font-medium tracking-[-0.01em]">{current.name}</p>
          {pictures.length > 1 && (
            <p aria-live="polite" className="text-[12px] tabular-nums text-fg-muted">
              {index + 1} of {pictures.length}
            </p>
          )}
        </div>
        <button
          type="button"
          className="icon-button disabled:opacity-30"
          aria-label={sharable ? 'Share or save' : 'Save'}
          disabled={file === null}
          onClick={() => {
            if (file !== null) void giveFile(file)
          }}
        >
          {sharable ? (
            <Share size={20} strokeWidth={1.9} />
          ) : (
            <Download size={20} strokeWidth={1.9} />
          )}
        </button>
      </div>
    </div>,
    document.body,
  )
}

function Slide({
  files,
  picture,
  hold,
  onDrawn,
}: {
  files: ChatFiles
  picture: Picture
  hold: (image: HTMLImageElement | null) => void
  onDrawn: (image: HTMLImageElement) => void
}): ReactNode {
  const { state, offered, load } = usePicture(files, picture, true)
  if (state.is === 'ready')
    return (
      <img
        ref={hold}
        src={state.url}
        alt={picture.name}
        draggable={false}
        onLoad={(event) => onDrawn(event.currentTarget)}
      />
    )
  if (state.is === 'failed' || !offered)
    return (
      <div className="px-10 text-center text-[15px] text-fg-muted">
        <p role="alert">
          {state.is === 'failed' ? state.reason : 'Open this picture on your computer.'}
        </p>
        {state.is === 'failed' && (
          <button
            type="button"
            className="answer-button mt-4 px-5"
            onPointerDown={(event) => event.stopPropagation()}
            onClick={load}
          >
            Try again
          </button>
        )}
      </div>
    )
  return (
    <p role="status" className="text-[15px] tabular-nums text-fg-muted">
      {state.is === 'loading' && state.share !== null
        ? `${Math.round(state.share * 100)}%`
        : 'Loading'}
    </p>
  )
}
