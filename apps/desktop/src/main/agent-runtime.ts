import { mkdir, mkdtemp, rm, writeFile, chmod } from 'node:fs/promises'
import { join, delimiter } from 'node:path'
import { randomUUID } from 'node:crypto'
import { ControlFailure, type DelegationSettings } from '@ari/contracts/agent-control'
import type { Session } from '@ari/contracts/session'
import { isHelmSession } from '@ari/contracts/helm'
import { AgentControlService, type ControlHost } from '@ari/engine/agent-control'
import { AgentControlServer } from '@ari/engine/control-server'
import { DelegationSupervisor } from '@ari/engine/delegation-supervisor'
import { onMachine } from '@ari/engine/control-machines'
import { ManagedWorkspaces } from '@ari/engine/git'
import { budgetExceeded, treeSpend } from '@ari/engine/tree-budget'
import { forEachOutline } from '@ari/engine/session-outline'
import type { SessionStore } from '@ari/engine/session-store'
import type { Engine } from './engine'
import { DelegationApprovals } from './delegation-approvals'
import { createOrchestrationRuntime } from './orchestration-runtime'
import type { OrchestrationMethod } from '@ari/contracts/orchestration'
import { createLogger } from '@ari/shared/logger'

const log = createLogger('desktop:agent-runtime')

/** Archives end provider processes while preserving the reusable workspace. */
export async function dropSessionResources(
  id: string,
  reason: 'archive' | 'destroy' | 'release',
  releaseAgent: (id: string) => Promise<void>,
  releaseWorkspace: (id: string) => Promise<void>,
): Promise<void> {
  await releaseAgent(id).catch((error: unknown) =>
    log.warn('parked session cleanup failed', { sessionId: id, error: String(error) }),
  )
  if (reason !== 'archive') await releaseWorkspace(id)
}

export async function revokeArchivedSessions(
  ids: Iterable<string>,
  revoke: (id: string) => Promise<void>,
): Promise<void> {
  for (const id of ids) {
    try {
      await revoke(id)
    } catch (error) {
      log.warn('archived session cleanup failed', { sessionId: id, error: String(error) })
    }
  }
}

export async function closeControlTransport(
  closeServer: () => Promise<void>,
  socketDir: string | null,
): Promise<void> {
  try {
    await closeServer()
  } finally {
    if (socketDir) await rm(socketDir, { recursive: true, force: true })
  }
}

const scopedKeys = [
  'ARI_ENV',
  'ARI_SESSION_ID',
  'ARI_PROJECT_ID',
  'ARI_PARENT_SESSION_ID',
  'ARI_CONTROL_ENDPOINT',
  'ARI_CONTROL_TOKEN',
  'ARI_CLI',
]

export interface AgentRuntimeOptions {
  themes?: ControlHost['themes']
  /** Answers `ari bot …` for the bot whose session calls it. */
  bots?: ControlHost['bots']
  /** Answers `ari bot team …`. */
  botTeams?: ControlHost['botTeams']
  chiefs?: ControlHost['chiefs']
  /** A Chief's own limit on agents working at once, or null for any other tree. */
  chiefMaxAgents?: (rootSessionId: string) => Promise<number | null>
  widgets?: ControlHost['widgets']
  frontends?: ControlHost['frontends']
  ariaEnabled?: () => boolean
  userData: string
  cliPath: string
  executable: string
  version: string
  engine: Engine
  store: SessionStore
  policy(): DelegationSettings
  providers: ControlHost['providers']
  /** Durable scheduled prompts; a runtime started without one cannot schedule. */
  routines?: ControlHost['routines']
  /** The projects Aria reaches; a runtime started without them has no Aria. */
  projects?: ControlHost['projects']
  createProject?: ControlHost['createProject']
  openApp?: ControlHost['openApp']
  machines?: ControlHost['machines']
  projectAgentDefaults?: ControlHost['projectAgentDefaults']
  effortsForModel?: ControlHost['effortsForModel']
  setProjectDefault?: ControlHost['setProjectDefault']
  baseEnv?: NodeJS.ProcessEnv
  /** How long finished children are batched before their parent is woken. */
  deliveryDelayMs?: number
  /**
   * Settle what a previous run left open. True only for the first runtime of
   * a process: a later one (macOS, window reopened) shares the journals with
   * an engine whose turns are still running, and must not call them dead.
   */
  recover?: boolean
  /**
   * Directory the POSIX control socket's private `ari-*` directory is created
   * in. Defaults to {@link SOCKET_ROOT}; tests pass their own so they never
   * read or race the shared root.
   */
  socketRoot?: string
  /** Archives revoke access; only destruction and release close workspace handles. */
  onDrop?: (id: string, reason: 'archive' | 'destroy' | 'release') => void | Promise<void>
  workspaces?: ManagedWorkspaces
}

/**
 * Unix socket paths live in the kernel's fixed-size `sockaddr_un.sun_path`:
 * 104 bytes on macOS, 108 on Linux, NUL terminator included. libuv fails with
 * EINVAL rather than truncating a path that does not fit, and `listen()`
 * surfaces that as `listen EINVAL: invalid argument` — which rejects the whole
 * runtime, so every dispatch fails and the user cannot send anything.
 *
 * macOS userData cannot fit one. `/Users/<name>/Library/Application Support/`
 * plus `@ari/desktop/agent-control/` is 70 bytes on a 7-character user name —
 * and 104 on no user name at all — before the 36-byte UUID and its `.sock`
 * suffix are added. POSIX sockets therefore bind in a short private directory
 * under /tmp instead, leaving ~60 bytes total. Only the CLI consumes the
 * endpoint, and it reads the path from ARI_CONTROL_ENDPOINT. Windows uses a
 * named pipe and has no such limit.
 */
export const SOCKET_ROOT = '/tmp'

/**
 * Creates this runtime's private socket directory and returns the endpoint the
 * control server binds, along with the directory to remove on close (`null` on
 * Windows, where the endpoint is a named pipe and there is nothing to clean).
 */
export async function controlEndpoint(
  platform: NodeJS.Platform,
  socketRoot: string,
): Promise<{ endpoint: string; dir: string | null }> {
  if (platform === 'win32') return { endpoint: `\\\\.\\pipe\\ari-${randomUUID()}`, dir: null }
  const dir = await mkdtemp(join(socketRoot, 'ari-'))
  return { endpoint: join(dir, `${randomUUID()}.sock`), dir }
}

/** Hosts the transport and injects private CLI launchers without changing global PATH. */
export async function startAgentRuntime(options: AgentRuntimeOptions) {
  const { endpoint, dir: socketDir } = await controlEndpoint(
    process.platform,
    options.socketRoot ?? SOCKET_ROOT,
  )
  try {
    return await startControlTransport(options, endpoint, socketDir)
  } catch (error) {
    // `close` only exists on the object a successful start returns, so a
    // rejection after this point leaves nothing able to remove the directory —
    // and because the same failure repeats on every launch, they accumulate.
    if (socketDir) await rm(socketDir, { recursive: true, force: true })
    throw error
  }
}

/** Builds what the endpoint serves; `close` takes ownership of `socketDir` once this resolves. */
async function startControlTransport(
  options: AgentRuntimeOptions,
  endpoint: string,
  socketDir: string | null,
) {
  const { engine, store } = options
  const runtimeDir = join(options.userData, 'agent-control')
  const bin = join(runtimeDir, 'bin')
  await mkdir(bin, { recursive: true, mode: 0o700 })
  const launcher = join(bin, process.platform === 'win32' ? 'ari.cmd' : 'ari')
  const quote = (value: string) => `'${value.replaceAll("'", "'\\''")}'`
  const script =
    process.platform === 'win32'
      ? `@echo off\r\nsetlocal\r\nset ELECTRON_RUN_AS_NODE=1\r\n"${options.executable.replaceAll('%', '%%')}" "${options.cliPath.replaceAll('%', '%%')}" %*\r\n`
      : `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(options.executable)} ${quote(options.cliPath)} "$@"\n`
  await writeFile(launcher, script, 'utf8')
  if (process.platform !== 'win32') await chmod(launcher, 0o700)
  // Agents on Windows mostly run commands through Git Bash, which does not
  // resolve `ari` to `ari.cmd`. An extensionless shell launcher beside it does.
  if (process.platform === 'win32')
    await writeFile(
      join(bin, 'ari'),
      `#!/bin/sh\nELECTRON_RUN_AS_NODE=1 exec ${quote(options.executable)} ${quote(options.cliPath)} "$@"\n`,
      'utf8',
    )
  const workspaces =
    options.workspaces ?? new ManagedWorkspaces(join(options.userData, 'worktrees'))
  const approvals = new DelegationApprovals(engine)
  const workspace = async (session: Session): Promise<string> => {
    const cwd = await engine.workspace(session)
    if (!cwd)
      throw new ControlFailure('managed_worktree_missing', 'Session workspace is unavailable.')
    return cwd
  }
  const spendOf = async (rootId: string) => {
    const rows = await store.listSessions()
    const members = rows.filter((row) => row.id === rootId || row.rootSessionId === rootId)
    return treeSpend(await Promise.all(members.map((row) => store.load(row.id))))
  }
  const supervisor = new DelegationSupervisor({
    ...(options.ariaEnabled === undefined ? {} : { ariaEnabled: options.ariaEnabled }),
    store,
    policy: () => options.policy(),
    dispatch: (command, origin) => engine.dispatch(command, origin),
    endCutOffTurn: (id) => engine.endCutOffTurn(id),
    record: (id, event) => engine.record(id, event),
    subscribe: (listener) => store.subscribe(listener),
    ...(options.recover === false ? {} : { isRunning: (id: string) => engine.hasLiveTurn(id) }),
    isWaiting: (parentId, childId) => service.isWaiting(parentId, childId),
    notifyRequest: (senderId, recipientId, text, request, key) =>
      service.notifyRequest(senderId, recipientId, text, request, key),
    treeSpend: spendOf,
    ...(options.deliveryDelayMs === undefined ? {} : { settleDelayMs: options.deliveryDelayMs }),
  })
  const service = new AgentControlService({
    showImages: (id, paths, signal) => engine.showImages(id, paths, signal),
    ...(options.ariaEnabled === undefined ? {} : { ariaEnabled: options.ariaEnabled }),
    canDeliverCoordination: (id) => engine.liveCapabilities(id).steer,
    deliverCoordination: (message) => engine.deliverCoordination(message),
    orchestration: (caller, method, params, signal) =>
      orchestration.invoke(caller, method as OrchestrationMethod, params, false, signal),
    store,
    version: options.version,
    policy: () => options.policy(),
    providers: options.providers,
    ...(options.themes === undefined ? {} : { themes: options.themes }),
    ...(options.bots === undefined ? {} : { bots: options.bots }),
    ...(options.botTeams === undefined ? {} : { botTeams: options.botTeams }),
    ...(options.chiefs === undefined ? {} : { chiefs: options.chiefs }),
    ...(options.widgets === undefined ? {} : { widgets: options.widgets }),
    ...(options.frontends === undefined ? {} : { frontends: options.frontends }),
    ...(options.effortsForModel === undefined ? {} : { effortsForModel: options.effortsForModel }),
    ...(options.routines === undefined ? {} : { routines: options.routines }),
    ...(options.projects === undefined ? {} : { projects: options.projects }),
    ...(options.createProject === undefined ? {} : { createProject: options.createProject }),
    ...(options.openApp === undefined ? {} : { openApp: options.openApp }),
    ...(options.machines === undefined ? {} : { machines: options.machines }),
    ...(options.projectAgentDefaults === undefined
      ? {}
      : { projectAgentDefaults: options.projectAgentDefaults }),
    ...(options.setProjectDefault === undefined
      ? {}
      : { setProjectDefault: options.setProjectDefault }),
    create: (session) => engine.createSession(session),
    dispatch: (command, origin) => engine.dispatch(command, origin),
    record: (id, event) => engine.record(id, event),
    subscribe: (listener) => store.subscribe(listener),
    treeSpend: spendOf,
    workspace,
    isRunning: (id) => engine.hasLiveTurn(id),
    isolate: async (parent, id, title, baseSnapshotCommit) =>
      workspaces.isolate(parent, await workspace(parent), id, title, baseSnapshotCommit),
    diff: async (child, patch) => {
      await engine.quiesce(child.id)
      if ((await store.load(child.id)).activeTurnId || engine.hasLiveTurn(child.id))
        throw new ControlFailure(
          'invalid_request',
          'Child started another turn; wait before inspecting changes.',
        )
      if (onMachine(child)) await options.machines?.sync(child, false)
      return workspaces.diff(child, patch)
    },
    integrate: async (parent, child, snapshot, options) => {
      await engine.quiesce(child.id)
      if ((await store.load(child.id)).activeTurnId || engine.hasLiveTurn(child.id))
        throw new ControlFailure(
          'invalid_request',
          'Child started another turn; wait before integrating.',
        )
      if (!options?.allowStale) {
        const current = await workspaces.currentSnapshot(child)
        if (current !== snapshot)
          throw new ControlFailure(
            'stale_snapshot',
            'Snapshot is not the current child snapshot. Pass allowStale to integrate a historical snapshot.',
          )
      }
      const model = await store.load(parent.id)
      const records = (model.childEvents ?? []).filter(
        (e) =>
          e.type === 'child.session.integrated' &&
          e.childSessionId === child.id &&
          e.result === 'integrated',
      )
      if (
        records.some((e) => e.type === 'child.session.integrated' && e.snapshotCommit === snapshot)
      )
        return { status: 'already_integrated', snapshotCommit: snapshot }
      const previous = records.at(-1)
      const result = await workspaces.integrate(
        parent,
        await workspace(parent),
        child,
        snapshot,
        previous?.type === 'child.session.integrated' ? previous.snapshotCommit : undefined,
      )
      const event = {
        type: 'child.session.integrated' as const,
        childSessionId: child.id,
        snapshotCommit: snapshot,
        result: result.status,
        conflictFiles: result.status === 'conflict' ? result.files : [],
      }
      try {
        await engine.record(parent.id, event)
      } catch {
        await engine.record(parent.id, event)
      }
      return result
    },
    approve: (root) => approvals.request(root, options.policy().maxConcurrentChildren),
    quiesce: (id) => engine.quiesce(id),
    revoke: (id) => dropSession(id, 'destroy'),
    release: async (child) => {
      await dropSession(child.id, 'release')
      await workspaces.release(child.id)
    },
    waitEnded: (callerId) => supervisor.schedule(callerId),
  })
  const orchestration = createOrchestrationRuntime(service, engine, workspaces)
  const server = new AgentControlServer({
    endpoint,
    invoke: (caller, method, params, signal) => service.invoke(caller, method, params, signal),
  })
  const dropping = new Map<string, Promise<void>>()
  const dropSession = (id: string, reason: 'archive' | 'destroy' | 'release'): Promise<void> => {
    approvals.cancel(id)
    server.revoke(id)
    const key = `${reason}:${id}`
    const previous = dropping.get(key)
    if (previous) return previous
    const task = Promise.resolve()
      .then(() => options.onDrop?.(id, reason))
      .catch((error: unknown) => {
        log.warn('session cleanup failed', { sessionId: id, reason, error: String(error) })
      })
      .then(() => undefined)
    dropping.set(key, task)
    void task
      .finally(() => {
        if (dropping.get(key) === task) dropping.delete(key)
      })
      .catch(() => undefined)
    return task
  }
  try {
    await server.listen()
  } catch (error) {
    // `listen` binds before it applies the socket mode, so a rejection there
    // leaves a listening handle that this function never returns — nothing
    // else can close it. The caller still removes the directory.
    await server.close().catch(() => undefined)
    throw error
  }
  const unsubscribe = store.subscribe((event) => {
    if (event.type === 'turn.settled') approvals.cancel(event.sessionId)
    // Archives that bypass the desktop RPC (mobile) still have to drop access.
    if (event.type === 'session.updated' && event.archived === true)
      void dropSession(event.sessionId, 'archive')
    if (event.type === 'turn.settled') {
      void engine
        .quiesce(event.sessionId)
        .then(() => store.loadExisting(event.sessionId))
        .then((model) => {
          if (model?.session?.parentSessionId)
            return orchestration.schedule(model.session.parentSessionId)
          return undefined
        })
        .catch(() => undefined)
    }
  })
  const unsubscribeReady = engine.subscribeLiveTurnReady((id) => {
    void service
      .deliverPendingCoordination(id)
      .catch((error: unknown) =>
        log.warn('pending coordination delivery deferred', { sessionId: id, error: String(error) }),
      )
  })
  supervisor.start()
  const cleanupAbort = new AbortController()
  void (async () => {
    await workspaces.retryReleases(async (id) => {
      // A queued workspace can still belong to a session if deletion never committed.
      if ((await store.exists(id)) || cleanupAbort.signal.aborted) return false
      return dropSession(id, 'release')
    }, cleanupAbort.signal)
    if (cleanupAbort.signal.aborted) return
    const rows = await store.listSessions()
    if (cleanupAbort.signal.aborted) return
    const projects = (await options.projects?.(rows)) ?? []
    if (cleanupAbort.signal.aborted) return
    const repositories = projects
      .filter((project) => project.available)
      .map((project) => project.path)
    let unread = rows.length
    await forEachOutline(
      store,
      rows,
      async ({ session }) => {
        const cwd = session ? await engine.workspace(session) : null
        if (cwd) repositories.push(cwd)
        unread--
      },
      () => cleanupAbort.signal.aborted,
    )
    if (cleanupAbort.signal.aborted) return
    // A session that could not be read may own a folder nothing else names.
    if (unread > 0) return
    await workspaces.sweepOrphans((id) => store.exists(id), repositories, cleanupAbort.signal)
  })().catch((error: unknown) => {
    if (cleanupAbort.signal.aborted) return
    log.warn('managed workspace startup cleanup failed', { error: String(error) })
  })
  // Dependency waits have no queued provider message; explicitly recover them.
  void store
    .listSessions()
    .then((rows) =>
      forEachOutline(
        store,
        rows,
        async (outline, row) => {
          if (outline.orchestration) await orchestration.schedule(row.id).catch(() => undefined)
        },
        () => cleanupAbort.signal.aborted,
      ),
    )
    .catch(() => undefined)
  return {
    orchestration,
    service,
    prepareRootWorkspace: (
      session: Session,
      mode?: 'auto' | 'isolated' | 'shared',
      baseSnapshotCommit?: string,
    ) => service.prepareRootWorkspace(session, mode, baseSnapshotCommit),
    approvals,
    supervisor,
    refreshAriaExperiment: async () => {
      await engine.refreshAriaExperiment()
      if (options.ariaEnabled?.() !== false)
        for (const row of await store.listSessions())
          if (isHelmSession(row) && !row.archived) {
            supervisor.schedule(row.id)
            await orchestration.schedule(row.id)
          }
    },
    authorizeTurn: async (session: Session): Promise<string | null> => {
      if (isHelmSession(session) && options.ariaEnabled?.() === false)
        return 'Aria is off. Enable it in Settings → Aria.'
      if (!session.parentSessionId) return null
      if (session.archived) return 'Restore the child session before starting a turn.'
      const policy = options.policy()
      let active = 0
      for (const row of await store.listSessions()) {
        if (
          row.id !== session.id &&
          row.parentSessionId &&
          row.rootSessionId === session.rootSessionId &&
          ((await store.load(row.id)).activeTurnId || engine.hasLiveTurn(row.id))
        )
          active++
      }
      const limit =
        (await options.chiefMaxAgents?.(session.rootSessionId ?? session.id)) ??
        policy.maxConcurrentChildren
      if (active >= limit) return 'Maximum concurrent child sessions reached.'
      if (policy.maxTreeCostUsd !== null || policy.maxTreeTokens !== null) {
        const exceeded = budgetExceeded(policy, await spendOf(session.rootSessionId ?? session.id))
        if (exceeded !== null)
          return `Delegation tree ${exceeded === 'cost' ? 'cost' : 'token'} cap reached.`
      }
      return null
    },
    revoke: (id: string, reason: 'archive' | 'destroy' = 'archive') => dropSession(id, reason),
    release: async (id: string, worktree = true) => {
      try {
        await dropSession(id, 'release')
        if (worktree) await workspaces.release(id)
      } catch (error) {
        log.warn('released session workspace cleanup deferred', {
          sessionId: id,
          error: String(error),
        })
      }
    },
    close: async () => {
      cleanupAbort.abort()
      unsubscribe()
      unsubscribeReady()
      await supervisor.close()
      approvals.close()
      await closeControlTransport(() => server.close(), socketDir)
    },
    environment: (session: Session): NodeJS.ProcessEnv => {
      const env = { ...(options.baseEnv ?? process.env) }
      for (const key of scopedKeys) env[key] = undefined
      const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') ?? 'PATH'
      const inheritedPath = env[pathKey] ?? ''
      delete env[pathKey]
      return {
        ...env,
        PATH: `${bin}${delimiter}${inheritedPath}`,
        ARI_ENV: '1',
        ARI_SESSION_ID: session.id,
        ARI_PROJECT_ID: session.projectId,
        ARI_PARENT_SESSION_ID: session.parentSessionId ?? undefined,
        ARI_CONTROL_ENDPOINT: endpoint,
        ARI_CONTROL_TOKEN: server.tokenFor(session.id),
        ARI_CLI: launcher,
      }
    },
  }
}
