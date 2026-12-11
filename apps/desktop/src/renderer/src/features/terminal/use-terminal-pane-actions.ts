import { useCallback, useRef, useState } from 'react'
import { useToast } from '@ari/ui/toast'
import { createSessionClient, type SessionScope } from '../session/session-client'
import { machineCapabilityReason, sessionMachine } from '../session/session-machine-access'
import { spaceActions } from '../spaces/use-spaces'
import { updateActiveLayoutOf, withoutTerminal } from '../spaces/spaces'
import {
  MAX_PANES,
  assignTerminal,
  findLeaf,
  paneCount,
  paneIdForTerminal,
  splitPane,
  terminalIdOf,
  type PaneEdge,
} from '../split/split-layout'
import { splitLayoutActions, splitLayoutSnapshot } from '../split/use-split-layout'
import type { TerminalPaneActions } from '../split/use-pane-menu'
import { createTerminalSessionAdapter } from './terminal-session-adapter'
import {
  activateTerminalTab,
  closeTerminalTab,
  findTerminalTab,
  openTerminalTab,
  replaceTerminalTab,
  terminalOwnerOf,
  type TerminalTab,
} from './terminal-dock'

export const LOCAL_TERMINAL_SCOPE = { kind: 'local', sessionId: '' } as const

export function terminalScopeOf(tab: TerminalTab): SessionScope {
  const owner = terminalOwnerOf(tab)
  return owner.kind === 'remote' ? owner : LOCAL_TERMINAL_SCOPE
}

function terminalReason(
  tab: TerminalTab,
  operation: 'terminal.create' | 'terminal.kill',
): string | null {
  const scope = terminalScopeOf(tab)
  if (scope.kind === 'local') return null
  const machine = sessionMachine(scope.machineId)
  return (
    machineCapabilityReason(machine, 'events.desktop.subscribe') ??
    machineCapabilityReason(machine, operation) ??
    (machine?.allowTerminal === true
      ? null
      : 'Terminal access is unavailable on the owning machine.')
  )
}

function terminalInPane(paneId: string): string | null {
  const pane = findLeaf(splitLayoutSnapshot().root, paneId)
  return pane === null ? null : terminalIdOf(pane)
}

export function useTerminalPaneActions(revealDock: (scope: SessionScope) => void) {
  const { toast } = useToast()
  const inFlight = useRef(new Set<string>())
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set())

  const splitWorkspacePane = useCallback(
    (paneId: string, edge: PaneEdge) => {
      const layout = splitLayoutSnapshot()
      if (paneCount(layout) >= MAX_PANES) {
        toast({ tone: 'warning', title: 'A layout holds at most ' + String(MAX_PANES) + ' panes' })
        return
      }
      const id = terminalInPane(paneId)
      const source = id === null ? undefined : findTerminalTab(id)
      if (!source) {
        splitLayoutActions.split(paneId, edge)
        return
      }
      if (inFlight.current.has(source.id)) return
      const reason = terminalReason(source, 'terminal.create')
      if (reason) {
        toast({ tone: 'info', title: reason })
        return
      }
      const next = splitPane(layout, paneId, edge)
      if (next === layout) return
      const child = openTerminalTab({
        title: 'Ari Terminal',
        cwd: source.cwd,
        owner: terminalOwnerOf(source),
      })
      spaceActions.update((store) =>
        updateActiveLayoutOf(store, () => assignTerminal(next, next.focusedPaneId, child)),
      )
    },
    [toast],
  )

  const changeTerminal = async (paneId: string, id: string, action: 'restart' | 'terminate') => {
    const tab = findTerminalTab(id)
    if (!tab || terminalInPane(paneId) !== id || inFlight.current.has(id)) return
    if (action === 'restart' && tab.attachOnly) return
    const reason =
      terminalReason(tab, 'terminal.kill') ??
      (action === 'restart' ? terminalReason(tab, 'terminal.create') : null)
    if (reason) {
      toast({ tone: 'info', title: reason })
      return
    }
    inFlight.current.add(id)
    setPending(new Set(inFlight.current))
    try {
      const client = createTerminalSessionAdapter(createSessionClient(terminalScopeOf(tab)))
      await client.invoke('terminal.kill', { id })
      if (action === 'terminate') {
        spaceActions.update((store) => withoutTerminal(store, id))
        closeTerminalTab(id)
        return
      }
      const replacement = replaceTerminalTab(id)
      if (replacement === undefined) return
      spaceActions.update((store) => ({
        ...store,
        spaces: store.spaces.map((space) => {
          const pane = paneIdForTerminal(space.layout, id)
          if (pane === null) return space
          const layout = assignTerminal(space.layout, pane, replacement)
          return { ...space, layout: { ...layout, focusedPaneId: space.layout.focusedPaneId } }
        }),
      }))
    } catch (error) {
      toast({
        tone: 'danger',
        title:
          action === 'restart'
            ? 'Could not restart the terminal'
            : 'Could not terminate the terminal',
        description: error instanceof Error ? error.message : String(error),
      })
    } finally {
      inFlight.current.delete(id)
      setPending(new Set(inFlight.current))
    }
  }

  const terminalActionsFor = (id: string, paneId: string): TerminalPaneActions | undefined => {
    const tab = findTerminalTab(id)
    if (!tab) return undefined
    const busy = pending.has(id)
    const splitReason = terminalReason(tab, 'terminal.create')
    const terminateReason = terminalReason(tab, 'terminal.kill')
    return {
      busy,
      splitReason,
      restartReason: tab.attachOnly
        ? 'This sign-in command has its own setup flow.'
        : (terminateReason ?? splitReason),
      terminateReason,
      moveToDock: () => {
        if (terminalInPane(paneId) !== id || inFlight.current.has(id)) return
        activateTerminalTab(id)
        splitLayoutActions.close(paneId)
        revealDock(terminalScopeOf(tab))
      },
      restart: () => void changeTerminal(paneId, id, 'restart'),
      terminate: () => void changeTerminal(paneId, id, 'terminate'),
    }
  }

  return { splitWorkspacePane, terminalActionsFor }
}
