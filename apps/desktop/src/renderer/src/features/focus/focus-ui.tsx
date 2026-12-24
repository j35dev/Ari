import { useState } from 'react'
import { Music } from 'lucide-react'
import type { FocusTrack } from './music-types'

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

/** Icon-only control inside the popover. */
export const smallIconButton = `inline-flex size-7 shrink-0 items-center justify-center rounded-lg text-fg-subtle transition-colors hover:bg-fg/6 hover:text-fg disabled:pointer-events-none disabled:opacity-35 ${FOCUS}`

export const fieldInput =
  'h-8 min-w-0 rounded-lg border border-border bg-surface-1 px-2.5 text-[13px] text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none'

/** "3:07", or "1:02:45" for a long mix. */
export function formatPlaybackTime(ms: number): string {
  const total = Math.max(0, Math.floor(ms / 1000))
  const hours = Math.floor(total / 3600)
  const minutes = Math.floor((total % 3600) / 60)
  const seconds = String(total % 60).padStart(2, '0')
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${seconds}`
    : `${minutes}:${seconds}`
}

/** The video's cover, always from YouTube's own image host; null for anything else. */
export function artworkFor(track: Pick<FocusTrack, 'id' | 'sourceUrl'>): string | null {
  const id = /(?:[?&]v=|youtu\.be\/|\/shorts\/)([\w-]{11})(?![\w-])/.exec(
    track.sourceUrl || track.id,
  )?.[1]
  return id ? `https://i.ytimg.com/vi/${id}/mqdefault.jpg` : null
}

/** A track's cover, or a note where there is none. */
export function Artwork({
  track,
  className,
}: {
  track: Pick<FocusTrack, 'id' | 'sourceUrl'> | null | undefined
  className: string
}) {
  const src = track ? artworkFor(track) : null
  const [failed, setFailed] = useState<string | null>(null)
  return (
    <span
      aria-hidden="true"
      className={`relative grid shrink-0 place-items-center overflow-hidden bg-fg/6 text-fg-subtle ${className}`}
    >
      {src !== null && failed !== src ? (
        <img
          src={src}
          alt=""
          draggable={false}
          onError={() => setFailed(src)}
          className="absolute inset-0 size-full object-cover"
        />
      ) : (
        <Music size={14} strokeWidth={1.7} />
      )}
    </span>
  )
}
