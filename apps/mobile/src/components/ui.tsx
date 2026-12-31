import {
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useRef,
  type ReactNode,
  type TouchEvent as ReactTouchEvent,
} from 'react'
import { createPortal } from 'react-dom'
import { X } from 'lucide-react'
import { motionAllowed } from '../lib/fold'

/**
 * The shared pieces every destination is built from.
 *
 * One module because neither earns a file alone: a search field and the
 * bottom-sheet shell. All styling is design tokens; all touch targets clear
 * 44px.
 */

/** A rounded search field with a magnifier. */
export function SearchField({
  value,
  onChange,
  placeholder,
  label,
}: {
  value: string
  onChange: (value: string) => void
  placeholder: string
  label: string
}): ReactNode {
  return (
    <div className="flex items-center gap-2 rounded-[14px] bg-surface-2 px-3.5">
      <svg
        width="18"
        height="18"
        viewBox="0 0 20 20"
        fill="none"
        stroke="currentColor"
        strokeWidth="1.7"
        strokeLinecap="round"
        aria-hidden
        className="shrink-0 text-fg-subtle"
      >
        <circle cx="9" cy="9" r="5.5" />
        <path d="m13.5 13.5 3 3" />
      </svg>
      <input
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        type="search"
        enterKeyHint="search"
        autoComplete="off"
        autoCorrect="off"
        spellCheck={false}
        aria-label={label}
        className="h-11 min-w-0 flex-1 bg-transparent text-fg placeholder:text-fg-subtle"
      />
    </div>
  )
}

/** Dragged further than this, or let go while moving down, the sheet closes; less, and it settles back. */
const DISMISS_PX = 96
const FLICK_PX_PER_MS = 0.45
/** A finger is on the glass at least this long; anything shorter is a twitch, not a flick. */
const FLICK_MS = 40
const LEAVE_MS = 220
/** Development mounts everything twice; a sheet this young was never seen. */
const SEEN_MS = 60

/**
 * Plays a closed sheet's way out on a lifeless copy, so every way of closing
 * looks the same and whoever closed it need not wait.
 */
function playOut(sheet: HTMLElement): void {
  const panel = sheet.lastElementChild as HTMLElement | null
  if (panel === null || !motionAllowed()) return
  const ghost = sheet.cloneNode(true) as HTMLElement
  const [scroller, was] = [ghost, sheet].map((node) => node.querySelector('[data-sheet-body]'))
  ghost.inert = true
  ghost.setAttribute('aria-hidden', 'true')
  ghost.removeAttribute('role')
  ghost.style.pointerEvents = 'none'
  document.body.append(ghost)
  if (scroller && was) scroller.scrollTop = was.scrollTop
  const slip = ghost.lastElementChild as HTMLElement
  slip.style.animation = 'none'
  const timing: KeyframeAnimationOptions = {
    duration: LEAVE_MS,
    easing: 'cubic-bezier(0.4, 0, 0.7, 0.4)',
    fill: 'forwards',
  }
  ghost.firstElementChild?.animate([{ opacity: 1 }, { opacity: 0 }], timing)
  void slip
    .animate(
      [{ transform: panel.style.transform || 'none' }, { transform: 'translateY(100%)' }],
      timing,
    )
    .finished.catch(() => undefined)
    .then(() => ghost.remove())
}

/** A bottom sheet: the backdrop or a downward drag dismisses, the panel holds the content. */
export function BottomSheet({
  title,
  onClose,
  footer,
  children,
}: {
  title: string
  onClose: () => void
  /** Stays at the thumb while the content scrolls above it. */
  footer?: ReactNode
  children: ReactNode
}): ReactNode {
  const sheet = useRef<HTMLDivElement>(null)
  const panel = useRef<HTMLDivElement>(null)
  const body = useRef<HTMLDivElement>(null)
  const close = useEffectEvent(onClose)
  const drag = useRef<{
    from: number
    since: number
    at: number
    by: number
    speed: number
  } | null>(null)
  useLayoutEffect(() => {
    const element = sheet.current
    const since = performance.now()
    return () => {
      if (element !== null && performance.now() - since > SEEN_MS) playOut(element)
    }
  }, [])
  const grips = {
    onTouchStart: (event: ReactTouchEvent): void => {
      const touch = event.touches[0]
      // From inside the content only its very top can be pulled; further down, it scrolls.
      const inside = body.current?.contains(event.target as Node) === true
      if (touch === undefined || (inside && (body.current?.scrollTop ?? 0) > 0)) return
      const now = event.timeStamp
      drag.current = { from: touch.clientY, since: now, at: now, by: 0, speed: 0 }
    },
    onTouchMove: (event: ReactTouchEvent): void => {
      const held = drag.current
      const touch = event.touches[0]
      if (held === null || touch === undefined || panel.current === null) return
      const by = touch.clientY - held.from
      if (by < 0 && held.by <= 0) {
        drag.current = null
        return
      }
      const passed = event.timeStamp - held.at
      if (passed > 0) held.speed = (by - held.by) / passed
      held.at = event.timeStamp
      held.by = Math.max(0, by)
      panel.current.style.transform = `translateY(${held.by}px)`
    },
    onTouchEnd: (): void => {
      const held = drag.current
      drag.current = null
      if (held === null || held.by === 0 || panel.current === null) return
      const flicked = held.speed > FLICK_PX_PER_MS && held.at - held.since > FLICK_MS
      if (held.by > DISMISS_PX || (held.by > 12 && flicked)) {
        onClose()
        return
      }
      if (motionAllowed())
        panel.current.animate([{ transform: `translateY(${held.by}px)` }, { transform: 'none' }], {
          duration: 260,
          easing: 'cubic-bezier(0.22, 1, 0.36, 1)',
        })
      panel.current.style.transform = ''
    },
  }
  useEffect(() => {
    const previous = document.activeElement
    const getControls = (): HTMLElement[] =>
      Array.from(
        panel.current?.querySelectorAll<HTMLElement>(
          'button:not(:disabled), input:not(:disabled), textarea:not(:disabled), select:not(:disabled), a[href]',
        ) ?? [],
      )
    // The sheet itself, not its first button: a focused button would wear a ring nobody asked for.
    panel.current?.focus({ preventScroll: true })
    const key = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        close()
      }
      if (event.key !== 'Tab') return
      const controls = getControls()
      const first = controls[0]
      const last = controls.at(-1)
      if (
        event.shiftKey &&
        (document.activeElement === first || document.activeElement === panel.current)
      ) {
        event.preventDefault()
        last?.focus()
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault()
        first?.focus()
      }
    }
    document.addEventListener('keydown', key)
    return () => {
      document.removeEventListener('keydown', key)
      if (previous instanceof HTMLElement) previous.focus({ preventScroll: true })
    }
  }, [])
  // Out of the screen that opened it, whose own layer would keep it under the bar.
  return createPortal(
    <div
      ref={sheet}
      className="sheet z-50 flex flex-col justify-end"
      role="dialog"
      aria-modal="true"
      aria-label={title}
      // React hands a sheet's touches to the sheet that opened it, which would close with it.
      onTouchStart={(event) => event.stopPropagation()}
      onTouchMove={(event) => event.stopPropagation()}
      onTouchEnd={(event) => event.stopPropagation()}
    >
      <button
        type="button"
        aria-label="Close"
        onClick={onClose}
        className="sheet-ground cursor-default"
      />
      <div
        ref={panel}
        tabIndex={-1}
        className="sheet-rise relative outline-none flex max-h-[88%] min-h-0 flex-col overflow-hidden rounded-t-[26px] border-t border-border bg-bg pb-[max(1rem,env(safe-area-inset-bottom))] pl-[max(1.25rem,env(safe-area-inset-left))] pr-[max(1.25rem,env(safe-area-inset-right))]"
        {...grips}
      >
        <div data-testid="sheet-grip" className="-mx-5 shrink-0 touch-none px-5 pt-2">
          <div aria-hidden className="mx-auto h-1 w-9 rounded-full bg-border-strong" />
          <div className="flex items-center justify-between gap-3 pb-1 pt-1.5">
            <h2 className="min-w-0 truncate text-[19px] font-semibold tracking-[-0.03em]">
              {title}
            </h2>
            <button
              type="button"
              onClick={onClose}
              className="icon-button -mr-3 text-fg-muted"
              aria-label="Close panel"
            >
              <X size={20} strokeWidth={1.9} />
            </button>
          </div>
        </div>
        <div
          ref={body}
          data-sheet-body
          className="-mx-5 min-h-0 overflow-y-auto overscroll-contain px-5"
        >
          {children}
        </div>
        {footer !== undefined && <div className="sheet-foot">{footer}</div>}
      </div>
    </div>,
    document.body,
  )
}
