import { createHostDraftClient } from '../session/session-draft-client'
import type { ProjectDraftClient } from './ProjectDraft'
import { createSessionClient } from '../session/session-client'
import type { AttachmentRef } from '@ari/contracts/attachments'
import type { RemoteModelCatalog, RemoteProjectWorkspaces } from '@ari/contracts/remote'
import type { ProjectAgent } from '@ari/contracts/project'
import { rpc } from '../../lib/rpc'
import { isLooseGroup } from './loose-group'

/** Translate shell presentation into the session owner's fixed host facade. */
export function remoteProjectDraftClient(machineId: string, draftId: string): ProjectDraftClient {
  const client = createHostDraftClient(machineId, draftId)
  return {
    catalog: () => client.catalog(), workspaces: (projectId) => client.workspaces(projectId),
    create: ({ projectId, title, pick, workspaceToken, workspaceMode }) => client.create({
      projectId, title, ...pick, ...(workspaceToken ? { workspaceToken } : {}), workspaceMode: workspaceMode ?? 'auto',
    }),
    stage: async (scope, files) => (await client.stage(scope, files)).map((ref) => ref.id),
    prompt: async (scope, { text, attachmentIds }) => { await client.firstPrompt(scope, text, attachmentIds) },
    checkCreate: () => client.checkCreation(),
    checkPrompt: async (_draftId, scope) => { await client.checkPrompt(scope); return true },
  }
}

/** Local creation retains the shell's existing reuse and unknown-start guards. */
export function localProjectDraftClient(options: {
  catalog: () => Promise<RemoteModelCatalog>
  create: (projectId: string, pick: ProjectAgent, workspaceMode: 'auto' | 'isolated' | 'shared') => Promise<string>
}): ProjectDraftClient {
  const attachments = new Map<string, AttachmentRef[]>()
  return {
    catalog: options.catalog,
    workspaces: (projectId) => Promise.resolve<RemoteProjectWorkspaces>({ projectId, truncated: false, options: [
      { token: 'isolated', label: 'A copy of the project', kind: 'worktree', branch: null, workspaceMode: 'isolated' },
    ] }),
    create: async ({ projectId, pick, workspaceMode }) => ({ kind: 'local',
      sessionId: await options.create(projectId, pick, workspaceMode ?? 'auto') }),
    stage: async (scope, files) => {
      if (scope.kind !== 'local') throw new Error('This draft belongs to This PC.')
      const refs = await createSessionClient(scope).stageImages(files)
      attachments.set(scope.sessionId, refs)
      return refs.map((ref) => ref.id)
    },
    prompt: async (scope, { text, attachmentIds }) => {
      if (scope.kind !== 'local') throw new Error('This draft belongs to This PC.')
      const refs = attachments.get(scope.sessionId) ?? []
      if (attachmentIds.some((id) => !refs.some((ref) => ref.id === id))) throw new Error('Draft images must be reattached on This PC.')
      const result = await createSessionClient(scope).invoke('command.dispatch', {
        command: { type: 'turn.start', sessionId: scope.sessionId, text, attachments: refs },
      })
      if (!result.accepted) throw new Error(result.reason ?? 'The first prompt was refused.')
    },
    // This PC's own session list is authoritative: the start either left an
    // empty session in the project (reused, as a fresh start would) or made none.
    checkCreate: async (_draftId, projectId) => {
      const empty = (await rpc.invoke('session.list'))
        .filter((session) => isLooseGroup(projectId) ? isLooseGroup(session.projectId) : session.projectId === projectId)
        .filter((session) => session.messageCount === 0 && !session.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      return empty ? { kind: 'local', sessionId: empty.id } : 'not-created'
    },
    checkPrompt: async (_draftId, scope) => {
      if (scope.kind !== 'local') throw new Error('This draft belongs to This PC.')
      await createSessionClient(scope).invoke('session.load', { sessionId: scope.sessionId })
      return false
    },
  }
}
