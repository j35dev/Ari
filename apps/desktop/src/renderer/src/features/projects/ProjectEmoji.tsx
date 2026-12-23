import { cx } from '../../lib/recipes'

/** A project's emoji, drawn in the space its folder icon would take. */
export function ProjectEmoji({
  emoji,
  size = 16,
  className,
}: {
  emoji: string
  size?: number
  className?: string
}) {
  return (
    <span
      aria-hidden
      data-project-emoji
      className={cx('ari-emoji grid shrink-0 place-items-center leading-none', className)}
      style={{ width: size, height: size, fontSize: size - 2 }}
    >
      {emoji}
    </span>
  )
}
