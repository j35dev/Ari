import { useCallback, useEffect, useRef, useState } from 'react'
import type { BotFact, BotRoutine, BotRoutineInput, BotRun } from '@ari/contracts/bots'
import { rpc } from '../../lib/rpc'
import { errorText, refreshBots } from './bots-store'

const DETAILS_POLL_MS = 8000

export interface BotDetails {
  routines: BotRoutine[]
  facts: BotFact[]
  runs: BotRun[]
  /** Why the last read or change failed. */
  error: string | null
  /** A change is being saved. */
  busy: boolean
  saveRoutine: (routine: BotRoutineInput, routineId?: string) => Promise<boolean>
  setRoutineEnabled: (routineId: string, enabled: boolean) => Promise<boolean>
  removeRoutine: (routineId: string) => Promise<boolean>
  runRoutine: (routineId: string) => Promise<boolean>
  addFact: (text: string) => Promise<boolean>
  removeFact: (factId: string) => Promise<boolean>
}

/**
 * A bot's routines, memory and recent runs. Read on mount, re-read on an
 * interval (there is no push channel) and after every change. A rejected call
 * leaves what was last read in place and reports why.
 */
export function useBotDetails(botId: string): BotDetails {
  const [routines, setRoutines] = useState<BotRoutine[]>([])
  const [facts, setFacts] = useState<BotFact[]>([])
  const [runs, setRuns] = useState<BotRun[]>([])
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const alive = useRef(true)

  const load = useCallback(async (): Promise<void> => {
    const [nextRoutines, nextFacts, nextRuns] = await Promise.allSettled([
      rpc.invoke('bots.routines.list', { botId }),
      rpc.invoke('bots.memory.list', { botId }),
      rpc.invoke('bots.runs.list', { botId, limit: 12 }),
    ])
    if (!alive.current) return
    if (nextRoutines.status === 'fulfilled') setRoutines(nextRoutines.value)
    if (nextFacts.status === 'fulfilled') setFacts(nextFacts.value)
    if (nextRuns.status === 'fulfilled') setRuns(nextRuns.value)
    const failed = [nextRoutines, nextFacts, nextRuns].find(
      (result): result is PromiseRejectedResult => result.status === 'rejected',
    )
    setError(failed === undefined ? null : errorText(failed.reason))
  }, [botId])

  useEffect(() => {
    alive.current = true
    setRoutines([])
    setFacts([])
    setRuns([])
    void load()
    const timer = setInterval(() => {
      if (document.visibilityState !== 'hidden') void load()
    }, DETAILS_POLL_MS)
    return () => {
      alive.current = false
      clearInterval(timer)
    }
  }, [load])

  const change = useCallback(
    async (call: () => Promise<unknown>): Promise<boolean> => {
      setBusy(true)
      try {
        await call()
        await Promise.all([load(), refreshBots()])
        return true
      } catch (reason) {
        if (alive.current) setError(errorText(reason))
        return false
      } finally {
        if (alive.current) setBusy(false)
      }
    },
    [load],
  )

  return {
    routines,
    facts,
    runs,
    error,
    busy,
    saveRoutine: (routine, routineId) =>
      change(() =>
        routineId === undefined
          ? rpc.invoke('bots.routines.add', { botId, routine })
          : rpc.invoke('bots.routines.update', { botId, routineId, patch: routine }),
      ),
    setRoutineEnabled: (routineId, enabled) =>
      change(() => rpc.invoke('bots.routines.update', { botId, routineId, patch: { enabled } })),
    removeRoutine: (routineId) =>
      change(() => rpc.invoke('bots.routines.remove', { botId, routineId })),
    runRoutine: (routineId) =>
      change(() => rpc.invoke('bots.routines.runNow', { botId, routineId })),
    addFact: (text) => change(() => rpc.invoke('bots.memory.add', { botId, text })),
    removeFact: (factId) => change(() => rpc.invoke('bots.memory.remove', { botId, factId })),
  }
}
