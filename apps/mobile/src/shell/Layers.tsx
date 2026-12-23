import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { motionAllowed } from '../lib/fold'
import { clearSlide, placeSlide, runSlide, type SlideParts } from './slide'

export interface Layer {
  /** The same screen keeps its key, and so its state, for as long as it is open. */
  key: string
  /** `slide` comes from the right; `rise` grows out of the bar; `swap` takes a screen's place. */
  entry: 'slide' | 'rise' | 'swap'
  node: ReactNode
}

/** How near the edge a swipe back starts. */
const EDGE_PX = 26
const FLICK_PX_PER_MS = 0.35
const RISE_OUT_MS = 180

/** iOS answers an edge swipe with its own page turn unless the touch is claimed. */
const claimsEdge = (): boolean => /iPhone|iPad|iPod/.test(navigator.userAgent)

/**
 * The root screen, and the screens opened over it. What is covered stays
 * mounted, so going back finds it exactly as it was left; only the last two
 * are kept, which is all a swipe can show.
 */
export function Layers({
  root,
  layers,
  onBack,
}: {
  root: ReactNode
  layers: readonly Layer[]
  /** Leaves the top screen. */
  onBack: () => void
}): ReactNode {
  const elements = useRef(new Map<string, HTMLElement>())
  const rootElement = useRef<HTMLDivElement>(null)
  const shade = useRef<HTMLDivElement>(null)
  const [seen, setSeen] = useState(layers)
  const [entering, setEntering] = useState<string | null>(null)
  const [leaving, setLeaving] = useState<Layer | null>(null)
  const [moving, setMoving] = useState(false)
  /** The finger already carried the screen away; the pop that follows has nothing to show. */
  const [swiped, setSwiped] = useState(false)
  /** Screens whose top one has moved away; put back in order once it is gone. */
  const goneParts = useRef<SlideParts | null>(null)

  // One screen more or fewer than last time is a push or a pop. Decided while
  // rendering, so a screen on its way out is never dropped and mounted again.
  const top = layers.at(-1)
  const was = seen.at(-1)
  if (top?.key !== was?.key || layers.length !== seen.length) {
    setSeen(layers)
    if (layers.length < seen.length && was !== undefined) {
      setSwiped(false)
      if (!swiped && motionAllowed()) setLeaving(was)
    } else {
      setLeaving(null)
      if (layers.length > seen.length && top?.entry === 'slide' && motionAllowed()) {
        setEntering(top.key)
        setMoving(true)
      }
    }
  }

  const beneath = layers.at(leaving === null ? -2 : -1)?.key
  const partsFor = useCallback((key: string, underKey: string | undefined): SlideParts | null => {
    const element = elements.current.get(key)
    if (element === undefined) return null
    return {
      top: element,
      under:
        underKey === undefined ? rootElement.current : (elements.current.get(underKey) ?? null),
      shade: shade.current,
    }
  }, [])
  const slideIn = useEffectEvent((key: string): void => {
    const parts = partsFor(key, beneath)
    const done = (): void => {
      if (parts !== null) clearSlide(parts)
      setEntering(null)
      setMoving(false)
    }
    if (parts === null) done()
    else void runSlide(parts, 1, 0).then(done)
  })
  useLayoutEffect(() => {
    if (entering !== null) slideIn(entering)
  }, [entering])
  const slideOut = useEffectEvent((layer: Layer): void => {
    const parts = partsFor(layer.key, beneath)
    // The keyboard goes with the screen it was for.
    ;(document.activeElement as HTMLElement | null)?.blur()
    const done = (): void => {
      // Cleared now, the screen that just left would cover everything for one more frame.
      if (parts?.top.isConnected === true) goneParts.current = parts
      else if (parts !== null) clearSlide(parts)
      setLeaving((held) => (held === layer ? null : held))
    }
    if (parts === null) done()
    // A chat that took the new-chat screen's place leaves like any other chat.
    else if (layer.entry !== 'rise') void runSlide(parts, 0, 1, 300).then(done)
    else setTimeout(done, RISE_OUT_MS)
  })
  useLayoutEffect(() => {
    if (leaving !== null) slideOut(leaving)
  }, [leaving])
  // The screen beneath is made plain only once the top one is gone.
  useLayoutEffect(() => {
    if (swiped || leaving !== null || goneParts.current === null) return
    clearSlide(goneParts.current)
    goneParts.current = null
  }, [swiped, leaving, seen])

  const drag = useRef<{
    x: number
    y: number
    at: number
    parts: SlideParts
    width: number
    gone: number
    speed: number
    horizontal: boolean
  } | null>(null)

  const start = (event: ReactTouchEvent): void => {
    const touch = event.touches[0]
    if (touch === undefined || top === undefined || event.touches.length > 1 || moving) return
    if (touch.clientX > EDGE_PX || !motionAllowed()) return
    const parts = partsFor(top.key, layers.at(-2)?.key)
    if (parts === null) return
    drag.current = {
      x: touch.clientX,
      y: touch.clientY,
      at: event.timeStamp,
      parts,
      width: parts.top.offsetWidth || 1,
      gone: 0,
      speed: 0,
      horizontal: false,
    }
  }
  const move = (event: ReactTouchEvent): void => {
    const held = drag.current
    const touch = event.touches[0]
    if (held === null || touch === undefined) return
    const dx = touch.clientX - held.x
    if (!held.horizontal) {
      if (Math.abs(touch.clientY - held.y) > Math.abs(dx) + 4) {
        drag.current = null
        return
      }
      if (dx < 6) return
      held.horizontal = true
      ;(document.activeElement as HTMLElement | null)?.blur()
    }
    const gone = Math.min(1, Math.max(0, dx / held.width))
    const passed = event.timeStamp - held.at
    if (passed > 0) held.speed = ((gone - held.gone) * held.width) / passed
    held.at = event.timeStamp
    held.gone = gone
    placeSlide(held.parts, gone)
  }
  const end = (cancelled: boolean): void => {
    const held = drag.current
    drag.current = null
    if (held === null || !held.horizontal) return
    const leave =
      !cancelled &&
      (held.speed > FLICK_PX_PER_MS || (held.gone > 0.4 && held.speed > -FLICK_PX_PER_MS))
    setMoving(true)
    const rest = leave ? 1 - held.gone : held.gone
    void runSlide(held.parts, held.gone, leave ? 1 : 0, 140 + rest * 200).then(() => {
      setMoving(false)
      if (leave) {
        goneParts.current = held.parts
        setSwiped(true)
        navigator.vibrate?.(6)
        onBack()
      } else clearSlide(held.parts)
    })
  }

  const claim = useEffectEvent((event: TouchEvent): void => {
    const touch = event.touches[0]
    if (
      top !== undefined &&
      touch !== undefined &&
      touch.clientX <= EDGE_PX &&
      event.cancelable &&
      !moving &&
      motionAllowed()
    )
      event.preventDefault()
  })
  /** A claimed touch loses its click, so a plain tap at the edge is given back. */
  const tapped = (event: ReactTouchEvent): void => {
    const touch = event.changedTouches[0]
    if (
      claimsEdge() &&
      top !== undefined &&
      touch !== undefined &&
      drag.current?.horizontal === false &&
      Math.abs(touch.clientX - drag.current.x) < 8 &&
      Math.abs(touch.clientY - drag.current.y) < 8
    )
      document
        .elementFromPoint(touch.clientX, touch.clientY)
        ?.closest<HTMLElement>('button, a, input, textarea')
        ?.click()
  }
  const holder = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const element = holder.current
    if (element === null || !claimsEdge()) return
    const listener = (event: TouchEvent): void => claim(event)
    element.addEventListener('touchstart', listener, { passive: false })
    return () => element.removeEventListener('touchstart', listener)
  }, [])

  const drawn = leaving === null ? layers : [...layers, leaving]
  const kept = drawn.slice(-2)
  const covered = layers.length > 0 && !moving && leaving === null
  return (
    <div
      ref={holder}
      className="relative h-full overflow-hidden"
      onTouchStart={start}
      onTouchMove={move}
      onTouchEnd={(event) => {
        tapped(event)
        end(false)
      }}
      onTouchCancel={() => end(true)}
    >
      <div
        ref={rootElement}
        className="layer"
        data-covered={covered ? '' : undefined}
        inert={layers.length > 0}
      >
        {root}
      </div>
      {kept.map((layer, index) => {
        const isTop = index === kept.length - 1
        const out = layer === leaving
        return (
          <div key={layer.key} className="contents">
            {isTop && <div ref={shade} aria-hidden className="layer-shade" />}
            <div
              ref={(element) => {
                if (element === null) elements.current.delete(layer.key)
                else elements.current.set(layer.key, element)
              }}
              className="layer layer-over"
              data-entry={layer.entry}
              data-leaving={out ? '' : undefined}
              data-covered={!isTop && covered ? '' : undefined}
              inert={out || layer.key !== top?.key}
            >
              {layer.node}
            </div>
          </div>
        )
      })}
    </div>
  )
}
