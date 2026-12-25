import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { AnimatePresence, motion } from 'motion/react'
import { FolderPlus, Search } from 'lucide-react'
import { menuInVariants } from '@ari/ui/motion'
import { layerRoot } from '@ari/ui/layer-root'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { projectLabel } from '@ari/contracts/project'
import type { SessionSummary } from '@ari/contracts/rpc'
import { visibleProjects } from '../features/aria/visibility'
import { isLooseGroup, LOOSE_GROUP_ID, NO_PROJECT_LABEL } from '../features/machines/loose-group'
import { cx, menu, outlineButton, popupPlace, primaryButton } from '../lib/recipes'
import { ContextMark } from './ContextMark'

/**
 * Compact relative age for "last opened" labels — member of the same family
 * as the sidebar's `formatRelativeTime`, worded for a chooser: "2h ago",
 * and a plain date once "ago" stops reading naturally.
 */
function openedLabel(timestamp: number, now = Date.now()): string | null {
  if (timestamp <= 0) return null
  const minutes = Math.floor(Math.max(0, now - timestamp) / 60_000)
  if (minutes < 60) return minutes < 1 ? 'just now' : `${minutes}m ago`
  const hours = Math.floor(minutes / 60)
  if (hours < 24) return `${hours}h ago`
  const days = Math.floor(hours / 24)
  if (days < 7) return `${days}d ago`
  return new Date(timestamp).toLocaleDateString()
}

const ITEM_HEIGHT = 44
/** The list scrolls past this; the search field stays what carries scale. */
const LIST_MAX_HEIGHT = 320
export interface LauncherProject {
  id: string
  name: string
  path: string
  createdAt: number
  lastOpenedAt: number
  status?: 'ok' | 'missing'
  hostLabel?: string
}

/** The first choice: a session that belongs to no project. */
const NO_PROJECT: LauncherProject = {
  id: LOOSE_GROUP_ID,
  name: NO_PROJECT_LABEL,
  path: 'Just a chat. Its files go in your Documents folder.',
  createdAt: 0,
  lastOpenedAt: 0,
}

/**
 * The "New session" launcher: a centered, dimmed project chooser (same modal
 * pattern as the command palette) opened by the sidebar's New session button
 * and Mod+N. One row per project — the lead alternative is a per-row
 * `Alt+Enter` / chip, not a duplicated row — picked with the arrow keys or
 * the mouse, closed by Escape or a click on the scrim. "No project" is always
 * the first row; the project the user is currently working in comes next, and
 * is the one Enter picks.
 */
export function NewSessionLauncher({
  open,
  projects,
  sessions,
  offerNoProject = true,
  preferredProjectId = null,
  onCreate,
  onAddProject,
  onClose,
}: {
  /** Whether the overlay is currently shown. */
  open: boolean
  projects: LauncherProject[]
  /** The live session list, for per-project open counts and recency. */
  sessions: SessionSummary[]
  /** Whether a session can start without a project here. */
  offerNoProject?: boolean
  /** The project of the focused session, offered first when set. */
  preferredProjectId?: string | null
  onCreate: (projectId: string, lead: boolean) => void
  /** Opens the New project popup, named after a search that found nothing. */
  onAddProject: (name?: string) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [activeIndex, setActiveIndex] = useState(0)
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const overlayRef = useOverlayRef()

  /** The chosen project first, then newest-opened, then never-opened. */
  const ranked = useMemo(() => {
    const choices = visibleProjects(projects)
    const preferred = choices.filter((project) => project.id === preferredProjectId)
    const rest = [...choices]
      .filter((project) => project.id !== preferredProjectId)
      .sort(
        (a, b) =>
          b.lastOpenedAt - a.lastOpenedAt ||
          b.createdAt - a.createdAt ||
          a.name.localeCompare(b.name),
      )
    return [...preferred, ...rest]
  }, [projects, preferredProjectId])

  const search = query.trim()
  const visible = useMemo(() => {
    const q = search.toLowerCase()
    const noProject = offerNoProject ? [NO_PROJECT] : []
    if (q === '') return [...noProject, ...ranked]
    // A search is for a project by name, so the choice of none steps behind.
    return [
      ...ranked.filter(
        (project) =>
          project.name.toLowerCase().includes(q) || project.path.toLowerCase().includes(q),
      ),
      ...noProject.filter((row) => `${row.name} chat`.toLowerCase().includes(q)),
    ]
  }, [search, ranked, offerNoProject])
  /** Enter on a fresh list picks the place already in hand, or else the first project. */
  const firstPick =
    isLooseGroup(preferredProjectId) || visible[0]?.id !== LOOSE_GROUP_ID || visible.length === 1
      ? 0
      : 1

  useEffect(() => {
    if (open) {
      setQuery('')
      inputRef.current?.focus()
    }
  }, [open])

  useLayoutEffect(() => {
    setActiveIndex((index) => (index < visible.length ? index : 0))
  }, [visible])

  // A new query is a new list. Clamping a stale index would highlight a
  // later match and Enter would open the wrong project.
  useEffect(() => {
    if (open) setActiveIndex(search === '' ? firstPick : 0)
    // The pick is made once per list; a row changing under it must not move it.
  }, [open, search])

  // Keep the highlighted row visible inside the capped, scrolling list.
  useLayoutEffect(() => {
    listRef.current?.children[activeIndex]?.scrollIntoView?.({ block: 'nearest' })
  }, [activeIndex])

  const latest = useRef({ visible, activeIndex, onCreate, onClose })
  latest.current = { visible, activeIndex, onCreate, onClose }

  useEffect(() => {
    if (!open) return
    const onKey = (event: KeyboardEvent): void => {
      const state = latest.current
      switch (event.key) {
        case 'Escape': {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          break
        }
        case 'ArrowDown': {
          if (state.visible.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex((index) => (index + 1) % state.visible.length)
          break
        }
        case 'ArrowUp': {
          if (state.visible.length === 0) return
          event.preventDefault()
          event.stopPropagation()
          setActiveIndex((index) => (index - 1 + state.visible.length) % state.visible.length)
          break
        }
        case 'Enter': {
          // Buttons in the dialog (Lead, New project) must
          // receive Enter themselves. The capture listener only owns Enter
          // while the search field is focused.
          if (event.target !== inputRef.current) return
          event.preventDefault()
          event.stopPropagation()
          const project = state.visible[state.activeIndex]
          if (project) {
            const lead = event.altKey && project.id !== LOOSE_GROUP_ID
            onClose()
            onCreate(project.id, lead)
          }
          break
        }
      }
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [open, onClose, onCreate])

  return createPortal(
    <AnimatePresence>
      {open ? (
        <div
          key="new-session-launcher"
          ref={overlayRef}
          onClick={onClose}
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
            aria-label="New session"
            onClick={(event) => event.stopPropagation()}
            onContextMenu={(event) => event.preventDefault()}
            className={cx(menu, popupPlace, 'w-[min(440px,90vw)]')}
          >
            <div className="flex h-9 shrink-0 items-center gap-2.5 px-2.5">
              <Search
                size={14}
                strokeWidth={1.75}
                aria-hidden
                className="shrink-0 text-fg-subtle"
              />
              <input
                ref={inputRef}
                type="text"
                aria-label="Search projects"
                value={query}
                onChange={(event) => setQuery(event.target.value)}
                placeholder="Jump to a project…"
                spellCheck={false}
                className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
              />
              <kbd className="shrink-0 font-ui text-xs text-fg-subtle">esc</kbd>
            </div>
            <div aria-hidden className="mx-1.5 my-1 h-px shrink-0 bg-border" />

            <p className="shrink-0 px-4 py-2 text-2xs text-fg-subtle">
              If a project is already busy, the new session works in its own copy.
            </p>
            {visible.length === 0 ? (
              <div className="flex flex-col items-center gap-3 px-6 py-8 text-center">
                <p className="text-[13px] text-fg-subtle">
                  {search === '' ? 'No projects yet.' : `No project matches “${search}”`}
                </p>
                <button
                  type="button"
                  onClick={() => onAddProject(search || undefined)}
                  className={primaryButton}
                >
                  <FolderPlus size={14} strokeWidth={1.75} aria-hidden />
                  {search === '' ? 'New project…' : `New project “${search}”`}
                </button>
              </div>
            ) : (
              <div
                ref={listRef}
                role="listbox"
                aria-label="Projects"
                className="ari-scroll flex min-h-0 flex-col gap-px overflow-y-auto"
                style={{ maxHeight: LIST_MAX_HEIGHT }}
              >
                {visible.map((project, index) => {
                  const chat = project.id === LOOSE_GROUP_ID
                  const { emoji, label } = projectLabel(project.name)
                  const openCount = chat
                    ? 0
                    : sessions.filter(
                        (session) => session.projectId === project.id && !session.archived,
                      ).length
                  const meta =
                    openCount > 0 ? `${openCount} open` : (openedLabel(project.lastOpenedAt) ?? '')
                  const missing = project.status === 'missing'
                  // A pointer pick must focus inside this overlay before click.
                  // Blurring search to body makes the start-intent guard cancel it.
                  return (
                    <div
                      key={project.id}
                      role="option"
                      tabIndex={-1}
                      aria-selected={index === activeIndex}
                      aria-label={label}
                      title={chat ? undefined : project.path}
                      onMouseMove={(event) => {
                        // scrollIntoView of the highlighted row fires a move
                        // with no pointer travel and would pull selection back.
                        if (event.movementX === 0 && event.movementY === 0) return
                        setActiveIndex(index)
                      }}
                      onClick={(event) => {
                        const lead = event.altKey && !chat
                        onClose()
                        onCreate(project.id, lead)
                      }}
                      className={cx(
                        'group flex shrink-0 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 transition-colors',
                        index === activeIndex && 'bg-fg/6',
                      )}
                      style={{ height: ITEM_HEIGHT }}
                    >
                      <span className={missing ? 'opacity-60' : undefined}>
                        <ContextMark variant={chat ? 'chats' : 'project'} emoji={emoji} />
                      </span>
                      <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                        <span
                          className={`truncate text-sm font-medium ${missing ? 'text-fg-subtle' : 'text-fg'}`}
                        >
                          {label}
                          {missing ? ' (folder missing)' : ''}
                        </span>
                        {project.hostLabel && (
                          <span className="truncate text-2xs text-fg-subtle">
                            {project.hostLabel}
                          </span>
                        )}
                        {/* Reversed text with left ellipsis keeps the tail —
                            the distinguishing part of a path — visible. */}
                        {chat ? (
                          <span className="truncate text-xs text-fg-subtle">{project.path}</span>
                        ) : (
                          <span className="truncate text-left font-mono text-xs text-fg-subtle [direction:rtl]">
                            {project.path}
                          </span>
                        )}
                      </span>
                      <span className="shrink-0 text-xs text-fg-subtle">
                        {!chat && project.id === preferredProjectId ? 'current' : meta}
                      </span>
                      {/* The lead alternative stays quiet text until its row is
                          the one under the pointer or the arrow keys. */}
                      {chat ? null : (
                        <button
                          type="button"
                          aria-label={`Lead session in ${label}`}
                          title="Lead session (Alt+Enter)"
                          onClick={(event) => {
                            event.stopPropagation()
                            onClose()
                            onCreate(project.id, true)
                          }}
                          className="inline-flex h-6 shrink-0 items-center rounded-sm px-1.5 text-xs text-fg-muted opacity-0 transition-[color,background-color,opacity] hover:bg-fg/9 hover:text-fg focus-visible:opacity-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring group-hover:opacity-100 group-aria-selected:opacity-100"
                        >
                          Lead ↵
                        </button>
                      )}
                    </div>
                  )
                })}
              </div>
            )}

            <div aria-hidden className="mx-1.5 my-1 h-px shrink-0 bg-border" />
            <div className="flex h-9 shrink-0 items-center gap-3 pl-2.5 pr-1 text-xs text-fg-subtle">
              <span className="flex min-w-0 items-center gap-3 truncate">
                <span>
                  <kbd className="font-ui text-fg-muted">↑↓</kbd> pick
                </span>
                <span>
                  <kbd className="font-ui text-fg-muted">↵</kbd> open
                </span>
                <span>
                  <kbd className="font-ui text-fg-muted">alt ↵</kbd> lead
                </span>
              </span>
              <span className="flex-1" />
              <button type="button" onClick={() => onAddProject()} className={outlineButton}>
                <FolderPlus size={14} strokeWidth={1.75} aria-hidden />
                New project…
              </button>
            </div>
          </motion.div>
        </div>
      ) : null}
    </AnimatePresence>,
    layerRoot(),
  )
}
