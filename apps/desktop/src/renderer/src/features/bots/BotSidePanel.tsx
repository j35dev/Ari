import type { ReactNode } from 'react'
import { BOT_PANEL_WIDTH_BOUNDS, useBotPanelWidth } from '../../shell/use-pane-width'

/**
 * The pane beside a bot or team chat, with the same drag handle as a session's
 * panel. Every bot and team shares one width.
 */
export function BotSidePanel({ label, children }: { label: string; children: ReactNode }) {
  const pane = useBotPanelWidth()
  return (
    <>
      <div
        role="separator"
        aria-label="Resize panel"
        aria-orientation="vertical"
        aria-valuenow={pane.width}
        aria-valuemin={BOT_PANEL_WIDTH_BOUNDS.min}
        aria-valuemax={BOT_PANEL_WIDTH_BOUNDS.max}
        tabIndex={0}
        title="Drag to resize · double-click to reset"
        {...pane.handleProps}
        data-dragging={pane.dragging ? '' : undefined}
        className="ari-sidebar-resize z-pane-chrome -mx-1 w-2 shrink-0 cursor-col-resize focus-visible:outline-none"
      />
      <aside
        data-ari-part="panel"
        aria-label={label}
        className="ari-stage flex shrink-0 flex-col"
        style={{ width: pane.width, maxWidth: '60vw' }}
      >
        {children}
      </aside>
    </>
  )
}
