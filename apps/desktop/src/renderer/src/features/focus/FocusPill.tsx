import { useCallback, useEffect, useMemo, useState } from 'react'
import { Music, Timer } from 'lucide-react'
import { Popover } from '@ari/ui/popover'
import { AriMusicAdapter } from './music-adapter'
import { DISCONNECTED_MUSIC } from './music-types'
import type { MusicService } from './music-types'
import { MusicLibrary } from './MusicLibrary'
import { MusicPlayer, type MusicControl } from './MusicPlayer'
import { TimerSection } from './TimerSection'
import { formatTimerRemaining, useFocusTimer } from './focus-timer'
import './focus.css'

const MUSIC_POLL_MS = 15_000

/** Subtle animated equalizer shown only while music is actually playing. */
function EqBars() {
  return (
    <span className="ari-focus-eq text-fg-muted" aria-hidden="true">
      <i />
      <i />
      <i />
      <i />
    </span>
  )
}

/**
 * Compact header pill combining music state and an optional focus timer.
 * Music and timer stay independent services; the pill only renders their
 * combined state. The timer lives in the always-mounted header, so it keeps
 * counting while the popover is closed, across rerenders, navigation, and
 * restarts (absolute `endsAt` persisted to localStorage).
 */
export function FocusPill({ service }: { service?: MusicService }) {
  const adapter = useMemo(() => service ?? new AriMusicAdapter(), [service])
  const [music, setMusic] = useState(DISCONNECTED_MUSIC)
  const [open, setOpen] = useState(false)
  const [notice, setNotice] = useState<string | null>(null)
  const timer = useFocusTimer()
  const timerActive = timer.status === 'running' || timer.status === 'paused'

  const refreshMusic = useCallback(async () => {
    setMusic(await adapter.getState())
  }, [adapter])

  // One snapshot on mount, then live polling only while the popover is
  // open or music is actually playing — never a background poll loop.
  useEffect(() => {
    void refreshMusic()
  }, [refreshMusic])

  // Push updates when the service supports them; otherwise poll getState
  // while the popover is open or music is playing — never a background loop.
  useEffect(() => {
    if (typeof adapter.subscribe === 'function') {
      return adapter.subscribe((next) => setMusic(next))
    }
    if (!open && !music.playing) return
    const id = window.setInterval(() => {
      void refreshMusic()
    }, MUSIC_POLL_MS)
    return () => window.clearInterval(id)
  }, [adapter, open, music.playing, refreshMusic])

  useEffect(() => {
    if (open) {
      setNotice(null)
      void refreshMusic()
    }
  }, [open, refreshMusic])

  const runControl = useCallback<MusicControl>(
    (action, optimistic) => {
      if (optimistic) setMusic((current) => ({ ...current, ...optimistic }))
      void action().then((result) => {
        // No reason given: a newer choice replaced this one.
        setNotice(result.ok ? null : (result.error ?? null))
        void refreshMusic()
      })
    },
    [refreshMusic],
  )

  const pillLabel = timerActive
    ? `Focus timer ${timer.name}, ${formatTimerRemaining(timer.remainingMs)} remaining${timer.status === 'paused' ? ', paused' : ''}${music.playing ? ', music playing' : ''}`
    : music.playing
      ? `Music playing${music.track ? `: ${music.track.title}${music.track.artist ? ` by ${music.track.artist}` : ''}` : ''}`
      : 'Focus: music and timer'

  return (
    <div className="shrink-0" style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}>
      <Popover open={open} onOpenChange={setOpen}>
        <Popover.Trigger
          aria-label={pillLabel}
          title={pillLabel}
          className="flex h-7 min-w-7 max-w-36 items-center justify-center gap-1.5 rounded-md px-1.5 text-[12.5px] text-fg-subtle transition-colors hover:bg-fg/6 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
        >
          {timerActive ? (
            <>
              <Timer size={16} strokeWidth={1.7} aria-hidden="true" className="shrink-0" />
              <span className="truncate tabular-nums text-fg">
                {formatTimerRemaining(timer.remainingMs)}
              </span>
              {music.playing ? <EqBars /> : null}
            </>
          ) : music.playing ? (
            <>
              <Music size={16} strokeWidth={1.7} aria-hidden="true" className="shrink-0" />
              <EqBars />
            </>
          ) : (
            <Music size={16} strokeWidth={1.7} aria-hidden="true" className="shrink-0" />
          )}
        </Popover.Trigger>
        <Popover.Content
          side="top"
          align="end"
          aria-label="Focus"
          className="w-80 max-h-[min(72vh,32rem)] max-w-[calc(100vw-24px)] overflow-y-auto !p-3"
        >
          <MusicPlayer music={music} adapter={adapter} onControl={runControl} />
          {notice !== null && notice !== music.detail ? (
            <p role="status" className="mt-2 text-xs text-fg-muted">
              {notice}
            </p>
          ) : null}
          <div className="mt-3 border-t border-border pt-3">
            <MusicLibrary
              adapter={adapter}
              available={music.available}
              current={music.track}
              onControl={runControl}
            />
          </div>
          <div className="mt-3 border-t border-border pt-3">
            <TimerSection timer={timer} />
          </div>
        </Popover.Content>
      </Popover>
    </div>
  )
}
