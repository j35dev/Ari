import { useEffect, useState, type FormEvent } from 'react'
import { ArrowLeft, ArrowRight, ChevronDown, FolderOpen, Plus, UsersRound } from 'lucide-react'
import type { RoomLink, RoomView } from '@ari/contracts/rooms'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'
import { RoomContent } from './RoomContent'
import { roomError } from './room-presentation'
import './rooms.css'

type Project = RpcResults['project.list'][number]
const CURRENT_ROOM = 'ari.rooms.selected'
const DOWNLOAD = 'download'

interface Props {
  projects: Project[]
  onClose: () => void
  onOpenSettings: () => void
  onOpenSession: (id: string) => void
  onAddProject?: () => void
  onProjectsChanged?: () => void
  onOpenCheckout?: (path: string, name: string) => Promise<void>
}

export function RoomsWorkspace({
  projects,
  onClose,
  onOpenSettings,
  onOpenSession,
  onAddProject,
  onProjectsChanged,
  onOpenCheckout,
}: Props) {
  const [links, setLinks] = useState<RoomLink[] | null>(null)
  const [selection, setSelection] = useState('')
  const [seed, setSeed] = useState<RoomView | null>(null)
  const [error, setError] = useState('')

  function select(id: string) {
    setSelection(id)
    try {
      sessionStorage.setItem(CURRENT_ROOM, id)
    } catch {
      /* Optional navigation preference. */
    }
  }

  useEffect(() => {
    let alive = true
    void rpc.invoke('rooms.list').then(
      (rows) => {
        if (!alive) return
        setLinks(rows)
        try {
          const previous = sessionStorage.getItem(CURRENT_ROOM)
          setSelection(
            previous === '' || rows.some((room) => room.id === previous)
              ? (previous ?? '')
              : (rows[0]?.id ?? ''),
          )
        } catch {
          setSelection(rows[0]?.id ?? '')
        }
      },
      (reason: unknown) => {
        if (alive) setError(roomError(reason))
      },
    )
    return () => {
      alive = false
    }
  }, [])

  const selected = links?.find((link) => link.id === selection)
  return (
    <section className="rooms-workspace" aria-label="Rooms">
      <header className="rooms-toolbar">
        <button
          type="button"
          className="room-icon"
          aria-label="Back to workspace"
          title="Back to workspace"
          onClick={onClose}
        >
          <ArrowLeft size={17} />
        </button>
        <span className="rooms-toolbar-label">
          <UsersRound size={15} /> Rooms
        </span>
        {!!links?.length && (
          <div className="room-switcher">
            <select
              aria-label="Switch room"
              value={selection}
              onChange={(e) => select(e.target.value)}
            >
              <option value="">Room setup</option>
              {links.map((link) => (
                <option key={link.id} value={link.id}>
                  {link.title}
                </option>
              ))}
            </select>
            <ChevronDown size={13} aria-hidden />
          </div>
        )}
        {selected && (
          <button
            type="button"
            className="room-button rooms-toolbar-new"
            onClick={() => select('')}
          >
            <Plus size={15} /> New or join
          </button>
        )}
      </header>
      {error && (
        <div className="room-notice" role="alert">
          {error}
        </div>
      )}
      {!links && !error && (
        <div className="room-loading" role="status">
          <span />
          <span />
          <span />
          <p>Opening Rooms…</p>
        </div>
      )}
      {links && !selected && (
        <RoomEntry
          projects={projects}
          onAddProject={onAddProject}
          onReady={(view) => {
            onProjectsChanged?.()
            setLinks((current) => [
              ...(current ?? []).filter((link) => link.id !== view.link.id),
              view.link,
            ])
            setSeed(view)
            select(view.link.id)
          }}
        />
      )}
      {selected && (
        <RoomContent
          key={selected.id}
          link={selected}
          seed={seed?.link.id === selected.id ? seed : null}
          onOpenSession={onOpenSession}
          onOpenSettings={onOpenSettings}
          onOpenCheckout={onOpenCheckout}
          onLeave={() => {
            const remaining = links?.filter((link) => link.id !== selected.id) ?? []
            setLinks(remaining)
            setSeed(null)
            select(remaining[0]?.id ?? '')
          }}
        />
      )}
    </section>
  )
}

function RoomEntry({
  projects,
  onAddProject,
  onReady,
}: {
  projects: Project[]
  onAddProject?: (() => void) | undefined
  onReady: (view: RoomView) => void
}) {
  const available = projects.filter((project) => project.status === 'ok')
  const [mode, setMode] = useState<'host' | 'join'>('host')
  const [projectId, setProjectId] = useState('')
  const [name, setName] = useState('')
  const [title, setTitle] = useState('')
  const [invite, setInvite] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const fallback = mode === 'join' ? DOWNLOAD : ''
  const project =
    mode === 'join' && projectId === DOWNLOAD
      ? DOWNLOAD
      : (available.find((entry) => entry.id === projectId)?.id ?? available[0]?.id ?? fallback)

  async function submit(e: FormEvent) {
    e.preventDefault()
    if (busy) return
    setBusy(true)
    setError('')
    try {
      onReady(
        mode === 'host'
          ? await rpc.invoke('rooms.create', { projectId: project, title, name })
          : await rpc.invoke('rooms.join', {
              ...(project === DOWNLOAD ? {} : { projectId: project }),
              invite,
              name,
            }),
      )
    } catch (reason) {
      setError(roomError(reason))
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="rooms-entry">
      <div className="room-entry-intro">
        <span className="room-entry-mark">
          <UsersRound size={26} strokeWidth={1.5} />
        </span>
        <h1>Build together</h1>
        <p>
          Bring your agents into one room to divide work, review drafts, and share an accepted
          project revision.
        </p>
      </div>
      <div className="room-entry-fields">
        <nav className="room-tabs" aria-label="Room setup">
          <button
            type="button"
            aria-pressed={mode === 'host'}
            disabled={busy}
            onClick={() => {
              setMode('host')
              setError('')
            }}
          >
            Host a room
          </button>
          <button
            type="button"
            aria-pressed={mode === 'join'}
            disabled={busy}
            onClick={() => {
              setMode('join')
              setError('')
            }}
          >
            Join a room
          </button>
        </nav>
        <form
          className="room-form"
          onSubmit={(e) => {
            void submit(e)
          }}
        >
          <label>
            Display name
            <input
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="Your name"
              autoComplete="nickname"
              maxLength={100}
              required
            />
          </label>
          {mode === 'host' ? (
            <label>
              Room name
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Checkout release"
                maxLength={100}
                required
              />
            </label>
          ) : (
            <label>
              Room invite
              <input
                value={invite}
                onChange={(e) => setInvite(e.target.value)}
                placeholder="Paste the invite from Ari"
                required
              />
            </label>
          )}
          <label>
            Local project
            <select value={project} onChange={(e) => setProjectId(e.target.value)} required>
              {!available.length && mode === 'host' && (
                <option value="">Choose a Git project</option>
              )}
              {mode === 'join' && <option value={DOWNLOAD}>Download starting revision</option>}
              {available.map((entry) => (
                <option key={entry.id} value={entry.id}>
                  {entry.name}
                </option>
              ))}
            </select>
          </label>
          {onAddProject && (
            <button className="room-button room-quiet" type="button" onClick={onAddProject}>
              <FolderOpen size={14} /> Open a project
            </button>
          )}
          <p className="room-muted">
            {mode === 'host'
              ? 'The room starts at your project’s current commit. Guests connect through Ari’s Tailscale address.'
              : project === DOWNLOAD
                ? 'Ari will open a new local project with the room’s starting revision.'
                : 'Choose a checkout containing the host’s starting commit.'}
          </p>
          {error && (
            <p className="room-notice" role="alert">
              {error}
            </p>
          )}
          <button
            type="submit"
            className="room-button room-primary"
            disabled={
              busy || !project || !name.trim() || !(mode === 'host' ? title.trim() : invite.trim())
            }
          >
            {busy ? 'Connecting…' : mode === 'host' ? 'Create room' : 'Join room'}
            <ArrowRight size={15} />
          </button>
        </form>
      </div>
    </div>
  )
}
