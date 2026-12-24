import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Check,
  ChevronDown,
  ListPlus,
  LoaderCircle,
  Pencil,
  Play,
  Plus,
  Search,
  Shuffle,
  Trash2,
  X,
} from 'lucide-react'
import { primaryButton, quietButton, sectionLabel } from '../../lib/recipes'
import { Artwork, fieldInput, formatPlaybackTime, smallIconButton } from './focus-ui'
import type { MusicControl } from './MusicPlayer'
import type { AriPlaylist, FocusTrack, MusicService } from './music-types'

const YOUTUBE_LINK = /youtu(\.be|be\.com)\//i
const ROW =
  'flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-1 text-left transition-colors hover:bg-fg/6 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:pointer-events-none disabled:opacity-45'

const keyOf = (track: FocusTrack): string => track.sourceUrl || track.id

/** Search and saved playlists. */
export function MusicLibrary({
  adapter,
  available,
  current,
  onControl,
}: {
  adapter: MusicService
  available: boolean
  current: FocusTrack | null
  onControl: MusicControl
}) {
  const [playlists, setPlaylists] = useState<AriPlaylist[]>([])
  const [query, setQuery] = useState('')
  const [searching, setSearching] = useState(false)
  const [results, setResults] = useState<FocusTrack[] | null>(null)
  const [error, setError] = useState<string | null>(null)
  /** Said once something worked: "Added to Night drives". */
  const [done, setDone] = useState<string | null>(null)
  const [naming, setNaming] = useState(false)
  const [newName, setNewName] = useState('')
  const latest = useRef(0)

  useEffect(() => {
    let cancelled = false
    void adapter.listPlaylists().then(({ playlists: next }) => {
      if (!cancelled) setPlaylists(next ?? [])
    })
    return () => {
      cancelled = true
    }
  }, [adapter])

  const failed = (message: string): void => {
    setDone(null)
    setError(message)
  }
  const worked = (message: string | null = null): void => {
    setError(null)
    setDone(message)
  }
  const keep = useCallback((saved: AriPlaylist): void => {
    setPlaylists((rows) =>
      rows.some((row) => row.id === saved.id)
        ? rows.map((row) => (row.id === saved.id ? saved : row))
        : [...rows, saved],
    )
  }, [])

  const create = async (name: string, tracks?: FocusTrack[]): Promise<void> => {
    const { playlist, error: reason } = await adapter.createPlaylist(name, tracks)
    if (!playlist) return failed(reason ?? 'Could not save the playlist.')
    keep(playlist)
    worked(tracks?.length ? `Saved to ${playlist.name}.` : null)
  }
  const add = async (target: AriPlaylist, track: FocusTrack): Promise<void> => {
    if (target.tracks.some((row) => keyOf(row) === keyOf(track)))
      return failed(`“${track.title}” is already in ${target.name}.`)
    const { playlist, error: reason } = await adapter.updatePlaylist(target.id, [
      ...target.tracks,
      track,
    ])
    if (!playlist) return failed(reason ?? 'Could not add the song.')
    keep(playlist)
    worked(`Added to ${playlist.name}.`)
  }
  const removeTrack = async (target: AriPlaylist, index: number): Promise<void> => {
    const { playlist, error: reason } = await adapter.updatePlaylist(
      target.id,
      target.tracks.filter((_, at) => at !== index),
    )
    if (!playlist) return failed(reason ?? 'Could not remove the song.')
    keep(playlist)
    worked()
  }
  const rename = async (id: string, name: string): Promise<void> => {
    const { playlist, error: reason } = await adapter.renamePlaylist(id, name)
    if (!playlist) return failed(reason ?? 'Could not rename the playlist.')
    keep(playlist)
    worked()
  }
  const remove = async (id: string): Promise<void> => {
    const { ok, error: reason } = await adapter.removePlaylist(id)
    if (!ok) return failed(reason ?? 'Could not delete the playlist.')
    setPlaylists((rows) => rows.filter((row) => row.id !== id))
    worked()
  }

  const find = async (): Promise<void> => {
    const asked = query.trim()
    if (!asked || searching) return
    const run = ++latest.current
    setSearching(true)
    worked()
    setResults(null)
    try {
      if (YOUTUBE_LINK.test(asked)) {
        const found = await adapter.resolveUrl(asked)
        if (run !== latest.current) return
        if (found.kind === 'invalid') failed(found.error)
        else if (found.kind === 'track') setResults([found.track])
        else {
          await create(found.name, found.tracks)
          setQuery('')
        }
      } else {
        const found = await adapter.search(asked.slice(0, 200))
        if (run !== latest.current) return
        if (found.error) failed(found.error)
        else setResults(found.tracks)
      }
    } finally {
      if (run === latest.current) setSearching(false)
    }
  }
  const clear = (): void => {
    latest.current++
    setSearching(false)
    setQuery('')
    setResults(null)
    worked()
  }

  return (
    <>
      <section aria-label="Find music">
        <form
          role="search"
          className="relative"
          onSubmit={(event) => {
            event.preventDefault()
            void find()
          }}
        >
          <span
            aria-hidden="true"
            className="pointer-events-none absolute inset-y-0 left-2.5 flex items-center text-fg-subtle"
          >
            {searching ? (
              <LoaderCircle size={14} className="animate-spin motion-reduce:animate-none" />
            ) : (
              <Search size={14} />
            )}
          </span>
          <input
            value={query}
            disabled={!available}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search songs or paste a YouTube link"
            aria-label="Search songs or paste a YouTube link"
            aria-busy={searching || undefined}
            className={`${fieldInput} w-full !pl-8 !pr-8 disabled:opacity-50`}
          />
          {query !== '' || results !== null ? (
            <button
              type="button"
              aria-label="Clear search"
              onClick={clear}
              className={`${smallIconButton} absolute right-0.5 top-0.5`}
            >
              <X size={13} aria-hidden="true" />
            </button>
          ) : null}
        </form>
        {error !== null ? (
          <div className="mt-2 flex items-center gap-2 text-xs text-fg-muted">
            <p role="alert" className="min-w-0 flex-1">
              {error}
            </p>
            {query.trim() !== '' && results === null ? (
              <button type="button" onClick={() => void find()} className={quietButton}>
                Try again
              </button>
            ) : null}
          </div>
        ) : done !== null ? (
          <p role="status" className="mt-2 flex items-center gap-1.5 text-xs text-fg-muted">
            <Check size={13} aria-hidden="true" className="shrink-0 text-success" />
            <span className="min-w-0 truncate">{done}</span>
          </p>
        ) : null}
        {results !== null ? (
          results.length === 0 ? (
            <p className="mt-2 text-xs text-fg-subtle">No songs found. Try other words.</p>
          ) : (
            <ul aria-label="Search results" className="-mx-1 mt-1.5">
              {results.map((track) => (
                <ResultRow
                  key={track.id}
                  track={track}
                  current={current?.id === track.id}
                  playlists={playlists}
                  onPlay={() => onControl(() => adapter.play(track.id))}
                  onQueue={() => {
                    onControl(() => adapter.queue(track.id))
                    worked('Added to the queue.')
                  }}
                  onAdd={(playlist) => void add(playlist, track)}
                  onAddNew={() => void create(track.title, [track])}
                />
              ))}
            </ul>
          )
        ) : null}
      </section>

      <section aria-label="Playlists" className="mt-3">
        <div className="flex h-7 items-center justify-between">
          <h3 className={sectionLabel}>Playlists</h3>
          <button
            type="button"
            aria-label="New playlist"
            title="New playlist"
            onClick={() => setNaming(true)}
            className={`${smallIconButton} -mr-1`}
          >
            <Plus size={14} aria-hidden="true" />
          </button>
        </div>
        {naming ? (
          <form
            className="flex items-center gap-1.5 pb-1"
            onSubmit={(event) => {
              event.preventDefault()
              const name = newName.trim()
              if (!name) return
              void create(name)
              setNewName('')
              setNaming(false)
            }}
          >
            <input
              autoFocus
              value={newName}
              maxLength={48}
              aria-label="New playlist name"
              placeholder="Playlist name"
              onChange={(event) => setNewName(event.target.value)}
              className={`${fieldInput} flex-1`}
            />
            <button type="submit" disabled={!newName.trim()} className={primaryButton}>
              Create
            </button>
            <button
              type="button"
              aria-label="Cancel new playlist"
              className={smallIconButton}
              onClick={() => {
                setNewName('')
                setNaming(false)
              }}
            >
              <X size={13} aria-hidden="true" />
            </button>
          </form>
        ) : null}
        {playlists.length === 0 ? (
          naming ? null : (
            <p className="text-xs text-fg-subtle">Songs you save are kept here.</p>
          )
        ) : (
          <ul className="-mx-1">
            {playlists.map((playlist) => (
              <PlaylistRow
                key={playlist.id}
                playlist={playlist}
                available={available}
                currentId={current?.id ?? null}
                onPlay={(shuffle, startAt) =>
                  onControl(() => adapter.playPlaylist(playlist.id, shuffle, startAt))
                }
                onRemoveTrack={(index) => void removeTrack(playlist, index)}
                onRename={(name) => void rename(playlist.id, name)}
                onRemove={() => void remove(playlist.id)}
              />
            ))}
          </ul>
        )}
      </section>
    </>
  )
}

function ResultRow({
  track,
  current,
  playlists,
  onPlay,
  onQueue,
  onAdd,
  onAddNew,
}: {
  track: FocusTrack
  current: boolean
  playlists: AriPlaylist[]
  onPlay: () => void
  onQueue: () => void
  onAdd: (playlist: AriPlaylist) => void
  onAddNew: () => void
}) {
  const [picking, setPicking] = useState(false)
  const pick = (action: () => void) => () => {
    setPicking(false)
    action()
  }
  const item =
    'flex h-7 w-full items-center justify-between gap-2 rounded-md px-2 text-left text-xs text-fg-muted transition-colors hover:bg-fg/6 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'
  return (
    <li>
      <div className="flex items-center gap-0.5">
        <button type="button" aria-label={`Play ${track.title}`} onClick={onPlay} className={ROW}>
          <Artwork track={track} className="size-9 rounded-md" />
          <span className="min-w-0 flex-1">
            <span className={`block truncate text-xs ${current ? 'text-accent' : 'text-fg'}`}>
              {track.title}
            </span>
            <span className="block truncate text-[11px] text-fg-subtle">
              {[track.artist, track.durationMs ? formatPlaybackTime(track.durationMs) : '']
                .filter(Boolean)
                .join(' · ')}
            </span>
          </span>
        </button>
        <button
          type="button"
          aria-label={`Add ${track.title} to the queue`}
          title="Add to queue"
          onClick={onQueue}
          className={smallIconButton}
        >
          <ListPlus size={14} aria-hidden="true" />
        </button>
        <button
          type="button"
          aria-label={`Save ${track.title} to a playlist`}
          title="Save to a playlist"
          aria-expanded={picking}
          onClick={() => setPicking((open) => !open)}
          className={smallIconButton}
        >
          <Plus size={14} aria-hidden="true" />
        </button>
      </div>
      {picking ? (
        <div
          role="menu"
          aria-label="Save to a playlist"
          className="mb-1 ml-12 mr-1 max-h-36 overflow-y-auto rounded-lg border border-border p-1"
        >
          {playlists.map((playlist) => (
            <button
              key={playlist.id}
              type="button"
              role="menuitem"
              onClick={pick(() => onAdd(playlist))}
              className={item}
            >
              <span className="truncate">{playlist.name}</span>
              <span className="shrink-0 tabular-nums text-fg-subtle">{playlist.tracks.length}</span>
            </button>
          ))}
          <button type="button" role="menuitem" onClick={pick(onAddNew)} className={item}>
            New playlist with this song
          </button>
        </div>
      ) : null}
    </li>
  )
}

function PlaylistRow({
  playlist,
  available,
  currentId,
  onPlay,
  onRemoveTrack,
  onRename,
  onRemove,
}: {
  playlist: AriPlaylist
  available: boolean
  currentId: string | null
  onPlay: (shuffle?: boolean, startAt?: number) => void
  onRemoveTrack: (index: number) => void
  onRename: (name: string) => void
  onRemove: () => void
}) {
  const [expanded, setExpanded] = useState(false)
  const [editing, setEditing] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [name, setName] = useState(playlist.name)
  const count = playlist.tracks.length
  const playable = available && count > 0

  if (editing)
    return (
      <li>
        <form
          className="flex items-center gap-1 p-1"
          onSubmit={(event) => {
            event.preventDefault()
            if (!name.trim()) return
            onRename(name.trim())
            setEditing(false)
          }}
        >
          <input
            autoFocus
            value={name}
            maxLength={48}
            aria-label={`Rename ${playlist.name}`}
            onChange={(event) => setName(event.target.value)}
            className={`${fieldInput} flex-1`}
          />
          <button type="submit" className={smallIconButton} aria-label="Save name">
            <Check size={14} aria-hidden="true" />
          </button>
          <button
            type="button"
            className={smallIconButton}
            aria-label="Cancel rename"
            onClick={() => {
              setName(playlist.name)
              setEditing(false)
            }}
          >
            <X size={13} aria-hidden="true" />
          </button>
        </form>
      </li>
    )
  if (deleting)
    return (
      <li className="flex h-11 items-center gap-1 px-1 text-xs text-fg">
        <span className="min-w-0 flex-1 truncate">Delete {playlist.name}?</span>
        <button type="button" onClick={() => setDeleting(false)} className={quietButton}>
          Keep
        </button>
        <button
          type="button"
          aria-label={`Confirm delete ${playlist.name}`}
          onClick={onRemove}
          className={`${quietButton} !text-danger`}
        >
          Delete
        </button>
      </li>
    )
  return (
    <li>
      <div className="group/playlist relative flex items-center">
        <button
          type="button"
          aria-label={`Play ${playlist.name}`}
          disabled={!playable}
          onClick={() => onPlay()}
          className={ROW}
        >
          <Artwork track={playlist.tracks[0]} className="size-9 rounded-md" />
          <span className="min-w-0 flex-1">
            <span className="block truncate text-xs text-fg">{playlist.name}</span>
            <span className="block text-[11px] tabular-nums text-fg-subtle">
              {count === 0 ? 'Empty' : `${count} ${count === 1 ? 'song' : 'songs'}`}
            </span>
          </span>
        </button>
        <span className="flex w-0 shrink-0 items-center overflow-hidden focus-within:w-auto group-hover/playlist:w-auto">
          <button
            type="button"
            aria-label={`Shuffle ${playlist.name}`}
            title="Shuffle"
            disabled={!playable}
            onClick={() => onPlay(true)}
            className={smallIconButton}
          >
            <Shuffle size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Rename ${playlist.name}`}
            title="Rename"
            onClick={() => {
              setName(playlist.name)
              setEditing(true)
            }}
            className={smallIconButton}
          >
            <Pencil size={13} aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={`Delete ${playlist.name}`}
            title="Delete"
            onClick={() => setDeleting(true)}
            className={smallIconButton}
          >
            <Trash2 size={13} aria-hidden="true" />
          </button>
        </span>
        <button
          type="button"
          aria-label={`${expanded ? 'Collapse' : 'Expand'} ${playlist.name}`}
          aria-expanded={expanded}
          onClick={() => setExpanded((open) => !open)}
          className={smallIconButton}
        >
          <ChevronDown
            size={14}
            aria-hidden="true"
            className={`transition-transform ${expanded ? '' : '-rotate-90'}`}
          />
        </button>
      </div>
      {expanded ? (
        count === 0 ? (
          <p className="py-1 pl-[3.25rem] text-xs text-fg-subtle">
            Search for a song, then save it here.
          </p>
        ) : (
          <ol className="mb-1 ml-[2.6rem]">
            {playlist.tracks.map((track, index) => (
              <li key={`${keyOf(track)}-${index}`} className="group/track flex items-center">
                <button
                  type="button"
                  aria-label={`Play ${track.title}`}
                  disabled={!available}
                  onClick={() => onPlay(false, index)}
                  className={`${ROW} !gap-2 text-xs`}
                >
                  <Play
                    size={10}
                    fill="currentColor"
                    aria-hidden="true"
                    className={`shrink-0 ${currentId === track.id ? 'text-accent' : 'text-fg-subtle'}`}
                  />
                  <span
                    className={`min-w-0 truncate ${currentId === track.id ? 'text-accent' : 'text-fg-muted'}`}
                  >
                    {track.title}
                  </span>
                </button>
                <button
                  type="button"
                  aria-label={`Remove ${track.title} from ${playlist.name}`}
                  title="Remove"
                  onClick={() => onRemoveTrack(index)}
                  className={`${smallIconButton} opacity-0 focus-visible:opacity-100 group-hover/track:opacity-100`}
                >
                  <X size={12} aria-hidden="true" />
                </button>
              </li>
            ))}
          </ol>
        )
      ) : null}
    </li>
  )
}
