import { Fragment, useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { Search } from 'lucide-react'
import { menuInVariants } from '@ari/ui/motion'
import { layerRoot } from '@ari/ui/layer-root'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { cx, popupPlace } from '../../lib/recipes'
import { matchCommands } from './match'
import type { PaletteCommand } from './useCommands'

/**
 * The floating surface the palette and project search share: one rounded
 * object, centred, above a scrim. See docs/design/ari-design-language.md.
 */
export const PALETTE_SURFACE_CLASS = cx(
  popupPlace,
  'mx-4 w-full max-w-[640px] rounded-2xl border border-border-strong bg-surface-1 shadow-3',
)

/** 48px input row: icon, bare input, and a hairline under it. */
export const PALETTE_INPUT_ROW_CLASS =
  'flex h-12 shrink-0 items-center gap-3 border-b border-border px-4'

/** The input has no box of its own; the surface is its box. */
export const PALETTE_INPUT_CLASS =
  'h-full min-w-0 flex-1 bg-transparent text-[15px] text-fg outline-none placeholder:text-fg-subtle disabled:cursor-not-allowed'

/** 36px result row. Hover and the keyboard highlight are the same wash. */
export const PALETTE_ROW_CLASS =
  'flex h-9 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 text-[13.5px] text-fg transition-colors hover:bg-fg/6 focus-visible:outline-none'

export const PALETTE_ROW_ACTIVE_CLASS = 'bg-fg/6'

/** A shortcut at the right of a row: quiet mono text, not a chip. */
export const PALETTE_SHORTCUT_CLASS = 'shrink-0 font-mono text-[11px] text-fg-subtle'

/** The line shown in place of results. */
export const PALETTE_EMPTY_CLASS = 'flex h-9 items-center px-2.5 text-[13.5px] text-fg-subtle'

/** Rows drawn at once for a typed query; the rest are blank space until scrolled to. */
const DRAWN_ROWS = 60

/** Rows kept drawn past the visible ones before the window moves. */
const SPARE_ROWS = 12

export interface CommandPaletteProps {
  /** Whether the overlay is currently shown. */
  open: boolean
  /** Called on Escape, backdrop click, or after a command runs. */
  onClose: () => void
  /** The action registry to search and run. */
  commands: readonly PaletteCommand[]
}

/**
 * The caption above a row that starts a group: sessions, then commands. Typed
 * results are ranked together, so they have no groups.
 */
function headingAt(
  results: readonly PaletteCommand[],
  index: number,
  query: string,
): string | null {
  if (query.trim() !== '' || !results.some((command) => command.session)) return null
  const session = results[index]?.session === true
  if (index > 0 && (results[index - 1]?.session === true) === session) return null
  return session ? 'Recent' : 'Commands'
}

/** The space `count` rows would take: 36px each at the default density, like the row itself. */
function UndrawnRows({ count }: { count: number }) {
  if (count === 0) return null
  return (
    <li role="presentation" style={{ height: `calc(var(--spacing) * ${String(count * 9)})` }} />
  )
}

/**
 * Global command palette (M2.7): centered overlay with a fuzzy-filtered
 * command list. Owns its keyboard behavior via a capture-phase window
 * listener — ArrowUp/ArrowDown cycle the highlight, Enter runs the active
 * command, Escape closes.
 */
export function CommandPalette({ open, onClose, commands }: CommandPaletteProps) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  /** First drawn row of a long result list. */
  const [windowStart, setWindowStart] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const overlayRef = useOverlayRef()
  const listRef = useRef<HTMLUListElement>(null)
  const idBase = useId()

  const results = open ? matchCommands(commands, query) : []
  // Every match counts for the keyboard and the scrollbar, but only the rows
  // near the view are drawn: one letter can match every session there is.
  // Without a query the list is short, and has headings between its rows.
  const windowed = query.trim() !== '' && results.length > DRAWN_ROWS
  const first = windowed ? Math.min(windowStart, results.length - DRAWN_ROWS) : 0
  const drawn = windowed ? results.slice(first, first + DRAWN_ROWS) : results

  /** Draws the rows around `top`..`bottom` unless they are drawn with room to spare. */
  const drawAround = (top: number, bottom: number): void => {
    const roomAbove = first === 0 || top >= first + SPARE_ROWS
    const roomBelow =
      first + DRAWN_ROWS >= results.length || bottom <= first + DRAWN_ROWS - SPARE_ROWS
    if (!windowed || (roomAbove && roomBelow)) return
    setWindowStart(Math.max(0, Math.round((top + bottom - DRAWN_ROWS) / 2)))
  }

  const drawAroundView = (): void => {
    const list = listRef.current
    const row = list?.querySelector<HTMLElement>('[role="option"]')?.offsetHeight
    if (!windowed || !list || !row) return
    drawAround(
      Math.floor(list.scrollTop / row),
      Math.ceil((list.scrollTop + list.clientHeight) / row),
    )
  }

  // Typing swaps the list under a scroll position that may stay where it was.
  useLayoutEffect(drawAroundView, [query, results.length])

  const highlight = (index: number): void => {
    setActiveIndex(index)
    drawAround(index, index + 1)
  }

  // Fresh query and highlight every time the palette opens; focus the input.
  useEffect(() => {
    if (open) {
      setQuery('')
      setActiveIndex(0)
      setWindowStart(0)
      inputRef.current?.focus()
    }
  }, [open])

  // Keep the highlight valid as the filtered set shrinks/grows per keystroke.
  useEffect(() => {
    if (activeIndex >= results.length && activeIndex !== 0) highlight(0)
  })

  // Keep the highlighted row visible inside the scrolling results list.
  useEffect(() => {
    const row = listRef.current?.querySelector('[role="option"][aria-selected="true"]')
    row?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex])

  const latest = useRef({ results, activeIndex, highlight, onClose })
  latest.current = { results, activeIndex, highlight, onClose }

  useEffect(() => {
    if (!open) return
    const onKeyDown = (event: KeyboardEvent) => {
      const state = latest.current
      switch (event.key) {
        case 'ArrowDown': {
          if (state.results.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          state.highlight((state.activeIndex + 1) % state.results.length)
          break
        }
        case 'ArrowUp': {
          if (state.results.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          state.highlight((state.activeIndex - 1 + state.results.length) % state.results.length)
          break
        }
        case 'Enter': {
          const command = state.results[state.activeIndex]
          if (command) {
            event.preventDefault()
            event.stopPropagation()
            state.onClose()
            command.run()
          }
          break
        }
        case 'Escape': {
          event.stopPropagation()
          state.onClose()
          break
        }
      }
    }
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [open])

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          key="palette"
          ref={overlayRef}
          onClick={() => onClose()}
          className="fixed inset-0 z-overlay flex justify-center"
          style={{ background: 'var(--ari-scrim)' }}
        >
          <motion.div
            initial="hidden"
            animate="visible"
            exit="exit"
            variants={menuInVariants}
            role="dialog"
            aria-modal="true"
            aria-label="Command palette"
            onClick={(event) => event.stopPropagation()}
            className={PALETTE_SURFACE_CLASS}
          >
            <div className={PALETTE_INPUT_ROW_CLASS}>
              <Search
                size={16}
                strokeWidth={1.7}
                className="shrink-0 text-fg-subtle"
                aria-hidden="true"
              />
              <input
                ref={inputRef}
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Find a session or run a command…"
                aria-label="Search commands"
                spellCheck={false}
                className={PALETTE_INPUT_CLASS}
              />
            </div>
            <ul
              ref={listRef}
              role="listbox"
              aria-label="Commands"
              onScroll={drawAroundView}
              className="ari-scroll max-h-[360px] min-h-0 overflow-auto p-1.5"
            >
              <UndrawnRows count={first} />
              {drawn.map((command, drawnIndex) => {
                const index = first + drawnIndex
                const active = index === activeIndex
                const Icon = command.icon
                const heading = headingAt(results, index, query)
                return (
                  <Fragment key={command.id}>
                    {heading ? (
                      <li
                        role="presentation"
                        className="px-2.5 pb-1 pt-2 text-xs font-medium text-fg-subtle [&:not(:first-child)]:mt-2"
                      >
                        {heading}
                      </li>
                    ) : null}
                    <li
                      id={`${idBase}-option-${command.id}`}
                      role="option"
                      aria-selected={active}
                      aria-setsize={windowed ? results.length : undefined}
                      aria-posinset={windowed ? index + 1 : undefined}
                      onMouseMove={() => setActiveIndex(index)}
                      onClick={() => {
                        onClose()
                        command.run()
                      }}
                      className={cx(PALETTE_ROW_CLASS, active && PALETTE_ROW_ACTIVE_CLASS)}
                    >
                      {Icon ? (
                        <span
                          className={cx(
                            'flex size-4 shrink-0 items-center justify-center',
                            active ? 'text-fg-muted' : 'text-fg-subtle',
                          )}
                        >
                          <Icon size={16} strokeWidth={1.7} />
                        </span>
                      ) : null}
                      <span className="min-w-0 flex-1 truncate">{command.label}</span>
                      {command.detail ? (
                        <span className="max-w-[40%] shrink-0 truncate text-xs text-fg-subtle">
                          {command.detail}
                        </span>
                      ) : null}
                      {command.hint ? (
                        <kbd className={PALETTE_SHORTCUT_CLASS}>{command.hint}</kbd>
                      ) : null}
                    </li>
                  </Fragment>
                )
              })}
              <UndrawnRows count={results.length - first - drawn.length} />
              {results.length === 0 ? (
                <li className={PALETTE_EMPTY_CLASS}>No matching commands</li>
              ) : null}
            </ul>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    layerRoot(),
  )
}
