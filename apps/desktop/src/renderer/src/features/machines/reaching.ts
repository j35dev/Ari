import type { MachineView } from '@ari/contracts/machines'
import { rpc } from '../../lib/rpc'
import { useMachines } from './use-machines'

/** How many on this screen wait for each machine. */
const waiting = new Map<string, number>()

/**
 * Connects a machine that somebody wants to use now. The main process keeps
 * a connection that still answers, and otherwise tries until a paused machine has
 * woken up. Only what a person does may call this: it wakes a machine.
 */
export async function connectMachine(
  machineId: string,
  signal?: AbortSignal,
): Promise<MachineView> {
  signal?.throwIfAborted()
  waiting.set(machineId, (waiting.get(machineId) ?? 0) + 1)
  let stop = (): void => undefined
  const stopped = new Promise<never>((_, reject) => {
    stop = () => reject(signal?.reason as Error)
    signal?.addEventListener('abort', stop, { once: true })
  })
  try {
    const machine = await Promise.race([rpc.invoke('machines.connect', { machineId }), stopped])
    signal?.throwIfAborted()
    if (machine.status === 'connected') return machine
    throw new Error(machine.error ?? 'This machine did not answer.')
  } finally {
    signal?.removeEventListener('abort', stop)
    const left = (waiting.get(machineId) ?? 1) - 1
    if (left > 0) waiting.set(machineId, left)
    else {
      waiting.delete(machineId)
      if (signal?.aborted)
        void rpc.invoke('machines.stopConnecting', { machineId }).catch(() => undefined)
    }
  }
}

/** The same words wherever somebody waits for a machine. */
export const reachingText = (name: string, phase: MachineView['reaching']): string =>
  phase === 'waking' ? `Waking up ${name}…` : `Connecting to ${name}…`

export const useReaching = (machineId: string): MachineView['reaching'] =>
  useMachines().machines.find((machine) => machine.id === machineId)?.reaching
