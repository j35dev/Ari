import { useRef, useState } from 'react'
import { motion, useReducedMotionConfig } from 'motion/react'
import { ChevronLeft, ChevronRight, Pencil, Plus, X } from 'lucide-react'
import { EASE_OUT_EXPO } from '@ari/ui/motion'
import { ContextMenu, useContextMenu, type ContextMenuItem } from '../../shell/ContextMenu'
import type { DragEvent, KeyboardEvent, ReactNode } from 'react'
import { MAX_SPACES, type Space } from './spaces'
import type { SpaceStatus } from './space-status'
import './space-tabs.css'

/** Payload type for the tab drag, kept off the pane drags' namespaces. */
const SPACE_MIME = 'application/x-ari-space-id'

export interface SpaceTabsProps {
  spaces: readonly Space[]
  activeSpaceId: string
  statusOf?: (space: Space) => SpaceStatus
  /** What the tab reads; an unnamed space is called after what it holds. */
  titleOf?: (space: Space) => string
  onSelect: (spaceId: string) => void
  onCreate: () => void
  onClose: (spaceId: string) => void
  onRename: (spaceId: string, name: string) => void
  /** Drag-reorder: move `spaceId` in front of `beforeId`, or last when null. */
  onReorder?: (spaceId: string, beforeId: string | null) => void
  /** False at the tab ceiling, where "+" would be refused anyway. */
  canCreate: boolean
  /** Tabs of another kind, after the spaces: team threads kept open. */
  extra?: ReactNode
  /** `extra` has something in it, so even a lone space is told apart from it. */
  hasExtra?: boolean
}

/**
 * The status glyph per activity phase, from the shared vocabulary: the
 * transcript's spinner while a session works, the ringed "!" when one waits on
 * the user, the check once one finishes. The state is also spelled out in the
 * tab's tooltip.
 */
const STATUS_GLYPH: Record<Exclude<SpaceStatus, null>, string> = {
  working: 'working',
  attention: 'attention',
  done: 'done',
}

const STATUS_LABEL: Record<Exclude<SpaceStatus, null>, string> = {
  working: 'working',
  attention: 'needs attention',
  done: 'finished',
}

/**
 * The strip of space tabs above the pane area: wide tabs on the frame, the
 * active one filled, hairlines between the rest. Like browser tabs they
 * share the strip, each starting wide and shrinking as spaces are added, so
 * the strip never scrolls. A role="tablist" of tabs with a shared active
 * indicator that slides between them; each tab carries a close affordance and
 * can be renamed in place, and the strip stays mounted across the whole
 * workspace rather than owning its panels — the pane area below is one region,
 * not one per tab.
 */
export function SpaceTabs({
  spaces,
  activeSpaceId,
  statusOf,
  titleOf,
  onSelect,
  onCreate,
  onClose,
  onRename,
  onReorder,
  canCreate,
  extra,
  hasExtra = false,
}: SpaceTabsProps) {
  const reducedMotion = useReducedMotionConfig()
  const [editingId, setEditingId] = useState<string | null>(null)
  const [draggingId, setDraggingId] = useState<string | null>(null)
  const [dropBeforeId, setDropBeforeId] = useState<string | null | undefined>(undefined)
  const listRef = useRef<HTMLDivElement>(null)
  const menu = useContextMenu()
  const menuSpace = spaces.find((space) => space.id === menu.openFor) ?? null

  const focusTab = (index: number): void => {
    const tabs = listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]')
    const target = tabs?.[index]
    if (target === undefined) return
    target.focus()
    const space = spaces[index]
    if (space !== undefined) onSelect(space.id)
  }

  const onListKeyDown = (event: KeyboardEvent<HTMLDivElement>): void => {
    // The rename field owns its own keys: arrows, Home and End move the caret.
    if (event.target instanceof HTMLInputElement) return
    // F2 is the platform's rename key; it opens the active tab for editing.
    if (event.key === 'F2') {
      event.preventDefault()
      setEditingId(activeSpaceId)
      return
    }
    const tabs = Array.from(listRef.current?.querySelectorAll<HTMLElement>('[role="tab"]') ?? [])
    const current = Math.max(
      0,
      tabs.findIndex(
        (tab) => tab === document.activeElement || tab.contains(document.activeElement),
      ),
    )
    let next: number
    switch (event.key) {
      case 'ArrowRight':
        next = (current + 1) % spaces.length
        break
      case 'ArrowLeft':
        next = (current - 1 + spaces.length) % spaces.length
        break
      case 'Home':
        next = 0
        break
      case 'End':
        next = spaces.length - 1
        break
      default:
        return
    }
    event.preventDefault()
    focusTab(next)
  }

  const endDrag = (): void => {
    setDraggingId(null)
    setDropBeforeId(undefined)
  }

  const onDrop = (event: DragEvent<HTMLElement>): void => {
    const draggedId = event.dataTransfer.getData(SPACE_MIME)
    const beforeId = dropBeforeId
    endDrag()
    if (draggedId === '' || beforeId === undefined || onReorder === undefined) return
    event.preventDefault()
    onReorder(draggedId, beforeId)
  }

  const animation = reducedMotion ? { duration: 0 } : { duration: 0.18, ease: EASE_OUT_EXPO }

  /**
   * The right-click entries for one tab. Rename is the item the user asked for;
   * the rest are the tab moves that have nowhere else to live.
   */
  const itemsFor = (space: Space): ContextMenuItem[] => {
    const index = spaces.findIndex((entry) => entry.id === space.id)
    const items: ContextMenuItem[] = [
      {
        id: 'rename',
        label: 'Rename…',
        icon: Pencil,
        onSelect: () => setEditingId(space.id),
      },
      {
        id: 'new',
        label: 'New space',
        icon: Plus,
        disabled: !canCreate,
        disabledReason: `Ari holds at most ${String(MAX_SPACES)} spaces`,
        onSelect: onCreate,
      },
      {
        id: 'move-left',
        label: 'Move left',
        icon: ChevronLeft,
        disabled: onReorder === undefined || index <= 0,
        onSelect: () => onReorder?.(space.id, spaces[index - 1]?.id ?? null),
      },
      {
        id: 'move-right',
        label: 'Move right',
        icon: ChevronRight,
        disabled: onReorder === undefined || index >= spaces.length - 1,
        onSelect: () => onReorder?.(space.id, spaces[index + 2]?.id ?? null),
      },
    ]
    if (spaces.length > 1) {
      items.push({
        id: 'close',
        label: 'Close space',
        icon: X,
        danger: true,
        onSelect: () => onClose(space.id),
      })
    }
    return items
  }

  return (
    <div className="flex h-[34px] shrink-0 items-center border-b border-border px-2 pb-1">
      <div
        ref={listRef}
        role="tablist"
        aria-label="Spaces"
        onKeyDown={onListKeyDown}
        onDragOver={(event) => {
          if (draggingId !== null) event.preventDefault()
        }}
        onDrop={onDrop}
        className="flex min-w-0 items-center"
      >
        {spaces.map((space, index) => {
          const selected = space.id === activeSpaceId
          const marked = selected && (spaces.length > 1 || hasExtra)
          const editing = editingId === space.id
          const status = statusOf?.(space) ?? null
          const label = titleOf?.(space) ?? space.name
          return (
            <motion.div
              key={space.id}
              layout="position"
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              transition={animation}
              // Starts at 184px and gives way evenly as spaces are added. A width,
              // not a flex-basis, so the strip's own fit-content size counts it.
              className="ari-space-tab relative flex h-[26px] w-[184px] min-w-14 shrink items-center"
            >
              <div
                role="tab"
                id={`space-tab-${space.id}`}
                aria-selected={selected}
                aria-controls="space-panel"
                // What the tab reads, then which space it is.
                aria-label={label === space.name ? label : `${label}, ${space.name}`}
                // With a team thread on the stage no space is selected; the strip stays reachable.
                tabIndex={selected || (activeSpaceId === '' && index === 0) ? 0 : -1}
                title={status === null ? label : `${label}, ${STATUS_LABEL[status]}`}
                draggable={!editing}
                onContextMenu={(event) => menu.open(space.id, event)}
                onClick={() => {
                  if (!editing) onSelect(space.id)
                }}
                onDoubleClick={() => setEditingId(space.id)}
                onDragStart={(event) => {
                  event.dataTransfer.setData(SPACE_MIME, space.id)
                  event.dataTransfer.effectAllowed = 'move'
                  setDraggingId(space.id)
                }}
                onDragEnd={endDrag}
                onDragOver={(event) => {
                  if (draggingId === null || draggingId === space.id) return
                  event.preventDefault()
                  const rect = event.currentTarget.getBoundingClientRect()
                  const before = event.clientX < rect.left + rect.width / 2
                  setDropBeforeId(before ? space.id : (spaces[index + 1]?.id ?? null))
                }}
                className={`group relative isolate flex h-[26px] w-full min-w-0 items-center gap-2 rounded-lg pe-2 ps-2.5 text-[13px] outline-none transition-colors ${
                  marked ? 'text-fg' : 'text-fg-muted hover:bg-fg/5 hover:text-fg'
                } focus-visible:ring-2 focus-visible:ring-accent-ring ${
                  draggingId === space.id ? 'opacity-40' : ''
                }`}
              >
                {/* A lone space has nothing to be told apart from: no marker. */}
                {marked ? (
                  <motion.span
                    layoutId="space-tab-active"
                    aria-hidden
                    transition={animation}
                    // The same quiet fill as the sidebar's Projects / Sessions switch.
                    className="ari-theme-selected absolute inset-0 -z-10 rounded-lg bg-fg/[0.07]"
                  />
                ) : null}

                {status !== null ? (
                  <span aria-hidden className="ari-status" data-status={STATUS_GLYPH[status]} />
                ) : null}

                {editing ? (
                  <input
                    autoFocus
                    defaultValue={space.name}
                    aria-label="Rename space"
                    onClick={(event) => event.stopPropagation()}
                    onBlur={(event) => {
                      onRename(space.id, event.currentTarget.value)
                      setEditingId(null)
                    }}
                    onKeyDown={(event) => {
                      if (event.key === 'Enter') {
                        onRename(space.id, event.currentTarget.value)
                        setEditingId(null)
                      } else if (event.key === 'Escape') {
                        setEditingId(null)
                      }
                    }}
                    className="w-28 min-w-0 flex-1 rounded-sm border border-border-strong bg-surface-1 px-1 py-0.5 text-[13px] text-fg outline-none focus-visible:ring-1 focus-visible:ring-accent-ring"
                  />
                ) : (
                  <span className="min-w-0 flex-1 truncate">{label}</span>
                )}

                {spaces.length > 1 && !editing ? (
                  <button
                    type="button"
                    aria-label={`Close ${space.name}`}
                    title={`Close ${space.name}`}
                    onClick={(event) => {
                      event.stopPropagation()
                      onClose(space.id)
                    }}
                    className={`-mr-1 flex size-4 shrink-0 items-center justify-center rounded-sm text-fg-subtle transition-opacity hover:bg-fg/9 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
                      selected ? 'opacity-100' : 'opacity-0 group-hover:opacity-100'
                    }`}
                  >
                    <X size={11} aria-hidden />
                  </button>
                ) : null}
              </div>

              {dropBeforeId === space.id && draggingId !== null ? (
                <span
                  aria-hidden
                  className="pointer-events-none absolute inset-y-1 left-0 w-0.5 rounded-full bg-fg-muted"
                />
              ) : null}
            </motion.div>
          )
        })}

        {/* Drop target for "move to the end": empty space after the last tab. */}
        {draggingId !== null && onReorder !== undefined ? (
          <div
            aria-hidden
            onDragOver={(event) => {
              event.preventDefault()
              setDropBeforeId(null)
            }}
            onDrop={onDrop}
            className="h-[26px] min-w-6 flex-1 self-center"
          />
        ) : null}
      </div>

      {extra}

      <div className="flex h-7 shrink-0 items-center pl-1">
        <button
          type="button"
          aria-label="New space"
          title="New space (Ctrl+Alt+T)"
          disabled={!canCreate}
          onClick={onCreate}
          className="flex size-6 items-center justify-center rounded-md text-fg-subtle transition-colors hover:bg-fg/6 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:cursor-default disabled:opacity-40 disabled:hover:bg-transparent"
        >
          <Plus size={14} aria-hidden />
        </button>
      </div>

      {menuSpace !== null ? (
        <ContextMenu
          anchor={menu.anchor}
          label={`${menuSpace.name} space`}
          items={itemsFor(menuSpace)}
          onClose={menu.close}
        />
      ) : null}
    </div>
  )
}
