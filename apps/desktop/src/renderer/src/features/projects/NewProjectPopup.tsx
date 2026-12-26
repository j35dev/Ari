import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Folder, FolderOpen, Plus } from 'lucide-react'
import type { DiscoveredProject, ProjectPlace } from '@ari/contracts/project'
import { createLogger } from '@ari/shared/logger'
import { cx, rowAction } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import { projectPathKey } from '../onboarding/project-path-key'
import { EmojiPanel, nameOf, namingOf, ProjectNameField } from './ProjectNameField'
import { ProjectPopup, PopupRule } from './ProjectPopup'

const log = createLogger('projects:new')
/** Folders offered under "From this PC"; the folder picker reaches the rest. */
const SUGGESTED = 4

const folderName = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** What went wrong, and the one thing to do about it. */
function explain(error: unknown): string {
  const message = error instanceof Error ? error.message : ''
  if (/partially completed/.test(message))
    return 'The folder was made, but Ari could not finish setting it up. Open it with “Choose a folder”.'
  return message || 'That did not work. Try another name or location.'
}

export interface NewProjectPopupProps {
  open: boolean
  /** A name already typed somewhere else, such as a search that found nothing. */
  initialName?: string
  /** Folders Ari already has, so they are not offered again. */
  knownPaths: readonly string[]
  onClose: () => void
  /** The project is saved and ready to work in; `made` when its folder is new and empty. */
  onReady: (projectId: string, made: boolean) => void
}

/** Makes a project, or adds a folder that is already on this computer. */
export function NewProjectPopup(props: NewProjectPopupProps) {
  return (
    <ProjectPopup open={props.open} label="New project" onClose={props.onClose}>
      <NewProject {...props} />
    </ProjectPopup>
  )
}

function NewProject({ initialName = '', knownPaths, onClose, onReady }: NewProjectPopupProps) {
  const [naming, setNaming] = useState(() => namingOf(initialName))
  const [picking, setPicking] = useState(false)
  const [parent, setParent] = useState<string>()
  const [place, setPlace] = useState<ProjectPlace | null>(null)
  const [found, setFound] = useState<DiscoveredProject[]>([])
  const [active, setActive] = useState(0)
  const [busy, setBusy] = useState(false)
  const [failed, setError] = useState<string | null>(null)
  // Kept apart, so a lookup that ends late cannot clear what an action said.
  const [placeError, setPlaceError] = useState<string | null>(null)
  const error = failed ?? placeError
  const inputRef = useRef<HTMLInputElement>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const alive = useRef(true)
  const name = nameOf(naming)

  useEffect(() => {
    alive.current = true
    inputRef.current?.focus()
    void rpc
      .invoke('project.discover')
      .then(({ projects }) => {
        const known = new Set(knownPaths.map(projectPathKey))
        // Agent history also remembers scratch folders; a real project has Git.
        const useful = projects.filter(
          (project) => project.branch != null && !known.has(projectPathKey(project.path)),
        )
        if (alive.current) setFound(useful.slice(0, SUGGESTED))
      })
      .catch((failure: unknown) => log.warn('project discovery failed', failure))
    return () => {
      alive.current = false
    }
    // Looked up once, as the popup opens.
  }, [])

  // Where the folder would go, asked again as the name settles.
  useEffect(() => {
    let current = true
    const timer = setTimeout(
      () => {
        void rpc
          .invoke('project.place', { name: name ?? 'project', parent })
          .then((next) => {
            if (!current) return
            setPlace(next)
            setPlaceError(null)
          })
          .catch((failure: unknown) => {
            if (!current) return
            setPlace(null)
            setPlaceError(explain(failure))
          })
      },
      place === null ? 0 : 120,
    )
    return () => {
      current = false
      clearTimeout(timer)
    }
  }, [name, parent])

  const run = async (work: () => Promise<string | null>, made = false): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setPlaceError(null)
    try {
      const id = await work()
      if (id !== null && alive.current) {
        onClose()
        onReady(id, made)
      }
    } catch (failure) {
      log.warn('new project failed', failure)
      if (alive.current) setError(explain(failure))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const create = (): void => {
    if (name === null) {
      setError('Give the project a name first.')
      inputRef.current?.focus()
      return
    }
    void run(async () => (await rpc.invoke('project.create', { name, parent })).projectId, true)
  }
  const openFolder = (path: string): void =>
    void run(async () => (await rpc.invoke('project.open', { path })).id)
  const browse = (): void =>
    void run(async () => {
      const { path } = await rpc.invoke('dialog.pickFolder', {})
      return path === null ? null : (await rpc.invoke('project.open', { path })).id
    })
  const changeParent = async (): Promise<void> => {
    try {
      const { path } = await rpc.invoke('dialog.pickFolder', { defaultPath: place?.parent })
      if (path !== null && alive.current) setParent(path)
    } catch (failure) {
      log.warn('folder picker failed', failure)
      if (alive.current) setError('The folder picker did not open. Try again.')
    }
    inputRef.current?.focus()
  }

  const actions = [create, browse, ...found.map((project) => () => openFolder(project.path))]

  useLayoutEffect(() => {
    listRef.current
      ?.querySelector(`[data-row="${String(active)}"]`)
      ?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const rowProps = (index: number) => ({
    'data-row': index,
    id: `ari-new-project-${String(index)}`,
    role: 'option' as const,
    'aria-selected': index === active,
    onMouseMove: (event: React.MouseEvent) => {
      if (event.movementX === 0 && event.movementY === 0) return
      setActive(index)
    },
    onClick: () => actions[index]?.(),
    className: cx(
      'group flex shrink-0 cursor-default select-none items-center gap-2.5 rounded-md px-2.5 transition-colors',
      index === active && 'bg-fg/6',
    ),
  })
  const mark = 'grid size-[18px] shrink-0 place-items-center text-fg-subtle'

  return (
    <div
      className="flex min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        // The Change button and the emoji list keep their own keys.
        if (event.target !== inputRef.current) return
        if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
          event.preventDefault()
          const step = event.key === 'ArrowDown' ? 1 : -1
          setActive((index) => (index + step + actions.length) % actions.length)
        } else if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
          event.preventDefault()
          actions[active]?.()
        }
      }}
    >
      <ProjectNameField
        value={naming}
        onChange={(next) => {
          setNaming(next)
          setActive(0)
          setError(null)
          setPlaceError(null)
        }}
        inputRef={inputRef}
        picking={picking}
        onPicking={setPicking}
        invalid={error !== null}
        trailing={<kbd className="shrink-0 font-ui text-xs text-fg-subtle">esc</kbd>}
      />
      <PopupRule />
      {picking ? (
        <EmojiPanel
          current={naming.emoji}
          onPick={(emoji) => {
            setNaming({ ...naming, emoji })
            inputRef.current?.focus()
          }}
          onClose={() => inputRef.current?.focus()}
        />
      ) : (
        <div
          ref={listRef}
          role="listbox"
          aria-label="New project"
          className="ari-scroll flex max-h-[360px] min-h-0 flex-col gap-px overflow-y-auto"
        >
          <div {...rowProps(0)} style={{ height: 48 }} aria-disabled={name === null}>
            <span aria-hidden className={mark}>
              <Plus size={16} strokeWidth={1.7} />
            </span>
            <span className="flex min-w-0 flex-1 flex-col gap-0.5">
              <span
                className={cx(
                  'truncate text-sm font-medium',
                  name === null ? 'text-fg-muted' : 'text-fg',
                )}
              >
                {busy && active === 0
                  ? 'Creating…'
                  : name === null
                    ? 'Create a new project'
                    : `Create “${naming.text.trim()}”`}
              </span>
              {place ? (
                <span
                  className="flex min-w-0 items-center gap-1 text-xs text-fg-subtle"
                  title={name === null ? place.parent : place.path}
                >
                  <span className="shrink-0">Folder:</span>
                  <span className="truncate font-mono [direction:rtl]">
                    <bdi>{name === null ? place.parent : place.path}</bdi>
                  </span>
                </span>
              ) : null}
            </span>
            <button
              type="button"
              onClick={(event) => {
                event.stopPropagation()
                void changeParent()
              }}
              className={cx(rowAction, 'w-auto px-1.5 text-xs h-6')}
            >
              Change
            </button>
          </div>
          {name !== null && place?.taken ? (
            <p className="px-2.5 pb-1.5 pl-[38px] text-xs leading-snug text-fg-subtle">
              There is already a “{place.taken}” folder there, so this one will be “{place.folder}”.
            </p>
          ) : null}
          {error !== null ? (
            <p role="alert" className="px-2.5 pb-2 pl-[38px] text-xs leading-snug text-danger">
              {error}
            </p>
          ) : null}
          <p aria-hidden className="px-2.5 pb-1 pt-2.5 text-xs font-medium text-fg-subtle">
            From this PC
          </p>
          <div {...rowProps(1)} style={{ height: 36 }}>
            <span aria-hidden className={mark}>
              <FolderOpen size={16} strokeWidth={1.6} />
            </span>
            <span className="min-w-0 flex-1 truncate text-sm text-fg">Choose a folder…</span>
          </div>
          {found.map((project, index) => (
            <div
              key={project.path}
              {...rowProps(index + 2)}
              style={{ height: 36 }}
              title={project.path}
            >
              <span aria-hidden className={mark}>
                <Folder size={16} strokeWidth={1.6} />
              </span>
              <span className="shrink-0 truncate text-sm text-fg">
                {project.name || folderName(project.path)}
              </span>
              <span className="min-w-0 flex-1 truncate text-right font-mono text-xs text-fg-subtle [direction:rtl]">
                <bdi>{project.path}</bdi>
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  )
}
