import type { MouseEvent, ReactNode } from 'react'
import {
  Maximize2,
  Minimize2,
  PanelBottom,
  PanelRight,
  RotateCcw,
  Square,
  TerminalSquare,
  X,
} from 'lucide-react'
import {
  anchorBelow,
  ContextMenu,
  useContextMenu,
  type ContextMenuItem,
} from '../../shell/ContextMenu'
import { ownsContextMenu } from '../../shell/editable-target'
import { MAX_PANES, type PaneEdge } from './split-layout'

export interface TerminalPaneActions {
  busy: boolean
  splitReason: string | null
  restartReason: string | null
  terminateReason: string | null
  moveToDock: () => void
  restart: () => void
  terminate: () => void
}

export interface PaneMenuOptions {
  paneId: string
  /** The pane's on-screen name; the menu is labelled with it. */
  label: string
  /** False at the pane ceiling, where a split would be refused anyway. */
  canSplit: boolean
  onSplit: (paneId: string, edge: PaneEdge) => void
  /** True while some pane fills the area, which is what the zoom entry undoes. */
  zoomed?: boolean
  /** Omitted on the only pane, which has no neighbour to close it beside. */
  onClose?: (paneId: string) => void
  /** Omitted on the only pane, which already fills the area. */
  onToggleZoom?: (paneId: string) => void
  /** Offered on a blank pane, so a split can host a terminal without a session. */
  onOpenTerminal?: (paneId: string) => void
  canOpenTerminal?: boolean
  terminal?: TerminalPaneActions
}

export interface PaneMenu {
  /** Goes on the pane's container, beside its drop handlers. */
  menuProps: { onContextMenu: (event: MouseEvent<HTMLElement>) => void }
  /** The menu itself once this pane's is the open one, otherwise null. */
  element: ReactNode
  isOpen: boolean
  toggleFromButton: (event: MouseEvent<HTMLButtonElement>) => void
}

/** Shares the pane actions between its context menu and terminal header. */
export function usePaneMenu({
  paneId,
  label,
  canSplit,
  onSplit,
  zoomed = false,
  onClose,
  onToggleZoom,
  onOpenTerminal,
  canOpenTerminal = true,
  terminal,
}: PaneMenuOptions): PaneMenu {
  const menu = useContextMenu()
  const splitLimit = `A layout holds at most ${String(MAX_PANES)} panes`
  const busyReason = terminal?.busy ? 'Wait for the terminal action to finish.' : undefined
  const splitReason = canSplit ? (busyReason ?? terminal?.splitReason ?? undefined) : splitLimit
  const isOpen = menu.openFor === paneId
  const items: ContextMenuItem[] = [
    {
      id: 'split-right',
      label: terminal ? 'Split terminal right' : 'Split right',
      icon: PanelRight,
      disabled: splitReason !== undefined,
      disabledReason: splitReason,
      onSelect: () => onSplit(paneId, 'right'),
    },
    {
      id: 'split-down',
      label: terminal ? 'Split terminal down' : 'Split down',
      icon: PanelBottom,
      disabled: splitReason !== undefined,
      disabledReason: splitReason,
      onSelect: () => onSplit(paneId, 'below'),
    },
  ]
  if (onOpenTerminal !== undefined) {
    items.push({
      id: 'open-terminal',
      label: 'Open terminal',
      icon: TerminalSquare,
      disabled: !canOpenTerminal,
      disabledReason: 'Terminal access is unavailable for this pane',
      onSelect: () => onOpenTerminal(paneId),
    })
  }
  if (onToggleZoom !== undefined) {
    items.push({
      id: 'zoom',
      label: zoomed ? 'Unzoom pane' : 'Zoom pane',
      icon: zoomed ? Minimize2 : Maximize2,
      onSelect: () => onToggleZoom(paneId),
    })
  }
  if (terminal) {
    items.push(
      {
        id: 'move-terminal',
        label: 'Move to dock',
        icon: TerminalSquare,
        disabled: terminal.busy,
        disabledReason: busyReason,
        onSelect: terminal.moveToDock,
      },
      {
        id: 'restart-terminal',
        label: 'Restart terminal',
        icon: RotateCcw,
        disabled: terminal.busy || terminal.restartReason !== null,
        disabledReason: busyReason ?? terminal.restartReason ?? undefined,
        onSelect: terminal.restart,
      },
      {
        id: 'terminate-terminal',
        label: 'Terminate terminal',
        icon: Square,
        danger: true,
        disabled: terminal.busy || terminal.terminateReason !== null,
        disabledReason: busyReason ?? terminal.terminateReason ?? undefined,
        onSelect: terminal.terminate,
      },
    )
  } else if (onClose !== undefined) {
    items.push({
      id: 'close',
      label: 'Close pane',
      icon: X,
      danger: true,
      onSelect: () => onClose(paneId),
    })
  }
  return {
    menuProps: {
      onContextMenu: (event) => {
        if (ownsContextMenu(event.target)) return
        menu.open(paneId, event)
      },
    },
    isOpen,
    toggleFromButton: (event) => {
      if (isOpen) {
        menu.close()
        return
      }
      const anchor = anchorBelow(event.currentTarget)
      menu.open(paneId, {
        clientX: anchor.x,
        clientY: anchor.y,
        preventDefault: () => event.preventDefault(),
      })
    },
    element: isOpen ? (
      <ContextMenu
        anchor={menu.anchor}
        label={`${label} pane`}
        onClose={menu.close}
        items={items}
      />
    ) : null,
  }
}
