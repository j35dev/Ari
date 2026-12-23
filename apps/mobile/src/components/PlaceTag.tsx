import type { ReactNode } from 'react'
import type { Place } from '../lib/places'

/** A project's small label: its emoji when it has one, then its name. */
export function PlaceTag({ place }: { place: Place }): ReactNode {
  return (
    <span className="inline-flex min-w-0 items-center gap-1">
      {place.emoji !== null && (
        <span aria-hidden className="shrink-0 text-[0.92em]">
          {place.emoji}
        </span>
      )}
      <span className="truncate">{place.label}</span>
    </span>
  )
}
