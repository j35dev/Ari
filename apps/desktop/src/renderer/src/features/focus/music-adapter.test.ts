import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { FocusTrack } from '@ari/contracts/rpc'
import type { EngineAudioElement } from './ari-music-engine'
import { AriMusicAdapter, clipPlaylistName } from './music-adapter'
import { DISCONNECTED_MUSIC } from './music-types'

const { invoke } = vi.hoisted(() => ({ invoke: vi.fn() }))
vi.mock('../../lib/rpc', () => ({ rpc: { invoke } }))

const TRACK: FocusTrack = {
  id: 'https://www.youtube.com/watch?v=abc',
  title: 'Nightcall',
  artist: 'Kavinsky',
  station: '',
  sourceUrl: 'https://www.youtube.com/watch?v=abc',
}

class FakeAudio implements EngineAudioElement {
  src = ''
  currentTime = 0
  duration = 213
  volume = 0.5
  paused = true
  readonly #listeners = new Map<string, Set<() => void>>()

  play(): Promise<void> {
    this.paused = false
    this.fire('play')
    return Promise.resolve()
  }

  pause(): void {
    this.paused = true
    this.fire('pause')
  }

  addEventListener(type: string, listener: () => void): void {
    let set = this.#listeners.get(type)
    if (!set) {
      set = new Set()
      this.#listeners.set(type, set)
    }
    set.add(listener)
  }

  removeEventListener(type: string, listener: () => void): void {
    this.#listeners.get(type)?.delete(listener)
  }

  fire(type: string): void {
    for (const listener of this.#listeners.get(type) ?? []) listener()
  }
}

function runtime(state = 'ready', detail = '') {
  invoke.mockImplementation(async (method: string) => {
    if (method === 'focus.music.runtime') return { state, detail }
    if (method === 'focus.music.stream') return { url: `stream:${TRACK.id}` }
    if (method === 'focus.playlists.list') return { playlists: [] }
    return { ok: true }
  })
}

function setup() {
  const audio = new FakeAudio()
  const real = new AriMusicAdapter(undefined, () => audio)
  return { audio, adapter: real }
}

beforeEach(() => {
  localStorage.clear()
})

describe('AriMusicAdapter', () => {
  it('clips long playlist names', () => {
    expect(clipPlaylistName('  Abend  ')).toBe('Abend')
    expect(clipPlaylistName('x'.repeat(60))).toHaveLength(48)
    expect(clipPlaylistName('   ')).toBe('Playlist')
  })

  it('maps engine plus runtime state, degrading on IPC failure', async () => {
    runtime()
    const { adapter } = setup()
    await adapter.play(TRACK.id)
    const state = await adapter.getState()
    expect(state).toMatchObject({
      available: true,
      playing: true,
      track: { id: TRACK.id },
      volume: 50,
      supportsSearch: true,
      supportsVolume: true,
    })

    invoke.mockRejectedValueOnce(new Error('ipc down'))
    await expect(new AriMusicAdapter().getState()).resolves.toEqual(DISCONNECTED_MUSIC)
  })

  it('stays usable before the helper was ever downloaded', async () => {
    runtime('missing')
    const { adapter } = setup()
    expect(await adapter.getState()).toMatchObject({ available: true, setup: 'needed', detail: '' })
  })

  it('is unavailable only where music cannot run', async () => {
    runtime('unavailable', 'Music is unavailable on this device.')
    const { adapter } = setup()
    expect(await adapter.getState()).toMatchObject({
      available: false,
      detail: 'Music is unavailable on this device.',
    })
  })

  it('follows the first download while a search waits on it', async () => {
    let state = { state: 'missing', detail: '', progress: null as number | null }
    let finish!: (value: unknown) => void
    invoke.mockImplementation((method: string) => {
      if (method === 'focus.music.runtime') return Promise.resolve(state)
      return new Promise((resolve) => {
        finish = resolve
      })
    })
    const { adapter } = setup()
    const seen: [string, number | null][] = []
    adapter.subscribe((next) => seen.push([next.setup, next.setupProgress]))
    const searching = adapter.search('nightcall')
    state = { state: 'downloading', detail: '', progress: 0.4 }
    await vi.waitFor(() => expect(seen).toContainEqual(['running', 0.4]), 3000)
    state = { state: 'ready', detail: '', progress: null }
    finish({ tracks: [TRACK] })
    expect(await searching).toEqual({ tracks: [TRACK] })
    expect(seen.at(-1)).toEqual(['done', null])
  })

  it('stops asking about the helper once it is ready', async () => {
    runtime()
    const { audio, adapter } = setup()
    await adapter.play(TRACK.id)
    invoke.mockClear()
    for (let i = 0; i < 5; i++) audio.fire('timeupdate')
    await adapter.getState()
    expect(invoke).not.toHaveBeenCalled()
  })

  it('remembers the volume', async () => {
    runtime()
    await setup().adapter.setVolume(20)
    expect(await setup().adapter.getState()).toMatchObject({ volume: 20 })
  })

  it('plays a resolved track through the stream RPC', async () => {
    runtime()
    const { audio, adapter } = setup()
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.music.resolve') return { kind: 'track', track: TRACK }
      if (method === 'focus.music.stream') return { url: 'https://cdn/audio.m4a' }
      return { ok: true }
    })
    expect(await adapter.resolveUrl(TRACK.id)).toMatchObject({ kind: 'track' })
    expect(await adapter.play(TRACK.id)).toEqual({ ok: true })
    expect(audio.src).toBe('https://cdn/audio.m4a')
    expect((await adapter.getState()).playing).toBe(true)
    expect(await adapter.play()).toEqual({ ok: true })
    await adapter.pause()
    expect((await adapter.getState()).playing).toBe(false)
  })

  it('caches stream URLs per track', async () => {
    runtime()
    const { adapter } = setup()
    let streams = 0
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.music.stream') {
        streams++
        return { url: 'https://cdn/audio.m4a' }
      }
      return { ok: true }
    })
    await adapter.play(TRACK.id)
    await adapter.play(TRACK.id)
    expect(streams).toBe(1)
  })

  it('re-resolves stream URLs on refresh for expired playback', async () => {
    runtime()
    const { adapter } = setup()
    let streams = 0
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.music.stream') {
        streams++
        return { url: `https://cdn/audio-${streams}.m4a` }
      }
      return { ok: true }
    })
    expect(await adapter.streamUrl(TRACK)).toBe('https://cdn/audio-1.m4a')
    expect(await adapter.streamUrl(TRACK, true)).toBe('https://cdn/audio-2.m4a')
    expect(streams).toBe(2)
  })

  it('reports unplayable tracks as data', async () => {
    runtime()
    const { adapter } = setup()
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.music.stream')
        return { url: null, error: "This track can't be played." }
      return { ok: true }
    })
    expect(await adapter.play(TRACK.id)).toEqual({
      ok: false,
      error: "This track can't be played.",
    })
    // The failed track stays queued, so resume retries instead of idling.
    expect(await adapter.play()).toEqual({ ok: false, error: "This track can't be played." })
  })

  it('plays saved playlists through the engine queue', async () => {
    runtime()
    const { adapter } = setup()
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.playlists.get') {
        return { playlist: { id: 'fpl_1', name: 'Mix', tracks: [TRACK] } }
      }
      if (method === 'focus.music.stream') return { url: 'https://cdn/audio.m4a' }
      return { ok: true }
    })
    expect(await adapter.playPlaylist('fpl_1')).toEqual({ ok: true })
    expect((await adapter.getState()).track?.id).toBe(TRACK.id)
  })

  it('plays a playlist on from the chosen song', async () => {
    const second = { ...TRACK, id: 'second', sourceUrl: 'second' }
    invoke.mockImplementation(async (method: string) => {
      if (method === 'focus.music.runtime') return { state: 'ready', detail: '' }
      if (method === 'focus.playlists.get') {
        return { playlist: { id: 'fpl_1', name: 'Mix', tracks: [TRACK, second, TRACK] } }
      }
      return { url: 'https://cdn/audio.m4a' }
    })
    const { adapter } = setup()
    await adapter.playPlaylist('fpl_1', false, 1)
    expect(await adapter.getState()).toMatchObject({ track: { id: 'second' }, hasNext: true })
  })

  it('pushes mapped states to subscribers', async () => {
    runtime()
    const { adapter } = setup()
    const states: boolean[] = []
    const unsubscribe = adapter.subscribe((state) => states.push(state.playing))
    await adapter.play(TRACK.id)
    await adapter.pause()
    unsubscribe()
    expect(states[0]).toBe(false)
    expect(states).toContain(true)
  })
})
