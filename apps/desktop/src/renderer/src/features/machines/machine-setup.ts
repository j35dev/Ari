import { useSyncExternalStore } from 'react'
import { LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { remoteProjectCatalogSchema, type ProjectClone } from '@ari/contracts/remote'
import { createLogger } from '@ari/shared/logger'
import { rpc } from '../../lib/rpc'
import { isLooseGroup } from './loose-group'
import { queryMachineMetadata } from './machine-inventory'
import {
  canSetUpProjects,
  cloneProject,
  UPDATE_FOR_PROJECTS,
} from './machine-projects'
import { connectMachine } from './reaching'
import { messageOf } from './remote-client'
import { remoteCheckout, repositoryGroupKey } from './repository-groups'

const log = createLogger('machines:setup')

/**
 * Getting a chosen machine ready for one draft: connecting it, and cloning the
 * project there when it has none. It lives outside the draft's view, because
 * the user may look at other chats while a clone runs.
 */
export interface MachineSetup {
  hostId: string
  hostName: string
  groupId: string
  status: 'connecting' | 'checking' | 'cloning' | 'ready' | 'failed'
  clone: Pick<ProjectClone, 'stage' | 'percent'> | null
  /** The machine had the repository already, so nothing was cloned. */
  existing: boolean
  /** This PC has work the machine cannot get from the remote. */
  unpushed: boolean
  projectId: string | null
  error: string | null
  /** A message waits for the machine, and its draft takes no changes meanwhile. */
  held: boolean
  /** Why the message that waited was not sent. */
  sendError: string | null
}
export interface MachineSetupInput {
  hostId: string
  hostName: string
  groupId: string
  /** This PC's copy of the project, which knows where it can be cloned from. */
  localProjectId: string | null
  /** The project on that machine, where it is known, so that connecting is enough. */
  projectThere?: string | null
}

const setups = new Map<
  string,
  { setup: MachineSetup; stop: AbortController; done: Promise<string | null> }
>()
const listeners = new Set<() => void>()

function change(draftId: string, stop: AbortController, next: Partial<MachineSetup>): void {
  const entry = setups.get(draftId)
  // One that was replaced or cancelled has nothing more to say.
  if (entry?.stop !== stop) return
  entry.setup = { ...entry.setup, ...next }
  for (const listener of listeners) listener()
}

export function startMachineSetup(draftId: string, input: MachineSetupInput): void {
  endMachineSetup(draftId)
  const stop = new AbortController()
  const entry: { setup: MachineSetup; stop: AbortController; done: Promise<string | null> } = {
    setup: {
      hostId: input.hostId,
      hostName: input.hostName,
      groupId: input.groupId,
      status: 'connecting',
      clone: null,
      existing: false,
      unpushed: false,
      projectId: null,
      error: null,
      held: false,
      sendError: null,
    },
    stop,
    done: Promise.resolve(null),
  }
  setups.set(draftId, entry)
  entry.done = run(input, stop.signal, (next) => change(draftId, stop, next)).then(
    (projectId) => {
      change(draftId, stop, { status: 'ready', projectId })
      return stop.signal.aborted ? null : projectId
    },
    (error: unknown) => {
      if (stop.signal.aborted) return null
      log.warn('machine setup failed')
      change(draftId, stop, { status: 'failed', error: messageOf(error) })
      return null
    },
  )
  for (const listener of listeners) listener()
}

/** Stops what is still running for a draft and forgets it. */
export function endMachineSetup(draftId: string): void {
  const entry = setups.get(draftId)
  if (!entry) return
  setups.delete(draftId)
  entry.stop.abort()
  for (const listener of listeners) listener()
}

/** The project to send to, or null when the setup failed or was cancelled. */
export const machineSetupDone = (draftId: string): Promise<string | null> =>
  setups.get(draftId)?.done ?? Promise.resolve(null)

export function holdMessage(draftId: string): void {
  const entry = setups.get(draftId)
  if (entry) change(draftId, entry.stop, { held: true, sendError: null })
}
export function releaseMessage(draftId: string, sendError: string | null): void {
  const entry = setups.get(draftId)
  if (entry) change(draftId, entry.stop, { held: false, sendError })
}

const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}
export const useMachineSetup = (draftId: string): MachineSetup | null =>
  useSyncExternalStore(subscribe, () => setups.get(draftId)?.setup ?? null)

async function run(
  { hostId, hostName, groupId, localProjectId, projectThere }: MachineSetupInput,
  signal: AbortSignal,
  onChange: (next: Partial<MachineSetup>) => void,
): Promise<string> {
  const machine = await connectMachine(hostId, signal)
  if (projectThere) return projectThere
  if (isLooseGroup(groupId)) {
    if (machine.identity?.looseChats !== true)
      throw new Error('Update Ari on this machine to start chats without a project there.')
    return LOOSE_PROJECT_ID
  }
  onChange({ status: 'checking' })
  const { projects } = remoteProjectCatalogSchema.parse(
    await queryMachineMetadata(hostId, { op: 'project.catalog' }),
  )
  signal.throwIfAborted()
  const there = projects.find(
    (project) =>
      project.status !== 'missing' &&
      repositoryGroupKey(remoteCheckout({ id: hostId, name: hostName }, project)) === groupId,
  )
  if (there) return there.id
  if (!canSetUpProjects(machine)) throw new Error(UPDATE_FOR_PROJECTS)
  if (localProjectId === null) throw new Error(NOT_ON_THIS_PC)
  const source = await rpc.invoke('project.cloneSource', { id: localProjectId })
  signal.throwIfAborted()
  if (source.url === null) throw new Error(NO_REMOTE)
  onChange({ status: 'cloning', unpushed: source.unpushed })
  const clone = await cloneProject(
    hostId,
    { url: source.url },
    { signal, onProgress: ({ stage, percent }) => onChange({ clone: { stage, percent } }) },
  )
  // What is pushed or not says nothing about a folder that was there before.
  if (clone.existing) onChange({ existing: true, unpushed: false })
  return clone.projectId
}

export const NO_REMOTE =
  'This project has no Git remote, so another machine has nowhere to clone it from.'
export const NOT_ON_THIS_PC =
  'This project is not on this PC, so Ari does not know where to clone it from.'
