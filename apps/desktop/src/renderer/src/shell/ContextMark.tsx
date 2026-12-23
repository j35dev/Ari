import { Archive, Folder, FolderOpen, Inbox, MessageCircle } from 'lucide-react'
import { ProjectEmoji } from '../features/projects/ProjectEmoji'
import { cx } from '../lib/recipes'

export type ContextMarkVariant = 'project' | 'chats' | 'unfiled' | 'archived'

export interface ContextMarkProps {
  variant: ContextMarkVariant
  /** The emoji a project was given, shown in place of its folder. */
  emoji?: string | null
  /** True while the bucket is expanded; a project then shows an open folder. */
  open?: boolean
  /** True while a session inside this bucket is the active one. */
  active?: boolean
}

const ICONS = { archived: Archive, unfiled: Inbox, chats: MessageCircle, project: Folder }

/**
 * The mark that leads a bucket row: a folder for a project (open while its
 * sessions are listed) or the emoji it was given, a speech bubble for chats, a
 * tray for Unfiled, an archive box for the shelf. A line icon with no tile
 * behind it, so a list of projects reads as a list of names. It stays neutral;
 * the bucket holding the active session only lifts its ink. `aria-hidden`: the
 * row text carries the accessible name.
 */
export function ContextMark({
  variant,
  emoji = null,
  open = false,
  active = false,
}: ContextMarkProps) {
  const Icon = variant === 'project' && open ? FolderOpen : ICONS[variant]
  return (
    <span
      aria-hidden
      data-context-mark={variant}
      data-open={variant === 'project' && open ? '' : undefined}
      data-active={active ? '' : undefined}
      className={cx(
        'grid size-[18px] shrink-0 place-items-center transition-colors',
        active ? 'text-fg-muted' : 'text-fg-subtle',
      )}
    >
      {emoji ? <ProjectEmoji emoji={emoji} /> : <Icon size={16} strokeWidth={1.6} />}
    </span>
  )
}
