import type { SessionCreateParams } from '@ari/contracts/rpc'
import type { Session, SessionWorkspace } from '@ari/contracts/session'
import type { ExternalSource } from '@ari/contracts/external'
import { isChatProjectId } from '@ari/contracts/loose'
import { withChatFolder, type ChatFolders } from './chat-folders'

export interface SessionCreateDeps {
  loadProject: (projectId: string) => Promise<unknown>
  /** Makes the folder of a chat started without a project. */
  chats?: Pick<ChatFolders, 'create'>
  createSession: (session: Session) => Promise<void>
  prepareRootWorkspace?: (
    session: Session,
    mode?: 'auto' | 'isolated' | 'shared',
    baseSnapshotCommit?: string,
  ) => Promise<SessionWorkspace>
}

export async function createSession(
  deps: SessionCreateDeps,
  params: SessionCreateParams,
  /** Trusted host-issued workspace selection; never accepted by the local RPC schema. */
  selection?: {
    baseSnapshotCommit?: string
    sessionId?: string
    externalSource?: ExternalSource
    admissionGuard?: () => void
  },
): Promise<{ sessionId: string }> {
  return withChatFolder(deps.chats, params.projectId, (projectId) =>
    createInProject(deps, { ...params, projectId }, selection),
  )
}

async function createInProject(
  deps: SessionCreateDeps,
  params: SessionCreateParams,
  selection: Parameters<typeof createSession>[2],
): Promise<{ sessionId: string }> {
  // A session always runs inside a folder: without one there is no workspace
  // to jail the terminal and file tools against. An unknown id means a caller
  // skipped choosing one; fail loudly rather than minting an Unfiled session.
  await deps.loadProject(params.projectId)
  selection?.admissionGuard?.()
  const sessionId =
    selection?.sessionId ??
    `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`
  const session: Session = {
    id: sessionId,
    projectId: params.projectId,
    title: params.title,
    driverKind: params.driverKind,
    modelId: params.modelId,
    permissionMode: params.permissionMode,
    ...(selection?.externalSource ? { externalSource: selection.externalSource } : {}),
    ...(params.effort !== undefined ? { effort: params.effort } : {}),
    ...(params.speed ? { speed: params.speed } : {}),
    ...(params.lead === true ? { lead: true as const } : {}),
    status: 'idle',
    createdAt: Date.now(),
    updatedAt: Date.now(),
  }
  // A chat's folder is its own, so nothing else can be busy in it.
  if (isChatProjectId(params.projectId)) session.workspace = { kind: 'project' }
  else if (deps.prepareRootWorkspace)
    session.workspace = await deps.prepareRootWorkspace(
      session,
      params.workspaceMode,
      selection?.baseSnapshotCommit,
    )
  selection?.admissionGuard?.()
  await deps.createSession(session)
  return { sessionId }
}
