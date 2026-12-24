import { useEffect, useRef, useState } from 'react'
import {
  LoaderCircle,
  Pause,
  Play,
  Shuffle,
  SkipBack,
  SkipForward,
  Volume2,
  VolumeX,
} from 'lucide-react'
import { Artwork, formatPlaybackTime, smallIconButton } from './focus-ui'
import type { FocusMusicState, MusicService } from './music-types'

const SEEK_COMMIT_MS = 200
/** Long enough for the new position to arrive before the thumb follows it again. */
const SEEK_SETTLE_MS = 300
const DEFAULT_VOLUME = 50

export type MusicControl = (
  action: () => Promise<{ ok: boolean; error?: string }>,
  optimistic?: Partial<FocusMusicState>,
) => void

/** What is playing and its controls, or what to do when nothing is. */
export function MusicPlayer({
  music,
  adapter,
  onControl,
}: {
  music: FocusMusicState
  adapter: MusicService
  onControl: MusicControl
}) {
  if (!music.available)
    return (
      <Resting
        title="Music isn’t available"
        text={music.detail || 'The timer below still works.'}
      />
    )
  if (music.setup === 'running') return <SettingUp progress={music.setupProgress} />
  if (!music.track)
    return (
      <Resting
        title="Nothing playing"
        text={
          music.setup === 'needed'
            ? 'Search for a song to start. The first one takes a little longer while Ari sets up music.'
            : 'Search for a song, or play one of your playlists.'
        }
      />
    )

  const { track, playing, loading } = music
  return (
    <section aria-label="Now playing">
      <div className="flex items-center gap-3">
        <Artwork track={track} className="size-14 rounded-lg" />
        <div className="min-w-0 flex-1">
          <p
            title={track.title}
            className="line-clamp-2 text-[13px] font-medium leading-snug text-fg"
          >
            {track.title}
          </p>
          <p
            className={`mt-0.5 text-xs text-fg-subtle ${music.detail ? 'leading-snug' : 'truncate'}`}
          >
            {music.detail ||
              (loading
                ? 'Loading…'
                : [track.artist, track.station].filter((part) => part.length > 0).join(' · ') ||
                  'YouTube')}
          </p>
        </div>
      </div>
      <SeekBar
        positionMs={music.positionMs ?? 0}
        durationMs={music.durationMs ?? 0}
        onSeek={(next) => onControl(() => adapter.seek(next))}
      />
      <div className="mt-1 flex items-center justify-between">
        <Toggle
          label="Shuffle"
          on={music.shuffle}
          onClick={() => onControl(() => adapter.shuffle(!music.shuffle))}
        >
          <Shuffle size={15} aria-hidden="true" />
        </Toggle>
        <div className="flex items-center gap-2">
          <button
            type="button"
            aria-label="Previous track"
            onClick={() => onControl(() => adapter.previous())}
            className={`${smallIconButton} !size-8 !text-fg`}
          >
            <SkipBack size={16} fill="currentColor" aria-hidden="true" />
          </button>
          <button
            type="button"
            aria-label={playing ? 'Pause' : 'Play'}
            aria-busy={loading || undefined}
            disabled={loading}
            onClick={() =>
              onControl(() => (playing ? adapter.pause() : adapter.play()), { playing: !playing })
            }
            className="grid size-10 place-items-center rounded-full bg-fg text-bg transition-colors hover:bg-fg/90 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            {loading ? (
              <LoaderCircle
                size={18}
                aria-hidden="true"
                className="animate-spin motion-reduce:animate-none"
              />
            ) : playing ? (
              <Pause size={17} fill="currentColor" strokeWidth={0} aria-hidden="true" />
            ) : (
              <Play
                size={17}
                fill="currentColor"
                strokeWidth={0}
                aria-hidden="true"
                className="ml-0.5"
              />
            )}
          </button>
          <button
            type="button"
            aria-label="Next track"
            disabled={!music.hasNext}
            onClick={() => onControl(() => adapter.next())}
            className={`${smallIconButton} !size-8 !text-fg`}
          >
            <SkipForward size={16} fill="currentColor" aria-hidden="true" />
          </button>
        </div>
        <span aria-hidden="true" className="size-7" />
      </div>
      {music.volume !== null ? (
        <Volume
          volume={music.volume}
          onChange={(next) => onControl(() => adapter.setVolume(next))}
        />
      ) : null}
    </section>
  )
}

function Resting({ title, text }: { title: string; text: string }) {
  return (
    <section aria-label="Now playing" className="flex items-center gap-3">
      <Artwork track={null} className="size-14 rounded-lg" />
      <div className="min-w-0 flex-1">
        <p className="text-[13px] font-medium text-fg">{title}</p>
        <p className="mt-0.5 text-xs leading-snug text-fg-subtle">{text}</p>
      </div>
    </section>
  )
}

/** The one-time download of what plays the music. */
function SettingUp({ progress }: { progress: number | null }) {
  const percent = progress === null ? null : Math.round(progress * 100)
  return (
    <section aria-label="Now playing" role="status">
      <p className="flex items-baseline justify-between text-[13px] font-medium text-fg">
        Setting up music…
        {percent !== null ? (
          <span className="text-xs font-normal tabular-nums text-fg-subtle">{percent}%</span>
        ) : null}
      </p>
      <div
        role="progressbar"
        aria-label="Setting up music"
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent ?? undefined}
        className="mt-2 h-1 overflow-hidden rounded-full bg-fg/9"
      >
        <div
          className="h-full rounded-full bg-accent transition-[width] duration-300"
          style={{ width: `${percent ?? 4}%` }}
        />
      </div>
      <p className="mt-2 text-xs text-fg-subtle">
        This happens once. What you asked for comes up right after.
      </p>
    </section>
  )
}

function Toggle({
  label,
  on,
  onClick,
  children,
}: {
  label: string
  on: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      aria-pressed={on}
      title={`${label} ${on ? 'on' : 'off'}`}
      onClick={onClick}
      className={`${smallIconButton} ${on ? 'bg-fg/9 !text-fg' : ''}`}
    >
      {children}
    </button>
  )
}

function SeekBar({
  positionMs,
  durationMs,
  onSeek,
}: {
  positionMs: number
  durationMs: number
  onSeek: (positionMs: number) => void
}) {
  // Held while the thumb is moved, so playback does not pull it back.
  const [draft, setDraft] = useState<number | null>(null)
  const timer = useRef<number | undefined>(undefined)
  useEffect(() => () => window.clearTimeout(timer.current), [])
  const known = durationMs > 0
  const shown = known ? Math.min(durationMs, draft ?? positionMs) : 0
  return (
    <div className="mt-3">
      <input
        type="range"
        min={0}
        max={known ? durationMs : 1}
        step={1000}
        value={shown}
        disabled={!known}
        aria-label={`Playback position ${formatPlaybackTime(shown)} of ${formatPlaybackTime(durationMs)}`}
        style={
          {
            '--ari-focus-progress': `${known ? (shown / durationMs) * 100 : 0}%`,
          } as React.CSSProperties
        }
        onChange={(event) => {
          const next = Number(event.target.value)
          setDraft(next)
          window.clearTimeout(timer.current)
          timer.current = window.setTimeout(() => {
            onSeek(next)
            timer.current = window.setTimeout(() => setDraft(null), SEEK_SETTLE_MS)
          }, SEEK_COMMIT_MS)
        }}
        className="ari-focus-range block h-3 w-full"
      />
      <div className="mt-0.5 flex justify-between text-[11px] tabular-nums text-fg-subtle">
        <span>{formatPlaybackTime(shown)}</span>
        <span>{known ? formatPlaybackTime(durationMs) : '–:––'}</span>
      </div>
    </div>
  )
}

function Volume({ volume, onChange }: { volume: number; onChange: (volume: number) => void }) {
  /** What unmuting goes back to. */
  const loud = useRef(volume > 0 ? volume : DEFAULT_VOLUME)
  if (volume > 0) loud.current = volume
  return (
    <div className="mt-2 flex items-center gap-1.5">
      <button
        type="button"
        aria-label={volume === 0 ? 'Unmute' : 'Mute'}
        onClick={() => onChange(volume === 0 ? loud.current : 0)}
        className={smallIconButton}
      >
        {volume === 0 ? (
          <VolumeX size={15} aria-hidden="true" />
        ) : (
          <Volume2 size={15} aria-hidden="true" />
        )}
      </button>
      <input
        type="range"
        min={0}
        max={100}
        value={volume}
        aria-label={`Volume ${volume}%`}
        style={{ '--ari-focus-progress': `${volume}%` } as React.CSSProperties}
        onChange={(event) => onChange(Number(event.target.value))}
        className="ari-focus-range h-3 w-full"
      />
    </div>
  )
}
