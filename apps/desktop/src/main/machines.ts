import { hostname } from 'node:os'
import { join } from 'node:path'
import {
  machineIdentitySchema,
  type MachineDiscovery,
  type MachineEventsFrame,
  type MachineIdentity,
  type MachinePairingView,
  type MachineRoute,
  type MachineView,
  type MachineAutoPreference,
  type MachinesPreferences,
  type SshCheckResult,
  type SshSetupProgress,
  type SshSetupResult,
} from '@ari/contracts/machines'
import {
  REMOTE_ANONYMOUS_OPERATIONS,
  REMOTE_PROTOCOL_VERSION,
  remoteCommandEnvelopeSchema,
  remoteQuerySchema,
  remoteServerMessageSchema,
  type RemoteCommand,
  type RemoteQuery,
} from '@ari/contracts/remote'
import {
  GatewayClient,
  RemoteError,
  RemoteSession,
  authorizeRoute,
  verifyRoute,
  verifyHostManifest,
  type PinnedRouteIdentity,
  type ConnectionState,
} from '@ari/remote-client'
import type { SecretBox } from '@ari/ari-core/endpoints'
import { abortable } from './machine-agent-follow'
import { MachineMemory } from './machine-memory'
import { DesktopMachineCredential, MachinesRegistry, type MachineRecord } from './machines-registry'
import {
  MachineNetwork,
  parseMachineAddress,
  tailnetPeerRoutes,
  type TailnetRunner,
} from './machines-network'
import { sshAddressOf } from './ssh-address'
import { isOlder, setupFailure, SshSetup, SshSetupError, type AriRelease } from './ssh-setup'
import { retryRefused, waitingHelps } from './ssh-retry'
import { SshError } from './ssh-tunnel'

interface PendingRouteAttempt {
  machineId: string
  route: MachineRoute
  routeGeneration: number
  controller: AbortController
}
interface Connection extends PendingRouteAttempt {
  client: GatewayClient
  pin: PinnedRouteIdentity | null
  credential: DesktopMachineCredential
  session: RemoteSession
  connecting?: Promise<MachineView>
  pairing?: Promise<void>
  /** Told the confirmation code of a pairing this computer approves itself. */
  onCode?: (code: string) => void
  /** Commands whose answer is still on its way. */
  commands: number
}
/** Somebody waits for this computer, which may have to wake up first. */
interface Reach {
  phase: 'connecting' | 'waking'
  stop: AbortController
  cancelled: boolean
  done: Promise<MachineView>
}
interface Subscription {
  machineId: string
  close: () => void
  params: { machineId: string; sessionId: string; fromSeq?: number; desktop?: true }
  emit: (frame: MachineEventsFrame) => void
  cursor?: number
}
/** An open SSH connection nobody uses is closed, so that it does not keep its computer awake. */
const IDLE_MS = 10 * 60_000
const REACH_LIMIT_MS = 90_000
/** An open chat is read again for the memory once it is quiet, or now and then while it is not. */
const REREAD_QUIET_MS = 1500
const REREAD_LATEST_MS = 30_000
/** As many messages as fill the screen a chat opens on. */
const REMEMBERED_MESSAGES = 40
/** A computer that is awake has answered by then. */
const WAKING_AFTER_MS = 2000
const NO_ANSWER = 'This computer did not answer.'
const START_FIRST =
  'If it is a sandbox that was paused or stopped on purpose, start it first, then try again.'
/** What a person looks at. Everything else Ari reads by itself. */
const READ_BY_A_PERSON = new Set([
  'files.list',
  'files.read',
  'changes.turnFile',
  'scm.desktop.diff',
])

export interface MachinesServiceDeps {
  dir: string
  /** What Ari installs on a Linux computer over SSH: its own version and no other. */
  ariVersion?: string
  /** Test seam for the published release. */
  sshRelease?: (version: string) => Promise<AriRelease>
  /** Only an OS-backed safeStorage box; null refuses pairing. */
  secretBox: () => SecretBox | null
  onChange?: (machines: MachineView[]) => void
  /** Whether the user lets agents of this PC work there. */
  allowsAgents?: (machineId: string) => boolean
  /** Whether a session there was deleted here, or not started yet, and is still to be deleted there. */
  isLeaving?: (machineId: string, sessionId: string) => boolean
  /** Explicit test seam. Production registration never enables loopback. */
  allowLoopback?: boolean
  network?: MachineNetwork
  tailnetRunner?: TailnetRunner
  decisionPollMs?: number
  decisionTimeoutMs?: number
  precheckIntervalMs?: number
  moveBackCooldownMs?: number
  idleMs?: number
  reachLimitMs?: number
  wakingAfterMs?: number
  now?: () => number
}

/** A desktop client of other hosts. This service has no local Engine or filesystem RPC. */
export class MachinesService {
  readonly #deps: MachinesServiceDeps
  readonly #storedRegistry: MachinesRegistry | null
  readonly #network: MachineNetwork
  readonly #memory: MachineMemory
  readonly #rereads = new Map<string, { since: number; timer: ReturnType<typeof setTimeout> }>()
  readonly #ssh: SshSetup
  readonly #settingUp = new Set<string>()
  readonly #connections = new Map<string, Connection>()
  readonly #pendingConnections = new Set<Connection>()
  readonly #pendingRouteAttempts = new Set<PendingRouteAttempt>()
  readonly #routeGenerations = new Map<string, number>()
  readonly #views = new Map<string, Pick<MachineView, 'status' | 'error' | 'allowTerminal'>>()
  readonly #pairing = new Map<string, MachinePairingView>()
  readonly #invitations = new Map<string, string>()
  readonly #subscriptions = new Map<string, Subscription>()
  readonly #walks = new Map<string, Promise<MachineView>>()
  readonly #prechecks = new Map<string, Promise<MachineView>>()
  readonly #lastSwitch = new Map<string, number>()
  readonly #reaching = new Map<string, Reach>()
  readonly #failures = new Map<string, Error>()
  readonly #lastUse = new Map<string, number>()
  readonly #precheckTimer: ReturnType<typeof setInterval>
  #disposed = false
  #discovery: Promise<MachineDiscovery[]> | null = null

  constructor(deps: MachinesServiceDeps) {
    this.#deps = deps
    try {
      this.#storedRegistry = new MachinesRegistry(join(deps.dir, 'machines.json'))
    } catch {
      // Machines is optional to local startup. Keep unreadable data intact and
      // refuse machine operations rather than aborting registration of local RPC.
      this.#storedRegistry = null
    }
    this.#memory = new MachineMemory(join(deps.dir, 'memory'))
    if (this.#storedRegistry !== null)
      void this.#memory.keepOnly(this.#storedRegistry.list().map((row) => row.id))
    this.#network = deps.network ?? new MachineNetwork({ allowLoopback: deps.allowLoopback })
    this.#ssh = new SshSetup({
      version: deps.ariVersion ?? '',
      tunnels: this.#network.tunnels,
      ...(deps.sshRelease === undefined ? {} : { release: deps.sshRelease }),
    })
    this.#precheckTimer = setInterval(() => {
      void this.precheck().catch(() => undefined)
    }, deps.precheckIntervalMs ?? 60_000)
    this.#precheckTimer.unref()
  }
  get #registry(): MachinesRegistry {
    if (this.#storedRegistry === null) throw registryUnavailable()
    return this.#storedRegistry
  }
  list(): MachineView[] {
    return this.#registry.list().map((row) => this.#view(row))
  }

  /** Looks at a computer over SSH. Nothing there changes. */
  async sshCheck(address: string): Promise<SshCheckResult> {
    this.#assertOpen()
    try {
      return { ok: true, check: await this.#ssh.check(address) }
    } catch (error) {
      return { ok: false, failure: setupFailure(error) }
    }
  }
  sshCancel(address: string): boolean {
    return this.#ssh.cancel(sshAddressOf(address).origin)
  }
  sshProgress(address: string): SshSetupProgress | null {
    return this.#ssh.progress(sshAddressOf(address).origin)
  }
  /** One click: installs or starts Ari there as asked, then pairs and approves this computer. */
  async sshSetup(params: {
    address: string
    allowTerminal: boolean
    install: boolean
    stopSessions: boolean
    withoutSandbox: boolean
  }): Promise<SshSetupResult> {
    this.#assertOpen()
    let origin: string
    try {
      origin = sshAddressOf(params.address).origin
    } catch (error) {
      return { ok: false, failure: setupFailure(new SshSetupError('connect', messageOf(error))) }
    }
    if (this.#settingUp.has(origin))
      return {
        ok: false,
        failure: setupFailure(
          new SshSetupError('connect', 'This computer is already being set up. Wait for it.'),
        ),
      }
    this.#settingUp.add(origin)
    try {
      await this.#ssh.wake(origin)
      await this.#ssh.prepare(origin, params)
      this.#ssh.report(origin, { step: 'pair', percent: null })
      // A tunnel from before leads to a host that may have been replaced.
      if (params.install) this.#network.release({ kind: 'ssh', origin })
      return { ok: true, machine: await this.#addApproved(origin, params.allowTerminal) }
    } catch (error) {
      return { ok: false, failure: setupFailure(error, 'pair') }
    } finally {
      this.#settingUp.delete(origin)
      this.#ssh.report(origin, null)
    }
  }
  async #addApproved(origin: string, allowTerminal: boolean): Promise<MachineView> {
    try {
      const { id } = await this.add(origin, undefined, { allowTerminal })
      await this.#connections.get(id)?.pairing
      const view = this.#view(this.#registry.get(id))
      if (view.status === 'connected') return view
      throw new SshSetupError(
        'pair',
        this.pairStatus(id).error ?? view.error ?? 'This computer could not be paired. Try again.',
      )
    } catch (error) {
      if (error instanceof SshSetupError || error instanceof SshError) throw error
      throw new SshSetupError('pair', publicFailure(error), null, false)
    }
  }

  async add(
    address: string,
    name?: string,
    /** Approve this computer there too, over the same SSH account. */
    approve?: { allowTerminal: boolean },
  ): Promise<MachineView> {
    this.#assertOpen()
    const { route, invitationId } = parseMachineAddress(address, this.#deps.allowLoopback)
    const previous = this.#registry
      .list()
      .find((row) => row.routes.some((item) => item.origin === route.origin))
    if (previous !== undefined) {
      if (invitationId !== undefined) this.#invitations.set(previous.id, invitationId)
      if (route.kind === 'ssh') return this.#pairOverSsh(previous.id, approve)
      return this.#view(previous)
    }
    let identity: MachineIdentity | null = null
    let error: string | null = null
    try {
      identity = await this.#probe(route)
    } catch (failure) {
      // An address that never answered over SSH is a typo or a host to start;
      // saving it would only leave a computer that cannot be paired.
      if (route.kind === 'ssh') {
        this.#network.release(route)
        throw failure
      }
      error = publicFailure(failure)
    }
    this.#assertOpen()
    if (
      (invitationId !== undefined || route.kind === 'ssh') &&
      identity?.machineId !== undefined &&
      this.#registry
        .list()
        .some(
          (saved) =>
            saved.hostKey?.hostId === identity.machineId &&
            !saved.routes.some((item) => item.origin === route.origin),
        )
    ) {
      this.#releaseRoute(route)
      throw new Error(
        'This address belongs to a computer that is already saved. Use Add route on that computer instead.',
      )
    }
    const row = this.#registry.add(
      name?.trim() || identity?.name || `Legacy Ari · ${new URL(route.origin).hostname}`,
      route,
      identity,
    )
    if (invitationId !== undefined) this.#invitations.set(row.id, invitationId)
    if (this.#views.has(row.id)) {
      this.#changed()
      return this.#view(row)
    }
    this.#views.set(row.id, {
      status:
        identity !== null && identity.protocolVersion !== REMOTE_PROTOCOL_VERSION
          ? 'incompatible'
          : error === null
            ? 'unpaired'
            : 'offline',
      error:
        identity !== null && identity.protocolVersion !== REMOTE_PROTOCOL_VERSION
          ? 'This computer uses an unsupported Ari protocol.'
          : error,
      allowTerminal: false,
    })
    this.#changed()
    if (route.kind === 'ssh' && this.#views.get(row.id)?.status === 'unpaired')
      return this.#pairOverSsh(row.id, approve)
    return this.#view(this.#registry.get(row.id))
  }
  /** SSH can fetch the invitation itself, so adding the address already asks to pair. */
  async #pairOverSsh(
    machineId: string,
    approve?: { allowTerminal: boolean },
  ): Promise<MachineView> {
    // A person asked for it, also when it only had to be set up again.
    this.#lastUse.set(machineId, this.#now())
    const view = await this.connect(machineId)
    if (view.status !== 'unpaired' && !(approve !== undefined && view.status === 'revoked'))
      return view
    await this.pair({ machineId, displayName: `Ari on ${hostname()}`.slice(0, 80) }, approve)
    return this.#view(this.#registry.get(machineId))
  }

  async discover(): Promise<MachineDiscovery[]> {
    this.#assertOpen()
    if (this.#discovery !== null) return this.#discovery
    this.#discovery = this.#discover().finally(() => {
      this.#discovery = null
    })
    return this.#discovery
  }
  async #discover(): Promise<MachineDiscovery[]> {
    const routes = await tailnetPeerRoutes(this.#deps.tailnetRunner)
    const results: MachineDiscovery[] = []
    let next = 0
    // Two bounded probes, at most 32 explicit routes, and a ten-second budget.
    const deadline = Date.now() + 10_000
    const worker = async (): Promise<void> => {
      while (next < routes.length && Date.now() < deadline && !this.#disposed) {
        const route = routes[next++]!
        try {
          const identity = await this.#probe(route)
          const existing = results.find(
            (row) =>
              identity.machineId !== undefined && row.identity.machineId === identity.machineId,
          )
          if (existing !== undefined) existing.routes.push(route)
          else
            results.push({
              name: identity.name ?? `Legacy Ari · ${new URL(route.origin).hostname}`,
              routes: [route],
              identity,
            })
        } catch {
          /* A peer without Ari is not a discovered Ari host. */
        }
      }
    }
    await Promise.all([worker(), worker()])
    return this.#disposed ? [] : results
  }

  async pair(
    params: {
      machineId: string
      displayName: string
      invitationId?: string
      code?: string
    },
    approve?: { allowTerminal: boolean },
  ): Promise<MachinePairingView> {
    this.#assertOpen()
    const pairingRow = this.#registry.get(params.machineId)
    if (
      pairingRow.hostKey === null &&
      pairingRow.identity?.machineId !== undefined &&
      this.#registry
        .list()
        .some(
          (saved) =>
            saved.id !== pairingRow.id &&
            saved.hostKey?.hostId === pairingRow.identity?.machineId &&
            !saved.routes.some((route) => route.origin === pairingRow.credentialOrigin),
        )
    )
      throw new Error(
        'This address belongs to a saved pinned computer. Use Add route on that computer instead of pairing again.',
      )
    const connection = await this.#connection(params.machineId)
    if (connection.pairing !== undefined) return this.pairStatus(params.machineId)
    // Probe and verify identity/version before code resolution or request/redeem.
    try {
      await this.#negotiate(params.machineId, connection)
    } catch (error) {
      this.#operationFailed(params.machineId, connection, error)
      throw error
    }
    if (connection.credential.deviceId !== null && connection.session.usable)
      return {
        machineId: params.machineId,
        status: 'connected',
        confirmationCode: null,
        expiresAt: null,
        error: null,
      }
    // Only an invitation fetched here and now may be approved from here.
    let invitationId =
      approve === undefined
        ? (params.invitationId ?? this.#invitations.get(params.machineId))
        : undefined
    if (params.code !== undefined)
      invitationId = await connection.session.resolvePairingCode(params.code)
    if (invitationId === undefined && connection.route.kind === 'ssh') {
      invitationId = await this.#network.invite(connection.route)
      this.#ensureActive(params.machineId, connection)
      // Two requests can meet here; the first one owns the pairing.
      if (connection.pairing !== undefined) return this.pairStatus(params.machineId)
    }
    if (invitationId === undefined)
      throw new Error('Paste a pairing link or enter the code shown on the host computer.')
    this.#invitations.delete(params.machineId)
    this.#pairing.set(params.machineId, {
      machineId: params.machineId,
      status: 'pairing',
      confirmationCode: null,
      expiresAt: Date.now() + (this.#deps.decisionTimeoutMs ?? 300_000),
      error: null,
    })
    this.#set(params.machineId, 'pairing', null)
    const { signal } = connection.controller
    const requested =
      approve === undefined || connection.route.kind !== 'ssh'
        ? connection.session.pair(invitationId, params.displayName, signal)
        : this.#pairApproved(connection, invitationId, params.displayName, approve.allowTerminal)
    const paired = requested
      .then(() => {
        if (!this.#active(params.machineId, connection)) return
        // The approval may have taken minutes, and its time begins now.
        this.#lastUse.set(params.machineId, this.#now())
        this.#pairing.set(params.machineId, {
          machineId: params.machineId,
          status: 'connected',
          confirmationCode: null,
          expiresAt: null,
          error: null,
        })
        this.#set(params.machineId, 'connected', null, connection.session.allowTerminal)
        return this.#refreshManifest(params.machineId, connection)
      })
      .catch((error: unknown) => {
        if (!this.#active(params.machineId, connection)) return
        this.#pairing.set(params.machineId, {
          machineId: params.machineId,
          status:
            error instanceof RemoteError && error.code === 'pairing_denied'
              ? 'denied'
              : error instanceof RemoteError && error.code === 'invitation_expired'
                ? 'expired'
                : 'error',
          confirmationCode: null,
          expiresAt: null,
          error: publicFailure(pairingFailure(error)),
        })
        this.#failed(params.machineId, pairingFailure(error))
      })
      .finally(() => {
        if (this.#active(params.machineId, connection)) connection.pairing = undefined
      })
    connection.pairing = paired
    return this.pairStatus(params.machineId)
  }
  /** Pairs, and approves exactly that invitation with the code this request was given. */
  async #pairApproved(
    connection: Connection,
    invitationId: string,
    displayName: string,
    allowTerminal: boolean,
  ): Promise<void> {
    const refused = new AbortController()
    const approval = new Promise<never>((_resolve, reject) => {
      connection.onCode = (code) => {
        connection.onCode = undefined
        this.#ssh
          .approve(connection.route.origin, { invitationId, code, allowTerminal })
          .catch((error: unknown) => {
            reject(
              error instanceof SshSetupError
                ? new RemoteError('unreachable', error.message)
                : (error as Error),
            )
            refused.abort()
          })
      }
    })
    const signal = AbortSignal.any([connection.controller.signal, refused.signal])
    await Promise.race([connection.session.pair(invitationId, displayName, signal), approval])
  }
  pairStatus(machineId: string): MachinePairingView {
    this.#registry.get(machineId)
    return structuredClone(
      this.#pairing.get(machineId) ?? {
        machineId,
        status: this.#views.get(machineId)?.status === 'connected' ? 'connected' : 'unpaired',
        confirmationCode: null,
        expiresAt: null,
        error: null,
      },
    )
  }

  /**
   * For a person who wants to use this computer now: keeps a connection that
   * still answers, and else tries until a paused computer has woken up. Only
   * this, and adding a computer, may start an SSH process.
   */
  async reach(machineId: string): Promise<MachineView> {
    this.#assertOpen()
    this.#lastUse.set(machineId, this.#now())
    const open = this.#connections.get(machineId)
    if (open?.session.usable === true) {
      const alive = await this.#network.alive(open.route, open.commands > 0)
      this.#assertOpen()
      if (alive && this.#active(machineId, open)) return this.#view(this.#registry.get(machineId))
    }
    return (this.#reaching.get(machineId) ?? this.#reach(machineId)).done
  }
  #reach(machineId: string): Reach {
    const overSsh = this.#overSsh(machineId)
    const stop = new AbortController()
    let refusal: unknown = null
    const wakes = (): void => {
      if (!overSsh || reach.phase === 'waking') return
      reach.phase = 'waking'
      this.#changed()
    }
    const slow = setTimeout(wakes, this.#deps.wakingAfterMs ?? WAKING_AFTER_MS)
    const limitMs = this.#deps.reachLimitMs ?? REACH_LIMIT_MS
    const limit = setTimeout(() => this.#cutReach(machineId), limitMs)
    const run = async (): Promise<MachineView> => {
      try {
        return await retryRefused(
          async () => {
            // Every saved route gets its turn before the next pause.
            const view = await this.connect(machineId, true)
            if (view.status !== 'offline') return view
            const failure =
              this.#failures.get(machineId) ?? new RemoteError('unreachable', NO_ANSWER)
            // One that was cut short says nothing about the computer.
            if (!stop.signal.aborted) refusal = failure
            throw failure
          },
          { signal: stop.signal, limitMs, onRefused: wakes },
        )
      } catch (error) {
        // An attempt that was cut short ends first, so that it has no last word.
        await this.#walks.get(machineId)?.catch(() => undefined)
        const view = this.#view(this.#registry.get(machineId))
        if (view.status !== 'offline') return view
        const failure = stop.signal.aborted ? refusal : error
        this.#set(
          machineId,
          'offline',
          reach.cancelled
            ? null
            : [
                failure === null ? NO_ANSWER : publicFailure(failure),
                ...(overSsh && (failure === null || waitingHelps(failure)) ? [START_FIRST] : []),
              ].join(' '),
        )
        return this.#view(this.#registry.get(machineId))
      } finally {
        clearTimeout(slow)
        clearTimeout(limit)
        this.#reaching.delete(machineId)
        if (!this.#disposed) this.#changed()
      }
    }
    const reach: Reach = {
      phase: 'connecting',
      stop,
      cancelled: false,
      done: Promise.resolve() as never,
    }
    this.#reaching.set(machineId, reach)
    reach.done = run().then(() => this.#view(this.#registry.get(machineId)))
    this.#changed()
    return reach
  }
  /** Nobody waits for this computer any more. */
  stopReaching(machineId: string): void {
    const reach = this.#reaching.get(machineId)
    if (reach === undefined) return
    reach.cancelled = true
    this.#cutReach(machineId)
  }
  #cutReach(machineId: string): void {
    this.#reaching.get(machineId)?.stop.abort()
    for (const attempt of [...this.#pendingRouteAttempts, ...this.#pendingConnections])
      if (attempt.machineId === machineId) {
        attempt.controller.abort()
        this.#closeTunnel(attempt.route)
      }
  }
  #overSsh(machineId: string): boolean {
    return this.#registry.get(machineId).routes.some((route) => route.kind === 'ssh')
  }

  /**
   * `start` is for a person who asked for this computer: an Ari that is
   * installed there but stopped is started again. Nothing else starts one.
   */
  async connect(machineId: string, start = false): Promise<MachineView> {
    this.#assertOpen()
    const existing = this.#walks.get(machineId)
    if (existing !== undefined) {
      const view = await existing
      if (!start || view.status !== 'offline') return view
      return this.#walks.get(machineId) ?? this.connect(machineId, start)
    }
    const record = this.#registry.get(machineId)
    if (this.#connections.get(machineId)?.pairing !== undefined) return this.#view(record)
    const walk = this.#walk(machineId, start).finally(() => {
      if (this.#walks.get(machineId) === walk) this.#walks.delete(machineId)
    })
    this.#walks.set(machineId, walk)
    return walk
  }
  async #walk(machineId: string, start: boolean): Promise<MachineView> {
    const row = this.#registry.get(machineId)
    const prior = this.#connections.get(machineId)
    if (prior !== undefined) this.#drop(machineId, prior, true)
    let lastFailure: unknown = new RemoteError(
      'unreachable',
      'No saved computer route is reachable.',
    )
    for (const route of row.routes) {
      this.#assertOpen()
      this.#registry.get(machineId)
      let connection: Connection | undefined
      try {
        // SSH can outlive the host behind it, and only a new tunnel finds that out.
        if (start && !this.#settingUp.has(route.origin)) this.#network.release(route)
        connection = await this.#createConnection(machineId, route).catch(
          async (error: unknown) => {
            if (!start || !(error instanceof SshError) || error.reason !== 'host_not_running')
              throw error
            await this.#startOverSsh(route.origin)
            return this.#createConnection(machineId, route)
          },
        )
        this.#ensureRouteAttempt(connection)
        if (connection.credential.deviceId === null && route.origin !== row.credentialOrigin) {
          connection.controller.abort()
          connection.session.disconnect()
          continue
        }
        await this.#negotiate(machineId, connection, undefined, false)
        const state = await connection.session.connect(connection.controller.signal)
        if (state !== 'connected' && state !== 'unpaired') {
          // An unsigned descriptor cannot stop the route walk.
          throw new RemoteError(
            state === 'revoked' || state === 'unknown-device' ? 'access_revoked' : 'unreachable',
            stateError(state) ?? 'Route unavailable.',
          )
        }
        this.#ensureRouteAttempt(connection)
        this.#connections.set(machineId, connection)
        this.#pendingConnections.delete(connection)
        this.#set(machineId, machineStatus(state), null, connection.session.allowTerminal)
        if (state === 'connected') {
          this.#lastSwitch.set(machineId, this.#now())
          await this.#refreshManifest(machineId, connection)
          await this.#resumeSubscriptions(machineId)
        }
        return this.#view(this.#registry.get(machineId))
      } catch (error) {
        if (weightOf(error) >= weightOf(lastFailure)) lastFailure = error
        if (connection !== undefined) this.#drop(machineId, connection, true)
        // A tunnel that led nowhere would only keep the computer awake.
        this.#closeTunnel(route)
        if (this.#disposed || !this.#registry.list().some((record) => record.id === machineId))
          throw error
        if (this.#reaching.get(machineId)?.stop.signal.aborted === true) break
        if (error instanceof RemoteError && error.code === 'unsupported_version') break
      }
    }
    this.#failed(machineId, lastFailure)
    this.#failSubscriptions(machineId)
    return this.#view(this.#registry.get(machineId))
  }

  async #startOverSsh(origin: string): Promise<void> {
    try {
      await this.#ssh.prepare(origin, {
        install: false,
        stopSessions: false,
        withoutSandbox: false,
      })
    } catch (error) {
      // Never `no_answer`: what the script did is unknown, so nothing may run it again.
      if (!(error instanceof SshSetupError)) throw new SshError('other', publicFailure(error))
      throw new SshError(
        'other',
        error.command === null ? error.message : `${error.message} ${error.command}`,
      )
    } finally {
      this.#ssh.report(origin, null)
    }
  }

  preferences(): MachinesPreferences {
    this.#assertOpen()
    return this.#registry.preferences()
  }
  setAuto(enabled: boolean): MachinesPreferences {
    this.#assertOpen()
    const result = this.#registry.setAuto(enabled)
    this.#changed()
    return result
  }
  setPreference(machineId: string, tier: MachineAutoPreference): MachinesPreferences {
    this.#assertOpen()
    const result = this.#registry.setPreference(machineId, tier)
    this.#changed()
    return result
  }
  rememberProjectHost(projectKey: string, machineId: string): MachinesPreferences {
    this.#assertOpen()
    return this.#registry.rememberProjectHost(projectKey, machineId)
  }
  async addRoute(machineId: string, address: string): Promise<MachineView> {
    this.#assertOpen()
    const { route, invitationId } = parseMachineAddress(address, this.#deps.allowLoopback)
    if (invitationId !== undefined)
      throw new Error('Add the route origin without its pairing invitation.')
    const row = this.#registry.get(machineId)
    if (row.routes.some((item) => item.origin === route.origin)) return this.#view(row)
    if (row.hostKey === null)
      throw new Error(
        'Reconnect over the independently paired address before adding a verified route. Legacy hosts require independent pairing.',
      )
    if (
      new URL(row.credentialOrigin).protocol === 'https:' &&
      new URL(route.origin).protocol !== 'https:'
    )
      throw new Error('A computer paired over HTTPS can only use HTTPS routes.')
    const options = await this.#network.clientOptions(route)
    const pin = this.#pin(row)!
    await verifyRoute(new GatewayClient(options), pin)
    this.#assertOpen()
    const current = this.#registry.get(machineId)
    if (current.routes.length >= 16) throw new Error('Remove a saved route before adding another.')
    const updated = this.#registry.update(machineId, {
      routes: [
        ...current.routes,
        { ...route, source: 'manual', credentialOrigin: current.credentialOrigin },
      ],
    })
    this.#routeMembershipChanged(machineId, current.routes, updated.routes)
    this.#changed()
    return this.#view(this.#registry.get(machineId))
  }
  reorderRoutes(machineId: string, origins: string[]): MachineView {
    this.#assertOpen()
    const row = this.#registry.get(machineId)
    if (
      origins.length !== row.routes.length ||
      new Set(origins).size !== origins.length ||
      origins.some((origin) => !row.routes.some((route) => route.origin === origin))
    )
      throw new Error('Route order must contain every saved route exactly once.')
    const result = this.#registry.update(machineId, {
      routes: origins.map((origin) => row.routes.find((route) => route.origin === origin)!),
    })
    this.#routeMembershipChanged(machineId, row.routes, result.routes)
    this.#changed()
    return this.#view(result)
  }
  removeRoute(machineId: string, origin: string): MachineView {
    this.#assertOpen()
    const row = this.#registry.get(machineId)
    const route = row.routes.find((item) => item.origin === origin)
    if (route === undefined) return this.#view(row)
    if (route.source === 'learned')
      throw new Error('Learned routes are removed when the host stops reporting them.')
    if (row.routes.length === 1)
      throw new Error('Keep at least one route, or remove the saved computer.')
    if (origin === row.credentialOrigin && row.hostKey === null)
      throw new Error(
        'The independently paired route holds this computer credential. Remove the computer to remove it.',
      )
    const result = this.#registry.update(machineId, {
      routes: row.routes.filter((item) => item.origin !== origin),
    })
    this.#routeMembershipChanged(machineId, row.routes, result.routes)
    this.#changed()
    this.#releaseRoute(route)
    return this.#view(result)
  }
  /**
   * Called for one computer on request, and for all of them every minute. The
   * minute check leaves a disconnected SSH computer alone: connecting wakes a
   * paused one and its ProxyCommand may start a paid one, so only a person does.
   */
  async precheck(machineId?: string): Promise<MachineView[]> {
    this.#assertOpen()
    const rows = machineId === undefined ? this.#registry.list() : [this.#registry.get(machineId)]
    for (const row of rows) {
      if (this.#walks.has(row.id)) continue
      if (
        machineId === undefined &&
        this.#connections.get(row.id)?.session.usable !== true &&
        row.routes.some((route) => route.kind === 'ssh')
      )
        continue
      let checking = this.#prechecks.get(row.id)
      if (checking === undefined) {
        checking = this.#precheck(row.id).finally(() => this.#prechecks.delete(row.id))
        this.#prechecks.set(row.id, checking)
      }
      await checking
      if (machineId === undefined) await this.#closeIdle(row.id)
    }
    return this.list()
  }
  /** Ends an SSH connection that nobody used for a while and that the user hears nothing from. */
  async #closeIdle(machineId: string): Promise<void> {
    const connection = this.#connections.get(machineId)
    const idle = (): boolean =>
      connection !== undefined &&
      this.#active(machineId, connection) &&
      connection.pairing === undefined &&
      connection.commands === 0 &&
      this.#now() - (this.#lastUse.get(machineId) ?? 0) >= (this.#deps.idleMs ?? IDLE_MS)
    if (connection?.route.kind !== 'ssh' || !idle()) return
    if (connection.session.usable) {
      const sessions = await connection.session.query('session.list').catch(() => null)
      if (Array.isArray(sessions) && sessions.some(isOpen)) {
        this.#lastUse.set(machineId, this.#now())
        return
      }
      if (!idle()) return
    }
    this.#drop(machineId, connection, true)
    this.#closeTunnel(connection.route)
    this.#set(machineId, 'offline', null)
  }
  async #precheck(machineId: string): Promise<MachineView> {
    const active = this.#connections.get(machineId)
    if (active === undefined || !active.session.usable) {
      const saved = this.#registry.get(machineId)
      const view = this.#view(saved)
      if (
        saved.credentialCipher !== null &&
        view.status !== 'revoked' &&
        view.status !== 'incompatible'
      )
        return this.connect(machineId)
      return view
    }
    const row = this.#registry.get(machineId)
    const index = row.routes.findIndex((route) => route.origin === active.route.origin)
    if (
      index < 1 ||
      this.#now() - (this.#lastSwitch.get(machineId) ?? 0) <
        (this.#deps.moveBackCooldownMs ?? 60_000)
    )
      return this.#view(row)
    // Trying an SSH route starts a process, which the minute check never does.
    for (const route of row.routes.slice(0, index).filter(({ kind }) => kind !== 'ssh')) {
      let candidate: Connection | undefined
      try {
        candidate = await this.#createConnection(machineId, route)
        await this.#negotiate(machineId, candidate, undefined, false)
        if ((await candidate.session.connect(candidate.controller.signal)) !== 'connected')
          throw new Error('Route not authorized.')
        if (
          !this.#active(machineId, active) ||
          this.#walks.has(machineId) ||
          !this.#registry.get(machineId).routes.some((item) => item.origin === route.origin)
        )
          throw new Error('Stale route precheck.')
        this.#drop(machineId, active, true)
        this.#connections.set(machineId, candidate)
        this.#pendingConnections.delete(candidate)
        this.#lastSwitch.set(machineId, this.#now())
        this.#set(machineId, 'connected', null, candidate.session.allowTerminal)
        await this.#refreshManifest(machineId, candidate)
        await this.#resumeSubscriptions(machineId)
        return this.#view(this.#registry.get(machineId))
      } catch (error) {
        if (candidate !== undefined && this.#connections.get(machineId) === candidate) {
          this.#drop(machineId, candidate)
          this.#failed(machineId, error)
          return this.#view(this.#registry.get(machineId))
        }
        candidate?.controller.abort()
        candidate?.session.disconnect()
        if (candidate !== undefined) this.#pendingConnections.delete(candidate)
      }
    }
    return this.#view(this.#registry.get(machineId))
  }
  #now(): number {
    return (this.#deps.now ?? Date.now)()
  }
  #drop(machineId: string, connection: Connection, keepSubscriptions = false): void {
    this.#pendingConnections.delete(connection)
    if (this.#connections.get(machineId) === connection) this.#connections.delete(machineId)
    if (keepSubscriptions) {
      for (const sub of this.#subscriptions.values()) if (sub.machineId === machineId) sub.close()
    } else this.#closeSubscriptions(machineId)
    connection.controller.abort()
    connection.session.disconnect()
  }
  #pin(row: MachineRecord): PinnedRouteIdentity | null {
    return row.hostKey === null ? null : { ...row.hostKey, credentialOrigin: row.credentialOrigin }
  }
  async #refreshManifest(machineId: string, connection: Connection): Promise<void> {
    if (!this.#active(machineId, connection) || !connection.session.usable) return
    const row = this.#registry.get(machineId)
    // Initial key trust is possible only on the independently paired origin.
    if (row.hostKey === null && connection.route.origin !== row.credentialOrigin) return
    const info = machineIdentitySchema.parse(await connection.client.info())
    this.#ensureActive(machineId, connection)
    if (info.routeIdentity === undefined) return
    const manifest = await verifyHostManifest(
      await connection.client.routeManifest(),
      connection.client.origin,
      row.identity?.machineId,
      this.#pin(row),
    )
    this.#ensureActive(machineId, connection)
    const routes: MachineRoute[] = []
    for (const origin of manifest.payload.routes) {
      try {
        const route = parseMachineAddress(origin, this.#deps.allowLoopback).route
        if (route.kind === 'ssh') continue
        if (
          new URL(row.credentialOrigin).protocol === 'https:' &&
          new URL(origin).protocol !== 'https:'
        )
          continue
        routes.push(route)
      } catch {
        /* Unsupported transports do not relax production HTTPS policy. */
      }
    }
    const current = this.#registry.get(machineId)
    const updated = this.#registry.learn(machineId, manifest, routes)
    this.#routeMembershipChanged(machineId, current.routes, updated.routes)
    this.#ensureActive(machineId, connection)
    connection.pin = this.#pin(updated)
    this.#changed()
  }

  rename(machineId: string, name: string): MachineView {
    this.#assertOpen()
    const record = this.#registry.update(machineId, { name: name.trim() })
    this.#changed()
    return this.#view(record)
  }
  /** Whether a computer that does not answer may do so later, or needs a person first. */
  mayAnswerLater(machineId: string): boolean {
    return !this.#failures.has(machineId) || waitingHelps(this.#failures.get(machineId))
  }
  /** Something outside this service that its views show has changed. */
  refresh(): void {
    this.#changed()
  }
  async remove(machineId: string): Promise<{ removed: boolean }> {
    this.#assertOpen()
    if (!this.#registry.list().some((row) => row.id === machineId)) return { removed: false }
    const record = this.#registry.get(machineId)
    const connection = this.#connections.get(machineId)
    for (const attempt of this.#pendingRouteAttempts)
      if (attempt.machineId === machineId) attempt.controller.abort()
    for (const pending of this.#pendingConnections)
      if (pending.machineId === machineId) {
        pending.controller.abort()
        pending.session.disconnect()
        this.#pendingConnections.delete(pending)
      }
    this.#closeSubscriptions(machineId)
    // Only revoke this client's device; never invoke a local/host approve or list operation.
    let revocation: Promise<unknown> | undefined
    if (connection?.session.usable && connection.credential.deviceId !== null) {
      revocation = connection.client
        .query('device.revoke', { deviceId: connection.credential.deviceId })
        .catch(() => undefined)
    } else if (record.credentialCipher !== null) {
      // Unlock before deleting the record, then make one bounded fresh proof
      // attempt using a private client that can never publish into the renderer.
      const credential = new DesktopMachineCredential(
        machineId,
        this.#registry,
        this.#deps.secretBox,
      )
      try {
        await credential.load()
        if (credential.deviceId !== null)
          revocation = this.#revokeRemoved(record, credential).catch(() => undefined)
      } catch {
        /* Local removal still succeeds if the OS keyring is unavailable. */
      }
    }
    this.#connections.delete(machineId)
    connection?.controller.abort()
    connection?.session.disconnect()
    const removed = this.#registry.remove(machineId)
    const forgotten = this.#memory.forget(machineId)
    this.stopReaching(machineId)
    this.#views.delete(machineId)
    this.#failures.delete(machineId)
    this.#pairing.delete(machineId)
    this.#invitations.delete(machineId)
    this.#changed()
    await Promise.all([revocation, forgotten])
    for (const route of record.routes) this.#releaseRoute(route)
    return { removed }
  }

  /** Setting a computer up runs over SSH too, and is left alone. */
  #closeTunnel(route: MachineRoute): void {
    if (!this.#disposed && !this.#settingUp.has(route.origin)) this.#network.release(route)
  }
  /** Ends an SSH process that no saved computer uses any more. */
  #releaseRoute(route: MachineRoute): void {
    if (
      !this.#disposed &&
      !this.#registry.list().some((row) => row.routes.some((item) => item.origin === route.origin))
    )
      this.#network.release(route)
  }

  async #revokeRemoved(record: MachineRecord, credential: DesktopMachineCredential): Promise<void> {
    const client = new GatewayClient(
      await this.#routeOptions(
        record,
        record.routes.find((route) => route.origin === record.credentialOrigin) ??
          record.routes[0]!,
      ),
    )
    try {
      const info = machineIdentitySchema.parse(await client.info())
      if (
        info.protocolVersion !== REMOTE_PROTOCOL_VERSION ||
        (record.identity?.machineId !== undefined &&
          record.identity.machineId !== info.machineId) ||
        !info.capabilities.includes('device.revoke')
      )
        return
      const deviceId = credential.deviceId
      if (deviceId === null) return
      const pin = this.#pin(record)
      const authorized =
        pin === null
          ? await this.#legacyRemovedAuthorization(client, credential, deviceId)
          : await authorizeRoute(client, pin, credential, deviceId)
      client.token = authorized.token
      await client.query('device.revoke', { deviceId })
    } finally {
      client.token = null
    }
  }
  async #legacyRemovedAuthorization(
    client: GatewayClient,
    credential: DesktopMachineCredential,
    deviceId: string,
  ) {
    const { nonce } = await client.deviceChallenge(deviceId)
    const signature = await credential.sign(nonce)
    return client.deviceAuthorize(deviceId, { nonce, signature })
  }

  async query(machineId: string, rawQuery: RemoteQuery): Promise<unknown> {
    const query = remoteQuerySchema.parse(rawQuery)
    const connection = await this.#ready(machineId, query.op)
    const { op, ...params } = query
    const askedAt = Date.now()
    try {
      const answer = await this.#whileOpen(connection, op, connection.session.query(op, params))
      const result = this.#withoutLeaving(machineId, op, answer)
      this.#ensureActive(machineId, connection)
      const { status, identity } = this.#view(this.#registry.get(machineId))
      if (status === 'connected' && identity?.machineId !== undefined)
        this.#memory.note(machineId, identity.machineId, query, result, askedAt)
      if (
        READ_BY_A_PERSON.has(op) ||
        // Asked only while somebody here waits for an agent there.
        op.startsWith('agent.') ||
        (op === 'terminal.read' && hasOutput(result))
      )
        this.#lastUse.set(machineId, this.#now())
      return result
    } catch (error) {
      this.#operationFailed(machineId, connection, error)
      throw error
    }
  }
  /** What a computer last answered to a query. Nothing here connects it. */
  async remembered(machineId: string, query: RemoteQuery): Promise<unknown> {
    const { status, identity } = this.#view(this.#registry.get(machineId))
    if (identity?.machineId === undefined || status === 'revoked' || status === 'unpaired')
      return null
    const answer = await this.#memory.recall(machineId, identity.machineId, query)
    return this.#withoutLeaving(machineId, query.op, answer)
  }
  /** A chat that the user deleted is not listed again until its computer hears of it. */
  #withoutLeaving(machineId: string, op: string, answer: unknown): unknown {
    const { isLeaving } = this.#deps
    if (op !== 'session.list' || !isLeaving || !Array.isArray(answer)) return answer
    return answer.filter((row: { id?: unknown } | null) => !isLeaving(machineId, String(row?.id)))
  }
  /** Reads an open chat that went on once more, so that the memory has its end. */
  #rereadSoon(machineId: string, sessionId: string): void {
    const { identity } = this.#view(this.#registry.get(machineId))
    if (!identity?.transcriptExtension?.operations.includes('session.desktop.snapshot')) return
    const key = JSON.stringify([machineId, sessionId])
    const waiting = this.#rereads.get(key)
    clearTimeout(waiting?.timer)
    const now = Date.now()
    const since = waiting?.since ?? now
    const timer = setTimeout(
      () => {
        this.#rereads.delete(key)
        if (this.#connections.get(machineId)?.session.usable !== true) return
        for (const query of [
          { op: 'session.desktop.snapshot', sessionId, limit: REMEMBERED_MESSAGES },
          { op: 'session.desktop.get', sessionId },
        ] as const)
          void this.query(machineId, query).catch(() => undefined)
      },
      Math.max(0, Math.min(REREAD_QUIET_MS, since + REREAD_LATEST_MS - now)),
    )
    timer.unref()
    this.#rereads.set(key, { since, timer })
  }
  async command(machineId: string, rawCommand: RemoteCommand): Promise<unknown> {
    const command = remoteCommandEnvelopeSchema.parse(rawCommand)
    this.#lastUse.set(machineId, this.#now())
    const connection = await this.#ready(machineId, command.op).catch((error: unknown) => {
      // The command never left, so the caller need not ask what became of it.
      throw error instanceof RemoteError && error.code === 'unreachable'
        ? new RemoteError('unauthenticated', error.message)
        : error
    })
    connection.commands++
    try {
      // A lost response is uncertain: preserve the caller's keys and let its
      // machine-scoped command.status receipt resolve it. Never auto-resubmit.
      const result = await connection.session.command(command)
      this.#ensureActive(machineId, connection)
      return result
    } catch (error) {
      this.#operationFailed(machineId, connection, error)
      throw error
    } finally {
      connection.commands--
    }
  }

  async subscribe(
    id: string,
    params: { machineId: string; sessionId: string; fromSeq?: number; desktop?: true },
    emit: (frame: MachineEventsFrame) => void,
  ): Promise<void> {
    this.unsubscribe(id)
    let cancelled = false
    const pending: Subscription = {
      machineId: params.machineId,
      params: { ...params },
      emit,
      cursor: params.fromSeq,
      close: () => {
        cancelled = true
      },
    }
    this.#subscriptions.set(id, pending)
    try {
      const connection = await this.#ready(
        params.machineId,
        params.desktop === true ? 'events.desktop.subscribe' : 'events.subscribe',
      )
      if (cancelled || this.#subscriptions.get(id) !== pending) return
      const close = connection.session.subscribe(params.sessionId, {
        ...(params.fromSeq === undefined ? {} : { fromSeq: params.fromSeq }),
        ...(params.desktop === true ? { desktop: true as const } : {}),
        onFrame: (raw) => {
          if (cancelled || !this.#active(params.machineId, connection)) return
          const parsed = remoteServerMessageSchema.safeParse(raw)
          if (
            !parsed.success ||
            ('sessionId' in parsed.data && parsed.data.sessionId !== params.sessionId)
          )
            return
          emit({ machineId: params.machineId, message: parsed.data })
          const message = parsed.data
          const events =
            message.type === 'events.frame'
              ? message.events
              : message.type === 'events.desktop.frame' && message.frame.kind === 'chunk'
                ? message.frame.events
                : message.type === 'events.desktop.frame' && message.frame.kind === 'live'
                  ? [message.frame.event]
                  : []
          if (message.type === 'events.desktop.frame' && events.length > 0)
            this.#rereadSoon(params.machineId, params.sessionId)
          for (const event of events) pending.cursor = Math.max(pending.cursor ?? -1, event.seq)
          if (
            message.type === 'events.desktop.frame' &&
            message.frame.kind === 'terminal' &&
            message.frame.replayOutcome === 'complete' &&
            message.frame.seq >= 0
          )
            pending.cursor = Math.max(pending.cursor ?? -1, message.frame.seq)
        },
        onClose: () => {
          if (!cancelled && this.#active(params.machineId, connection))
            emit({
              machineId: params.machineId,
              message: {
                type: 'error',
                error: {
                  code:
                    connection.session.state === 'revoked' ? 'access_revoked' : 'internal_error',
                  message: 'The computer activity connection closed. Reconnect to resume.',
                },
              },
            })
        },
      })
      pending.close = () => {
        cancelled = true
        close()
      }
    } catch (error) {
      if (cancelled || this.#subscriptions.get(id) !== pending) return
      if (!cancelled && this.#subscriptions.get(id) === pending) this.#subscriptions.delete(id)
      throw error
    }
  }
  unsubscribe(id: string): void {
    this.#subscriptions.get(id)?.close()
    this.#subscriptions.delete(id)
  }
  clearSubscriptions(): void {
    for (const id of [...this.#subscriptions.keys()]) this.unsubscribe(id)
  }
  dispose(): void {
    this.#disposed = true
    clearInterval(this.#precheckTimer)
    for (const reach of this.#reaching.values()) reach.stop.abort()
    this.clearSubscriptions()
    for (const { timer } of this.#rereads.values()) clearTimeout(timer)
    for (const connection of this.#connections.values()) {
      connection.controller.abort()
      connection.session.disconnect()
    }
    for (const connection of this.#pendingConnections) {
      connection.controller.abort()
      connection.session.disconnect()
    }
    this.#pendingConnections.clear()
    for (const attempt of this.#pendingRouteAttempts) attempt.controller.abort()
    this.#pendingRouteAttempts.clear()
    this.#routeGenerations.clear()
    this.#connections.clear()
    this.#network.dispose()
  }

  async #connection(machineId: string): Promise<Connection> {
    this.#assertOpen()
    const existing = this.#connections.get(machineId)
    if (existing !== undefined) return existing
    const row = this.#registry.get(machineId)
    const connection = await this.#createConnection(
      machineId,
      row.routes.find((route) => route.origin === row.credentialOrigin) ?? row.routes[0]!,
    )
    this.#assertOpen()
    this.#registry.get(machineId)
    const winner = this.#connections.get(machineId)
    if (winner !== undefined) {
      connection.controller.abort()
      connection.session.disconnect()
      this.#pendingConnections.delete(connection)
      return winner
    }
    this.#ensureRouteAttempt(connection)
    this.#connections.set(machineId, connection)
    this.#pendingConnections.delete(connection)
    return connection
  }
  async #createConnection(machineId: string, route: MachineRoute): Promise<Connection> {
    this.#assertOpen()
    const row = this.#registry.get(machineId)
    const controller = new AbortController()
    const attempt: PendingRouteAttempt = {
      machineId,
      route,
      controller,
      routeGeneration: this.#routeGeneration(machineId, route.origin),
    }
    this.#ensureRouteAttempt(attempt)
    this.#pendingRouteAttempts.add(attempt)
    let connection: Connection | undefined
    try {
      const options = await this.#routeOptions(row, route, controller.signal)
      this.#ensureRouteAttempt(attempt)
      const credential = new DesktopMachineCredential(
        machineId,
        this.#registry,
        this.#deps.secretBox,
      )
      const client = new GatewayClient(options)
      const session = new RemoteSession({
        client,
        keyring: credential,
        connectAttempts: 1,
        ...(row.hostKey === null
          ? {}
          : {
              authorize: async (deviceId: string, signal: AbortSignal) => {
                this.#ensureRouteAttempt(attempt)
                const authorized = await authorizeRoute(
                  client,
                  this.#pin(this.#registry.get(machineId))!,
                  credential,
                  deviceId,
                  signal,
                )
                this.#ensureRouteAttempt(attempt)
                return authorized
              },
            }),
        ...(this.#deps.decisionPollMs === undefined
          ? {}
          : { decisionPollMs: this.#deps.decisionPollMs }),
        ...(this.#deps.decisionTimeoutMs === undefined
          ? {}
          : { decisionTimeoutMs: this.#deps.decisionTimeoutMs }),
        onState: (state) => {
          if (
            !controller.signal.aborted &&
            this.#connections.get(machineId)?.controller === controller
          ) {
            if (state === 'revoked' || state === 'unknown-device' || state === 'version-mismatch')
              this.#closeSubscriptions(machineId)
            this.#set(
              machineId,
              machineStatus(state),
              rests(route, machineStatus(state)) ? null : stateError(state),
              session.allowTerminal,
            )
          }
        },
        onPairCode: (confirmationCode) => {
          const pairing = this.#pairing.get(machineId)
          if (pairing !== undefined && !controller.signal.aborted) {
            pairing.confirmationCode = confirmationCode
            this.#changed()
            connection?.onCode?.(confirmationCode)
          }
        },
      })
      connection = { ...attempt, client, credential, session, pin: this.#pin(row), commands: 0 }
      this.#pendingConnections.add(connection)
      // Failed unlocks and removed/re-added routes never install stale credentials.
      await credential.load()
      this.#ensureRouteAttempt(connection)
      return connection
    } catch (error) {
      controller.abort()
      connection?.session.disconnect()
      if (connection !== undefined) this.#pendingConnections.delete(connection)
      throw error
    } finally {
      this.#pendingRouteAttempts.delete(attempt)
    }
  }
  #routeGeneration(machineId: string, origin: string): number {
    return this.#routeGenerations.get(JSON.stringify([machineId, origin])) ?? 0
  }
  #ensureRouteAttempt(attempt: PendingRouteAttempt): void {
    this.#assertOpen()
    attempt.controller.signal.throwIfAborted()
    const current = this.#registry.get(attempt.machineId)
    if (
      attempt.routeGeneration !== this.#routeGeneration(attempt.machineId, attempt.route.origin) ||
      !current.routes.some(
        (route) => route.origin === attempt.route.origin && route.kind === attempt.route.kind,
      )
    )
      throw new RemoteError(
        'unreachable',
        'This computer route changed while connecting. Reconnect using a current saved route.',
      )
  }
  #routeMembershipChanged(machineId: string, previous: MachineRoute[], next: MachineRoute[]): void {
    const before = new Map(previous.map((route) => [route.origin, route]))
    const after = new Map(next.map((route) => [route.origin, route]))
    for (const origin of new Set([...before.keys(), ...after.keys()])) {
      const oldRoute = before.get(origin)
      const newRoute = after.get(origin)
      if (
        oldRoute !== undefined &&
        newRoute !== undefined &&
        oldRoute.kind === newRoute.kind &&
        oldRoute.source === newRoute.source &&
        oldRoute.credentialOrigin === newRoute.credentialOrigin
      )
        continue
      this.#routeGenerations.set(
        JSON.stringify([machineId, origin]),
        this.#routeGeneration(machineId, origin) + 1,
      )
      for (const attempt of this.#pendingRouteAttempts)
        if (attempt.machineId === machineId && attempt.route.origin === origin)
          attempt.controller.abort()
      for (const pending of this.#pendingConnections)
        if (pending.machineId === machineId && pending.route.origin === origin) {
          pending.controller.abort()
          pending.session.disconnect()
          this.#pendingConnections.delete(pending)
        }
      const active = this.#connections.get(machineId)
      if (active?.route.origin === origin) this.#drop(machineId, active)
    }
  }
  async #routeOptions(
    row: MachineRecord,
    route: MachineRoute,
    signal?: AbortSignal,
  ): Promise<ConstructorParameters<typeof GatewayClient>[0]> {
    if (row.hostKey === null && route.origin !== row.credentialOrigin)
      throw new RemoteError(
        'invalid_signature',
        'Legacy computer addresses require independent pairing.',
      )
    if (
      new URL(row.credentialOrigin).protocol === 'https:' &&
      new URL(route.origin).protocol !== 'https:'
    )
      throw new RemoteError(
        'invalid_signature',
        'HTTPS computer credentials cannot be used over HTTP.',
      )
    const options = await this.#network.clientOptions(route)
    signal?.throwIfAborted()
    const client = new GatewayClient(options)
    const pin = this.#pin(row)
    if (pin !== null) {
      const proof = await verifyRoute(client, pin, signal)
      if (proof.protocolVersion !== REMOTE_PROTOCOL_VERSION)
        throw new RemoteError(
          'unsupported_version',
          'The verified computer uses an unsupported Ari protocol.',
        )
    }
    const identity = machineIdentitySchema.parse(await client.info())
    signal?.throwIfAborted()
    if (row.identity?.machineId !== undefined && identity.machineId !== row.identity.machineId)
      throw new RemoteError(
        pin === null ? 'access_revoked' : 'invalid_signature',
        'This address now belongs to another computer. Verify its route on the original computer.',
      )
    if (identity.protocolVersion !== REMOTE_PROTOCOL_VERSION)
      throw new RemoteError(
        pin === null && route.origin === row.credentialOrigin
          ? 'unsupported_version'
          : 'invalid_signature',
        'This computer uses an unsupported Ari protocol.',
      )
    return options
  }
  async #probe(route: MachineRoute): Promise<MachineIdentity> {
    const options = await this.#network.clientOptions(route)
    const response = await options.fetch!(`${options.origin}/api/identity`, {
      method: 'GET',
      redirect: 'error',
    })
    if (response.status === 404)
      return machineIdentitySchema.parse(await new GatewayClient(options).info())
    if (!response.ok)
      throw new RemoteError(
        'unreachable',
        'This computer did not answer an Ari identity probe.',
        response.status,
      )
    const envelope = (await response.json()) as { ok?: boolean; result?: unknown }
    if (envelope.ok !== true) throw new Error('This computer did not return an Ari identity.')
    return machineIdentitySchema.parse(envelope.result)
  }
  async #negotiate(
    machineId: string,
    connection: Connection,
    operation?: string,
    installed = true,
  ): Promise<void> {
    this.#ensureRouteAttempt(connection)
    if (connection.pin !== null) {
      const proof = await verifyRoute(
        connection.client,
        connection.pin,
        connection.controller.signal,
      )
      if (proof.protocolVersion !== REMOTE_PROTOCOL_VERSION)
        throw new RemoteError(
          'unsupported_version',
          'The verified computer uses an unsupported Ari protocol.',
        )
    }
    const identity = machineIdentitySchema.parse(await connection.client.info())
    this.#ensureRouteAttempt(connection)
    if (installed) this.#ensureActive(machineId, connection)
    else {
      this.#assertOpen()
      this.#registry.get(machineId)
    }
    const saved = this.#registry.get(machineId).identity
    if (saved?.machineId !== undefined && saved.machineId !== identity.machineId)
      throw new RemoteError(
        connection.pin === null ? 'access_revoked' : 'invalid_signature',
        'This address now belongs to a different computer. Verify its route on the original computer.',
      )
    this.#registry.update(machineId, { identity, lastSeenAt: Date.now() })
    if (identity.protocolVersion !== REMOTE_PROTOCOL_VERSION)
      throw new RemoteError(
        connection.pin === null ? 'unsupported_version' : 'invalid_signature',
        'This computer uses an unsupported Ari protocol. Update Ari before pairing or sending commands.',
      )
    // command.status is implemented by the v1 gateway's receipt store rather
    // than the host, so legacy hosts do not advertise it in host.capabilities.
    if (
      operation !== undefined &&
      operation !== 'command.status' &&
      !identity.capabilities.includes(operation) &&
      !identity.machinesExtensions?.operations.some((item) => item === operation) &&
      !identity.transcriptExtension?.operations.includes(operation) &&
      !identity.projectsExtension?.operations.includes(operation) &&
      !identity.agentsExtension?.operations.includes(operation) &&
      !REMOTE_ANONYMOUS_OPERATIONS.some((item) => item === operation)
    )
      throw new RemoteError(
        'unsupported_capability',
        `This computer does not support ${operation}.`,
      )
  }
  async #ready(machineId: string, operation: string): Promise<Connection> {
    this.#assertOpen()
    let connection = this.#connections.get(machineId)
    if (connection === undefined || !connection.session.usable) {
      // Polls, event streams and cached chats all come here, and none of them may wake a
      // computer. One that is being connected right now is worth waiting for.
      const view =
        this.#overSsh(machineId) && !this.#walks.has(machineId)
          ? this.#view(this.#registry.get(machineId))
          : await this.connect(machineId)
      if (view.status !== 'connected')
        throw new RemoteError(
          view.status === 'incompatible'
            ? 'unsupported_version'
            : view.status === 'revoked'
              ? 'access_revoked'
              : 'unauthenticated',
          view.error ?? 'Reconnect or pair this computer first.',
        )
      connection = await this.#connection(machineId)
    }
    try {
      await this.#whileOpen(connection, operation, this.#negotiate(machineId, connection, operation))
    } catch (error) {
      this.#operationFailed(machineId, connection, error)
      throw error
    }
    if (operation.startsWith('terminal.') && !connection.session.allowTerminal)
      throw new RemoteError(
        'unsupported_capability',
        'The host has not granted terminal access to this device.',
      )
    return connection
  }
  /**
   * Whoever waits for news of an agent hears at once that the connection ended. The request may
   * go on until its time is over, and until then the chat would count as up to date.
   */
  #whileOpen<T>(connection: Connection, operation: string, work: Promise<T>): Promise<T> {
    return operation === 'agent.events' ? abortable(work, connection.controller.signal) : work
  }
  #active(id: string, connection: Connection): boolean {
    return (
      !this.#disposed &&
      !connection.controller.signal.aborted &&
      connection.routeGeneration === this.#routeGeneration(id, connection.route.origin) &&
      this.#connections.get(id) === connection
    )
  }
  #ensureActive(id: string, connection: Connection): void {
    if (!this.#active(id, connection)) throw new Error('The computer connection was removed.')
  }
  #view(row: MachineRecord): MachineView {
    const state = this.#views.get(row.id) ?? {
      status: row.credentialCipher === null ? 'unpaired' : 'offline',
      error: null,
      allowTerminal: false,
    }
    const connection = this.#connections.get(row.id)
    const connected = state.status === 'connected' && connection?.session.usable === true
    return {
      id: row.id,
      name: row.name,
      routes: row.routes,
      identity: row.identity,
      lastSeenAt: row.lastSeenAt,
      ...state,
      status: state.status === 'connected' && !connected ? 'offline' : state.status,
      allowTerminal: connected && state.allowTerminal,
      effectiveRoute: connected ? connection.route.origin : null,
      versionReady: connected,
      permissionsReady: connected,
      projectIds: connected ? [...connection.session.projectIds] : [],
      autoPreference: this.#registry.preferences().hostTiers[row.id] ?? 'normal',
      allProjects: connected && connection.session.allProjects === true,
      ...(this.#reaching.has(row.id) ? { reaching: this.#reaching.get(row.id)!.phase } : {}),
      ...(row.routes.some((route) => route.kind === 'ssh') &&
      isOlder(row.identity?.ariVersion, this.#deps.ariVersion ?? '')
        ? { sshUpdate: true }
        : {}),
      allowAgents: this.#deps.allowsAgents?.(row.id) ?? false,
    }
  }
  #set(
    id: string,
    status: MachineView['status'],
    error: string | null,
    allowTerminal = false,
  ): void {
    if (status === 'connected') this.#failures.delete(id)
    this.#views.set(id, { status, error, allowTerminal: status === 'connected' && allowTerminal })
    if (status === 'revoked') void this.#memory.forget(id)
    this.#changed()
  }
  #failed(id: string, error: unknown): void {
    const status =
      error instanceof RemoteError && error.code === 'unsupported_version'
        ? 'incompatible'
        : error instanceof RemoteError &&
            (error.code === 'access_revoked' || error.code === 'invalid_signature')
          ? 'revoked'
          : 'offline'
    this.#failures.set(id, error instanceof Error ? error : new Error(NO_ANSWER))
    this.#set(id, status, publicFailure(error))
  }
  #operationFailed(id: string, connection: Connection, error: unknown): void {
    if (!this.#active(id, connection)) return
    if (
      error instanceof RemoteError &&
      [
        'access_revoked',
        'invalid_signature',
        'unsupported_version',
        'unreachable',
        'authentication_expired',
        'unauthenticated',
      ].includes(error.code)
    ) {
      this.#drop(
        id,
        connection,
        error.code === 'unreachable' ||
          error.code === 'authentication_expired' ||
          error.code === 'unauthenticated',
      )
      // Left open, it would go on talking to a computer that Ari calls offline.
      this.#closeTunnel(connection.route)
      this.#failed(id, error)
      if (rests(connection.route, this.#views.get(id)?.status)) this.#set(id, 'offline', null)
    }
  }
  #closeSubscriptions(id: string): void {
    for (const [key, sub] of this.#subscriptions) if (sub.machineId === id) this.unsubscribe(key)
  }
  async #resumeSubscriptions(machineId: string): Promise<void> {
    for (const [id, sub] of [...this.#subscriptions]) {
      if (sub.machineId !== machineId || this.#subscriptions.get(id) !== sub) continue
      try {
        await this.subscribe(
          id,
          { ...sub.params, ...(sub.cursor === undefined ? {} : { fromSeq: sub.cursor }) },
          sub.emit,
        )
      } catch {
        sub.emit({
          machineId,
          message: {
            type: 'error',
            error: {
              code: 'internal_error',
              message: 'The computer route changed. Reconnect the activity stream to resume.',
            },
          },
        })
      }
    }
  }
  #failSubscriptions(machineId: string): void {
    for (const [id, sub] of [...this.#subscriptions])
      if (sub.machineId === machineId) {
        sub.emit({
          machineId,
          message: {
            type: 'error',
            error: {
              code: 'internal_error',
              message: 'No saved computer route is available. Reconnect to resume activity.',
            },
          },
        })
        this.unsubscribe(id)
      }
  }
  #changed(): void {
    if (!this.#disposed) this.#deps.onChange?.(this.list())
  }
  #assertOpen(): void {
    if (this.#disposed) throw new Error('The machines service has shut down.')
    if (this.#storedRegistry === null) throw registryUnavailable()
  }
}

/**
 * An SSH connection that ends while nobody waits for it is how a computer goes
 * to sleep. That is not a failure: the next message connects it again.
 */
const rests = (route: MachineRoute, status: MachineView['status'] | undefined): boolean =>
  route.kind === 'ssh' && status === 'offline'
/** The statuses a session moves on from by itself or once the user answers. */
const OPEN_STATUSES: readonly unknown[] = ['queued', 'running', 'waiting-approval', 'waiting-input']
/** Whether the user still has something to hear from this `session.list` row. */
const isOpen = (session: unknown): boolean => {
  const row = session as { status?: unknown; live?: unknown; background?: unknown } | null
  if (row?.background === true) return true
  // A turn that a crashed provider left behind is not working.
  return OPEN_STATUSES.includes(row?.status) && row?.live !== false
}
const hasOutput = (read: unknown): boolean => !!(read as { data?: unknown } | null)?.data

function registryUnavailable(): RemoteError {
  return new RemoteError(
    'internal_error',
    'Saved computers could not be loaded. The registry has been preserved; restore it from a backup and restart Ari.',
  )
}

/**
 * Which of the failures of several routes to go by: a host that took the access
 * away, then SSH, which knows whether the computer may only be asleep.
 */
const weightOf = (error: unknown): number =>
  error instanceof SshError
    ? 2
    : !(error instanceof RemoteError) || error.code === 'unreachable'
      ? 0
      : error.code === 'access_revoked'
        ? 3
        : 1
const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'This address could not be read.'

function publicFailure(error: unknown): string {
  // Transport exceptions can contain local implementation paths; only named
  // remote failures or deliberately written validation messages cross IPC.
  return error instanceof RemoteError
    ? error.message
    : error instanceof Error && !/ENOENT|EACCES|EPERM|[A-Z]:\\/i.test(error.message)
      ? error.message
      : 'This computer connection could not be opened.'
}
/** The session names a decision briefly; a person reads it beside the computer. */
function pairingFailure(error: unknown): unknown {
  if (!(error instanceof RemoteError)) return error
  if (error.code === 'pairing_denied')
    return new RemoteError(error.code, 'The host denied this computer. Ask to pair again.')
  if (error.code === 'invitation_expired')
    return new RemoteError(
      error.code,
      'Nobody approved this computer in time. Ask to pair again, then approve it on the host.',
    )
  return error
}
function machineStatus(state: ConnectionState): MachineView['status'] {
  if (state === 'connected') return 'connected'
  if (state === 'unpaired') return 'unpaired'
  if (state === 'revoked' || state === 'unknown-device') return 'revoked'
  if (state === 'version-mismatch') return 'incompatible'
  return 'offline'
}
function stateError(state: ConnectionState): string | null {
  if (state === 'connected' || state === 'unpaired') return null
  if (state === 'revoked' || state === 'unknown-device')
    return 'The host revoked or no longer recognizes this device. Pair again with host approval.'
  if (state === 'version-mismatch') return 'This computer uses an unsupported Ari protocol.'
  return 'This computer is offline. Reconnect when it is reachable.'
}
