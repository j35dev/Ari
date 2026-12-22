import { siBluesky, siMastodon, siThreads, siX } from 'simple-icons'
import type { PostPlatform } from '@ari/contracts/bot-cards'

/** The set carries no LinkedIn mark, so its tile is drawn here. */
const LINKEDIN =
  'M4 2h16a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2Zm1.2 7.6v9h3v-9h-3Zm1.5-4.4a1.7 1.7 0 1 0 0 3.4 1.7 1.7 0 0 0 0-3.4Zm3.7 4.4v9h3v-4.7c0-1.3.6-2 1.7-2 1 0 1.5.7 1.5 2v4.7h3v-5.3c0-2.6-1.4-3.9-3.4-3.9-1.3 0-2.2.6-2.8 1.5V9.6h-3Z'

const PATHS: Record<PostPlatform, string> = {
  x: siX.path,
  threads: siThreads.path,
  bluesky: siBluesky.path,
  mastodon: siMastodon.path,
  linkedin: LINKEDIN,
}

/** A platform's own mark, in the ink of the text beside it. */
export function PlatformMark({
  platform,
  size = 13,
  className,
}: {
  platform: PostPlatform
  size?: number
  className?: string
}) {
  return (
    <svg viewBox="0 0 24 24" width={size} height={size} aria-hidden className={className}>
      <path fill="currentColor" fillRule="evenodd" d={PATHS[platform]} />
    </svg>
  )
}
