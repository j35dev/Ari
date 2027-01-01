import type { ChiefBrain, ChiefView } from '@ari/contracts/chiefs'
import {
  remoteChiefCommandSchema,
  type RemoteChief,
  type RemoteChiefCommand,
  type RemoteChiefDetails,
} from '@ari/contracts/remote'
import type { ChiefService } from './chiefs/service'

/** The Chief service, narrowed to what a paired phone may do with it. */
export type RemoteChiefsHost = Pick<
  ChiefService,
  'enabled' | 'mark' | 'list' | 'board' | 'open' | 'create' | 'update' | 'remove'
>

type Refusal = { ok: false; code: string; message: string }
type Outcome = { ok: true; result: unknown } | Refusal

/** What the host decides for the calling device, asked again whenever something was waited for. */
export interface ChiefAccess {
  /** Whether the device was granted this project and still is. */
  reaches: (projectId: string) => boolean
  hasProject: (projectId: string) => Promise<boolean>
  /** Whether this chat still exists and is not archived. */
  chatOpen: (sessionId: string) => Promise<boolean>
  /** Refuses a provider, model or effort this computer does not offer. */
  checkBrain: (brain: ChiefBrain) => Promise<{ ok: true; modelId: string | null } | Refusal>
}

/** The same answer for a Chief that is gone and one the device may not know of. */
const NO_CHIEF: Refusal = { ok: false, code: 'not_found', message: 'no such Chief' }

const CHIEFS_OFF: Refusal = {
  ok: false,
  code: 'refused',
  message: 'Chiefs are turned off in Settings on your computer.',
}

async function remoteChief(view: ChiefView, access: ChiefAccess): Promise<RemoteChief> {
  const { chief, ...state } = view
  const { id, projectId, name, look, driverKind, modelId, effort, agents, sessionId } = chief
  return {
    ...state,
    id,
    projectId,
    name,
    look,
    driverKind,
    modelId,
    effort,
    agents,
    sessionId: sessionId !== null && (await access.chatOpen(sessionId)) ? sessionId : null,
  }
}

export async function queryRemoteChiefs(
  chiefs: RemoteChiefsHost,
  op: 'chiefs.list' | 'chiefs.get',
  params: Record<string, unknown>,
  access: ChiefAccess,
): Promise<RemoteChief[] | RemoteChiefDetails | null> {
  // Null rather than an empty list, so the phone offers no first Chief either.
  if (!chiefs.enabled) return null
  const views = (await chiefs.list()).filter((view) => access.reaches(view.chief.projectId))
  if (op === 'chiefs.list') return Promise.all(views.map((view) => remoteChief(view, access)))
  const view = views.find((entry) => entry.chief.id === params['chiefId'])
  if (view === undefined) return null
  const [chief, board] = await Promise.all([remoteChief(view, access), chiefs.board(view.chief.id)])
  return { chief, instructions: view.chief.instructions, board }
}

export function isRemoteChiefCommand(command: { op: string }): command is RemoteChiefCommand {
  return remoteChiefCommandSchema.safeParse(command).success
}

/** Runs one Chief command; what it returns is what the phone needs to redraw. */
export async function executeRemoteChief(
  chiefs: RemoteChiefsHost,
  command: RemoteChiefCommand,
  access: ChiefAccess,
): Promise<Outcome> {
  /** The brains as this computer names them, or why it cannot run one. */
  async function checked<T extends ChiefBrain | null | undefined>(brain: T): Promise<T | Refusal> {
    if (!brain) return brain
    const answer = await access.checkBrain(brain)
    return answer.ok ? { ...brain, modelId: answer.modelId } : answer
  }
  const refused = (value: unknown): value is Refusal =>
    typeof value === 'object' && value !== null && 'ok' in value

  if (!chiefs.enabled) return CHIEFS_OFF
  if (command.op === 'chiefs.create') {
    const { projectId } = command
    const { driverKind, modelId, effort = null, agents, ...rest } = command.chief
    if (!access.reaches(projectId) || !(await access.hasProject(projectId)))
      return { ok: false, code: 'not_found', message: 'no such project' }
    const own = await checked({ driverKind, modelId, effort })
    if (refused(own)) return own
    const theirs = await checked(agents)
    if (refused(theirs)) return theirs
    if (!access.reaches(projectId))
      return { ok: false, code: 'not_found', message: 'no such project' }
    const view = await chiefs.create({
      ...rest,
      projectId,
      ...own,
      ...(theirs === undefined ? {} : { agents: theirs }),
    })
    return { ok: true, result: { chief: await remoteChief(view, access) } }
  }

  const find = async (): Promise<ChiefView | undefined> =>
    (await chiefs.list()).find(
      ({ chief }) => chief.id === command.chiefId && access.reaches(chief.projectId),
    )
  const found = await find()
  if (found === undefined) return NO_CHIEF
  const { id, projectId } = found.chief
  switch (command.op) {
    case 'chiefs.open': {
      await chiefs.open(id)
      const opened = await find()
      if (opened === undefined) return NO_CHIEF
      return { ok: true, result: { chief: await remoteChief(opened, access) } }
    }
    case 'chiefs.update': {
      const { brain, agents, ...rest } = command.patch
      const own = await checked(brain)
      if (refused(own)) return own
      const theirs = await checked(agents)
      if (refused(theirs)) return theirs
      if (!access.reaches(projectId)) return NO_CHIEF
      const view = await chiefs.update(id, {
        ...rest,
        ...own,
        ...(theirs === undefined ? {} : { agents: theirs }),
      })
      return { ok: true, result: { chief: await remoteChief(view, access) } }
    }
    case 'chiefs.remove':
      return { ok: true, result: await chiefs.remove(id) }
  }
}
