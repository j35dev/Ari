import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { z } from 'zod'
import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import {
  machinesLocalSnapshotSchema,
  type MachinesLocalSnapshot,
  type RemoteModelCatalog,
} from '@ari/contracts/remote'
import type { PhoneLinkState, RemoteDeviceView, RemoteState } from '@ari/contracts/rpc'
import {
  PairingService,
  type PairingResult,
  type PersistedPairing,
} from '@ari/remote-gateway/pairing'
import {
  createRemoteGateway,
  type RemoteGateway,
  type ConnectLeaseVerifier,
} from '@ari/remote-gateway/gateway'
import { createLogger } from '@ari/shared/logger'
import { createRemoteHost, type RemoteHostDeps } from './remote-host'
import type { Engine } from './engine'
import type { SessionStore } from '@ari/engine/session-store'
import { AttachmentStore } from './attachments'
import { RemoteTerminals } from './remote-terminals'
import type { PtyFactory } from './terminal-service'
import { ManagedWorkspaces } from '@ari/engine/git'
import { RemoteIntegration } from './remote-integration'
import { loadMachineIdentity, type HostIdentity } from './machine-identity'
import { loadHostSigningIdentity } from './host-signing-identity'
import type { HostRouteSigner } from '@ari/remote-gateway/route-auth'
import type { SecretBox } from '@ari/ari-core/endpoints'

const log = createLogger('desktop:remote')
const IDENTITY_ERROR =
  'The host identity could not be loaded or saved. Existing data has been preserved; check the remote profile permissions or restore its identity from a backup, then restart Ari before enabling remote access.'
/** Usual on a Linux desktop without GNOME Keyring or KWallet. */
const KEYRING_ERROR =
  'Phone access keeps its key in your system’s password keyring, and this computer has none that is unlocked. Install or unlock GNOME Keyring or KWallet, then restart Ari.'

const persistedPairingSchema = z
  .object({
    devices: z.array(
      z
        .object({
          deviceId: z.string().min(1),
          displayName: z.string(),
          projectIds: z.array(z.string()),
          allProjects: z.boolean().optional(),
          allowTerminal: z.boolean().optional(),
          pairedAt: z.number().finite().nonnegative(),
          lastSeenAt: z.number().finite().nonnegative().nullable(),
          publicKey: z
            .object({
              kty: z.literal('EC'),
              crv: z.literal('P-256'),
              x: z.string().min(1),
              y: z.string().min(1),
            })
            .strict(),
        })
        .strict(),
    ),
    revoked: z.array(
      z
        .object({ deviceId: z.string().min(1), revokedAt: z.number().finite().nonnegative() })
        .strict(),
    ),
  })
  .strict()

/** Two copies of Ari, or another program on the port, is the failure people meet. */
function startFailure(error: unknown): string {
  if (error instanceof Error && 'code' in error && error.code === 'EADDRINUSE')
    return 'Another program, or another copy of Ari, is using the port phones connect to. Close it, then try again.'
  return error instanceof Error ? error.message : String(error)
}

/**
 * Remote access, on the desktop side (ADR §5, §9).
 *
 * Owns the gateway's lifetime and the two things a user does with it: open an
 * invitation, and decide on the device that asked. Both are in-process calls
 * from the renderer — neither has an HTTP route, deliberately, because whoever
 * holds the invitation (anyone who can read the screen) must not also be able
 * to approve themselves.
 *
 * The records that outlive the process live here too: paired devices and the
 * command deduplication table. A phone that has paired once proves its device
 * key again after a restart rather than scanning a new code, and a prompt that
 * was accepted before the restart is not accepted twice.
 */

export interface RemoteServiceDeps {
  engine: Engine
  store: SessionStore
  /** Directory holding the desktop's remote records (device + idempotency). */
  dir: string
  /** Running app version, reported alongside the persistent public host id. */
  ariVersion?: string
  /** Providers this desktop can drive right now. */
  driverKinds: () => readonly DriverKind[]
  /** The mode a session created from a phone takes when the phone does not choose. */
  defaultPermissionMode: () => PermissionMode
  defaultDriverKind: () => DriverKind | null
  hasProject: (projectId: string) => Promise<boolean>
  /** Every project this desktop has registered, for the phone's picker. */
  listProjects: () => Promise<{ id: string; name: string }[]>
  /** Providers this desktop can run, with their catalog models. */
  listModels: () => Promise<RemoteModelCatalog['providers']>
  effortsForModel?: RemoteHostDeps['effortsForModel']
  backgroundWork?: RemoteHostDeps['backgroundWork']
  allowance?: RemoteHostDeps['allowance']
  redeemReset?: RemoteHostDeps['redeemReset']
  accounts?: RemoteHostDeps['accounts']
  aria?: RemoteHostDeps['aria']
  bots?: RemoteHostDeps['bots']
  chiefs?: RemoteHostDeps['chiefs']
  projects?: RemoteHostDeps['projects']
  agents?: RemoteHostDeps['agents']
  /** Shared with the rest of Ari; made here for a service that runs alone. */
  workspaces?: ManagedWorkspaces
  /**
   * Web Push to paired phones. Its subscriptions follow the device records
   * kept here: a device that is removed loses its subscription with it.
   */
  push?: RemoteHostDeps['push'] & { retain: (deviceIds: Iterable<string>) => void }
  mintSessionId: () => string
  /** Makes the folder of a chat started without a project. */
  chats?: RemoteHostDeps['chats']
  /**
   * The address a phone should open, or null when none is configured yet.
   * Read on every state build, so enabling Tailscale changes the QR code
   * without restarting the gateway.
   */
  clientOrigin: () => string | null
  /** The internet link's address once it answers, and which devices used one that is gone. */
  link?: {
    state: () => PhoneLinkState
    origin: () => string | null
    isOld: (deviceId: string) => boolean
  }
  /** Exact extra origins to allow, beyond the gateway's own. */
  allowedOrigins: () => readonly string[]
  /** Verified configured exposures only; neither clientOrigin nor allowedOrigins supplies authority. */
  routeSigning?: { secretBox: () => SecretBox | null; servedOrigins: () => readonly string[] }
  /**
   * The built PWA the gateway serves, or undefined when it has not been built.
   * Under Tailscale this is what makes the app same-origin with the API it
   * calls; absent, the gateway serves the API alone.
   */
  webRoot?: () => string | undefined
  /** Called whenever the state a user sees changes. */
  onChange?: (state: RemoteState) => void
  now?: () => number
  terminalFactory?: PtyFactory
  /** Trusted listener factory; tests can hold publication while stop cancels startup. */
  createGateway?: typeof createRemoteGateway
  fork?: RemoteHostDeps['fork']
  tasks?: RemoteHostDeps['tasks']
  desktop?: RemoteHostDeps['desktop']
}

export class RemoteService {
  readonly #deps: RemoteServiceDeps
  readonly #identity: HostIdentity | null
  readonly #routeSigner: HostRouteSigner | null
  /** Why other devices cannot connect. This computer's own sessions work without them. */
  readonly #refused: string | null
  #gateway: RemoteGateway | null = null
  #managedGateway: RemoteGateway | null = null
  #managedClientUrl: string | null = null
  /** The listener an internet link points at; see {@link startLink}. */
  #linkGateway: RemoteGateway | null = null
  #terminals: RemoteTerminals | undefined
  readonly #integration: RemoteIntegration
  readonly #managedInvitations = new Set<string>()
  readonly #managedDeviceIds = new Set<string>()
  #pairing: PairingService
  #invitation: { invitationId: string; url: string; expiresAt: number } | null = null
  /** The port the user chose, so a restart can come back on the same one. */
  #port: number
  #error: string | null = null
  #persistenceError: Error | null = null
  #projectIds: string[] | undefined
  #generation = 0
  #managedGeneration = 0
  #lifecycle: Promise<void> = Promise.resolve()
  #starting: Promise<RemoteState> | null = null
  #startingManaged: Promise<number | null> | null = null

  constructor(deps: RemoteServiceDeps, options: { port?: number } = {}) {
    this.#deps = deps
    let identity: HostIdentity | null = null
    let signer: HostRouteSigner | null = null
    let refused: string | null = null
    try {
      identity = loadMachineIdentity(deps.dir, deps.ariVersion ?? 'unknown')
      if (deps.routeSigning !== undefined) {
        const box = deps.routeSigning.secretBox()
        if (box === null) refused = KEYRING_ERROR
        else signer = loadHostSigningIdentity(deps.dir, identity.machineId, () => box)
      }
    } catch {
      // Host identity is required for remote access, not for local RPC startup.
      // Never replace unreadable identity data or publish a temporary identity.
      refused = IDENTITY_ERROR
    }
    this.#identity = identity
    this.#routeSigner = signer
    this.#refused = refused
    this.#error = refused
    if (refused !== null) log.warn('remote access disabled', { reason: refused })
    this.#integration = new RemoteIntegration(
      deps.workspaces ?? new ManagedWorkspaces(join(dirname(deps.dir), 'worktrees')),
      deps.engine,
      deps.store,
    )
    this.#port = options.port ?? 8787
    this.#pairing = this.#makePairing()
    try {
      const ids: unknown = JSON.parse(this.#read('managed-devices.json') ?? '[]')
      if (Array.isArray(ids))
        for (const id of ids) if (typeof id === 'string') this.#managedDeviceIds.add(id)
    } catch {
      log.warn('managed device registrations unreadable')
    }
  }

  get running(): boolean {
    return this.#gateway !== null
  }

  /** A metadata-only local RPC; no local privileged RPC is exported to a remote client. */
  async localSnapshot(params?: { sampleResources?: boolean }): Promise<MachinesLocalSnapshot> {
    if (!this.#identity) throw new Error(IDENTITY_ERROR)
    // Reused across polls so the host's repository identity cache survives;
    // a fresh host would launch git for every project on every poll.
    if (this.#localHost?.pairing !== this.#pairing)
      this.#localHost = { pairing: this.#pairing, host: this.#createLocalHost() }
    const host = this.#localHost.host
    const caller = { deviceId: 'local', projectIds: [], allProjects: true }
    const [catalog, resources, version, models] = await Promise.all([
      host.query(caller, 'project.catalog', {}),
      params?.sampleResources === true
        ? host.query(caller, 'host.resources', {})
        : {
            status: 'unavailable',
            sampledAt: null,
            cpuUtilization: null,
            cpuCount: null,
            availableMemoryBytes: null,
            totalMemoryBytes: null,
            reason: 'Resource sampling was not requested.',
          },
      host.query(caller, 'host.version', {}),
      host.query(caller, 'models.list', {}),
    ])
    return machinesLocalSnapshotSchema.parse({
      identity: { machineId: this.#identity.machineId, name: this.#identity.name },
      catalog,
      resources,
      version,
      models,
    })
  }

  #localHost: { pairing: unknown; host: ReturnType<typeof createRemoteHost> } | null = null

  #createLocalHost(): ReturnType<typeof createRemoteHost> {
    return createRemoteHost({
      engine: this.#deps.engine,
      store: this.#deps.store,
      driverKinds: this.#deps.driverKinds,
      defaultPermissionMode: this.#deps.defaultPermissionMode,
      defaultDriverKind: this.#deps.defaultDriverKind,
      hasProject: this.#deps.hasProject,
      listProjects: this.#deps.listProjects,
      listModels: this.#deps.listModels,
      pairing: this.#pairing,
      mintSessionId: this.#deps.mintSessionId,
      ...(this.#deps.chats ? { chats: this.#deps.chats } : {}),
      ...(this.#deps.desktop ? { desktop: this.#deps.desktop } : {}),
    })
  }

  /** What a phone paired with this computer can reach, by whichever address it came. */
  #createDirectHost(): ReturnType<typeof createRemoteHost> {
    return createRemoteHost({
      engine: this.#deps.engine,
      store: this.#deps.store,
      driverKinds: this.#deps.driverKinds,
      defaultPermissionMode: this.#deps.defaultPermissionMode,
      defaultDriverKind: this.#deps.defaultDriverKind,
      hasProject: this.#deps.hasProject,
      listProjects: this.#deps.listProjects,
      listModels: this.#deps.listModels,
      pairing: this.#pairing,
      mintSessionId: this.#deps.mintSessionId,
      ...(this.#deps.chats ? { chats: this.#deps.chats } : {}),
      ...(this.#deps.desktop ? { desktop: this.#deps.desktop } : {}),
      attachments: new AttachmentStore(join(dirname(this.#deps.dir), 'attachments')),
      integration: this.#integration,
      ...(this.#deps.fork === undefined ? {} : { fork: this.#deps.fork }),
      ...(this.#deps.tasks === undefined ? {} : { tasks: this.#deps.tasks }),
      ...(this.#deps.backgroundWork === undefined
        ? {}
        : { backgroundWork: this.#deps.backgroundWork }),
      ...(this.#deps.effortsForModel === undefined
        ? {}
        : { effortsForModel: this.#deps.effortsForModel }),
      ...(this.#deps.allowance === undefined ? {} : { allowance: this.#deps.allowance }),
      ...(this.#deps.redeemReset === undefined ? {} : { redeemReset: this.#deps.redeemReset }),
      ...(this.#deps.accounts === undefined ? {} : { accounts: this.#deps.accounts }),
      ...(this.#deps.aria === undefined ? {} : { aria: this.#deps.aria }),
      ...(this.#deps.bots === undefined ? {} : { bots: this.#deps.bots }),
      ...(this.#deps.chiefs === undefined ? {} : { chiefs: this.#deps.chiefs }),
      ...(this.#deps.projects === undefined ? {} : { projects: this.#deps.projects }),
      ...(this.#deps.agents === undefined ? {} : { agents: this.#deps.agents }),
      ...(this.#deps.push === undefined ? {} : { push: this.#deps.push }),
      ...(this.#terminals === undefined ? {} : { terminals: this.#terminals }),
    })
  }

  /** Starts the gateway and records that remote access is on. */
  start(port?: number): Promise<RemoteState> {
    if (this.#starting !== null) return this.#starting
    const generation = this.#generation
    const pending = this.#serialize(() => this.#start(generation, port))
    this.#starting = pending
    void pending
      .finally(() => {
        if (this.#starting === pending) this.#starting = null
      })
      .catch(() => undefined)
    return pending
  }

  async #start(generation: number, port?: number): Promise<RemoteState> {
    if (generation !== this.#generation) return this.state()
    if (port !== undefined) this.#port = port
    if (this.#identity === null || this.#refused !== null) {
      this.#error = this.#refused ?? IDENTITY_ERROR
      return this.#changed()
    }
    if (this.#gateway !== null) return this.state()
    if (this.#persistenceError !== null) {
      this.#error = this.#persistenceError.message
      return this.#changed()
    }
    this.#error = null
    try {
      await this.#refreshProjects()
      if (generation !== this.#generation) return this.state()
      // Rebuilt rather than reused: the pairing service reads its records at
      // construction, and a gateway that failed to start must not leave a
      // service whose devices are the ones from a previous run.
      this.#pairing = this.#makePairing()
      if (this.#persistenceError !== null) return this.#changed()
      if (this.#deps.terminalFactory !== undefined)
        this.#terminals = new RemoteTerminals(
          this.#deps.terminalFactory,
          (id, projectId) =>
            this.#pairing
              .devices()
              .some(
                (device) =>
                  this.#pairing.isDeviceActive(id) &&
                  device.deviceId === id &&
                  device.allowTerminal === true &&
                  (device.allProjects === true || device.projectIds.includes(projectId)),
              ),
          this.#deps.now,
        )
      const webRoot = this.#deps.webRoot?.()
      const gateway = await (this.#deps.createGateway ?? createRemoteGateway)({
        identity: this.#identity,
        ...(this.#routeSigner === null || this.#deps.routeSigning === undefined
          ? {}
          : {
              routeAuthority: {
                signer: this.#routeSigner,
                servedOrigins: this.#deps.routeSigning.servedOrigins,
                audience: () => {
                  const exposures = this.#deps.routeSigning!.servedOrigins()
                  return exposures.length === 1 ? exposures[0]! : null
                },
              },
            }),
        host: this.#createDirectHost(),
        // Exact origins, plus whatever the gateway is bound to. A phone on
        // the tailnet reaches it through the tailnet address, and the managed
        // PWA through the Connect origin; both are named here, never a pattern.
        allowedOrigins: () => [...this.#deps.allowedOrigins()],
        port: this.#port,
        pairing: this.#pairing,
        idempotency: {
          restore: this.#read('idempotency.json') ?? undefined,
          persist: (json) => this.#write('idempotency.json', json),
        },
        ...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
        ...(webRoot === undefined ? {} : { webRoot }),
      })
      if (generation !== this.#generation) {
        await gateway.close()
        await this.#terminals?.close()
        this.#terminals = undefined
        return this.state()
      }
      this.#gateway = gateway
      log.info('remote access listening', { port: this.#gateway.port })
    } catch (error) {
      await this.#terminals?.close()
      this.#terminals = undefined
      this.#error = generation === this.#generation ? startFailure(error) : null
      log.error('remote access failed to start', { error: this.#error })
      this.#gateway = null
    }
    return this.#changed()
  }

  stop(): Promise<void> {
    this.#generation++
    this.#managedGeneration++
    this.#starting = null
    this.#startingManaged = null
    return this.#serialize(() => this.#stop())
  }

  async #stop(): Promise<void> {
    await this.#terminals?.close()
    this.#terminals = undefined
    await this.#stopManaged()
    await this.#stopLink()
    const gateway = this.#gateway
    this.#gateway = null
    this.#invitation = null
    // The tokens go with the gateway: they are operational credentials, and
    // closing it is exactly the case the device key exists for.
    if (gateway !== null) await gateway.close()
    log.info('remote access stopped')
    this.#changed()
  }

  /**
   * The listener for an internet link, apart from the private one. What it
   * tells a stranger and what a stranger may cost it are fixed by which port
   * was reached; a request that came through a tunnel has nothing trustworthy
   * to decide it by. It accepts the link's own origins only.
   */
  startLink(options: {
    port: number
    allowedOrigins: () => readonly string[]
    onDevice: (deviceId: string, origin: string) => void
  }): Promise<number> {
    const generation = this.#generation
    return this.#serialize(async () => {
      if (this.#linkGateway !== null) return this.#linkGateway.port
      const identity = this.#identity
      if (generation !== this.#generation || !this.running || identity === null)
        throw new Error(this.#error ?? 'Phone access is off.')
      const webRoot = this.#deps.webRoot?.()
      const gateway = await (this.#deps.createGateway ?? createRemoteGateway)({
        exposure: 'public',
        identity,
        host: this.#createDirectHost(),
        allowedOrigins: options.allowedOrigins,
        port: options.port,
        pairing: this.#pairing,
        onDevice: options.onDevice,
        idempotency: {
          restore: this.#read('link-idempotency.json') ?? undefined,
          persist: (json) => this.#write('link-idempotency.json', json),
        },
        ...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
        ...(webRoot === undefined ? {} : { webRoot }),
      })
      if (generation !== this.#generation) {
        await gateway.close()
        throw new Error('Phone access is off.')
      }
      this.#linkGateway = gateway
      return gateway.port
    })
  }

  stopLink(): Promise<void> {
    return this.#serialize(() => this.#stopLink())
  }

  async #stopLink(): Promise<void> {
    const gateway = this.#linkGateway
    this.#linkGateway = null
    if (gateway !== null) await gateway.close()
  }

  /** Shows what changed around the gateway, such as the link's address. */
  publish(): RemoteState {
    return this.#changed()
  }

  /** An independent listener makes a forged Origin unable to bypass managed membership. */
  startManaged(options: {
    port: number
    issuer: string
    hostname: string
    computerId: string
    verifier: () => ConnectLeaseVerifier | null
  }): Promise<number | null> {
    const identity = this.#identity
    if (identity === null || this.#refused !== null) {
      this.#error = this.#refused ?? IDENTITY_ERROR
      this.#changed()
      return Promise.resolve(null)
    }
    if (this.#startingManaged !== null) return this.#startingManaged
    this.#managedGeneration++
    const generation = this.#generation
    const managedGeneration = this.#managedGeneration
    const pending = this.#serialize(async () => {
      const current = () =>
        generation === this.#generation && managedGeneration === this.#managedGeneration
      if (!current()) return null
      if (!this.running) await this.#start(generation)
      if (!this.running || !current()) return null
      await this.#stopManaged()
      if (!current()) return null
      const terminals = this.#terminals
      const gateway = await (this.#deps.createGateway ?? createRemoteGateway)({
        identity,
        host: createRemoteHost({
          engine: this.#deps.engine,
          store: this.#deps.store,
          driverKinds: this.#deps.driverKinds,
          defaultPermissionMode: this.#deps.defaultPermissionMode,
          defaultDriverKind: this.#deps.defaultDriverKind,
          hasProject: this.#deps.hasProject,
          listProjects: this.#deps.listProjects,
          listModels: this.#deps.listModels,
          pairing: this.#pairing,
          mintSessionId: this.#deps.mintSessionId,
          ...(this.#deps.chats ? { chats: this.#deps.chats } : {}),
          ...(this.#deps.desktop ? { desktop: this.#deps.desktop } : {}),
          attachments: new AttachmentStore(join(dirname(this.#deps.dir), 'attachments')),
          integration: this.#integration,
          ...(this.#deps.fork === undefined ? {} : { fork: this.#deps.fork }),
          ...(this.#deps.tasks === undefined ? {} : { tasks: this.#deps.tasks }),
          ...(this.#deps.backgroundWork === undefined
            ? {}
            : { backgroundWork: this.#deps.backgroundWork }),
          ...(this.#deps.effortsForModel === undefined
            ? {}
            : { effortsForModel: this.#deps.effortsForModel }),
          ...(this.#deps.allowance === undefined ? {} : { allowance: this.#deps.allowance }),
          ...(this.#deps.redeemReset === undefined ? {} : { redeemReset: this.#deps.redeemReset }),
          ...(this.#deps.accounts === undefined ? {} : { accounts: this.#deps.accounts }),
          ...(this.#deps.aria === undefined ? {} : { aria: this.#deps.aria }),
          ...(this.#deps.bots === undefined ? {} : { bots: this.#deps.bots }),
          ...(this.#deps.chiefs === undefined ? {} : { chiefs: this.#deps.chiefs }),
          // A short Connect lease cannot authorize ongoing delivery in the background.
          ...(terminals === undefined
            ? {}
            : {
                terminals: {
                  execute: async (...args: Parameters<RemoteTerminals['execute']>) =>
                    current()
                      ? await terminals.execute(...args)
                      : {
                          ok: false as const,
                          code: 'access_revoked',
                          message: 'Managed remote access stopped.',
                        },
                  read: (...args: Parameters<RemoteTerminals['read']>) =>
                    current() ? terminals.read(...args) : null,
                },
              }),
        }),
        allowedOrigins: [options.issuer, `https://${options.hostname}`],
        port: options.port,
        pairing: this.#pairing,
        managedAccess: { verifier: options.verifier },
        ...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
        idempotency: {
          restore: this.#read('managed-idempotency.json') ?? undefined,
          persist: (json) => this.#write('managed-idempotency.json', json),
        },
      })
      if (!current()) {
        await gateway.close()
        return null
      }
      this.#managedGateway = gateway
      this.#managedClientUrl = `${options.issuer}/?computer=${encodeURIComponent(options.computerId)}`
      this.#changed()
      return gateway.port
    })
    this.#startingManaged = pending
    void pending
      .finally(() => {
        if (this.#startingManaged === pending) this.#startingManaged = null
      })
      .catch(() => undefined)
    return pending
  }

  stopManaged(): Promise<void> {
    this.#managedGeneration++
    this.#startingManaged = null
    return this.#serialize(() => this.#stopManaged())
  }

  async #stopManaged(): Promise<void> {
    const gateway = this.#managedGateway
    this.#managedGateway = null
    this.#managedClientUrl = null
    try {
      if (gateway !== null) await gateway.close()
    } finally {
      await this.#terminals?.closeManaged()
    }
    this.#changed()
  }

  #serialize<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.#lifecycle.then(operation)
    this.#lifecycle = result.then(
      () => undefined,
      () => undefined,
    )
    return result
  }

  pairedRecords(): PersistedPairing {
    const records = this.#pairing.toPersisted()
    return {
      devices: records.devices.filter((device) => this.#managedDeviceIds.has(device.deviceId)),
      revoked: records.revoked.filter((device) => this.#managedDeviceIds.has(device.deviceId)),
    }
  }

  /** Refresh the host registry for managed device registration and subsequent lease renewal. */
  async currentPairedRecords(): Promise<PersistedPairing> {
    await this.#refreshProjects()
    return this.pairedRecords()
  }

  async #refreshProjects(): Promise<void> {
    this.#projectIds = (await this.#deps.listProjects()).map((project) => project.id)
  }

  state(): RemoteState {
    const gateway = this.#gateway
    const clientUrl = this.#deps.clientOrigin()
    const pending = this.#pendingInvitation()
    return {
      enabled: gateway !== null,
      origin: gateway === null ? null : gateway.origin,
      // With no reachable address the QR would encode a loopback URL that
      // means "this phone" to the phone reading it.
      clientUrl: gateway === null ? null : (clientUrl ?? this.#managedClientUrl),
      allowedOrigins: gateway === null ? [] : [...this.#deps.allowedOrigins(), gateway.origin],
      devices: this.#deviceViews(),
      invitation:
        this.#invitation === null || gateway === null
          ? this.#invitation
          : {
              ...this.#invitation,
              // Read live: wrong guesses disable the code without ending the invitation.
              code: gateway.pairing.invitationCode(this.#invitation.invitationId),
            },
      pending,
      error: this.#error,
      ...(this.#deps.link === undefined ? {} : { link: this.#deps.link.state() }),
    }
  }

  /**
   * Opens an invitation. Single use and short-lived (ADR §9): it is displayed
   * as a QR code, which anyone who can see the screen can photograph, so it is
   * the user's approval that pairs a device and never the code alone.
   */
  invite(method: 'tailscale' | 'connect' | 'link' = 'tailscale'): RemoteState {
    const gateway = this.#gateway
    if (gateway === null) return this.state()
    const base =
      method === 'connect'
        ? this.#managedClientUrl
        : method === 'link'
          ? (this.#deps.link?.origin() ?? null)
          : (this.#deps.clientOrigin() ?? gateway.origin)
    if (base === null) return this.state()
    this.#withdraw()
    const invitation = gateway.pairing.begin(new URL(base).origin)
    if (method === 'connect') this.#managedInvitations.add(invitation.invitationId)
    this.#invitation = {
      invitationId: invitation.invitationId,
      // The id travels in the fragment, which never reaches a server and so
      // never lands in a tunnel's request log.
      url: `${base}${base.includes('?') ? '' : '/'}#pair=${encodeURIComponent(invitation.invitationId)}`,
      expiresAt: invitation.expiresAt,
    }
    return this.#changed()
  }

  /** A code that is no longer shown must not work either. */
  #withdraw(): void {
    if (this.#invitation !== null) this.#gateway?.pairing.cancel(this.#invitation.invitationId)
  }

  cancelInvite(): RemoteState {
    this.#withdraw()
    this.#invitation = null
    return this.#changed()
  }

  /**
   * Approves the device the user was shown. `confirmationCode` is the code the
   * prompt displayed when they decided; a request that has since been replaced
   * is refused and the returned state carries the device asking now.
   */
  approve(
    invitationId: string,
    confirmationCode: string,
    projectIds: readonly string[] = [],
    allowTerminal = false,
  ): RemoteState {
    const gateway = this.#gateway
    if (gateway === null) return this.state()
    const result = gateway.pairing.approve(
      invitationId,
      confirmationCode,
      projectIds,
      allowTerminal,
    )
    if (!result.ok) log.warn('pairing approval refused', { code: result.code })
    return this.#changed()
  }

  /** The same decisions for a caller that must be told whether one took effect. */
  decide(
    invitationId: string,
    decision: { approve: false } | { approve: true; code: string; allowTerminal: boolean },
  ): PairingResult<object> {
    const pairing = this.#gateway?.pairing
    if (pairing === undefined) return { ok: false, code: 'not_found' }
    const result = decision.approve
      ? pairing.approve(invitationId, decision.code, [], decision.allowTerminal)
      : pairing.deny(invitationId)
    this.#changed()
    return result
  }

  deny(invitationId: string): RemoteState {
    const gateway = this.#gateway
    if (gateway === null) return this.state()
    const result = gateway.pairing.deny(invitationId)
    if (!result.ok) log.warn('pairing denial refused', { code: result.code })
    return this.#changed()
  }

  revokeDevice(deviceId: string): RemoteState {
    // Revocation is a durable record, not a property of the listener: a user
    // who has turned remote access off still gets to withdraw a phone's access
    // so that turning it back on does not quietly restore it.
    if (!this.#pairing.revoke(deviceId)) {
      log.warn('revoking a device that is not paired', { deviceId })
    }
    return this.#changed()
  }

  updateDeviceGrants(
    deviceId: string,
    projectIds: readonly string[],
    allowTerminal: boolean,
  ): RemoteState {
    if (!this.#pairing.updateGrants(deviceId, projectIds, allowTerminal))
      throw new Error(`no paired device ${deviceId}`)
    return this.#changed()
  }

  /**
   * The devices a push may go to right now, with their current approval. None
   * while remote access is off. Only direct pairings authorize background delivery.
   */
  pushDevices(): { deviceId: string; allProjects: boolean; projectIds: readonly string[] }[] {
    if (this.#gateway === null) return []
    return this.#pairing
      .devices()
      .filter(
        (device) =>
          this.#pairing.isDeviceActive(device.deviceId) &&
          !this.#managedDeviceIds.has(device.deviceId),
      )
      .map((device) => ({
        deviceId: device.deviceId,
        allProjects: device.allProjects === true,
        projectIds: [...device.projectIds],
      }))
  }

  #pendingInvitation(): RemoteState['pending'] {
    const gateway = this.#gateway
    const invitation = this.#invitation
    if (gateway === null || invitation === null) return null
    // Actionable only while a device is waiting on the user's decision. An
    // approved or redeemed invitation keeps no prompt: the phone finishes on
    // its own, and an Approve button left behind would only fail as a
    // conflict. A used code is dropped with the prompt so it cannot be
    // scanned again.
    const status = gateway.pairing.status(invitation.invitationId)
    if (status !== 'pending') {
      this.#invitation = null
      return null
    }
    const pending = gateway.pairing.pending(invitation.invitationId)
    if (pending === undefined) return null
    return {
      invitationId: invitation.invitationId,
      displayName: pending.displayName,
      confirmationCode: pending.confirmationCode,
      expiresAt: invitation.expiresAt,
    }
  }

  #deviceViews(): RemoteDeviceView[] {
    // Read from the service rather than the gateway: a device the user paired
    // stays listed while remote access is off, because it is still remembered
    // and the user is the one who decides whether to forget it.
    return this.#pairing.devices().map((device) => ({
      deviceId: device.deviceId,
      displayName: device.displayName,
      projectIds: [...device.projectIds],
      allProjects: device.allProjects === true,
      pairedAt: device.pairedAt,
      lastSeenAt: device.lastSeenAt,
      allowTerminal: device.allowTerminal === true,
      ...(this.#deps.link?.isOld(device.deviceId) === true ? { oldLink: true } : {}),
    }))
  }

  #changed(): RemoteState {
    const state = this.state()
    this.#deps.onChange?.(state)
    return state
  }

  /**
   * The pairing service, restored from disk. Its `save` is where an approval
   * or a revocation reaches both the file and the renderer, so the two cannot
   * disagree about which devices exist.
   */
  #makePairing(): PairingService {
    try {
      const restored = this.#readPairing()
      let initialized = false
      const pairing = new PairingService({
        ...(this.#deps.now === undefined ? {} : { now: this.#deps.now }),
        ...(restored === undefined ? {} : { restored }),
        projectIds: () => this.#projectIds,
        persist: { save: (state) => this.#writePairing(state) },
        onChange: () => {
          if (initialized) this.#changed()
        },
      })
      initialized = true
      return pairing
    } catch (cause) {
      // The desktop can still show recovery guidance, but no listener may
      // authorize devices from incomplete or unreadable security records.
      const error = new Error(
        'Remote security records could not be loaded or saved. Repair storage before restarting remote access.',
        { cause },
      )
      this.#persistenceError = error
      this.#error = error.message
      const pairing = new PairingService()
      pairing.suspendAuthorization()
      return pairing
    }
  }

  #readPairing(): PersistedPairing | undefined {
    const raw = this.#read('devices.json')
    if (raw === undefined) return undefined
    return persistedPairingSchema.parse(JSON.parse(raw))
  }

  #writePairing(state: PersistedPairing): void {
    for (const id of this.#managedInvitations) {
      const deviceId = this.#pairing.redeemedDeviceId(id)
      if (deviceId === undefined) continue
      this.#managedDeviceIds.add(deviceId)
      this.#managedInvitations.delete(id)
    }
    this.#write('managed-devices.json', JSON.stringify([...this.#managedDeviceIds]))
    this.#write('devices.json', JSON.stringify(state, null, 2))
    // After the record is durable: a removed device takes its push subscription with it.
    this.#deps.push?.retain(state.devices.map((device) => device.deviceId))
  }

  #read(name: string): string | undefined {
    try {
      return readFileSync(join(this.#deps.dir, name), 'utf8')
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined
      throw error
    }
  }

  /** Atomic on the same volume, so a crash never leaves a torn record. */
  #write(name: string, contents: string): void {
    const path = join(this.#deps.dir, name)
    try {
      mkdirSync(dirname(path), { recursive: true })
      const tmp = `${path}.tmp`
      writeFileSync(tmp, contents, { encoding: 'utf8', flush: true })
      renameSync(tmp, path)
    } catch (error) {
      log.error('could not write remote record', { name, error: String(error) })
      const failure = new Error(
        `Could not save remote security state (${name}). Remote authorization is blocked. Repair storage and retry the change before restarting; previously saved access may return after restart.`,
        { cause: error },
      )
      this.#persistenceError = failure
      this.#error = failure.message
      this.#pairing?.suspendAuthorization()
      if (this.#pairing !== undefined) this.#changed()
      throw failure
    }
  }
}
