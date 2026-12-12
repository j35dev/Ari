import { useCallback, useEffect, useRef, useState } from 'react'
import type {
  BotComputerState,
  ComputerScreenshot,
  ComputerSource,
} from '@ari/contracts/bot-computer'
import { rpc } from '../../../lib/rpc'

/** While the bot or its computer is busy, the preview refreshes this often. */
export const COMPUTER_ACTIVE_POLL_MS = 1750
/** Otherwise, slowly: enough to notice a page the bot opened. */
export const COMPUTER_IDLE_POLL_MS = 8000

export function computerError(reason: unknown, fallback = 'The computer is unavailable.'): string {
  return reason instanceof Error && reason.message ? reason.message : fallback
}

function visible(): boolean {
  return typeof document === 'undefined' || document.visibilityState !== 'hidden'
}

/** True when the cloud desktop is up or coming up. */
export function computerBusy(state: BotComputerState | null): boolean {
  const status = state?.cloud.status
  return status === 'running' || status === 'starting'
}

/** The computer worth showing: the cloud desktop while it runs, else the bot's own browser. */
export function activeSource(state: BotComputerState): ComputerSource {
  return state.config.cloud && computerBusy(state) ? 'cloud' : 'local'
}

export type PreviewChoice = ComputerSource | 'auto' | null

/**
 * One bot's computer, re-read while the caller is mounted and the window is
 * visible. With a preview, also a screenshot of the chosen computer (`auto`
 * picks {@link activeSource}) on the same beat. `active`, for a bot that is
 * working, speeds the beat up; so does a running cloud desktop.
 */
export function useBotComputer(
  botId: string,
  options: { preview?: PreviewChoice; active?: boolean } = {},
): {
  state: BotComputerState | null
  /** The computer the screenshot is of. */
  source: ComputerSource | null
  shot: ComputerScreenshot | null
  error: string | null
  refresh: () => Promise<void>
  /** Runs an action, then re-reads; its failure stays shown until the next action. */
  act: (work: () => Promise<unknown>) => Promise<void>
} {
  const { preview = null, active = false } = options
  const [state, setState] = useState<BotComputerState | null>(null)
  const [source, setSource] = useState<ComputerSource | null>(null)
  const [shot, setShot] = useState<ComputerScreenshot | null>(null)
  const [loadError, setLoadError] = useState<string | null>(null)
  const [actionError, setActionError] = useState<string | null>(null)
  const request = useRef(0)

  const refresh = useCallback(async (): Promise<void> => {
    const mine = ++request.current
    let next: BotComputerState
    try {
      next = await rpc.invoke('bots.computer.get', { botId })
    } catch (reason) {
      if (mine === request.current) setLoadError(computerError(reason))
      return
    }
    if (mine !== request.current) return
    setState(next)
    setLoadError(null)
    const pick = preview === 'auto' ? activeSource(next) : preview
    setSource(pick)
    if (pick === null) return
    const picture = await rpc
      .invoke('bots.computer.screenshot', { botId, source: pick })
      .catch(() => null)
    if (mine === request.current) setShot(picture)
  }, [botId, preview])

  // Another bot starts from nothing rather than the last one's computer.
  useEffect(() => {
    setState(null)
    setShot(null)
    setActionError(null)
  }, [botId])

  const fast = active || computerBusy(state)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null
    let stopped = false
    const tick = (): void => {
      if (stopped) return
      if (visible()) void refresh()
      timer = setTimeout(tick, fast ? COMPUTER_ACTIVE_POLL_MS : COMPUTER_IDLE_POLL_MS)
    }
    tick()
    // Coming back to the window catches up at once instead of on the next beat.
    const onVisible = (): void => {
      if (visible()) void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => {
      stopped = true
      if (timer !== null) clearTimeout(timer)
      document.removeEventListener('visibilitychange', onVisible)
      request.current++
    }
  }, [refresh, fast])

  const act = useCallback(
    async (work: () => Promise<unknown>): Promise<void> => {
      setActionError(null)
      try {
        await work()
      } catch (reason) {
        setActionError(computerError(reason))
      }
      await refresh()
    },
    [refresh],
  )

  return { state, source, shot, error: actionError ?? loadError, refresh, act }
}
