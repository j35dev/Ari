import type { ReactNode } from 'react'
import { ARI_MARK_FOLD_PATH, ARI_MARK_PATH, ARI_MARK_VIEWBOX } from '@ari/ui/brand/ari-mark'

/**
 * The folded "A", from the same geometry the app icon is rendered from, so the
 * mark inside the app is the one on the home screen.
 */
export function AriMark({
  size = 22,
  className,
  fold = size >= 40,
}: {
  /** Width in pixels; the height follows the mark's own proportions. */
  size?: number
  className?: string
  /** The tucked leg's faint tint, which only reads at larger sizes. */
  fold?: boolean
}): ReactNode {
  const { width, height } = ARI_MARK_VIEWBOX
  return (
    <svg
      width={size}
      height={(size * height) / width}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      focusable="false"
      className={className}
    >
      <path d={ARI_MARK_PATH} fill="currentColor" />
      {fold && (
        <>
          <clipPath id="ari-mark-clip">
            <path d={ARI_MARK_PATH} />
          </clipPath>
          <path
            d={ARI_MARK_FOLD_PATH}
            fill="var(--ari-bg)"
            fillOpacity={0.16}
            clipPath="url(#ari-mark-clip)"
          />
        </>
      )}
    </svg>
  )
}

/** The mark beside the wordmark, as the header of the home screen and the launch screen carry it. */
export function AriWordmark({ size = 22 }: { size?: number }): ReactNode {
  return (
    <span className="flex items-center gap-2" aria-label="Ari">
      <AriMark size={size} />
      <span aria-hidden className="text-[21px] font-semibold tracking-[-0.06em]">
        ari<span className="text-accent">.</span>
      </span>
    </span>
  )
}
