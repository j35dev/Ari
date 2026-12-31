import { useState, type ReactNode } from 'react'
import { Maximize, Monitor, PanelLeftOpen, PanelRight, SquarePlus, Users } from 'lucide-react'
import { rpc } from '../lib/rpc'
import { chordLabel } from '../lib/chord'
import { cx, iconButton, iconButtonActive, textButton } from '../lib/recipes'
import { MACOS_TRAFFIC_LIGHT_PAD, useWindowCaption } from '../lib/window-caption'
import { WidgetSlot } from '../features/widgets'

const NO_DRAG = { WebkitAppRegion: 'no-drag' } as React.CSSProperties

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
  openPanelHint = 'Open panel: changes, files, terminal, browser',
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
  /** What the closed toggle says it opens. */
  openPanelHint?: string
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
  const { platform, trailing: captionReserve } = useWindowCaption()
  const [maximized, setMaximized] = useState(false)
  // The sidebar lies over the stage in a window this narrow, so the stage's controls step aside.
  const underSidebar = leading !== undefined && !minimal && 'max-[639px]:hidden'

  return (
    <header
      data-ari-part="titlebar"
      className="@container flex h-[var(--ari-titlebar-height)] shrink-0 items-center"
      style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
    >
      {leading !== undefined && !minimal ? (
        <div
          className={cx('min-w-0 shrink-0', platform === 'darwin' && MACOS_TRAFFIC_LIGHT_PAD)}
          style={{ width: leadingWidth, maxWidth: 'var(--ari-sidebar-room)' }}
        >
          {leading}
        </div>
      ) : null}
      <div
        className={cx(
          'flex h-full min-w-0 flex-1 items-center justify-end',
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

        {/* Too narrow for the whole path, only its last part shows. */}
        <div
          className={cx('@container/place flex h-full min-w-0 flex-1 items-center', underSidebar)}
        >
          {projectLabel && !minimal ? (
            <span
              aria-label="Session project"
              title={projectLabel}
              className={cx(
                'min-w-0 max-w-52 shrink-0 items-center pl-4 text-[13px] text-fg-subtle',
                sessionLabel ? 'hidden @[12rem]/place:flex' : 'flex',
              )}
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
                projectLabel ? 'pl-4 @[12rem]/place:pl-2' : 'pl-4',
              )}
            >
              {projectLabel ? (
                <span aria-hidden className="hidden text-fg-subtle/60 @[12rem]/place:inline">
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
                <span
                  key={index}
                  className={
                    index === place.length - 1 ? 'contents' : 'hidden @[12rem]/place:contents'
                  }
                >
                  {index > 0 ? (
                    <span aria-hidden className="hidden @[12rem]/place:inline">
                      /
                    </span>
                  ) : null}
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
        </div>
        <div className={cx('w-4 shrink-0', underSidebar)} />
        {usage && !minimal ? (
          <div className={cx('mr-1 shrink-0', underSidebar)} style={NO_DRAG}>
            {usage}
          </div>
        ) : null}
        {minimal ? null : (
          <WidgetSlot
            slot="titlebar"
            className={cx('mr-1 flex shrink-0 items-center gap-1', underSidebar)}
            style={NO_DRAG}
          />
        )}
        {git ? (
          <div className={cx('mr-1 shrink-0', underSidebar)} style={NO_DRAG}>
            {git}
          </div>
        ) : null}

        {onNewSpace && !minimal ? (
          <button
            type="button"
            aria-label="New space"
            title="New space (Ctrl+Alt+T)"
            onClick={onNewSpace}
            className={cx(iconButton, underSidebar)}
            style={NO_DRAG}
          >
            <SquarePlus size={16} strokeWidth={1.7} aria-hidden />
          </button>
        ) : null}
        {onTogglePanel ? (
          <nav
            aria-label="Workspace"
            className={cx('flex shrink-0 items-center pr-2', underSidebar)}
            style={NO_DRAG}
          >
            <button
              type="button"
              aria-label={panelOpen ? 'Close panel' : 'Open panel'}
              aria-pressed={panelOpen}
              title={`${panelOpen ? 'Close panel' : openPanelHint} (${chordLabel('Mod+Alt+B')})`}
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
        // runs past the display edge the buttons are pinned to, so that overflow is included.
        platform === 'win32' ? (
          <div className="shrink-0" style={{ width: captionReserve }} />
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
