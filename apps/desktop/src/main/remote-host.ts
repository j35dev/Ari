import { realpath } from 'node:fs/promises'
import { join, sep } from 'node:path'
import { GitService } from '@ari/engine/git'
import { parseDiff, type DiffFile } from '@ari/shared/diff-parse'
import { createLogger } from '@ari/shared/logger'
import { driverKindSchema, type DriverKind, type PermissionMode } from '@ari/contracts/common'
import type { Command } from '@ari/contracts/commands'
import { transcriptMark, type Message } from '@ari/contracts/message'
import type {
  RemoteAccounts,
  RemoteAgentCommand,
  RemoteAllowance,
  RemoteApproval,
  RemoteAttention,
  RemoteBotCommand,
  RemoteChiefCommand,
  RemoteChanges,
  RemoteCommand,
  RemoteEffortOption,
  RemoteInput,
  RemoteModelCatalog,
  RemoteOperation,
  RemoteProject,
  RemoteProjectCommand,
  RemoteWorker,
  RemotePushSubscription,
  RemoteRedeem,
  RemoteSessionSummary,
} from '@ari/contracts/remote'
import type { Session } from '@ari/contracts/session'
import { HELM_PROJECT_ID, isHiddenProjectId } from '@ari/contracts/helm'
import { isBotProjectId } from '@ari/contracts/bots'
import { isChatProjectId, LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import { runningBackgroundTasks } from '@ari/contracts/background-task'
import { withChatFolder, type ChatFolders } from './chat-folders'
import { descendantIds } from './subtree-ids'
import {
  REMOTE_BOT_OPERATIONS,
  REMOTE_CHIEF_OPERATIONS,
  REMOTE_PROJECT_OPERATIONS,
  REMOTE_AGENT_OPERATIONS,
} from '@ari/contracts/remote'
import type { ResetChoice } from '@ari/contracts/usage-reset'
import {
  executeRemoteBot,
  isRemoteBotCommand,
  queryRemoteBots,
  type RemoteBotsHost,
} from './remote-bots'
import {
  executeRemoteChief,
  isRemoteChiefCommand,
  queryRemoteChiefs,
  type ChiefAccess,
  type RemoteChiefsHost,
} from './remote-chiefs'
import {
  executeRemoteProject,
  isRemoteProjectCommand,
  isRemoteProjectOperation,
  queryRemoteProjects,
  type RemoteProjectsHost,
} from './remote-projects'
import {
  isRemoteAgentCommand,
  isRemoteAgentOperation,
  type RemoteAgentAccess,
  type RemoteAgents,
} from './remote-agents'
import type {
  ProviderAccountsResult,
  ProviderAllowance,
  RpcResults,
  SessionSummary,
} from '@ari/contracts/rpc'
import type { RemoteCaller, RemoteHost } from '@ari/remote-gateway/host'
import type { PairingService } from '@ari/remote-gateway/pairing'
import type { Engine } from './engine'
import type { SessionStore } from '@ari/engine/session-store'
import { pendingOf } from '@ari/engine/dispatcher'
import type { SessionReadModel } from '@ari/engine/projection'
import { findPending } from '@ari/contracts/pending-messages'
import { queryRemoteFiles } from './remote-files'
import { RemoteAttachments } from './remote-attachments'
import { readSharedFile } from './remote-shared-files'
import { readTranscriptPage } from './remote-transcript'
import type { AttachmentStore } from './attachments'
import type { AttachmentRef, QueuedMessage } from '@ari/contracts/attachments'
import type { RemoteTerminals } from './remote-terminals'
import type { RemoteIntegration } from './remote-integration'
import { ControlFailure, type ChildTask } from '@ari/contracts/agent-control'
import type { RemoteForkCommand, RemoteForkResult } from './remote-fork'
import { resolveOfferedModel } from '@ari/providers/catalogs'
import { remoteCatalogDefaults } from './remote-catalog'
import type { Project } from '@ari/contracts/project'
import type {
  SessionCreateParams,
  SourceControlResult,
  SourceControlContext,
  GitSummary,
  GitReviewManifest,
} from '@ari/contracts/rpc'
import {
  REMOTE_PROTOCOL_VERSION,
  remoteDesktopSessionResultSchema,
  remoteDesktopCommandSchema,
  remoteDesktopCommandResultSchemas,
  remoteDesktopQueryResultSchemas,
  type RemoteDesktopCommand,
  type RemoteDesktopQuery,
  type RemoteHostResources,
  type RemoteHostVersion,
} from '@ari/contracts/remote'
import {
  HostResourceSampler,
  RemoteWorkspaceSelections,
  repositoryIdentities,
} from './remote-host-metadata'
import {
  indexRemoteFiles,
  readRemotePlan,
  readRemoteTurnDiff,
  readRemoteTurnFile,
  safeSnapshotPath,
  stageRemotePaste,
} from './remote-desktop-reads'
import type { JournalEvent } from '@ari/contracts/events'

function desktopEvent(event: JournalEvent): JournalEvent {
  if (event.type === 'session.ref.observed') return { ...event, ref: 'remote-context' }
  if (event.type === 'session.created' && event.session.workspace?.kind === 'managed-worktree')
    return {
      ...event,
      session: { ...event.session, workspace: { ...event.session.workspace, path: '.' } },
    }
  return event
}

const defaultResources = new HostResourceSampler()

/** How long a freshly running session counts as live before its turn task is seen. */
const LIVE_GRACE_MS = 15_000

/**
 * The page of a transcript a remote client asked for: the newest `limit`
 * messages, or those before `before`. Without `limit` every message is
 * returned, which is what clients from before paging expect.
 */
export function pageMessages(
  messages: Message[],
  params: Record<string, unknown>,
): { messages: Message[]; earlier?: number } {
  const limit = typeof params['limit'] === 'number' ? params['limit'] : undefined
  if (limit === undefined) return { messages }
  const before = typeof params['before'] === 'string' ? params['before'] : undefined
  const index = before === undefined ? -1 : messages.findIndex((message) => message.id === before)
  const end = before === undefined ? messages.length : index < 0 ? 0 : index
  const start = Math.max(0, end - limit)
  return { messages: messages.slice(start, end), earlier: start }
}

/** More events than this, or more text in them, and a fresh page is the lighter answer. */
const MAX_NEWER_EVENTS = 2000
const MAX_NEWER_CHARACTERS = 512 * 1024

export interface RemoteDesktopDeps {
  projects: () => Promise<Project[]>
  createSession: (
    params: SessionCreateParams,
    selection?: { baseSnapshotCommit?: string },
  ) => Promise<{ sessionId: string }>
  resources?: () => RemoteHostResources | Promise<RemoteHostResources>
  version: () => RemoteHostVersion
  stopChildren: (sessionId: string) => Promise<{ stopped: number }>
  /** Deleting from the archive, as the desktop's sidebar does it. */
  archive?: {
    /** One session and everything below it. */
    destroy: (sessionId: string) => Promise<void>
    empty: (sessionIds: string[]) => Promise<{ deletedIds: string[] }>
  }
  resume: {
    get: (sessionId: string) => Promise<{ at: number | null }>
    schedule: (sessionId: string, at: number) => Promise<{ at: number }>
    cancel: (sessionId: string) => Promise<{ cancelled: boolean }>
  }
  scm: {
    summary: (sessionId: string) => Promise<SourceControlResult<GitSummary>>
    status: (sessionId: string) => Promise<SourceControlResult<SourceControlContext>>
    review: (
      sessionId: string,
      comparison: Extract<RemoteDesktopQuery, { op: 'scm.desktop.review' }>['comparison'],
    ) => Promise<SourceControlResult<GitReviewManifest>>
    diff: (
      sessionId: string,
      snapshotId: string,
      path: string,
      context: number,
    ) => Promise<SourceControlResult<string>>
  }
}

/**
 * The desktop's implementation of the gateway's port.
 *
 * Everything a remote client can reach goes through here, and what it can
 * reach is the list in {@linkcode OPERATIONS} — not the RPC surface the
 * renderer uses. Optional terminal access requires an explicit device grant;
 * files use the session workspace boundary. No provider login or arbitrary
 * IPC is exposed. Forking uses a fixed native delegation operation in process.
 *
 * Two rules shape every method below:
 *
 * A device sees only the projects the user granted it at pairing. The check is
 * on the session's own `projectId` read from the journal, never on a project id
 * the caller supplied, so a device cannot name its way into someone else's
 * session.
 *
 * A paired phone chooses a session's effort and permission mode as the desktop
 * composer does. The desktop's configured mode is only the default for a
 * session the phone created without choosing.
 */

/** Rebuilt field by field, so the ids that redeem a banked reset stay on the desktop. */
function remoteAllowance(kind: DriverKind, allowance: ProviderAllowance): RemoteAllowance {
  return {
    driverKind: kind,
    status: allowance.status,
    windows: allowance.windows.map((window) => ({
      label: window.label,
      usedPercent: Math.min(100, Math.max(0, window.usedPercent)),
      resetsAt: window.resetsAt,
      ...(window.resetText === undefined ? {} : { resetText: window.resetText }),
    })),
    bankedResets: Math.max(0, allowance.resetCredits?.availableCount ?? 0),
    ...(allowance.resetCredits?.credits?.length
      ? {
          resets: allowance.resetCredits.credits
            .slice(0, 50)
            .map(({ expiresAt, kind: refills, title, next, creditId }) => ({
              expiresAt,
              ...(refills ? { kind: refills } : {}),
              ...(title ? { title } : {}),
              ...(next ? { next } : {}),
              ...(creditId ? { pick: true as const } : {}),
            })),
        }
      : {}),
    updatedAt: allowance.updatedAt,
  }
}

/** A label, a state and a plan per account; the address it is signed in with stays here. */
function remoteAccounts(
  kind: DriverKind,
  listed: ProviderAccountsResult | undefined,
): RemoteAccounts {
  return {
    driverKind: kind,
    accounts: (listed?.supported === true ? listed.accounts : []).map((account) => ({
      id: account.id,
      label: account.label,
      active: account.active,
      signedIn: account.identity?.signedIn ?? null,
      plan: account.identity?.plan ?? null,
    })),
  }
}

export interface RemoteHostDeps {
  engine: Engine
  store: SessionStore
  /** Providers this desktop can actually drive right now. */
  driverKinds: readonly DriverKind[] | (() => readonly DriverKind[])
  /**
   * The mode for a session whose creator did not choose one. Read at call time
   * rather than captured, so changing the setting takes effect without
   * restarting the gateway.
   */
  defaultPermissionMode: () => PermissionMode
  /** Provider for a session created from a phone, when the user has a default. */
  defaultDriverKind: () => DriverKind | null
  /** Whether a project id names a project on this machine. */
  hasProject: (projectId: string) => Promise<boolean>
  /** Every project this desktop has registered, for the phone's picker. */
  listProjects: () => Promise<{ id: string; name: string }[]>
  /** Providers this desktop can run, with their catalog models. */
  listModels: () => Promise<RemoteModelCatalog['providers']>
  /**
   * Effort levels for one model, where they differ from the provider's list.
   * May start an agent to ask it, so the implementation is expected to cache.
   */
  effortsForModel?: (kind: DriverKind, modelId: string | null) => Promise<RemoteEffortOption[]>
  /** The account allowance the desktop's own usage pill reads; never throws. */
  allowance?: (kind: DriverKind) => Promise<ProviderAllowance>
  /** Spends one banked reset of the account a provider runs as, as the usage pill's button does. */
  redeemReset?: (
    kind: DriverKind,
    reset?: ResetChoice,
  ) => Promise<RpcResults['providers.consumeResetCredit']>
  /** A provider's accounts and the switch between them. Signing one in is not offered remotely. */
  accounts?: {
    list: (kind: DriverKind) => Promise<ProviderAccountsResult>
    activate: (kind: DriverKind, accountId: string) => Promise<ProviderAccountsResult>
  }
  /** Owns the device records `device.list` and `device.revoke` read and write. */
  pairing: PairingService
  mintSessionId: () => string
  /** Makes the folder of a chat started without a project. */
  chats?: Pick<ChatFolders, 'create'>
  /** The children a session delegated to, as the desktop's own task cards read them. */
  tasks?: (sessionId: string) => Promise<ChildTask[]>
  /** Whether a session still has work of its own to do while no turn runs. */
  backgroundWork?: (sessionId: string) => boolean
  attachments?: Pick<AttachmentStore, 'stage' | 'read'>
  terminals?: Pick<RemoteTerminals, 'execute' | 'read'>
  integration?: RemoteIntegration
  fork?: (
    deviceId: string,
    command: RemoteForkCommand & { driverKind: DriverKind; modelId?: string },
  ) => Promise<RemoteForkResult>
  desktop?: RemoteDesktopDeps
  /**
   * Aria's one chat on this computer. `enabled` is read at call time, so turning
   * her off at the desktop closes the phone's way in without a restart.
   */
  aria?: {
    enabled: () => boolean
    open: () => Promise<{ sessionId: string }>
    newChat: () => Promise<{ sessionId: string }>
  }
  /**
   * Bots: their list, panel and chats. Like Aria they work across every
   * project, so only a device approved for all projects reaches them.
   */
  bots?: () => RemoteBotsHost | null
  /** Chiefs. Each belongs to a project, and only a device granted that project reaches it. */
  chiefs?: () => RemoteChiefsHost | null
  /** Cloning, adding and making projects here, for a device approved for all of them. */
  projects?: RemoteProjectsHost
  /** Agents that sessions of another computer run here. */
  agents?: RemoteAgents
  /**
   * Web Push to a phone that asked for it. The subscription is filed under the
   * calling device, with what that device could reach when it subscribed.
   */
  push?: {
    publicKey: () => string
    /** False for an address that cannot be a browser's push service. */
    subscribe: (
      deviceId: string,
      subscription: RemotePushSubscription,
      scope: { allProjects: boolean; projectIds: readonly string[] },
    ) => boolean
    unsubscribe: (deviceId: string) => void
  }
}

/**
 * Whether a device approved for `scope` may read and be told about a session
 * living in `projectId`. Aria's home is open only to a device approved for
 * every project, and only while she is turned on. A chat without a project is
 * in none of the projects a limited device was given, so it stays closed too.
 */
export function remoteReaches(
  scope: { allProjects?: boolean; projectIds: readonly string[] },
  projectId: string,
  ariaEnabled: boolean,
  botsOpen = false,
): boolean {
  if (projectId === HELM_PROJECT_ID) return scope.allProjects === true && ariaEnabled
  if (isBotProjectId(projectId)) return scope.allProjects === true && botsOpen
  if (projectId === LOOSE_PROJECT_ID || isChatProjectId(projectId))
    return scope.allProjects === true
  return (
    !isHiddenProjectId(projectId) &&
    (scope.allProjects === true || scope.projectIds.includes(projectId))
  )
}

const OPERATIONS: readonly RemoteOperation[] = [
  'session.list',
  'session.get',
  'session.create',
  'session.archive',
  'session.update',
  'attention.list',
  'files.list',
  'files.read',
  'session.prompt',
  'session.queue',
  'session.steer',
  'session.interrupt',
  'approval.respond',
  'input.respond',
  'changes.files',
  'changes.diff',
  'project.list',
  'models.list',
  'events.subscribe',
  'device.list',
  'device.revoke',
]

export function createRemoteHost(deps: RemoteHostDeps): RemoteHost {
  const { store, engine, pairing } = deps
  const attachments =
    deps.attachments === undefined ? null : new RemoteAttachments(deps.attachments)
  const workspaces = new RemoteWorkspaceSelections()
  const reviews = new Map<string, { workspace: string; manifest: GitReviewManifest }>()
  const currentCaller = (caller: RemoteCaller): RemoteCaller | undefined =>
    caller.revalidate ? caller.revalidate() : caller

  async function projectCatalog(caller: RemoteCaller) {
    const projects = deps.desktop
      ? await deps.desktop.projects()
      : (await deps.listProjects()).map((project) => ({
          ...project,
          path: '',
          status: 'missing' as const,
          defaultAgent: null,
        }))
    const sessions = await store.listSessions()
    const listed = projects.slice(0, 512)
    const identityOf = (project: (typeof listed)[number]) =>
      project.status === 'ok' && project.path ? repositoryIdentities.read(project.path) : null
    // All at once: the window's first page waits for this list, however many projects there are.
    for (const project of listed) if (granted(caller, project.id)) void identityOf(project)
    const rows = []
    for (const project of listed) {
      const live = currentCaller(caller)
      if (!live || !granted(live, project.id)) continue
      const identity = await identityOf(project)
      rows.push({
        id: project.id,
        name: project.name,
        status: project.status,
        defaultAgent: project.defaultAgent ?? null,
        repositoryIdentity: identity,
        sessionCount: sessions.filter((entry) => entry.projectId === project.id).length,
      })
    }
    return { projects: rows }
  }

  async function desktopGet(caller: RemoteCaller, sessionId: string) {
    const result = await getSession(caller, sessionId)
    if (!result) return null
    const model = await store.load(sessionId)
    // The queue, the turn and the workers are for phones; this strict reply, which older computers
    // also read, has no place for them.
    const {
      messages: _messages,
      queuedMessages: _queued,
      unsentMessages: _unsent,
      activeTurnId: _turn,
      workers: _workers,
      ...metadata
    } = result
    const session = metadata.session
    // Devices with an earlier Ari refuse a field that they do not know.
    const { cutOff: _cutOff, ...lastTurn } = model.lastTurn ?? {}
    return remoteDesktopSessionResultSchema.parse({
      ...metadata,
      session: {
        ...session,
        workspace:
          session.workspace?.kind === 'managed-worktree'
            ? { ...session.workspace, path: '.' }
            : session.workspace,
      },
      summary: { ...metadata.summary, workspacePath: null },
      context: {
        hasMessages: model.messages.length > 0,
        hasTurns:
          model.lastTurn != null || model.activeTurnId != null || model.checkpoints.length > 0,
        hasProviderContext: model.providerSessionId !== null,
      },
      lastTurn: model.lastTurn
        ? {
            ...lastTurn,
            ...(model.lastTurn.errorMessage
              ? { errorMessage: model.lastTurn.errorMessage.slice(0, 8000) }
              : {}),
          }
        : null,
      liveTurnId: engine.liveTurnId(sessionId),
      liveCapabilities: engine.liveCapabilities(sessionId),
    })
  }

  async function desktopQuery(
    caller: RemoteCaller,
    op: RemoteOperation,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const live = currentCaller(caller)
    if (!live) return null
    if (op === 'project.catalog') return projectCatalog(caller)
    if (op === 'host.resources')
      return deps.desktop?.resources ? deps.desktop.resources() : defaultResources.read()
    if (op === 'host.permissions')
      return {
        deviceId: live.deviceId,
        projectScope: live.allProjects
          ? { kind: 'all' }
          : { kind: 'ids', projectIds: [...live.projectIds] },
        allowTerminal: live.allowTerminal === true,
        managedLeaseExpiresAt: live.managedLeaseExpiresAt ?? null,
      }
    if (op === 'host.version')
      return (
        deps.desktop?.version() ?? {
          ariVersion: 'unknown',
          protocolVersion: REMOTE_PROTOCOL_VERSION,
          hostingMode: 'desktop',
          update: {
            supported: false,
            reason: 'Update execution is unavailable.',
            availableVersion: null,
            stagedVersion: null,
            guidance: 'Update Ari on this machine.',
          },
        }
      )
    if (op === 'project.workspaces') {
      if (!deps.desktop || !granted(live, String(params['projectId']))) return null
      const project = (await deps.desktop.projects()).find(
        (project) => project.id === params['projectId'],
      )
      return project?.status === 'ok' ? workspaces.list(live.deviceId, project) : null
    }
    const sessionId = String(params['sessionId'])
    const session = await visible(caller, sessionId)
    if (!session) return null
    if (op === 'session.desktop.get') return desktopGet(caller, sessionId)
    if (op === 'session.resume.get') return deps.desktop?.resume.get(sessionId) ?? null
    const workspace = await engine.workspace(session)
    if (!workspace) return null
    if (op === 'plan.get') return readRemotePlan(workspace, sessionId)
    if (op === 'files.index')
      return indexRemoteFiles(
        workspace,
        typeof params['cursor'] === 'string' ? params['cursor'] : undefined,
        Number(params['limit'] ?? 200),
      )
    if (op === 'changes.turn' || op === 'changes.turnFile') {
      const model = await store.load(sessionId)
      return op === 'changes.turn'
        ? readRemoteTurnDiff(workspace, model, String(params['turnId']))
        : readRemoteTurnFile(workspace, model, String(params['turnId']), String(params['path']))
    }
    if (!deps.desktop) return null
    if (op === 'scm.desktop.summary') {
      // Older desktops read this reply against a strict schema that predates
      // the line totals, so a remote summary leaves them out.
      const result = await deps.desktop.scm.summary(sessionId)
      if (!result.ok) return result
      const { additions: _additions, deletions: _deletions, ...summary } = result.value
      return { ok: true, value: summary }
    }
    if (op === 'scm.desktop.status') {
      const result = await deps.desktop.scm.status(sessionId)
      if (!result.ok) return result
      const files = []
      for (const file of result.value.status.files) {
        if (
          (await safeSnapshotPath(workspace, file.path, [])) &&
          (!file.oldPath || (await safeSnapshotPath(workspace, file.oldPath, [])))
        )
          files.push(file)
      }
      return {
        ok: true,
        value: {
          ...result.value,
          workspace: { kind: session.workspace?.kind ?? 'project', path: '.' },
          status: {
            ...result.value.status,
            files,
            remotes: result.value.status.remotes.map((remote) => ({ name: remote.name, url: '' })),
          },
        },
      }
    }
    if (op === 'scm.desktop.review') {
      const result = await deps.desktop.scm.review(
        sessionId,
        params['comparison'] as Extract<
          RemoteDesktopQuery,
          { op: 'scm.desktop.review' }
        >['comparison'],
      )
      if (!result.ok) return result
      const manifest = result.value
      const files = []
      for (const file of manifest.files) {
        if (
          (await safeSnapshotPath(workspace, file.path, [manifest.baseOid, manifest.headOid])) &&
          (!file.oldPath ||
            (await safeSnapshotPath(workspace, file.oldPath, [manifest.baseOid, manifest.headOid])))
        )
          files.push(file)
      }
      const safe = {
        ...manifest,
        files,
        truncated: manifest.truncated || files.length !== manifest.files.length,
      }
      if (reviews.size >= 128) reviews.delete(reviews.keys().next().value!)
      reviews.set(JSON.stringify([sessionId, manifest.id]), { workspace, manifest: safe })
      return { ok: true, value: safe }
    }
    if (op === 'scm.desktop.diff') {
      const snapshotId = String(params['snapshotId'])
      const path = String(params['path'])
      const saved = reviews.get(JSON.stringify([sessionId, snapshotId]))
      const file = saved?.manifest.files.find((file) => file.path === path)
      if (
        !saved ||
        saved.workspace !== workspace ||
        !file ||
        !(await safeSnapshotPath(workspace, path, [saved.manifest.baseOid, saved.manifest.headOid]))
      )
        return {
          ok: false,
          error: {
            code: 'stale',
            message: 'Review this session snapshot before reading its file.',
          },
        }
      return deps.desktop.scm.diff(sessionId, snapshotId, path, Number(params['context'] ?? 3))
    }
    return null
  }
  function registered(kind: DriverKind): boolean {
    return (
      typeof deps.driverKinds === 'function' ? deps.driverKinds() : deps.driverKinds
    ).includes(kind)
  }
  async function modelCatalog(): Promise<RemoteModelCatalog> {
    const providers = (await deps.listModels()).map((provider) => ({
      ...provider,
      available: provider.available !== false && registered(provider.driverKind),
    }))
    return {
      providers,
      defaults: remoteCatalogDefaults(
        providers,
        deps.defaultDriverKind(),
        deps.defaultPermissionMode(),
      ),
    }
  }

  /** The model's own levels when the desktop can ask for them, else the provider's. */
  async function effortOptions(
    kind: DriverKind,
    modelId: string | null,
  ): Promise<RemoteEffortOption[]> {
    const specific = (await deps.effortsForModel?.(kind, modelId)) ?? []
    if (specific.length > 0) return specific
    const provider = (await modelCatalog()).providers.find((row) => row.driverKind === kind)
    return provider?.efforts ?? []
  }

  /** A faster speed can cost more, so only one the model itself lists is taken. */
  async function offersSpeed(
    kind: DriverKind,
    modelId: string | null,
    speed: string,
  ): Promise<boolean> {
    const provider = (await modelCatalog()).providers.find((row) => row.driverKind === kind)
    const id = resolveOfferedModel(
      modelId ?? provider?.defaultModelId ?? 'default',
      provider?.models ?? [],
    )
    const model = provider?.models.find((row) => row.id === id)
    return model?.speeds?.some((option) => option.id === speed) ?? false
  }

  /** The engine takes any effort string, so an id nobody offered is stopped here. */
  async function offersEffort(
    kind: DriverKind,
    modelId: string | null,
    effort: string,
  ): Promise<boolean> {
    return (await effortOptions(kind, modelId)).some((option) => option.id === effort)
  }

  /**
   * Aria starts sessions in any project, so only a device approved for all of
   * them may talk to her, and only while she is turned on here.
   */
  function ariaOpenTo(caller: RemoteCaller): boolean {
    return caller.allProjects === true && deps.aria?.enabled() === true
  }

  /**
   * Whether the caller was granted this project at pairing. Aria's home is
   * never a project to list, name or start work in.
   */
  function granted(caller: RemoteCaller, projectId: string): boolean {
    return remoteReaches(caller, projectId, false)
  }

  /** Whether the caller may read and drive a session living in this project. */
  function reaches(caller: RemoteCaller, projectId: string): boolean {
    return remoteReaches(caller, projectId, deps.aria?.enabled() === true, botsHost() !== null)
  }

  /** The bot service, once the desktop has one. */
  function botsHost(): RemoteBotsHost | null {
    return deps.bots?.() ?? null
  }

  /** Bots work across every project, so only a device approved for all of them may use them. */
  function botsOpenTo(caller: RemoteCaller): RemoteBotsHost | null {
    const live = currentCaller(caller)
    return live?.allProjects === true ? botsHost() : null
  }

  /** What this caller may do with Chiefs, by the projects it was granted. */
  function chiefAccess(caller: RemoteCaller): ChiefAccess {
    return {
      reaches: (projectId) => {
        const live = currentCaller(caller)
        return live !== undefined && granted(live, projectId)
      },
      hasProject: async (projectId) => deps.hasProject(projectId),
      chatOpen: async (sessionId) => {
        const { session } = await store.load(sessionId)
        return session !== null && session.archived !== true
      },
      checkBrain: (brain) =>
        validateCatalogSelection(brain.driverKind, brain.modelId, brain.effort),
    }
  }

  /**
   * The session as the caller is allowed to see it, or `undefined`. Returning
   * `undefined` for both "no such session" and "not yours" is deliberate: a
   * distinct answer would tell an unpaired device that a session exists.
   */
  async function visible(caller: RemoteCaller, sessionId: string): Promise<Session | undefined> {
    const { session } = await store.load(sessionId)
    if (session === null) return undefined
    const live = currentCaller(caller)
    return live && reaches(live, session.projectId) ? session : undefined
  }

  async function listSessions(caller: RemoteCaller): Promise<SessionSummary[]> {
    const all = await store.listSessions()
    // `SessionListEntry` is the shape `SessionSummary` describes, so the two
    // listings are the same objects rather than two mappings that could drift.
    return all.filter((entry) => reaches(caller, entry.projectId))
  }

  /** When each running session was first seen without a turn executing. */
  const idleSince = new Map<string, number>()

  /**
   * Whether a session the journal calls running has a turn executing here.
   * A provider that dies without settling leaves `running` behind until the
   * next restart; the phone must not show that as an agent at work. A short
   * grace covers the moment between the status event and the turn starting.
   */
  function executing(entry: SessionSummary): boolean {
    const hasLiveTurn = (engine as Partial<Pick<Engine, 'hasLiveTurn'>>).hasLiveTurn
    if (hasLiveTurn === undefined || hasLiveTurn.call(engine, entry.id)) {
      idleSince.delete(entry.id)
      return true
    }
    const now = Date.now()
    const since = idleSince.get(entry.id) ?? now
    idleSince.set(entry.id, since)
    return now - since < LIVE_GRACE_MS
  }

  async function listRemoteSessions(caller: RemoteCaller): Promise<RemoteSessionSummary[]> {
    // A bot's chat is reached through `bots.list`, never browsed as a session.
    const rows = (await listSessions(caller)).filter((entry) => !isBotProjectId(entry.projectId))
    for (const id of idleSince.keys())
      if (!rows.some((entry) => entry.id === id && entry.status === 'running')) idleSince.delete(id)
    const chiefs = deps.chiefs?.()
    const marked = (await chiefs?.mark(rows)) ?? rows
    // Turned off, a Chief's chat is listed only while it needs the user's answer.
    const shown =
      chiefs?.enabled === false
        ? marked.filter((entry) => !entry.chief || entry.chief.waiting)
        : marked
    return shown.map((entry) => ({
      ...entry,
      ...(entry.status === 'running' ? { live: executing(entry) } : {}),
      ...(deps.backgroundWork?.(entry.id) ? { background: true as const } : {}),
    }))
  }

  async function attention(
    caller: RemoteCaller,
    params: Record<string, unknown>,
  ): Promise<RemoteAttention> {
    const sessions = (await listSessions(caller)).sort((a, b) =>
      a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
    )
    const limit = Math.min(100, Math.max(1, Number(params['limit'] ?? 50)))
    const items: RemoteAttention['items'] = []
    for (const summary of sessions) {
      if (typeof params['cursor'] === 'string' && summary.id <= params['cursor']) continue
      const model = await store.loadOutline(summary.id)
      const session = model?.session
      if (!model || !session || !reaches(caller, session.projectId)) continue
      if (
        model.pendingApprovals.length === 0 &&
        model.pendingInputs.length === 0 &&
        session.status !== 'error'
      )
        continue
      if (items.length === limit) return { items, nextCursor: items.at(-1)?.sessionId ?? null }
      items.push({
        sessionId: session.id,
        projectId: session.projectId,
        title: session.title,
        status: session.status,
        updatedAt: session.updatedAt,
        seq: Math.max(0, model.lastSeq),
        pendingApprovals: model.pendingApprovals,
        pendingInputs: model.pendingInputs,
        error:
          session.status === 'error'
            ? 'The last run failed. Open the session to inspect the failure.'
            : null,
      })
    }
    return { items, nextCursor: null }
  }

  /**
   * The granted projects a session can be started in. Filtered by the device's
   * grant as well as by what the desktop has registered: a grant for a project
   * that was since removed must not offer a session that cannot be created.
   */
  async function listProjects(caller: RemoteCaller): Promise<RemoteProject[]> {
    const sessions = await store.listSessions()
    const projects: RemoteProject[] = []
    for (const project of await deps.listProjects()) {
      if (!granted(caller, project.id)) continue
      projects.push({
        id: project.id,
        name: project.name,
        sessionCount: sessions.filter((entry) => entry.projectId === project.id).length,
      })
    }
    return projects
  }

  /**
   * `session.get` reads the same list `session.list` does and picks one entry,
   * rather than projecting a summary of its own. It costs a scan of the sidecar
   * indexes, and it buys the guarantee that a client which lists a session and
   * then opens it is looking at the same record.
   */
  async function getSession(
    caller: RemoteCaller,
    sessionId: string,
  ): Promise<
    | {
        session: Session
        summary: SessionSummary
        seq: number
        messages: Message[]
        pendingApprovals: RemoteApproval[]
        pendingInputs: RemoteInput[]
        queuedMessages: QueuedMessage[]
        unsentMessages: QueuedMessage[]
        activeTurnId: string | null
        tasks: ChildTask[]
        workers: RemoteWorker[]
        parent: { id: string; title: string } | null
      }
    | undefined
  > {
    const {
      session,
      messages,
      lastSeq,
      pendingApprovals,
      pendingInputs,
      queuedMessages,
      unsentMessages = [],
      activeTurnId,
      backgroundTasks,
    } = await store.load(sessionId)
    if (session === null || !reaches(caller, session.projectId)) return undefined
    const sessions = await listSessions(caller)
    const summary = sessions.find((entry) => entry.id === sessionId)
    if (summary === undefined) return undefined
    // Delegated work travels with the session it belongs to, so a phone shows
    // the same children, in the same states, as the desktop's task cards.
    // Children live in their parent's project, which the caller was granted.
    const tasks = (await deps.tasks?.(sessionId).catch(() => [])) ?? []
    const parentRow = sessions.find((entry) => entry.id === session.parentSessionId)
    const parent = parentRow ? { id: parentRow.id, title: parentRow.title } : null
    // The state and the journal high-water mark it was taken at travel
    // together, so a subscriber resuming from `seq` sees no gap and no repeat.
    //
    // The projection already carries what is waiting on a human — the desktop
    // replays the journal to render its own approval prompt from the same
    // list, so a phone and the desktop cannot disagree about what is open.
    return {
      session,
      summary,
      seq: lastSeq,
      messages,
      pendingApprovals,
      pendingInputs,
      queuedMessages,
      unsentMessages,
      // A phone files the reply it folds from the stream under this turn.
      activeTurnId,
      tasks,
      // They outlive the reply that started them, so a phone that opens the
      // chat later has to be told, not left waiting for their next event.
      workers: runningBackgroundTasks(backgroundTasks ?? [])
        .filter((task) => task.kind === 'subagent')
        .map(({ id, label }) => ({ id, label })),
      parent,
    }
  }

  /**
   * The events a phone that reached `known` is missing to stand at `seq`, or
   * undefined when they cannot take it there and it needs a page.
   */
  async function newerEvents(
    caller: RemoteCaller,
    sessionId: string,
    known: unknown,
    seq: number,
  ): Promise<{ seq: number; event: JournalEvent }[] | undefined> {
    if (typeof known !== 'number' || known > seq || seq - known > MAX_NEWER_EVENTS) return undefined
    if (known === seq) return []
    // The journal may have grown since the state at `seq` was read.
    const events = (await host.replay(caller, sessionId, known))?.filter(
      (event) => event.seq <= seq,
    )
    if (events?.length !== seq - known) return undefined
    if (JSON.stringify(events).length > MAX_NEWER_CHARACTERS) return undefined
    return events.map((event) => ({ seq: event.seq, event }))
  }

  interface SessionChanges {
    files: DiffFile[]
    base: RemoteChanges['base']
    error: string | null
  }

  /**
   * The session's working tree as a per-file change list, read with git alone.
   *
   * The workspace resolves server-side from the session the caller was granted;
   * no client-supplied path reaches the disk. Only a workspace at or inside the
   * repo it belongs to is read, so a session whose folder moved out from under
   * git answers "unavailable" rather than a diff of the wrong tree. Untracked
   * files come from status rather than the diff, which never contains them, and
   * carry no hunks — the phone says so instead of showing an empty preview.
   */
  async function changes(caller: RemoteCaller, sessionId: string): Promise<SessionChanges | null> {
    const session = await visible(caller, sessionId)
    if (session === undefined) return null
    const workspace = await engine.workspace(session)
    const base: RemoteChanges['base'] =
      session.workspace?.kind === 'managed-worktree' ? 'session-base' : 'workspace-head'
    const unavailable: SessionChanges = {
      files: [],
      base,
      error: 'Changes are unavailable for this workspace.',
    }
    if (workspace === null) return unavailable
    const git = new GitService()
    const root = await git.runPlumbing(workspace, ['rev-parse', '--show-toplevel'])
    if (!root.ok) return unavailable
    let top: string
    let dir: string
    try {
      // Both resolved: a symlinked checkout must not escape the comparison.
      top = await realpath(root.value.stdout.trim())
      dir = await realpath(workspace)
    } catch {
      createLogger('desktop:remote').warn('remote workspace resolution failed')
      return unavailable
    }
    if (dir !== top && !dir.startsWith(top + sep)) return unavailable
    const ref =
      session.workspace?.kind === 'managed-worktree' ? session.workspace.baseCommit : 'HEAD'
    const diff = await git.runPlumbing(workspace, [
      '-c',
      'core.quotePath=false',
      'diff',
      '--no-ext-diff',
      '--no-textconv',
      '--ignore-submodules=all',
      '--no-color',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      ref,
      '--',
    ])
    if (!diff.ok) {
      createLogger('desktop:remote').warn('remote diff failed', { code: diff.error.code })
      return {
        ...unavailable,
        error: 'Could not read changes. The diff may exceed the size limit.',
      }
    }
    const files = parseDiff(diff.value.stdout).files
    const seen = new Set(files.map((file) => file.path))
    const status = await git.status(workspace)
    if (status.ok) {
      for (const entry of status.value.files) {
        // Repo-relative by construction; anything else is not listed.
        if (entry.kind !== 'untracked' || seen.has(entry.path)) continue
        if (entry.path.includes('..')) continue
        if (!join(top, entry.path).startsWith(top + sep)) continue
        files.push({ path: entry.path, isNew: true, hunks: [] })
        seen.add(entry.path)
      }
    }
    files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0))
    return { files, base, error: null }
  }

  const host: RemoteHost = {
    capabilities: () => [
      ...OPERATIONS,
      'session.restore',
      ...(deps.desktop?.archive === undefined
        ? []
        : (['session.destroy', 'session.emptyArchive'] as const)),
      'project.catalog',
      'host.resources',
      'host.permissions',
      'host.version',
      'session.desktop.get',
      'session.desktop.snapshot',
      'session.dequeue',
      'session.steer.attachments',
      'session.provider.switch',
      'plan.get',
      'changes.turn',
      'changes.turnFile',
      'files.index',
      'sharedFile.read',
      'pastes.stage',
      'events.desktop.subscribe',
      ...(deps.desktop
        ? ([
            'project.workspaces',
            'session.desktop.create',
            'session.stopChildren',
            'session.resume.get',
            'session.resume.schedule',
            'session.resume.cancel',
            'scm.desktop.summary',
            'scm.desktop.status',
            'scm.desktop.review',
            'scm.desktop.diff',
          ] as const)
        : []),
      ...(deps.fork === undefined ? [] : (['session.fork'] as const)),
      ...(attachments === null ? [] : (['attachments.stage', 'attachments.read'] as const)),
      ...(deps.terminals === undefined
        ? []
        : ([
            'terminal.create',
            'terminal.read',
            'terminal.write',
            'terminal.resize',
            'terminal.kill',
          ] as const)),
      ...(deps.integration === undefined
        ? []
        : (['changes.preview', 'changes.integrate'] as const)),
      ...(deps.effortsForModel === undefined ? [] : (['models.efforts'] as const)),
      ...(deps.allowance === undefined ? [] : (['usage.allowance'] as const)),
      ...(deps.redeemReset === undefined ? [] : (['usage.redeem'] as const)),
      ...(deps.accounts === undefined ? [] : (['accounts.list', 'accounts.activate'] as const)),
      ...(deps.aria?.enabled() === true ? (['aria.open', 'aria.newChat'] as const) : []),
      ...(deps.bots === undefined ? [] : REMOTE_BOT_OPERATIONS),
      ...(deps.chiefs === undefined ? [] : REMOTE_CHIEF_OPERATIONS),
      ...(deps.projects === undefined ? [] : REMOTE_PROJECT_OPERATIONS),
      ...(deps.agents === undefined ? [] : REMOTE_AGENT_OPERATIONS),
      ...(deps.push === undefined
        ? []
        : (['push.key', 'push.subscribe', 'push.unsubscribe'] as const)),
    ],
    looseChats: deps.chats !== undefined,
    listSessions,
    listProjects,
    getSession,
    sessionVisible: async (caller, sessionId) => (await visible(caller, sessionId)) !== undefined,
    desktopEvent,
    desktopReplayState: async (caller, sessionId) => {
      const state = await store.readReplayState(sessionId, () => engine.liveTurnId(sessionId))
      const live = currentCaller(caller)
      return state.session && live && reaches(live, state.session.projectId)
        ? {
            projectId: state.session.projectId,
            seq: state.seq,
            liveTurnId: state.liveTurnId,
            incomplete: state.incomplete,
          }
        : undefined
    },
    replayRange: (caller, sessionId, options, onChunk) =>
      engine.replaySessionRangeChunks(sessionId, options, async (events) => {
        if (!currentCaller(caller)) throw new Error('remote authorization expired')
        await onChunk(events.map(desktopEvent))
      }),
    replay: async (caller, sessionId, fromSeq) => {
      if ((await visible(caller, sessionId)) === undefined) return undefined
      return engine.replaySessionFrom(sessionId, fromSeq + 1)
    },
    query: async (caller, op, params) => {
      if (op === 'bots.list' || op === 'bots.get') {
        const bots = botsOpenTo(caller)
        if (bots === null) return op === 'bots.list' ? [] : null
        return queryRemoteBots(bots, op, params)
      }
      if (op === 'chiefs.list' || op === 'chiefs.get') {
        const chiefs = deps.chiefs?.() ?? null
        if (chiefs === null) return op === 'chiefs.list' ? [] : null
        return queryRemoteChiefs(chiefs, op, params, chiefAccess(caller))
      }
      if (isRemoteProjectOperation(op))
        return deps.projects === undefined
          ? null
          : queryRemoteProjects(deps.projects, currentCaller(caller), op, params)
      if (isRemoteAgentOperation(op))
        return deps.agents === undefined
          ? null
          : deps.agents.query(caller, op, params, agentAccess(caller))
      if (op === 'session.desktop.get') return desktopQuery(caller, op, params)
      if (op in remoteDesktopQueryResultSchemas) {
        const result = await desktopQuery(caller, op, params)
        return result === null
          ? null
          : remoteDesktopQueryResultSchemas[
              op as keyof typeof remoteDesktopQueryResultSchemas
            ].parse(result)
      }
      switch (op) {
        case 'session.list':
          return listRemoteSessions(caller)
        case 'session.get': {
          const result = await getSession(caller, String(params['sessionId']))
          if (result === undefined) return null
          const summary =
            result.summary.status === 'running'
              ? { ...result.summary, live: executing(result.summary) }
              : result.summary
          const { messages, ...state } = { ...result, summary }
          const events = await newerEvents(caller, result.session.id, params['known'], result.seq)
          return events === undefined
            ? { ...state, ...pageMessages(messages, params) }
            : { ...state, events, mark: transcriptMark(messages) }
        }
        case 'attention.list':
          return attention(caller, params)
        case 'attachments.read': {
          const sessionId = String(params['sessionId'])
          const model = await store.load(sessionId)
          if (model.session === null || !reaches(caller, model.session.projectId)) return null
          const attachment =
            (await attachments?.read(caller, sessionId, String(params['attachmentId']), model)) ??
            null
          return {
            attachment,
            error:
              attachment === null
                ? 'This image is unavailable or exceeds the mobile size limit.'
                : null,
          }
        }
        case 'session.desktop.snapshot': {
          const sessionId = String(params['sessionId'])
          if ((await visible(caller, sessionId)) === undefined) return null
          return readTranscriptPage(store, sessionId, params, desktopEvent)
        }
        case 'sharedFile.read': {
          const { session, messages } = await store.load(String(params['sessionId']))
          if (session === null || !reaches(caller, session.projectId)) return null
          return readSharedFile(
            messages,
            () => engine.workspace(session),
            { path: String(params['path']), offset: Number(params['offset'] ?? 0) },
            session.machine?.name,
          )
        }
        case 'terminal.read': {
          const sessionId = String(params['sessionId'])
          if ((await visible(caller, sessionId)) === undefined) return null
          return (
            deps.terminals?.read(
              caller,
              sessionId,
              String(params['terminalId']),
              Number(params['fromSeq'] ?? 0),
            ) ?? null
          )
        }
        case 'changes.preview': {
          if ((await visible(caller, String(params['sessionId']))) === undefined) return null
          if (deps.integration === undefined)
            return { preview: null, error: 'Integration is unavailable.' }
          try {
            return {
              preview: await deps.integration.preview(caller, String(params['sessionId'])),
              error: null,
            }
          } catch (error) {
            return {
              preview: null,
              error:
                error instanceof ControlFailure
                  ? error.message
                  : 'Unable to inspect changes. Check Git on the desktop.',
            }
          }
        }
        case 'files.list':
        case 'files.read': {
          const session = await visible(caller, String(params['sessionId']))
          if (session === undefined) return null
          const workspace = await engine.workspace(session)
          const path = typeof params['path'] === 'string' ? params['path'] : ''
          if (workspace === null)
            return op === 'files.list'
              ? {
                  path,
                  entries: [],
                  nextCursor: null,
                  error: 'Files are unavailable for this workspace.',
                }
              : {
                  path,
                  kind: null,
                  size: null,
                  content: null,
                  error: 'Files are unavailable for this workspace.',
                }
          return queryRemoteFiles(workspace, {
            op,
            path,
            ...(typeof params['cursor'] === 'string' ? { cursor: params['cursor'] } : {}),
            ...(typeof params['limit'] === 'number' ? { limit: params['limit'] } : {}),
          })
        }
        case 'changes.files': {
          const result = await changes(caller, String(params['sessionId']))
          if (result === null) return null
          return {
            ...result,
            files: result.files.map((file) => ({
              path: file.path,
              ...(file.oldPath === undefined ? {} : { oldPath: file.oldPath }),
              ...(file.isNew === true ? { isNew: true as const } : {}),
              ...(file.isDeleted === true ? { isDeleted: true as const } : {}),
              ...(file.isBinary === true ? { isBinary: true as const } : {}),
            })),
          }
        }
        case 'changes.diff': {
          const result = await changes(caller, String(params['sessionId']))
          if (result === null) return null
          return {
            file: result.files.find((file) => file.path === params['path']) ?? null,
            error: result.error,
          }
        }
        case 'project.list':
          return listProjects(caller)
        case 'models.list':
          // Capability-gated like everything else, but not project-scoped: it
          // names providers and catalog models, nothing about the user's work.
          return modelCatalog()
        case 'models.efforts': {
          const kind = driverKindSchema.parse(params['driverKind'])
          const modelId = typeof params['modelId'] === 'string' ? params['modelId'] : null
          return { efforts: await effortOptions(kind, modelId) }
        }
        case 'usage.allowance': {
          // Like the catalog, the account's and not a project's.
          const kind = driverKindSchema.parse(params['driverKind'])
          const allowance = await deps.allowance?.(kind)
          return allowance === undefined ? null : remoteAllowance(kind, allowance)
        }
        case 'accounts.list': {
          const kind = driverKindSchema.parse(params['driverKind'])
          const listed = await deps.accounts?.list(kind)
          return remoteAccounts(kind, listed)
        }
        case 'push.key':
          // A public key, the same for every device; it names this desktop to a push service.
          return deps.push === undefined ? null : { publicKey: deps.push.publicKey() }
        case 'device.list':
          // A paired device already acts as the user, so seeing and revoking
          // the user's other devices is the management feature the design
          // calls for, not an escalation.
          return pairing.devices()
        case 'device.revoke':
          return { revoked: pairing.revoke(String(params['deviceId'])) }
        default:
          throw new Error(`no query for ${op}`)
      }
    },
    subscribe: (_caller, sessionId, onEvent) => {
      // Whether the device is still paired is re-checked by the gateway at
      // delivery, on every frame. What is decided here is only which session's
      // events this subscriber asked for.
      return store.subscribe((event) => {
        if (event.sessionId === sessionId) onEvent(event)
      })
    },
    execute: execute,
  }
  return host

  async function execute(
    caller: RemoteCaller,
    command: RemoteCommand,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    const desktop = remoteDesktopCommandSchema.safeParse(command)
    if (desktop.success) {
      const result = await executeDesktop(caller, desktop.data)
      return result.ok
        ? {
            ok: true,
            result: remoteDesktopCommandResultSchemas[desktop.data.op].parse(result.result),
          }
        : result
    }
    if (isRemoteBotCommand(command)) {
      if (botsHost() === null)
        return { ok: false, code: 'unsupported_capability', message: 'Bots are not ready yet.' }
      const bots = botsOpenTo(caller)
      if (bots === null)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Bots work across every project, so this device needs access to all of them.',
        }
      try {
        return { ok: true, result: await executeRemoteBot(bots, command) }
      } catch (error) {
        return {
          ok: false,
          code: 'conflict',
          message: error instanceof Error ? error.message : 'The bot could not do that.',
        }
      }
    }
    if (isRemoteChiefCommand(command)) {
      const chiefs = deps.chiefs?.() ?? null
      if (chiefs === null)
        return { ok: false, code: 'unsupported_capability', message: 'Chiefs are not ready yet.' }
      try {
        return await executeRemoteChief(chiefs, command, chiefAccess(caller))
      } catch (error) {
        return {
          ok: false,
          code: 'conflict',
          message: error instanceof Error ? error.message : 'The Chief could not do that.',
        }
      }
    }
    if (isRemoteProjectCommand(command))
      return deps.projects === undefined
        ? {
            ok: false,
            code: 'unsupported_capability',
            message: 'Projects cannot be added on this machine.',
          }
        : executeRemoteProject(deps.projects, currentCaller(caller), command)
    if (isRemoteAgentCommand(command))
      return deps.agents === undefined
        ? {
            ok: false,
            code: 'unsupported_capability',
            message: 'Agents of other computers cannot run on this machine.',
          }
        : deps.agents.execute(caller, command, agentAccess(caller))
    return executeLegacy(
      caller,
      command as Exclude<
        RemoteCommand,
        | RemoteDesktopCommand
        | RemoteBotCommand
        | RemoteChiefCommand
        | RemoteProjectCommand
        | RemoteAgentCommand
      >,
    )
  }

  async function executeDesktop(
    caller: RemoteCaller,
    command: RemoteDesktopCommand,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    const refuse = (code: string, message: string) => ({ ok: false as const, code, message })
    if (command.op === 'session.desktop.create') {
      const live = currentCaller(caller)
      if (!live || !granted(live, command.projectId) || !deps.desktop)
        return refuse('not_found', 'no such project')
      const loose = command.projectId === LOOSE_PROJECT_ID && deps.chats !== undefined
      const project = loose
        ? null
        : (await deps.desktop.projects()).find((row) => row.id === command.projectId)
      if (project === undefined || (project && project.status !== 'ok'))
        return refuse('not_found', 'no such project')
      const selected = await validateCatalogSelection(
        command.driverKind,
        command.modelId,
        command.effort,
      )
      if (!selected.ok) return selected
      if (
        command.speed &&
        !(await offersSpeed(command.driverKind, selected.modelId, command.speed))
      )
        return refuse('unsupported_capability', 'Selected model does not offer that speed.')
      let selection: { baseSnapshotCommit?: string } = {}
      if (command.workspaceToken && project) {
        try {
          selection = await workspaces.resolve(
            live.deviceId,
            project,
            command.workspaceToken,
            command.workspaceMode,
          )
        } catch {
          return refuse('conflict', 'Workspace selection changed or expired. Select it again.')
        }
      }
      const admitted = currentCaller(caller)
      if (!admitted || !granted(admitted, command.projectId))
        return refuse('not_found', 'no such project')
      return {
        ok: true,
        result: await deps.desktop.createSession(
          {
            projectId: command.projectId,
            title: command.title,
            driverKind: command.driverKind,
            modelId: selected.modelId,
            effort: command.effort,
            ...(command.speed ? { speed: command.speed } : {}),
            permissionMode: command.permissionMode,
            workspaceMode: command.workspaceMode,
          },
          selection,
        ),
      }
    }
    const session = await visible(caller, command.sessionId)
    if (!session) return refuse('not_found', 'no such session')
    if (command.op === 'session.provider.switch') {
      const selected = await validateCatalogSelection(
        command.driverKind,
        command.modelId,
        command.effort,
      )
      if (!selected.ok) return selected
      if (!(await visible(caller, session.id))) return refuse('not_found', 'no such session')
      const result = await engine.dispatch({
        type: 'session.update',
        sessionId: session.id,
        driverKind: command.driverKind,
        modelId: selected.modelId,
        effort: command.effort,
      })
      return result.accepted
        ? { ok: true, result: { accepted: true, switchTiming: result.switchTiming } }
        : refuse('conflict', result.reason ?? 'This session cannot switch providers.')
    }
    if (command.op === 'session.dequeue' || command.op === 'session.steer.attachments') {
      const ids = command.attachmentIds ?? []
      const refs =
        ids.length === 0
          ? []
          : (attachments?.resolve(caller, session.id, ids, await store.load(session.id)) ?? null)
      if (refs === null) return refuse('not_found', 'An attachment is unavailable.')
      if (!(await visible(caller, session.id))) return refuse('not_found', 'no such session')
      const message = { sessionId: session.id, text: command.text, attachments: refs }
      const result = await engine.dispatch(
        command.op === 'session.dequeue'
          ? { type: 'message.dequeue', ...message }
          : // An older desktop also sends what was typed this way when it has images.
            await steerOrSend(
              message,
              ({ messages }) =>
                refs.length > 0 &&
                !messages.some(({ parts }) =>
                  parts.some((part) => part.type === 'image' && part.attachmentId === refs[0]?.id),
                ),
            ),
      )
      return result.accepted
        ? { ok: true, result: { accepted: true } }
        : refuse('conflict', result.reason ?? 'The provider refused this action.')
    }
    if (command.op === 'session.stopChildren') {
      if (!deps.desktop) return refuse('unsupported_capability', 'Child controls are unavailable.')
      const rows = await store.listSessions()
      const descendants = new Set([session.id])
      let found = true
      while (found) {
        found = false
        for (const row of rows)
          if (
            row.parentSessionId &&
            descendants.has(row.parentSessionId) &&
            !descendants.has(row.id)
          ) {
            descendants.add(row.id)
            found = true
          }
      }
      const live = currentCaller(caller)
      if (!live || rows.some((row) => descendants.has(row.id) && !reaches(live, row.projectId)))
        return refuse('not_found', 'no such session')
      return { ok: true, result: await deps.desktop.stopChildren(session.id) }
    }
    if (command.op === 'session.resume.schedule' || command.op === 'session.resume.cancel') {
      if (!deps.desktop || !(await visible(caller, session.id)))
        return refuse('not_found', 'no such session')
      return {
        ok: true,
        result:
          command.op === 'session.resume.schedule'
            ? await deps.desktop.resume.schedule(session.id, command.at)
            : await deps.desktop.resume.cancel(session.id),
      }
    }
    if (command.op === 'pastes.stage') {
      if (Buffer.byteLength(command.text, 'utf8') > 256 * 1024 || command.text.includes('\0'))
        return refuse('unsupported_capability', 'Paste exceeds the text limit.')
      const workspace = await engine.workspace(session)
      if (!workspace || !(await visible(caller, session.id)))
        return refuse('not_found', 'no such session')
      return { ok: true, result: await stageRemotePaste(workspace, command.text) }
    }
    return refuse('unsupported_capability', 'This desktop action is unavailable.')
  }

  function agentAccess(caller: RemoteCaller): RemoteAgentAccess {
    return {
      granted: (projectId) => {
        const live = currentCaller(caller)
        return live !== undefined && granted(live, projectId)
      },
      select: validateCatalogSelection,
    }
  }

  /**
   * Older clients steer both what they just typed and what they queued earlier.
   * `typed` says it can be the former; otherwise a message that is gone was
   * already sent, by a second tap or another device, and is not sent again.
   */
  async function steerOrSend(
    message: { sessionId: string; text: string; attachments: AttachmentRef[] },
    typed: (model: SessionReadModel) => boolean,
  ): Promise<Command> {
    const model = await store.load(message.sessionId)
    return findPending(pendingOf(model), message) || !typed(model)
      ? { type: 'message.steer', ...message }
      : { type: 'message.enqueue', live: true, ...message }
  }

  async function validateCatalogSelection(
    kind: DriverKind,
    requestedModel: string | null,
    effort: string | null,
  ): Promise<{ ok: true; modelId: string | null } | { ok: false; code: string; message: string }> {
    const provider = (await modelCatalog()).providers.find((row) => row.driverKind === kind)
    if (provider?.available !== true)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: provider?.reason ?? 'Selected provider is unavailable.',
      }
    const modelId =
      requestedModel === 'default' && kind !== 'ari-core'
        ? null
        : (requestedModel ?? (kind === 'ari-core' ? (provider.defaultModelId ?? null) : null))
    const model = provider.models.find(
      (row) => row.id === modelId || (modelId !== null && row.aliases?.includes(modelId)),
    )
    if (modelId !== null && !model)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Selected model is unavailable.',
      }
    if (kind === 'ari-core' && modelId === null)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Configure a host endpoint before creating this session.',
      }
    if (effort !== null && !(await offersEffort(kind, model?.id ?? modelId, effort)))
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Selected model does not offer that effort.',
      }
    return { ok: true, modelId: model?.id ?? modelId }
  }

  /** Deletes the named archived sessions this device was granted; the rest are not mentioned. */
  async function emptyArchive(
    caller: RemoteCaller,
    sessionIds: readonly string[],
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    const archive = deps.desktop?.archive
    if (archive === undefined)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Deleting is not available on this desktop.',
      }
    const named = new Set(sessionIds)
    const rows = await store.listSessions()
    const live = currentCaller(caller)
    const ids = rows
      .filter((row) => named.has(row.id) && row.archived && live && granted(live, row.projectId))
      .map((row) => row.id)
    return { ok: true, result: ids.length === 0 ? { deletedIds: [] } : await archive.empty(ids) }
  }

  /**
   * Restores or deletes one archived session. Aria's and the bots' old chats
   * were replaced by newer ones, so they are not the phone's to bring back.
   */
  async function manageArchived(
    caller: RemoteCaller,
    op: 'session.restore' | 'session.destroy',
    session: Session,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    const missing = { ok: false as const, code: 'not_found', message: 'no such session' }
    const live = currentCaller(caller)
    if (!live || !granted(live, session.projectId)) return missing
    if (op === 'session.restore')
      return dispatch({ type: 'session.update', sessionId: session.id, archived: false })
    const archive = deps.desktop?.archive
    if (archive === undefined)
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'Deleting is not available on this desktop.',
      }
    if (session.archived !== true)
      return { ok: false, code: 'conflict', message: 'Archive this chat before deleting it.' }
    const rows = await store.listSessions()
    const below = new Set(descendantIds(rows, session.id))
    if (rows.some((row) => below.has(row.id) && !granted(live, row.projectId))) return missing
    await archive.destroy(session.id)
    return { ok: true, result: { destroyed: true } }
  }

  async function executeLegacy(
    caller: RemoteCaller,
    command: Exclude<
      RemoteCommand,
      | RemoteDesktopCommand
      | RemoteBotCommand
      | RemoteChiefCommand
      | RemoteProjectCommand
      | RemoteAgentCommand
    >,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    if (command.op === 'session.create') return createSession(caller, command)
    if (command.op === 'session.emptyArchive') return emptyArchive(caller, command.sessionIds)
    if (command.op === 'changes.integrate') {
      if (deps.integration === undefined)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'integrating changes is not available on this desktop',
        }
      try {
        return {
          ok: true,
          result: await deps.integration.integrate(
            caller,
            command.sessionId,
            command.snapshotCommit,
            command.expectedParentSnapshot,
          ),
        }
      } catch (error) {
        return {
          ok: false,
          code: 'conflict',
          message:
            error instanceof ControlFailure
              ? error.message
              : 'Integration failed. Inspect the parent workspace before retrying.',
        }
      }
    }

    // The two below act on the user's account with a provider, on this whole
    // computer. A paired device already acts as the user, so neither is tied
    // to a session or to the projects the device was given.
    if (command.op === 'accounts.activate') {
      if (deps.accounts === undefined)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Switching accounts is not available on this desktop.',
        }
      const switched = await deps.accounts.activate(command.driverKind, command.accountId)
      if (!switched.supported || switched.error !== undefined)
        return {
          ok: false,
          code: 'conflict',
          message: switched.error ?? 'This provider has no accounts to switch between.',
        }
      return { ok: true, result: remoteAccounts(command.driverKind, switched) }
    }
    if (command.op === 'usage.redeem') {
      if (deps.redeemReset === undefined)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Using a reset is not available on this desktop.',
        }
      const redeemed = await deps.redeemReset(command.driverKind, command.reset)
      if (!redeemed.ok) return { ok: false, code: 'conflict', message: redeemed.error }
      return {
        ok: true,
        result: {
          outcome: redeemed.outcome,
          allowance: remoteAllowance(command.driverKind, redeemed.allowance),
        } satisfies RemoteRedeem,
      }
    }

    if (command.op === 'aria.open' || command.op === 'aria.newChat') {
      const live = currentCaller(caller)
      if (deps.aria === undefined || !deps.aria.enabled())
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Aria is off on this computer. Turn it on in Settings → Aria.',
        }
      if (!live || !ariaOpenTo(live))
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Aria works across every project, so this device needs access to all of them.',
        }
      try {
        return {
          ok: true,
          result: await (command.op === 'aria.open' ? deps.aria.open() : deps.aria.newChat()),
        }
      } catch (error) {
        return {
          ok: false,
          code: 'conflict',
          message: error instanceof Error ? error.message : 'Aria could not be opened.',
        }
      }
    }

    // A device's own push subscription. Bound to the caller the gateway
    // authenticated; the command has nowhere to name another device.
    if (command.op === 'push.subscribe' || command.op === 'push.unsubscribe') {
      const live = currentCaller(caller)
      if (deps.push === undefined || !live)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Notifications are not available on this desktop.',
        }
      if (command.op === 'push.unsubscribe') deps.push.unsubscribe(live.deviceId)
      else if (
        !deps.push.subscribe(
          live.deviceId,
          { endpoint: command.endpoint, keys: command.keys },
          { allProjects: live.allProjects === true, projectIds: [...live.projectIds] },
        )
      )
        return {
          ok: false,
          code: 'conflict',
          message: 'This browser’s push service is not one Ari can send to.',
        }
      return { ok: true, result: { accepted: true } }
    }

    const session = await visible(caller, command.sessionId)
    if (session === undefined) {
      return { ok: false, code: 'not_found', message: 'no such session' }
    }
    if (command.op === 'session.fork') {
      if (deps.fork === undefined)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Isolated child tasks are unavailable on this desktop.',
        }
      const driverKind = command.driverKind ?? session.driverKind
      const provider = (await modelCatalog()).providers.find((row) => row.driverKind === driverKind)
      const { modelId: requestedModel, ...request } = command
      const modelId =
        requestedModel ??
        (driverKind === session.driverKind ? session.modelId : null) ??
        provider?.defaultModelId ??
        null
      if (provider?.available !== true)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: provider?.reason ?? 'Requested provider is unavailable.',
        }
      return deps.fork(caller.deviceId, {
        ...request,
        driverKind,
        ...(modelId === null || (modelId === 'default' && driverKind !== 'ari-core')
          ? {}
          : {
              modelId:
                provider.models.find((model) => model.aliases?.includes(modelId))?.id ?? modelId,
            }),
      })
    }
    if (
      command.op === 'terminal.create' ||
      command.op === 'terminal.write' ||
      command.op === 'terminal.resize' ||
      command.op === 'terminal.kill'
    ) {
      const workspace = await engine.workspace(session)
      if (deps.terminals === undefined || workspace === null)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'Terminal access is unavailable for this workspace.',
        }
      return deps.terminals.execute(caller, command, {
        projectId: session.projectId,
        workspace,
      })
    }
    if (command.op === 'attachments.stage') {
      if (attachments === null)
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'image attachments are unavailable',
        }
      const refs = await attachments.stage(caller, command)
      return refs === null
        ? {
            ok: false,
            code: 'conflict',
            message:
              'Use a PNG, JPEG, GIF or WebP under 1 MB; remove or send pending images before adding more.',
          }
        : { ok: true, result: { attachments: refs } }
    }
    if (command.op === 'session.restore' || command.op === 'session.destroy')
      return manageArchived(caller, command.op, session)
    if (command.op === 'session.prompt' || command.op === 'session.queue') {
      const ids = command.attachmentIds ?? []
      const refs =
        ids.length === 0
          ? []
          : (attachments?.resolve(caller, session.id, ids, await store.load(session.id)) ?? null)
      if (refs === null)
        return { ok: false, code: 'not_found', message: 'an image is unavailable; attach it again' }
      if (command.text.trim().length === 0 && refs.length === 0)
        return { ok: false, code: 'conflict', message: 'add a message or an image' }
      return dispatch(commandToEngine(command, refs))
    }
    if (command.op === 'session.steer')
      return dispatch(
        await steerOrSend(
          { sessionId: session.id, text: command.text, attachments: [] },
          () => true,
        ),
      )
    if (command.op === 'session.update') {
      if (
        command.title === undefined &&
        command.pinned === undefined &&
        command.modelId === undefined &&
        command.permissionMode === undefined &&
        command.effort === undefined &&
        command.speed === undefined
      ) {
        return { ok: false, code: 'conflict', message: 'no session changes were supplied' }
      }
      if (
        typeof command.effort === 'string' &&
        !(await offersEffort(
          session.driverKind,
          command.modelId === undefined ? (session.modelId ?? null) : command.modelId,
          command.effort,
        ))
      ) {
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'this provider does not offer that effort level',
        }
      }
      if (
        command.speed &&
        !(await offersSpeed(
          session.driverKind,
          command.modelId === undefined ? (session.modelId ?? null) : command.modelId,
          command.speed,
        ))
      )
        return {
          ok: false,
          code: 'unsupported_capability',
          message: 'this model does not offer that speed',
        }
      if (command.modelId === null && session.driverKind === 'ari-core') {
        const provider = (await modelCatalog()).providers.find(
          (row) => row.driverKind === 'ari-core',
        )
        if (provider?.defaultModelId == null || provider.available !== true)
          return {
            ok: false,
            code: 'unsupported_capability',
            message:
              provider?.reason ??
              'Configure an endpoint on the desktop before selecting its default.',
          }
        return dispatch(commandToEngine({ ...command, modelId: provider.defaultModelId }))
      }
      if (command.modelId !== undefined && command.modelId !== null) {
        const provider = (await modelCatalog()).providers.find(
          (entry) => entry.driverKind === session.driverKind,
        )
        if (command.modelId === 'default' && session.driverKind !== 'ari-core')
          return dispatch(commandToEngine({ ...command, modelId: null }))
        if (
          !provider?.models.some(
            (model) =>
              model.id === command.modelId || model.aliases?.includes(command.modelId as string),
          )
        ) {
          return {
            ok: false,
            code: 'unsupported_capability',
            message: 'this provider cannot run that model',
          }
        }
      }
    }
    if (command.op === 'session.interrupt') {
      const outcome = await engine.dispatch(commandToEngine(command))
      // Too late is an answer: a conflict would leave the sender unsure, and its chat locked.
      return { ok: true, result: { accepted: outcome.accepted, reason: outcome.reason } }
    }
    return dispatch(commandToEngine(command))
  }

  async function dispatch(
    command: Command,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    const outcome = await engine.dispatch(command)
    if (outcome.accepted) return { ok: true, result: { accepted: true } }
    // The engine's reason is the honest answer — "a turn is already running"
    // is actionable where a bare "conflict" is not.
    return {
      ok: false,
      code: 'conflict',
      message: outcome.reason ?? 'the engine refused the command',
    }
  }

  async function createSession(
    caller: RemoteCaller,
    command: Extract<RemoteCommand, { op: 'session.create' }>,
  ): Promise<{ ok: true; result: unknown } | { ok: false; code: string; message: string }> {
    // Aria's home is not a project to start work in; her chat is opened with `aria.open`.
    if (!granted(caller, command.projectId)) {
      return { ok: false, code: 'not_found', message: 'no such project' }
    }
    // A chat's folder is made below; naming an existing one would share it.
    const loose = command.projectId === LOOSE_PROJECT_ID && deps.chats !== undefined
    if (
      !loose &&
      (isChatProjectId(command.projectId) || !(await deps.hasProject(command.projectId)))
    ) {
      return { ok: false, code: 'not_found', message: 'no such project' }
    }
    const catalog = await modelCatalog()
    const driverKind = command.driverKind ?? catalog.defaults?.driverKind ?? null
    const provider = catalog.providers.find((row) => row.driverKind === driverKind)
    if (driverKind === null || provider?.available !== true) {
      return {
        ok: false,
        code: 'unsupported_capability',
        message:
          provider?.reason ??
          'No provider is available. Configure or sign in to a provider on the desktop.',
      }
    }

    const modelId =
      command.modelId === 'default' && driverKind !== 'ari-core'
        ? null
        : (command.modelId ?? provider.defaultModelId ?? null)
    if (
      typeof command.effort === 'string' &&
      !(await offersEffort(driverKind, modelId, command.effort))
    ) {
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'this provider does not offer that effort level',
      }
    }

    if (command.speed && !(await offersSpeed(driverKind, modelId, command.speed)))
      return {
        ok: false,
        code: 'unsupported_capability',
        message: 'this model does not offer that speed',
      }

    const sessionId = deps.mintSessionId()
    const now = Date.now()
    await withChatFolder(deps.chats, command.projectId, (projectId) =>
      engine.createSession({
        id: sessionId,
        projectId,
        title: command.title ?? 'New session',
        driverKind,
        modelId,
        permissionMode: command.permissionMode ?? deps.defaultPermissionMode(),
        ...(command.effort === undefined ? {} : { effort: command.effort }),
        ...(command.speed === undefined ? {} : { speed: command.speed }),
        status: 'idle',
        createdAt: now,
        updatedAt: now,
      }),
    )
    return { ok: true, result: { sessionId } }
  }
}

/**
 * The remote vocabulary mapped onto the engine's. Pure, and total over the
 * remote commands this host serves, so an operation added to the contract
 * without a mapping fails to compile rather than falling through at runtime.
 */
function commandToEngine(
  command: Exclude<
    Exclude<
      RemoteCommand,
      | RemoteDesktopCommand
      | RemoteBotCommand
      | RemoteChiefCommand
      | RemoteProjectCommand
      | RemoteAgentCommand
    >,
    {
      op:
        | 'session.create'
        | 'session.fork'
        | 'session.restore'
        | 'session.destroy'
        | 'session.emptyArchive'
        | 'changes.integrate'
        | 'usage.redeem'
        | 'accounts.activate'
        | 'aria.open'
        | 'aria.newChat'
        | 'push.subscribe'
        | 'push.unsubscribe'
        | 'attachments.stage'
        | 'session.steer'
        | `terminal.${string}`
    }
  >,
  attachments: AttachmentRef[] = [],
): Command {
  switch (command.op) {
    case 'session.prompt':
    case 'session.queue':
      return {
        type: 'message.enqueue',
        live: true,
        sessionId: command.sessionId,
        text: command.text,
        attachments,
      }
    case 'session.interrupt':
      return { type: 'turn.interrupt', sessionId: command.sessionId, keepWorkers: true }
    case 'session.archive':
      return { type: 'session.update', sessionId: command.sessionId, archived: true }
    case 'session.update':
      return {
        type: 'session.update',
        sessionId: command.sessionId,
        ...(command.title === undefined ? {} : { title: command.title }),
        ...(command.pinned === undefined ? {} : { pinned: command.pinned }),
        ...(command.modelId === undefined ? {} : { modelId: command.modelId }),
        ...(command.permissionMode === undefined ? {} : { permissionMode: command.permissionMode }),
        ...(command.effort === undefined ? {} : { effort: command.effort }),
        ...(command.speed === undefined ? {} : { speed: command.speed }),
      }
    case 'approval.respond':
      // The exact option the provider offered. Re-expanding a coarse kind here
      // would re-introduce the ambiguity P0 removed: two persistent grants can
      // share a kind, and only the id names one of them.
      return {
        type: 'approval.respond',
        sessionId: command.sessionId,
        approvalId: command.approvalId,
        optionId: command.optionId,
      }
    case 'input.respond':
      return {
        type: 'input.respond',
        sessionId: command.sessionId,
        inputId: command.inputId,
        value: command.value,
      }
    default: {
      const exhausted: never = command
      throw new Error(`no engine command for ${JSON.stringify(exhausted)}`)
    }
  }
}
