import type { ReactNode } from 'react'
import { SquarePen } from 'lucide-react'
import { AriaMark } from '@ari/ui/aria-mark'
import { AriMark } from '../components/AriMark'
import { BotsIcon } from '../components/icons'

/**
 * The bar at the thumb: the same card, in the same place, as the composer it
 * gives way to inside a chat.
 */
export function TabBar({
  current,
  aria,
  bots,
  homeNeedsYou,
  canCreate,
  onHome,
  onAria,
  onBots,
  onNew,
}: {
  current: 'home' | 'bots'
  /** What Aria is doing, or null when this computer does not offer her. */
  aria: { state: 'idle' | 'thinking' | 'working' | 'attention'; needsYou: boolean } | null
  /** Whether a bot needs the user, or null when bots are not offered. */
  bots: { needsYou: boolean; unread: boolean } | null
  /** Shown on Home while another tab is open. */
  homeNeedsYou: boolean
  canCreate: boolean
  onHome: () => void
  onAria: () => void
  onBots: () => void
  onNew: () => void
}): ReactNode {
  return (
    <div className="tab-bar">
      <nav
        aria-label="Main"
        className="dock-card flex h-14 items-center gap-0.5 pl-1.5 pr-1.5 max-[359px]:gap-0"
      >
        <Tab label="Home" current={current === 'home'} needsYou={homeNeedsYou} onPress={onHome}>
          <span data-home-mark className="flex">
            <AriMark size={21} />
          </span>
        </Tab>
        {aria !== null && (
          <Tab label="Aria" needsYou={aria.needsYou} onPress={onAria}>
            <AriaMark size={20} state={aria.state === 'attention' ? 'idle' : aria.state} />
          </Tab>
        )}
        {bots !== null && (
          <Tab
            label="Bots"
            current={current === 'bots'}
            needsYou={bots.needsYou}
            fresh={bots.unread}
            onPress={onBots}
          >
            <BotsIcon />
          </Tab>
        )}
        <button
          type="button"
          aria-label="New chat"
          onClick={onNew}
          disabled={!canCreate}
          className="ml-auto flex h-11 min-w-11 shrink-0 items-center justify-center gap-2 rounded-2xl bg-accent pl-3.5 pr-4 text-[15px] font-semibold tracking-tight text-fg-on-accent disabled:opacity-40 max-[359px]:px-0"
        >
          <SquarePen size={18} strokeWidth={2.1} aria-hidden />
          <span className="max-[359px]:hidden">New</span>
        </button>
      </nav>
    </div>
  )
}

function Tab({
  label,
  current = false,
  needsYou = false,
  fresh = false,
  onPress,
  children,
}: {
  label: string
  current?: boolean
  needsYou?: boolean
  /** Something new to read, which is not a request. */
  fresh?: boolean
  onPress: () => void
  children: ReactNode
}): ReactNode {
  return (
    <button
      type="button"
      aria-label={needsYou ? `${label}, needs you` : label}
      aria-current={current ? 'page' : undefined}
      onClick={onPress}
      className="relative flex h-11 min-w-11 shrink-0 items-center gap-1.5 rounded-2xl px-2.5 max-[379px]:px-2 text-[14px] font-medium tracking-tight text-fg-muted aria-[current=page]:text-fg"
    >
      <span aria-hidden className="relative flex size-[22px] items-center justify-center">
        {children}
        {(needsYou || fresh) && (
          <span
            className={`absolute -right-1 -top-1 size-2.5 rounded-full border-2 border-surface-1 ${needsYou ? 'bg-warning' : 'bg-accent'}`}
          />
        )}
      </span>
      {label}
    </button>
  )
}
