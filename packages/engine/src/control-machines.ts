import { ControlFailure } from '@ari/contracts/agent-control'
import type { Session, SessionWorkspace } from '@ari/contracts/session'
import type { LaunchEffortOption } from './launch-effort'
import type { ProjectAgentProvider } from './projects'

/** An agent as another machine has it; `unavailable` says in words why it cannot be used. */
export interface MachineProvider extends ProjectAgentProvider {
  models: {
    id: string
    label: string
    aliases?: readonly string[]
    efforts?: readonly LaunchEffortOption[]
  }[]
  unavailable?: string
}

/** A session whose agent runs on a paired machine. */
export type MachineSession = Session & { machine: NonNullable<Session['machine']> }

export function onMachine(session: Session | null | undefined): session is MachineSession {
  return session?.machine !== undefined
}

/** There is no code to take from a child while a turn of it runs. */
export const childAtWork = (): ControlFailure =>
  new ControlFailure(
    'invalid_request',
    'Wait for the child to settle before inspecting its snapshot.',
  )

/** The paired machines sessions of this PC may start agents on. */
export interface ControlMachines {
  /** Those the user lets agents work on, or the named one whatever its setting. Never connects. */
  list(projectId: string | null, name?: string): Promise<unknown>
  /** By name or id. Refuses one that is unknown, or that agents may not work on. */
  find(name: string): { id: string; name: string }
  /** Connects, and waits for a machine that sleeps. Only for what somebody asked for. */
  reach(machineId: string): Promise<void>
  providers(machineId: string): Promise<MachineProvider[]>
  efforts(
    machineId: string,
    kind: Session['driverKind'],
    modelId: string | null,
  ): Promise<readonly LaunchEffortOption[]>
  /**
   * Sets a session up on its machine with the code of `cwd`, or of the commit
   * `base`, and then creates it here. A session with this id that is there
   * already is taken as it is; one that `create` refuses is deleted there.
   */
  launch<T>(
    input: { session: MachineSession; cwd: string; base?: string; signal?: AbortSignal },
    create: (workspace: SessionWorkspace) => Promise<T>,
  ): Promise<T>
  /** Whether it is connected now. Never connects. */
  connected(machineId: string): boolean
  /** Reaches the machine and brings the chat up to date. */
  refresh(session: MachineSession): Promise<void>
  /**
   * Makes sure the code here is that of the last turn. With `reach` it looks at
   * the agent first, and refuses one that is at work. Without, it takes what is
   * here or can be fetched now, and fails otherwise.
   */
  sync(session: MachineSession, reach: boolean): Promise<void>
  /** Whether what is left of a deleted session there waits until the machine is connected again. */
  removing(sessionId: string): boolean
}
