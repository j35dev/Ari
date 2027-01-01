import type { MachineView } from '@ari/contracts/machines'
import {
  remoteCommandEnvelopeSchema,
  remoteProjectCommandResultSchemas,
  remoteProjectQueryResultSchemas,
  type AddedProject,
  type FoundRepositories,
  type ProjectClone,
  type RemoteProjectOperation,
} from '@ari/contracts/remote'
import { rpc } from '../../lib/rpc'
import { remoteQuery, resultOf, type RemoteAction } from './remote-client'

/** Puts projects on a machine, or on this PC where its id is `local`. */
type ProjectAction = Extract<RemoteAction, { op: RemoteProjectOperation }>

const CONNECT_LIMIT_MS = 60_000
/** How long to wait before each further attempt, and between looks at a clone. */
export const PAUSES_MS = { connect: [1500, 3000, 5000], ask: [1000, 2000, 4000, 8000], poll: 1000 }
/** Trying again changes none of these. */
const SETTLED = /host key|not installed|too old|No SSH client/i
/** The machine answered, and the answer stays the same. */
const REFUSED = new Set(['unsupported_capability', 'conflict', 'invalid_request', 'not_found'])

export const UPDATE_FOR_PROJECTS = 'Update Ari on this machine to set up projects there.'

export function canSetUpProjects(machine: Pick<MachineView, 'identity'> | undefined): boolean {
  return machine?.identity?.projectsExtension?.operations.includes('project.clone') === true
}

function wait(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const stop = (): void => {
      clearTimeout(timer)
      reject(signal.reason as Error)
    }
    const timer = setTimeout(() => {
      signal.removeEventListener('abort', stop)
      resolve()
    }, ms)
    if (signal.aborted) stop()
    else signal.addEventListener('abort', stop, { once: true })
  })
}

/**
 * Connects a machine somebody just chose. A paused sandbox wakes on the first
 * attempt and refuses it, so a few more follow; nothing connects by itself.
 */
export async function connectMachine(
  machineId: string,
  signal: AbortSignal,
  onRetry?: () => void,
): Promise<MachineView> {
  const known = (await rpc.invoke('machines.list')).find((machine) => machine.id === machineId)
  signal.throwIfAborted()
  if (known?.status === 'connected') return known
  const started = Date.now()
  for (let attempt = 0; ; attempt++) {
    const machine = await rpc.invoke('machines.connect', { machineId })
    signal.throwIfAborted()
    if (machine.status === 'connected') return machine
    const reason = machine.error ?? 'This machine did not answer.'
    const pause = PAUSES_MS.connect[attempt]
    if (
      machine.status !== 'offline' ||
      SETTLED.test(reason) ||
      pause === undefined ||
      Date.now() - started > CONNECT_LIMIT_MS
    )
      throw new Error(reason)
    onRetry?.()
    await wait(pause, signal)
  }
}

/** Repeats a request whose answer was lost. Every one of them is safe to ask twice. */
async function ask<T>(request: () => Promise<T>, signal: AbortSignal): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted()
    try {
      return await request()
    } catch (error) {
      const code = error instanceof Error && 'code' in error ? String(error.code) : ''
      const pause = PAUSES_MS.ask[attempt]
      if (REFUSED.has(code) || pause === undefined) throw error
      await wait(pause, signal)
    }
  }
}

/** One key for every repeat, so the machine does the work once however often it is asked. */
function command(machineId: string, action: ProjectAction, signal: AbortSignal): Promise<unknown> {
  const key = crypto.randomUUID()
  const value = remoteCommandEnvelopeSchema.parse({
    ...action,
    clientCommandId: key,
    idempotencyKey: key,
  })
  return ask(
    async () => resultOf(await rpc.invoke('machines.command', { machineId, command: value })),
    signal,
  )
}

const startClone = async (
  hostId: string,
  input: { cloneId: string; url: string; name?: string },
  signal: AbortSignal,
): Promise<ProjectClone> =>
  hostId === 'local'
    ? rpc.invoke('project.clone', input)
    : remoteProjectCommandResultSchemas['project.clone'].parse(
        await command(hostId, { op: 'project.clone', ...input }, signal),
      )

const readClone = async (
  hostId: string,
  cloneId: string,
  signal: AbortSignal,
): Promise<ProjectClone | null> =>
  hostId === 'local'
    ? rpc.invoke('project.clone.get', { cloneId })
    : remoteProjectQueryResultSchemas['project.clone.get'].parse(
        await ask(() => remoteQuery(hostId, { op: 'project.clone.get', cloneId }), signal),
      )

const cancelClone = (hostId: string, cloneId: string): Promise<unknown> =>
  hostId === 'local'
    ? rpc.invoke('project.clone.cancel', { cloneId })
    : command(hostId, { op: 'project.clone.cancel', cloneId }, AbortSignal.timeout(20_000))

/**
 * Clones a repository and waits until it is a project. Throws with the reason
 * in plain words, and stops the clone when `signal` is aborted.
 */
export async function cloneProject(
  hostId: string,
  input: { url: string; name?: string },
  { signal, onProgress }: { signal: AbortSignal; onProgress: (clone: ProjectClone) => void },
): Promise<ProjectClone & { projectId: string }> {
  const cloneId = crypto.randomUUID()
  const stop = (): void => void cancelClone(hostId, cloneId).catch(() => undefined)
  signal.throwIfAborted()
  signal.addEventListener('abort', stop, { once: true })
  try {
    let clone: ProjectClone | null = await startClone(hostId, { cloneId, ...input }, signal)
    for (let restarted = false; ;) {
      signal.throwIfAborted()
      if (clone === null) {
        // Ari was restarted over there and has forgotten it; what it had is gone too.
        if (restarted) throw new Error('Ari stopped on that machine before the clone was done.')
        restarted = true
        clone = await startClone(hostId, { cloneId, ...input }, signal)
      }
      onProgress(clone)
      if (clone.status === 'done' && clone.projectId !== null)
        return { ...clone, projectId: clone.projectId }
      if (clone.status !== 'running')
        throw new Error(clone.error?.message ?? 'The clone was stopped.')
      await wait(PAUSES_MS.poll, signal)
      clone = await readClone(hostId, cloneId, signal)
    }
  } finally {
    signal.removeEventListener('abort', stop)
  }
}

/** `null` is a machine that does not let this PC add projects. */
export async function foundRepositories(
  machineId: string,
  signal: AbortSignal,
): Promise<FoundRepositories | null> {
  return remoteProjectQueryResultSchemas['project.found'].parse(
    await ask(() => remoteQuery(machineId, { op: 'project.found' }), signal),
  )
}

export async function addFoundRepository(
  machineId: string,
  token: string,
  signal: AbortSignal,
): Promise<AddedProject> {
  return remoteProjectCommandResultSchemas['project.found.add'].parse(
    await command(machineId, { op: 'project.found.add', token }, signal),
  )
}

export async function createRemoteProject(
  machineId: string,
  name: string,
  signal: AbortSignal,
): Promise<AddedProject> {
  return remoteProjectCommandResultSchemas['project.new'].parse(
    await command(machineId, { op: 'project.new', name }, signal),
  )
}

/** How far a clone is, in words short enough for one line. */
export function cloneProgress({ stage, percent }: Pick<ProjectClone, 'stage' | 'percent'>): string {
  const word = {
    connecting: 'Connecting to the repository',
    downloading: 'Downloading',
    unpacking: 'Unpacking',
    adding: 'Adding the project',
  }[stage]
  return percent === null ? word : `${word} ${String(percent)}%`
}
