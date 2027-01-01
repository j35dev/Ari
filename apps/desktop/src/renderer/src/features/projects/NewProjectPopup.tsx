import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Folder, FolderOpen, GitBranch, Plus } from 'lucide-react'
import { looksLikeCloneUrl, parseCloneUrl } from '@ari/contracts/clone-url'
import {
  hasPathCharacters,
  startsLikePath,
  type DiscoveredProject,
  type ProjectPlace,
} from '@ari/contracts/project'
import type { FoundRepositories, ProjectClone } from '@ari/contracts/remote'
import { createLogger } from '@ari/shared/logger'
import { cx, rowAction } from '../../lib/recipes'
import { rpc } from '../../lib/rpc'
import {
  addFoundRepository,
  canSetUpProjects,
  cloneProgress,
  cloneProject,
  createRemoteProject,
  foundRepositories,
  UPDATE_FOR_PROJECTS,
} from '../machines/machine-projects'
import { connectMachine, reachingText, useReaching } from '../machines/reaching'
import { TextPicker } from '../session/TextPicker'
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
  /** Paired machines a project can go to as well; with none there is nothing to choose. */
  machines?: readonly { id: string; name: string }[]
  onClose: () => void
  /**
   * The project is saved and ready to work in; `made` when its folder is new and
   * empty. `hostId` names the machine it is on when that is not this PC.
   */
  onReady: (projectId: string, made: boolean, hostId?: string) => void
  /** A clone that went on after the popup was closed has ended. */
  onCloned?: (clone: { name: string; hostName: string; error: string | null }) => void
}

/** What another machine said about the projects it can take. */
type Remote =
  | { status: 'connecting' }
  | { status: 'ready'; repositories: FoundRepositories['repositories'] }
  | { status: 'failed'; message: string; retry: boolean }

/** Makes a project, clones one, or adds a folder that is already there. */
export function NewProjectPopup(props: NewProjectPopupProps) {
  return (
    <ProjectPopup open={props.open} label="New project" onClose={props.onClose}>
      <NewProject {...props} />
    </ProjectPopup>
  )
}

const NO_MACHINES: NonNullable<NewProjectPopupProps['machines']> = []

function NewProject({
  initialName = '',
  knownPaths,
  machines = NO_MACHINES,
  onClose,
  onReady,
  onCloned,
}: NewProjectPopupProps) {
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
  const [hostId, setHostId] = useState('local')
  const reaching = useReaching(hostId)
  const hostName = machines.find((machine) => machine.id === hostId)?.name ?? 'This PC'
  const away = hostId !== 'local'
  const [remote, setRemote] = useState<Remote>({ status: 'connecting' })
  const [asked, setAsked] = useState(0)
  const [cloning, setCloning] = useState<{
    name: string
    clone: ProjectClone | null
    stop: AbortController
  } | null>(null)
  /** What is typed is an address, good or not, rather than a name. */
  const address = looksLikeCloneUrl(naming.text) ? parseCloneUrl(naming.text) : null
  const pathHint = address
    ? null
    : away
      ? hasPathCharacters(naming.text)
        ? 'Type a plain name, or a full Git URL like https://host/team/name.'
        : null
      : startsLikePath(naming.text)
        ? 'Type a plain name, or use “Choose a folder” for one you already have.'
        : null
  const name = pathHint === null ? nameOf(naming) : null
  const folderFor = address?.ok ? address.name : address ? null : name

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

  // Another machine is connected, and asked what it has, because the user just chose it.
  useEffect(() => {
    if (hostId === 'local') return
    const stop = new AbortController()
    const tell = (next: Remote): void => {
      if (!stop.signal.aborted) setRemote(next)
    }
    tell({ status: 'connecting' })
    void (async () => {
      const machine = await connectMachine(hostId, stop.signal)
      if (!canSetUpProjects(machine))
        return tell({ status: 'failed', message: UPDATE_FOR_PROJECTS, retry: false })
      const listed = await foundRepositories(hostId, stop.signal)
      tell(
        listed
          ? { status: 'ready', repositories: listed.repositories }
          : {
              status: 'failed',
              message:
                'This machine gives this PC only some of its projects, so none can be added.',
              retry: false,
            },
      )
    })().catch((failure: unknown) =>
      tell({ status: 'failed', message: explain(failure), retry: true }),
    )
    return () => stop.abort()
  }, [hostId, asked])

  // Where the folder would go, asked again as the name settles.
  useEffect(() => {
    if (hostId !== 'local') return
    let current = true
    const timer = setTimeout(
      () => {
        void rpc
          .invoke('project.place', {
            name: folderFor ?? 'project',
            // A clone goes where projects are kept; only a new one can be put elsewhere.
            parent: address ? undefined : parent,
          })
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
  }, [hostId, folderFor, address === null, parent])

  const ready = (id: string, made: boolean): void => {
    onClose()
    if (away) onReady(id, made, hostId)
    else onReady(id, made)
  }
  const run = async (work: () => Promise<string | null>, made = false): Promise<void> => {
    if (busy) return
    setBusy(true)
    setError(null)
    setPlaceError(null)
    try {
      const id = await work()
      if (id !== null && alive.current) ready(id, made)
    } catch (failure) {
      log.warn('new project failed', failure)
      if (alive.current) setError(explain(failure))
    } finally {
      if (alive.current) setBusy(false)
    }
  }
  const clone = (): void => {
    if (!address || busy) return
    if (!address.ok) {
      setError(address.reason)
      return
    }
    const stop = new AbortController()
    const repository = address.name
    setBusy(true)
    setError(null)
    setCloning({ name: repository, clone: null, stop })
    void cloneProject(
      hostId,
      { url: address.url },
      {
        signal: stop.signal,
        onProgress: (next) => {
          if (alive.current) setCloning({ name: repository, clone: next, stop })
        },
      },
    )
      .then(
        (done) => {
          if (alive.current) ready(done.projectId, false)
          else onCloned?.({ name: repository, hostName, error: null })
        },
        (failure: unknown) => {
          if (stop.signal.aborted) return
          if (alive.current) setError(explain(failure))
          else onCloned?.({ name: repository, hostName, error: explain(failure) })
        },
      )
      .finally(() => {
        if (!alive.current) return
        setBusy(false)
        setCloning(null)
      })
  }
  const create = (): void => {
    if (address) {
      clone()
      return
    }
    if (pathHint !== null) return
    if (name === null) {
      setError('Give the project a name first.')
      inputRef.current?.focus()
      return
    }
    void run(
      async () =>
        away
          ? (await createRemoteProject(hostId, name, AbortSignal.timeout(60_000))).projectId
          : (await rpc.invoke('project.create', { name, parent })).projectId,
      true,
    )
  }
  const addFound = (token: string): void =>
    void run(
      async () => (await addFoundRepository(hostId, token, AbortSignal.timeout(60_000))).projectId,
    )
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

  const repositories = remote.status === 'ready' ? remote.repositories : []
  const actions = away
    ? remote.status === 'ready'
      ? [
          create,
          ...repositories.map(
            ({ token }) =>
              () =>
                addFound(token),
          ),
        ]
      : []
    : [create, browse, ...found.map((project) => () => openFolder(project.path))]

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
          // An open machine list takes this Escape for itself.
          if (event.currentTarget.querySelector('[aria-haspopup="listbox"][aria-expanded="true"]'))
            return
          event.preventDefault()
          event.stopPropagation()
          onClose()
          return
        }
        // The Change button and the emoji list keep their own keys.
        if (event.target !== inputRef.current || actions.length === 0) return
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
          // The field is long enough for an address; a name is not.
          setNaming(
            looksLikeCloneUrl(next.text) ? next : { ...next, text: next.text.slice(0, 100) },
          )
          setActive(0)
          setError(null)
          setPlaceError(null)
        }}
        inputRef={inputRef}
        picking={picking}
        onPicking={setPicking}
        invalid={error !== null}
        maxLength={2048}
        placeholder="Name your project or paste a Git URL"
        trailing={
          <>
            {machines.length > 0 ? (
              <TextPicker
                label="Machine"
                value={hostId}
                side="bottom"
                disabled={busy}
                onChange={(next) => {
                  setHostId(next)
                  setActive(0)
                  setError(null)
                  setPlaceError(null)
                  inputRef.current?.focus()
                }}
                options={[
                  { value: 'local', label: 'This PC' },
                  ...machines.map((machine) => ({ value: machine.id, label: machine.name })),
                ]}
              />
            ) : null}
            <kbd className="shrink-0 font-ui text-xs text-fg-subtle">esc</kbd>
          </>
        }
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
          {away && remote.status !== 'ready' ? (
            <div className="flex min-h-12 items-center gap-2.5 px-2.5 py-2 text-[13px] leading-snug text-fg-subtle">
              <p role="status" className="min-w-0 flex-1">
                {remote.status === 'failed' ? remote.message : reachingText(hostName, reaching)}
              </p>
              {remote.status === 'failed' && remote.retry ? (
                <button
                  type="button"
                  onClick={() => setAsked((count) => count + 1)}
                  className={cx(rowAction, 'w-auto px-1.5 text-xs h-6')}
                >
                  Try again
                </button>
              ) : null}
            </div>
          ) : (
            <div
              {...rowProps(0)}
              style={{ height: 48 }}
              aria-disabled={address ? !address.ok : name === null}
            >
              <span aria-hidden className={mark}>
                {address ? (
                  <GitBranch size={16} strokeWidth={1.7} />
                ) : (
                  <Plus size={16} strokeWidth={1.7} />
                )}
              </span>
              <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                <span
                  className={cx(
                    'truncate text-sm font-medium',
                    (address ? !address.ok : name === null) ? 'text-fg-muted' : 'text-fg',
                  )}
                >
                  {cloning
                    ? `Cloning “${cloning.name}”`
                    : busy && active === 0
                      ? 'Creating…'
                      : address
                        ? address.ok
                          ? `Clone “${address.name}”`
                          : 'Clone a repository'
                        : name === null
                          ? 'Create a new project'
                          : `Create “${naming.text.trim()}”`}
                </span>
                {cloning ? (
                  <span className="truncate text-xs tabular-nums text-fg-subtle">
                    {cloning.clone ? cloneProgress(cloning.clone) : 'Starting'}
                  </span>
                ) : away ? (
                  <span className="truncate text-xs text-fg-subtle">
                    {address ? `With the Git sign-in of ${hostName}` : `On ${hostName}`}
                  </span>
                ) : place && (!address || address.ok) ? (
                  <span
                    className="flex min-w-0 items-center gap-1 text-xs text-fg-subtle"
                    title={folderFor === null ? place.parent : place.path}
                  >
                    <span className="shrink-0">Folder:</span>
                    <span className="truncate font-mono [direction:rtl]">
                      <bdi>{folderFor === null ? place.parent : place.path}</bdi>
                    </span>
                  </span>
                ) : null}
              </span>
              {cloning ? (
                <button
                  type="button"
                  onClick={(event) => {
                    event.stopPropagation()
                    cloning.stop.abort()
                    inputRef.current?.focus()
                  }}
                  className={cx(rowAction, 'w-auto px-1.5 text-xs h-6')}
                >
                  Cancel
                </button>
              ) : away || address ? null : (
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
              )}
            </div>
          )}
          {!away && folderFor !== null && place?.taken ? (
            <p className="px-2.5 pb-1.5 pl-[38px] text-xs leading-snug text-fg-subtle">
              There is already a “{place.taken}” folder there, so this one will be “{place.folder}”.
            </p>
          ) : null}
          {pathHint !== null && (!away || remote.status === 'ready') ? (
            <p
              role="status"
              className="px-2.5 pb-1.5 pl-[38px] text-xs leading-snug text-fg-subtle"
            >
              {pathHint}
            </p>
          ) : null}
          {error !== null ? (
            <p role="alert" className="px-2.5 pb-2 pl-[38px] text-xs leading-snug text-danger">
              {error}
            </p>
          ) : null}
          {away ? (
            remote.status === 'ready' ? (
              <>
                <p className="px-2.5 pb-1 pt-2.5 text-xs font-medium text-fg-subtle">
                  {repositories.length > 0
                    ? `Found on ${hostName}`
                    : `No other repositories were found on ${hostName}.`}
                </p>
                {repositories.map((repository, index) => (
                  <div
                    key={repository.token}
                    {...rowProps(index + 1)}
                    style={{ height: 36 }}
                    title={repository.branch ? `On ${repository.branch}` : undefined}
                  >
                    <span aria-hidden className={mark}>
                      <Folder size={16} strokeWidth={1.6} />
                    </span>
                    <span className="shrink-0 truncate text-sm text-fg">{repository.name}</span>
                    <span className="min-w-0 flex-1 truncate text-right text-xs text-fg-subtle">
                      {repository.repository}
                    </span>
                  </div>
                ))}
              </>
            ) : null
          ) : (
            <>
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
            </>
          )}
        </div>
      )}
    </div>
  )
}
