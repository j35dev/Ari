import { useEffect, useState, type ReactNode } from 'react'
import { Maximize, Monitor, PanelLeftOpen, PanelRight, SquarePlus, Users } from 'lucide-react'
import { rpc } from '../lib/rpc'
import { cx, iconButton, iconButtonActive, textButton } from '../lib/recipes'
import { WidgetSlot } from '../features/widgets'

type TitlebarPlatform = 'win32' | 'darwin' | 'linux' | 'other'

/** hiddenInset traffic lights occupy ~70px on the leading edge (PLAN §8). */
const MACOS_TRAFFIC_LIGHT_PAD = 'pl-[76px]'

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

function detectPlatform(): TitlebarPlatform {
  const ua = navigator.userAgent.toLowerCase()
  if (ua.includes('windows')) return 'win32'
  if (ua.includes('mac')) return 'darwin'
  if (ua.includes('linux') || ua.includes('x11')) return 'linux'
  return 'other'
}

/**
 * The window's top edge: a drag strip on the chrome, with no fill or border of
 * its own. The leading zone is the sidebar's header (wordmark, search,
 * collapse) and is exactly as wide as the sidebar. The rest belongs to the
 * stage below it and shares its ground, so there is one header, not a bar over
 * a box: the project and the session's title, then the provider's usage, the
 * Git control and one toggle for the panel docked beside the session. A remote
 * session also names its machine.
 *
 * The bar is a size container. As the window narrows its pieces give up their
 * words in order (provider name, branch, Git action label) and keep
 * their icons, so nothing is squeezed to a letter or pushed under the window
 * buttons.
 */
export function Titlebar({
  panelOpen = false,
  onTogglePanel,
  onExpandSidebar,
  minimal = false,
  git,
  usage,
  leading,
  leadingWidth,
  machineLabel,
  projectLabel,
  sessionLabel,
  onNewSpace,
  place,
  placeNote,
  teamThread,
}: {
  /** The panel beside the session is showing. */
  panelOpen?: boolean
  /** Opens the panel on the tab last used, or closes it. Absent hides the toggle. */
  onTogglePanel?: () => void
  onExpandSidebar?: () => void
  /** Setup keeps only the native window controls. */
  minimal?: boolean
  /** The Git control for the active workspace; absent outside a repository. */
  git?: ReactNode
  /** The provider allowance for the active session: a ring, the provider, how much is used. */
  usage?: ReactNode
  /** The sidebar's header, shown while the sidebar is open. */
  leading?: ReactNode
  /** Width of the leading zone in pixels; follows the sidebar as it resizes. */
  leadingWidth?: number
  /** The immutable remote owner of the session/tools currently shown. */
  machineLabel?: string
  /** The project of the session currently shown. */
  projectLabel?: string
  /** The open session's own title, after its project. */
  sessionLabel?: string
  /** Opens a second space. Shown only while the space strip, which carries its own, is hidden. */
  onNewSpace?: () => void
  /** Where the stage is when it is not a session, outermost first: `Bots`, `Scout`. */
  place?: readonly string[]
  /** How the place is doing, after its name; a way to its details. */
  placeNote?: { text: string; attention: boolean; onOpen: () => void }
  /** The team thread the session answers in, and the way back to it. */
  teamThread?: { title: string; onOpen: () => void }
}) {
  const [platform] = useState<TitlebarPlatform>(detectPlatform)
  const [maximized, setMaximized] = useState(false)
  // When maximized, Windows pins the native overlay buttons to the visible display edge
  // while the window's bounds run past it; reserve that overflow on top of the button row.
  const [captionOverflow, setCaptionOverflow] = useState(0)
  useEffect(() => {
    if (platform !== 'win32') return
    let live = true
    const measure = (): void => {
      void rpc
        .invoke('window.captionMetrics')
        .then((result) => {
          if (live) setCaptionOverflow(result.overflow)
        })
        .catch(() => undefined)
    }
    measure()
    window.addEventListener('resize', measure)
    return () => {
      live = false
      window.removeEventListener('resize', measure)
    }
  }, [platform])

  return (
    <header
      data-ari-part="titlebar"
      className="@container flex h-[var(--ari-titlebar-height)] shrink-0 items-center"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {leading !== undefined && !minimal ? (
        <div
          className={cx('min-w-0 shrink-0', platform === 'darwin' && MACOS_TRAFFIC_LIGHT_PAD)}
          style={{ width: leadingWidth }}
        >
          {leading}
        </div>
      ) : null}
      <div
        className={cx(
          'flex h-full min-w-0 flex-1 items-center',
          !minimal && 'bg-bg',
          leading !== undefined && !minimal && 'ari-stage-edge',
        )}
      >
        {leading !== undefined && !minimal ? null : (
          <div
            className={`flex items-center gap-2 ${platform === 'darwin' ? MACOS_TRAFFIC_LIGHT_PAD : 'pl-3'}`}
          >
            {onExpandSidebar !== undefined ? (
              <button
                type="button"
                aria-label="Expand sidebar"
                title="Expand sidebar (Ctrl+B)"
                onClick={onExpandSidebar}
                className={iconButton}
                style={NO_DRAG}
              >
                <PanelLeftOpen size={16} strokeWidth={1.7} aria-hidden />
              </button>
            ) : null}
          </div>
        )}

        {projectLabel && !minimal ? (
          <span
            aria-label="Session project"
            title={projectLabel}
            className="flex min-w-0 max-w-52 shrink-0 items-center pl-4 text-[13px] text-fg-subtle"
          >
            <span className="truncate">{projectLabel}</span>
          </span>
        ) : null}
        {sessionLabel && !minimal ? (
          <span
            aria-label="Session title"
            title={sessionLabel}
            className={cx(
              'flex min-w-0 items-center gap-2 text-[13px]',
              projectLabel ? 'pl-2' : 'pl-4',
            )}
          >
            {projectLabel ? (
              <span aria-hidden className="text-fg-subtle/60">
                /
              </span>
            ) : null}
            <span className="truncate font-medium text-fg">{sessionLabel}</span>
          </span>
        ) : null}

        {teamThread && !minimal ? (
          <button
            type="button"
            onClick={teamThread.onOpen}
            title={`Open the team thread: ${teamThread.title}`}
            className={cx(textButton, 'ml-1.5 max-w-64')}
            style={NO_DRAG}
          >
            <Users size={14} strokeWidth={1.7} aria-hidden className="shrink-0" />
            <span className="truncate">{teamThread.title}</span>
          </button>
        ) : null}

        {place && place.length > 0 && !minimal ? (
          <span
            aria-label="Place"
            className="flex min-w-0 max-w-80 items-center gap-2 pl-3 text-[13px] text-fg-subtle"
          >
            {place.map((name, index) => (
              <span key={index} className="contents">
                {index > 0 ? <span aria-hidden>/</span> : null}
                <span
                  className={
                    index === place.length - 1 ? 'truncate font-medium text-fg' : 'shrink-0'
                  }
                >
                  {name}
                </span>
              </span>
            ))}
          </span>
        ) : null}

        {placeNote && !minimal ? (
          <button
            type="button"
            onClick={placeNote.onOpen}
            className={cx(textButton, 'ml-1', placeNote.attention && 'text-warning')}
            style={NO_DRAG}
          >
            {placeNote.text}
          </button>
        ) : null}

        {machineLabel && !minimal ? (
          <span
            aria-label="Session machine"
            title={machineLabel}
            className="flex min-w-0 max-w-56 items-center gap-1.5 pl-3 text-sm text-fg-subtle"
          >
            <Monitor size={14} strokeWidth={1.7} aria-hidden className="shrink-0" />
            <span className="truncate">{machineLabel}</span>
          </span>
        ) : null}

        <div className="min-w-4 flex-1" />
        {usage && !minimal ? (
          <div className="mr-1 shrink-0" style={NO_DRAG}>
            {usage}
          </div>
        ) : null}
        {minimal ? null : (
          <WidgetSlot
            slot="titlebar"
            className="mr-1 flex shrink-0 items-center gap-1"
            style={NO_DRAG}
          />
        )}
        {git ? (
          <div className="mr-1 shrink-0" style={NO_DRAG}>
            {git}
          </div>
        ) : null}

        {onNewSpace && !minimal ? (
          <button
            type="button"
            aria-label="New space"
            title="New space (Ctrl+Alt+T)"
            onClick={onNewSpace}
            className={iconButton}
            style={NO_DRAG}
          >
            <SquarePlus size={16} strokeWidth={1.7} aria-hidden />
          </button>
        ) : null}
        {onTogglePanel ? (
          <nav aria-label="Workspace" className="flex shrink-0 items-center pr-2" style={NO_DRAG}>
            <button
              type="button"
              aria-label={panelOpen ? 'Close panel' : 'Open panel'}
              aria-pressed={panelOpen}
              title={panelOpen ? 'Close panel' : 'Open panel: changes, files, terminal, browser'}
              onClick={onTogglePanel}
              className={cx(iconButton, panelOpen && iconButtonActive)}
            >
              <PanelRight size={16} strokeWidth={1.7} aria-hidden />
            </button>
          </nav>
        ) : null}

        {platform === 'linux' ? (
          <div className="flex h-full items-stretch" style={NO_DRAG}>
            <WindowButton label="Minimize" onClick={() => void rpc.invoke('window.minimize')}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M1 5h8" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </WindowButton>
            <WindowButton
              label={maximized ? 'Restore' : 'Maximize'}
              onClick={() => {
                void rpc.invoke('window.toggleMaximize').then((r) => setMaximized(r.maximized))
              }}
            >
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <rect
                  x="1.5"
                  y="1.5"
                  width="7"
                  height="7"
                  stroke="currentColor"
                  fill="none"
                  strokeWidth="1.2"
                />
              </svg>
            </WindowButton>
            <WindowButton
              label="Toggle full screen"
              onClick={() => void rpc.invoke('window.toggleFullScreen')}
            >
              <Maximize size={14} strokeWidth={1.6} aria-hidden />
            </WindowButton>
            <WindowButton label="Close" danger onClick={() => void rpc.invoke('window.close')}>
              <svg width="10" height="10" viewBox="0 0 10 10" aria-hidden>
                <path d="M1.5 1.5l7 7M8.5 1.5l-7 7" stroke="currentColor" strokeWidth="1.2" />
              </svg>
            </WindowButton>
          </div>
        ) : // Reserve space for native Windows overlay buttons; a maximized window
        // runs past the display edge the buttons are pinned to, so add that overflow.
        platform === 'win32' ? (
          <div className="shrink-0" style={{ width: 138 + captionOverflow }} />
        ) : (
          <div className="w-2" />
        )}
      </div>
    </header>
  )
}

function WindowButton({
  label,
  onClick,
  danger,
  children,
}: {
  label: string
  onClick: () => void
  danger?: boolean
  children: React.ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      title={label}
      onClick={onClick}
      className={`flex w-11 items-center justify-center text-fg-muted transition-colors ${
        danger ? 'hover:bg-danger hover:text-fg-on-accent' : 'hover:bg-fg/6 hover:text-fg'
      }`}
    >
      {children}
    </button>
  )
}
