import { CircleUserRound, Gauge, Settings } from 'lucide-react'
import { FocusPill } from '../features/focus'
import { MemberCardHost } from '../features/cowork/MemberCard'
import { PersonAvatar } from '../features/profile/PersonAvatar'
import { ProfileDialog } from '../features/profile/ProfileDialog'
import { editProfile, nameColour, useProfile } from '../features/profile/profile-store'
import { cx, iconButton, iconButtonActive } from '../lib/recipes'
import type { SidebarNavId } from './Sidebar'

/**
 * The foot of the sidebar: who you are, then the app's own tools (settings, usage, focus).
 * Panels that dock beside a session, and the provider's live
 * usage, are in the titlebar instead.
 */
export function SidebarFooter({
  activeTool,
  onSelectTool,
}: {
  /** Whatever tool is open; only usage and settings are marked here. */
  activeTool?: string | null
  onSelectTool: (id: SidebarNavId) => void
}) {
  return (
    <footer className="flex shrink-0 items-center gap-0.5 px-2.5 pb-2.5 pt-1.5">
      <ProfileChip />
      <button
        type="button"
        aria-label="Settings"
        aria-pressed={activeTool === 'settings'}
        title="Settings"
        onClick={() => onSelectTool('settings')}
        className={cx(iconButton, activeTool === 'settings' && iconButtonActive)}
      >
        <Settings size={16} strokeWidth={1.7} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Usage"
        aria-haspopup="dialog"
        aria-pressed={activeTool === 'usage'}
        title="Usage"
        onClick={() => onSelectTool('usage')}
        className={cx(iconButton, activeTool === 'usage' && iconButtonActive)}
      >
        <Gauge size={16} strokeWidth={1.7} aria-hidden />
      </button>
      <FocusPill />
      <ProfileDialog />
      <MemberCardHost />
    </footer>
  )
}

/** You: your picture and name; opens your profile. */
function ProfileChip() {
  const { view } = useProfile()
  const name = view?.name ?? ''
  return (
    <button
      type="button"
      aria-label="Your profile"
      title="Your profile"
      onClick={() => editProfile()}
      className="mr-auto inline-flex h-7 min-w-0 items-center gap-2 rounded-lg pl-1 pr-2 text-[12.5px] text-fg-muted transition-colors hover:bg-fg/[0.05] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
    >
      {name || view?.picture ? (
        <PersonAvatar
          name={name}
          colour={nameColour(name)}
          picture={view?.picture?.dataUrl ?? null}
          size={20}
        />
      ) : (
        <CircleUserRound size={17} strokeWidth={1.6} aria-hidden className="mx-px shrink-0" />
      )}
      <span className="min-w-0 truncate">{name || 'Add your name'}</span>
    </button>
  )
}
