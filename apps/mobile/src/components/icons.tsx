import type { ReactNode } from 'react'

/** The desktop's Bots glyph: three blocks, and one coming alive. */
export function BotsIcon({ size = 20 }: { size?: number }): ReactNode {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={1.9}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden
    >
      <rect x="3.75" y="3.75" width="7.5" height="7.5" rx="2" />
      <rect x="3.75" y="12.75" width="7.5" height="7.5" rx="2" />
      <rect x="12.75" y="12.75" width="7.5" height="7.5" rx="2" />
      <path d="M16.5 4.4l.75 2.28a1 1 0 0 0 .65.65l2.28.75-2.28.75a1 1 0 0 0-.65.65l-.75 2.28-.75-2.28a1 1 0 0 0-.65-.65l-2.28-.75 2.28-.75a1 1 0 0 0 .65-.65l.75-2.28z" />
    </svg>
  )
}
