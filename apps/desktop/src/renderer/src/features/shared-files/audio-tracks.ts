import { useCallback, useSyncExternalStore } from 'react'

export interface TrackState {
  playing: boolean
  current: number
  duration: number
  failed: boolean
}

interface Track {
  audio: HTMLAudioElement
  state: TrackState
  listeners: Set<() => void>
}

const IDLE: TrackState = { playing: false, current: 0, duration: Number.NaN, failed: false }
const MAX_TRACKS = 24
/**
 * One element per address, shared by every card and the preview panel that
 * show it, so they never play over each other or disagree about the time.
 */
const tracks = new Map<string, Track>()

function update(track: Track, patch: Partial<TrackState>): void {
  track.state = { ...track.state, ...patch }
  for (const listener of track.listeners) listener()
}

function trackFor(url: string): Track {
  const existing = tracks.get(url)
  if (existing) return existing
  const audio = new Audio()
  audio.preload = 'metadata'
  const track: Track = { audio, state: IDLE, listeners: new Set() }
  audio.addEventListener('loadedmetadata', () => update(track, { duration: audio.duration }))
  audio.addEventListener('durationchange', () => update(track, { duration: audio.duration }))
  audio.addEventListener('timeupdate', () => update(track, { current: audio.currentTime }))
  audio.addEventListener('play', () => update(track, { playing: true, failed: false }))
  audio.addEventListener('pause', () => update(track, { playing: false }))
  audio.addEventListener('ended', () => update(track, { playing: false, current: 0 }))
  audio.addEventListener('error', () => update(track, { playing: false, failed: true }))
  audio.src = url
  tracks.set(url, track)
  if (tracks.size > MAX_TRACKS)
    for (const [key, old] of tracks) {
      if (tracks.size <= MAX_TRACKS) break
      if (old.state.playing || old.listeners.size > 0) continue
      old.audio.removeAttribute('src')
      old.audio.load()
      tracks.delete(key)
    }
  return track
}

function pauseOthers(url: string): void {
  for (const [key, track] of tracks) if (key !== url && !track.audio.paused) track.audio.pause()
}

/** Play, pause and seek one shared audio file. `url` null is an idle player. */
export function useAudioTrack(url: string | null) {
  const state = useSyncExternalStore(
    useCallback(
      (listener: () => void) => {
        if (url === null) return () => undefined
        const track = trackFor(url)
        track.listeners.add(listener)
        return () => track.listeners.delete(listener)
      },
      [url],
    ),
    () => (url === null ? IDLE : (tracks.get(url)?.state ?? IDLE)),
  )
  const toggle = useCallback(() => {
    if (url === null) return
    const { audio } = trackFor(url)
    if (audio.paused) {
      pauseOthers(url)
      void audio.play().catch(() => undefined)
    } else audio.pause()
  }, [url])
  const seek = useCallback(
    (seconds: number) => {
      if (url === null) return
      const track = trackFor(url)
      track.audio.currentTime = seconds
      update(track, { current: seconds })
    },
    [url],
  )
  const stop = useCallback(() => {
    if (url === null) return
    const track = trackFor(url)
    track.audio.pause()
    track.audio.currentTime = 0
    update(track, { current: 0 })
  }, [url])
  return { ...state, toggle, seek, stop }
}
