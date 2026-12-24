import type {
  AriPlaylist,
  FocusMusicState,
  FocusTrack,
  FocusUrlResolve,
  RpcResults,
} from '@ari/contracts/rpc'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { AriMusicEngine, StreamError, type EngineAudioElement } from './ari-music-engine'
import { DISCONNECTED_MUSIC, type MusicService } from './music-types'

const log = createLogger('ui:focus-music')

/** RPC `focus.playlists.create` rejects names over 48 chars (YouTube titles often are). */
const PLAYLIST_NAME_MAX = 48

const VOLUME_KEY = 'ari.focus.volume'
const SETUP_POLL_MS = 400
const UNREACHABLE = 'Music isn’t responding. Try again.'

type RuntimeStatus = RpcResults['focus.music.runtime']

function savedVolume(): number | undefined {
  const saved = Number(localStorage.getItem(VOLUME_KEY) ?? Number.NaN)
  return Number.isFinite(saved) && saved >= 0 && saved <= 100 ? saved : undefined
}

export function clipPlaylistName(name: string): string {
  const trimmed = name.trim().slice(0, PLAYLIST_NAME_MAX)
  return trimmed.length > 0 ? trimmed : 'Playlist'
}

function synthesizeTrack(id: string): FocusTrack {
  return { id, title: id, artist: '', station: '', sourceUrl: id }
}

/**
 * Ari music backend behind {@link MusicService}. Playback runs locally in the
 * engine (HTMLAudio over direct stream URLs); the main process only resolves
 * metadata, stream URLs, and saved playlists over RPC. Any IPC failure
 * degrades to a disconnected snapshot — never a throw — so the pill and the
 * rest of the ADE keep working when music is not ready.
 */
export class AriMusicAdapter implements MusicService {
  readonly #engine: AriMusicEngine
  /** Metadata by track id so queue/play can replay full records. */
  readonly #tracks = new Map<string, FocusTrack>()
  readonly #streams = new Map<string, string>()
  readonly #listeners = new Set<(state: FocusMusicState) => void>()
  /** Last known helper state; null until the first check. */
  #runtime: RuntimeStatus | null = null

  constructor(engine?: AriMusicEngine, createAudio?: () => EngineAudioElement) {
    this.#engine =
      engine ??
      new AriMusicEngine({
        createAudio,
        initialVolume: savedVolume(),
        resolveStream: (track, options) => this.streamUrl(track, options?.refresh === true),
      })
  }

  /** Asks once more unless the helper is known to be in place. */
  async #checkRuntime(): Promise<void> {
    if (this.#runtime?.state === 'ready') return
    let next: RuntimeStatus | null = null
    try {
      next = await rpc.invoke('focus.music.runtime')
    } catch (error) {
      log.warn('music runtime failed', error)
    }
    const before = this.#runtime
    this.#runtime = next
    if (before?.state === next?.state && before?.progress === next?.progress) return
    const state = this.#state()
    for (const listener of this.#listeners) listener(state)
  }

  /**
   * Runs a call that needs the helper. The first one downloads it, so the
   * download's progress is followed until the call is back.
   */
  async #withHelper<T>(call: () => Promise<T>): Promise<T> {
    if (this.#runtime?.state === 'ready') return call()
    const timer = setInterval(() => void this.#checkRuntime(), SETUP_POLL_MS)
    try {
      return await call()
    } finally {
      clearInterval(timer)
      await this.#checkRuntime()
    }
  }

  async streamUrl(track: FocusTrack, refresh = false): Promise<string> {
    if (refresh) this.#streams.delete(track.id)
    const cached = this.#streams.get(track.id)
    if (cached) return cached
    const result = await this.#withHelper(() =>
      rpc.invoke('focus.music.stream', { trackId: track.sourceUrl || track.id }),
    )
    if (!result.url) throw new StreamError(result.error ?? "This track can't be played.")
    this.#streams.set(track.id, result.url)
    return result.url
  }

  #remember(tracks: FocusTrack[]): void {
    for (const track of tracks) this.#tracks.set(track.id, track)
  }

  #trackFor(id: string): FocusTrack {
    return this.#tracks.get(id) ?? synthesizeTrack(id)
  }

  subscribe(listener: (state: FocusMusicState) => void): () => void {
    this.#listeners.add(listener)
    const stop = this.#engine.subscribe(() => listener(this.#state()))
    return () => {
      this.#listeners.delete(listener)
      stop()
    }
  }

  async getState(): Promise<FocusMusicState> {
    await this.#checkRuntime()
    return this.#state()
  }

  #state(): FocusMusicState {
    const runtime = this.#runtime
    if (!runtime || runtime.state === 'unavailable') {
      return { ...DISCONNECTED_MUSIC, detail: runtime?.detail ?? '' }
    }
    const snapshot = this.#engine.getSnapshot()
    return {
      ...snapshot,
      available: true,
      supportsSearch: true,
      supportsVolume: true,
      setup:
        runtime.state === 'ready' ? 'done' : runtime.state === 'missing' ? 'needed' : 'running',
      setupProgress: runtime.progress ?? null,
    }
  }

  async play(trackId?: string): Promise<{ ok: boolean; error?: string }> {
    try {
      const result =
        trackId === undefined
          ? await this.#engine.play()
          : await this.#engine.playTrack(this.#trackFor(trackId))
      return result.ok ? { ok: true } : { ok: false, error: result.error }
    } catch (error) {
      log.warn('music play failed', error)
      return { ok: false, error: UNREACHABLE }
    }
  }

  pause(): Promise<{ ok: boolean; error?: string }> {
    try {
      this.#engine.pause()
      return Promise.resolve({ ok: true })
    } catch (error) {
      log.warn('music pause failed', error)
      return Promise.resolve({ ok: false, error: UNREACHABLE })
    }
  }

  async next(): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await this.#engine.next()
      return result.ok ? { ok: true } : { ok: false, error: result.error }
    } catch (error) {
      log.warn('music next failed', error)
      return { ok: false, error: UNREACHABLE }
    }
  }

  async previous(): Promise<{ ok: boolean; error?: string }> {
    try {
      const result = await this.#engine.previous()
      return result.ok ? { ok: true } : { ok: false, error: result.error }
    } catch (error) {
      log.warn('music previous failed', error)
      return { ok: false, error: UNREACHABLE }
    }
  }

  async search(query: string): Promise<{ tracks: FocusTrack[]; error?: string }> {
    try {
      const result = await this.#withHelper(() => rpc.invoke('focus.music.search', { query }))
      if (result.error) return { tracks: [], error: result.error }
      this.#remember(result.tracks)
      return { tracks: result.tracks }
    } catch (error) {
      log.warn('music search failed', error)
      return { tracks: [], error: UNREACHABLE }
    }
  }

  /** No radio backend ships with Ari; the UI renders saved content instead. */
  browse(): Promise<{ tracks: FocusTrack[]; error?: string }> {
    return Promise.resolve({ tracks: [] })
  }

  setVolume(volume: number): Promise<{ ok: boolean; error?: string }> {
    try {
      this.#engine.setVolume(volume)
      localStorage.setItem(VOLUME_KEY, String(this.#engine.getSnapshot().volume))
      return Promise.resolve({ ok: true })
    } catch (error) {
      log.warn('music volume failed', error)
      return Promise.resolve({ ok: false, error: UNREACHABLE })
    }
  }

  seek(positionMs: number): Promise<{ ok: boolean; error?: string }> {
    try {
      this.#engine.seek(positionMs)
      return Promise.resolve({ ok: true })
    } catch (error) {
      log.warn('music seek failed', error)
      return Promise.resolve({ ok: false, error: UNREACHABLE })
    }
  }

  shuffle(enabled: boolean): Promise<{ ok: boolean; error?: string }> {
    try {
      this.#engine.setShuffle(enabled)
      return Promise.resolve({ ok: true })
    } catch (error) {
      log.warn('music shuffle failed', error)
      return Promise.resolve({ ok: false, error: UNREACHABLE })
    }
  }

  queue(trackId: string): Promise<{ ok: boolean; error?: string }> {
    try {
      this.#engine.queueTrack(this.#trackFor(trackId))
      return Promise.resolve({ ok: true })
    } catch (error) {
      log.warn('music queue failed', error)
      return Promise.resolve({ ok: false, error: UNREACHABLE })
    }
  }

  async resolveUrl(url: string): Promise<FocusUrlResolve> {
    try {
      const resolved = await this.#withHelper(() => rpc.invoke('focus.music.resolve', { url }))
      if (resolved.kind === 'track') this.#remember([resolved.track])
      if (resolved.kind === 'playlist') this.#remember(resolved.tracks)
      return resolved
    } catch (error) {
      log.warn('music resolve failed', error)
      return { kind: 'invalid', error: UNREACHABLE }
    }
  }

  async listPlaylists(): Promise<{ playlists: AriPlaylist[] }> {
    try {
      return await rpc.invoke('focus.playlists.list')
    } catch (error) {
      log.warn('playlists list failed', error)
      return { playlists: [] }
    }
  }

  async createPlaylist(
    name: string,
    tracks?: FocusTrack[],
  ): Promise<{ playlist: AriPlaylist | null; error?: string }> {
    try {
      return await rpc.invoke('focus.playlists.create', { name: clipPlaylistName(name), tracks })
    } catch (error) {
      log.warn('playlists create failed', error)
      return { playlist: null, error: 'Playlists are unavailable right now.' }
    }
  }

  async renamePlaylist(
    id: string,
    name: string,
  ): Promise<{ playlist: AriPlaylist | null; error?: string }> {
    try {
      return await rpc.invoke('focus.playlists.rename', { id, name: clipPlaylistName(name) })
    } catch (error) {
      log.warn('playlists rename failed', error)
      return { playlist: null, error: 'Playlists are unavailable right now.' }
    }
  }

  async removePlaylist(id: string): Promise<{ ok: boolean; error?: string }> {
    try {
      return await rpc.invoke('focus.playlists.remove', { id })
    } catch (error) {
      log.warn('playlists remove failed', error)
      return { ok: false, error: 'Playlists are unavailable right now.' }
    }
  }

  async updatePlaylist(
    id: string,
    tracks: FocusTrack[],
  ): Promise<{ playlist: AriPlaylist | null; error?: string }> {
    try {
      return await rpc.invoke('focus.playlists.update', { id, tracks })
    } catch (error) {
      log.warn('playlists update failed', error)
      return { playlist: null, error: 'Playlists are unavailable right now.' }
    }
  }

  async playPlaylist(
    id: string,
    shuffle?: boolean,
    startAt?: number,
  ): Promise<{ ok: boolean; error?: string }> {
    try {
      const { playlist } = await rpc.invoke('focus.playlists.get', { id })
      if (!playlist || playlist.tracks.length === 0) {
        return { ok: false, error: 'Nothing to play.' }
      }
      this.#remember(playlist.tracks)
      const result = await this.#engine.setQueue(playlist.tracks, {
        shuffle,
        startAt,
        autoplay: true,
      })
      return result.ok ? { ok: true } : { ok: false, error: result.error }
    } catch (error) {
      log.warn('playlists play failed', error)
      return { ok: false, error: 'Playlists are unavailable right now.' }
    }
  }
}
