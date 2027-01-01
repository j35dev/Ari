import { ControlFailure, type CreatedProject } from '@ari/contracts/agent-control'
import { hasPathCharacters } from '@ari/contracts/project'
import {
  REMOTE_PROJECT_OPERATIONS,
  remoteProjectCommandResultSchemas,
  remoteProjectQueryResultSchemas,
  type RemoteCommand,
  type RemoteOperation,
  type RemoteProjectCommand,
} from '@ari/contracts/remote'
import type { RemoteCaller } from '@ari/remote-gateway/host'
import type { FoundRepositoryList } from './found-repositories'
import type { ProjectClones } from './project-clone'

/** What a paired device approved for every project may do to put one on this computer. */
export interface RemoteProjectsHost {
  clones: Pick<ProjectClones, 'start' | 'get' | 'cancel'>
  found: Pick<FoundRepositoryList, 'list' | 'add'>
  create: (name: string) => Promise<Pick<CreatedProject, 'projectId' | 'name'>>
}

type Outcome = { ok: true; result: unknown } | { ok: false; code: string; message: string }

export function isRemoteProjectOperation(op: RemoteOperation): boolean {
  return (REMOTE_PROJECT_OPERATIONS as readonly string[]).includes(op)
}
export function isRemoteProjectCommand(command: RemoteCommand): command is RemoteProjectCommand {
  return isRemoteProjectOperation(command.op)
}

/** A new project belongs to none of the projects a limited device was given. */
const mayAdd = (caller: RemoteCaller | undefined): caller is RemoteCaller =>
  caller?.allProjects === true

export async function queryRemoteProjects(
  host: RemoteProjectsHost,
  caller: RemoteCaller | undefined,
  op: RemoteOperation,
  params: Record<string, unknown>,
): Promise<unknown> {
  if (!mayAdd(caller)) return null
  if (op === 'project.clone.get')
    return remoteProjectQueryResultSchemas[op].parse(
      host.clones.get(caller.deviceId, String(params['cloneId'])),
    )
  return remoteProjectQueryResultSchemas['project.found'].parse(
    await host.found.list(caller.deviceId),
  )
}

export async function executeRemoteProject(
  host: RemoteProjectsHost,
  caller: RemoteCaller | undefined,
  command: RemoteProjectCommand,
): Promise<Outcome> {
  if (!mayAdd(caller))
    return {
      ok: false,
      code: 'unsupported_capability',
      message: 'Adding a project needs access to all projects on this machine.',
    }
  const done = (result: unknown): Outcome => ({
    ok: true,
    result: remoteProjectCommandResultSchemas[command.op].parse(result),
  })
  if (command.op === 'project.clone') {
    const started = host.clones.start(caller.deviceId, command)
    return started.ok
      ? done(started.clone)
      : { ok: false, code: 'unsupported_capability', message: started.reason }
  }
  if (command.op === 'project.clone.cancel')
    return done({ cancelled: host.clones.cancel(caller.deviceId, command.cloneId) })
  if (command.op === 'project.found.add') {
    const added = await host.found.add(caller.deviceId, command.token)
    return added
      ? done(added)
      : {
          ok: false,
          code: 'conflict',
          message: 'That repository moved, or the list is old. Open the list again.',
        }
  }
  if (hasPathCharacters(command.name))
    return {
      ok: false,
      code: 'unsupported_capability',
      message: 'A project’s name cannot be a folder path.',
    }
  try {
    const { projectId, name } = await host.create(command.name)
    return done({ projectId, name })
  } catch (error) {
    // The reasons name folders of this computer, which a paired device is never told.
    return {
      ok: false,
      code: 'conflict',
      message:
        error instanceof ControlFailure && error.code === 'uncertain_outcome'
          ? 'The folder was made, but the project could not be finished on this machine.'
          : 'The project folder could not be made on this machine.',
    }
  }
}
