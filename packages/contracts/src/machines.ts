import { z } from 'zod'
import {
  remoteCommandEnvelopeSchema,
  remoteQuerySchema,
  remoteServerMessageSchema,
  remoteErrorCodeSchema,
  machinesExtensionsSchema,
} from './remote'
import type { RemoteServerMessage, MachinesLocalSnapshot } from './remote'

/** Public host identity. No paths, inventories or authentication material. */
export const machineIdentitySchema = z.object({
  machineId: z.string().min(1).max(200).optional(),
  name: z.string().min(1).max(100).optional(),
  ariVersion: z.string().min(1).max(100).optional(),
  protocolVersion: z.number().int().positive(),
  capabilities: z.array(z.string().min(1).max(100)).max(200),
  machinesExtensions: machinesExtensionsSchema.optional(),
  /** The machine opens a chat from its saved messages (`remote-transcript.ts`). */
  transcriptExtension: z
    .object({ version: z.literal(1), operations: z.array(z.string().min(1).max(100)).max(50) })
    .optional(),
  /** The machine can clone, add and make projects (`remote-projects.ts`). */
  projectsExtension: z
    .object({ version: z.literal(1), operations: z.array(z.string().min(1).max(100)).max(50) })
    .optional(),
  /** The machine can run an agent for a session of this PC (`remote-agents.ts`). */
  agentsExtension: z
    .object({ version: z.literal(1), operations: z.array(z.string().min(1).max(100)).max(50) })
    .optional(),
  /** The machine can start a session without a project. */
  looseChats: z.boolean().optional(),
  routeIdentity: z
    .object({ version: z.literal(1) })
    .strict()
    .optional(),
})
export type MachineIdentity = z.infer<typeof machineIdentitySchema>
export const machineRouteSchema = z
  .object({
    kind: z.enum(['tailscale', 'loopback', 'ssh']),
    origin: z.string().url().max(2048),
    source: z.enum(['manual', 'learned']).optional(),
    /** Independently approved origin whose device key can authenticate this route. */
    credentialOrigin: z.string().url().max(2048).optional(),
  })
  .strict()
export type MachineRoute = z.infer<typeof machineRouteSchema>
export const machineStatusSchema = z.enum([
  'unpaired',
  'pairing',
  'connected',
  'offline',
  'revoked',
  'incompatible',
])
export const machineViewSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(100),
  routes: z.array(machineRouteSchema),
  status: machineStatusSchema,
  identity: machineIdentitySchema.nullable(),
  lastSeenAt: z.number().nullable(),
  error: z.string().nullable(),
  /** This authenticated device's grant; public host capabilities never grant a shell. */
  allowTerminal: z.boolean().default(false),
  effectiveRoute: z.string().nullable().optional(),
  versionReady: z.boolean().optional(),
  permissionsReady: z.boolean().optional(),
  projectIds: z.array(z.string()).optional(),
  allProjects: z.boolean().optional(),
  autoPreference: z.enum(['prefer', 'normal', 'less-often', 'manual-only']).optional(),
  /** Somebody waits for it to connect; `waking` once it did not answer right away. */
  reaching: z.enum(['connecting', 'waking']).optional(),
  /** Reached over SSH and older than this Ari, which can install its own version there. */
  sshUpdate: z.boolean().optional(),
  /** Whether sessions of this PC may start agents there. */
  allowAgents: z.boolean().optional(),
})
export type MachineView = z.infer<typeof machineViewSchema>
export const machinePairingViewSchema = z.object({
  machineId: z.string().min(1),
  status: z.enum(['unpaired', 'pairing', 'connected', 'denied', 'expired', 'error']),
  confirmationCode: z.string().nullable(),
  expiresAt: z.number().nullable(),
  error: z.string().nullable(),
})
export type MachinePairingView = z.infer<typeof machinePairingViewSchema>
export const machineDiscoverySchema = z.object({
  name: z.string(),
  routes: z.array(machineRouteSchema),
  identity: machineIdentitySchema,
})
export type MachineDiscovery = z.infer<typeof machineDiscoverySchema>
/** Where setting up a computer over SSH stopped, in the order it happens. */
export const sshSetupStepSchema = z.enum([
  'connect',
  'check',
  'release',
  'download',
  'verify',
  'unpack',
  'stop',
  'start',
  'pair',
])
export type SshSetupStep = z.infer<typeof sshSetupStepSchema>
export const sshSetupFailureSchema = z.object({
  step: sshSetupStepSchema,
  message: z.string(),
  /** What to run in a terminal, exactly as shown. */
  command: z.string().nullable(),
  /** The browser sandbox is what stopped it, and Ari can run without one. */
  sandbox: z.boolean(),
})
export type SshSetupFailure = z.infer<typeof sshSetupFailureSchema>
/** What a computer looks like over SSH. Reading this changes nothing there. */
export const sshCheckSchema = z.object({
  address: z.string(),
  system: z.string(),
  /** The Ari that answers: the system package, or else one installed from here. */
  installed: z.object({ version: z.string().nullable(), by: z.enum(['ari', 'system']) }).nullable(),
  /** False when that Ari is missing or older than hosting over SSH. */
  usable: z.boolean(),
  running: z.boolean(),
  /** Sessions working there or waiting for an answer. */
  sessions: z.number().int().nonnegative(),
  /** This Ari's own version, when it is missing or newer than the one there. */
  install: z
    .object({
      version: z.string(),
      bytes: z.number().int().positive(),
      /** Set when Ari may not install it itself: what to run there instead. */
      command: z.string().nullable(),
    })
    .nullable(),
  /** System packages that only root can add. */
  needs: z.object({ names: z.array(z.string()), command: z.string().nullable() }).nullable(),
  sandbox: z.enum(['ok', 'blocked', 'root']),
})
export type SshCheck = z.infer<typeof sshCheckSchema>
export type SshCheckResult = { ok: true; check: SshCheck } | { ok: false; failure: SshSetupFailure }
export type SshSetupResult =
  { ok: true; machine: MachineView } | { ok: false; failure: SshSetupFailure }
export interface SshSetupProgress {
  step: SshSetupStep
  /** Of the download only. */
  percent: number | null
  /** It refused a first connection and may be waking up. Only then can a setup be cancelled. */
  waking?: boolean
}
/** Named failures survive Electron IPC; unknown IPC failures remain uncertain. */
export const machineFailureSchema = z
  .object({
    code: z.union([remoteErrorCodeSchema, z.enum(['unreachable', 'pairing_denied'])]),
    message: z.string(),
  })
  .strict()
export type MachineFailure = z.infer<typeof machineFailureSchema>
export const machineOperationResultSchema = z.discriminatedUnion('ok', [
  z.object({ ok: z.literal(true), result: z.unknown() }).strict(),
  z.object({ ok: z.literal(false), error: machineFailureSchema }).strict(),
])
export type MachineOperationResult = z.infer<typeof machineOperationResultSchema>
const machineRef = z.object({ machineId: z.string().min(1).max(200) }).strict()
export const machineAutoPreferenceSchema = z.enum(['prefer', 'normal', 'less-often', 'manual-only'])
export type MachineAutoPreference = z.infer<typeof machineAutoPreferenceSchema>
export const LOCAL_MACHINE_PREFERENCE_ID = 'local'
export const machinesPreferencesSchema = z
  .object({
    autoEnabled: z.boolean(),
    hostTiers: z.record(z.string().min(1).max(200), machineAutoPreferenceSchema),
    projectHosts: z.record(z.string().min(1).max(1024), z.string().min(1).max(200)),
  })
  .strict()
export type MachinesPreferences = z.infer<typeof machinesPreferencesSchema>
export const machinesRpcParams = {
  'machines.list': z.undefined(),
  'machines.localSnapshot': z
    .object({ sampleResources: z.boolean().optional() })
    .strict()
    .optional(),
  'machines.discover': z.undefined(),
  'machines.add': z
    .object({
      address: z.string().min(1).max(2048),
      name: z.string().trim().min(1).max(100).optional(),
    })
    .strict(),
  /** Names from this user's own SSH config. */
  'machines.sshHosts': z.undefined(),
  'machines.sshCheck': z.object({ address: z.string().min(1).max(2048) }).strict(),
  'machines.sshSetup': z
    .object({
      address: z.string().min(1).max(2048),
      allowTerminal: z.boolean(),
      /** Install this Ari's version there first. */
      install: z.boolean(),
      /** Stop sessions that are working there, to replace the Ari that runs them. */
      stopSessions: z.boolean(),
      withoutSandbox: z.boolean(),
    })
    .strict(),
  /** Ends a check, or a setup that still waits for the computer to wake up. */
  'machines.sshCancel': z.object({ address: z.string().min(1).max(2048) }).strict(),
  'machines.sshProgress': z.object({ address: z.string().min(1).max(2048) }).strict(),
  'machines.pair': machineRef.extend({
    displayName: z.string().trim().min(1).max(80),
    invitationId: z.string().min(1).max(200).optional(),
    code: z.string().min(1).max(100).optional(),
  }),
  'machines.pairStatus': machineRef,
  /** Keeps a connection that still answers, and else waits until a paused computer wakes up. */
  'machines.connect': machineRef,
  'machines.stopConnecting': machineRef,
  'machines.rename': machineRef.extend({ name: z.string().trim().min(1).max(100) }),
  'machines.remove': machineRef,
  'machines.addRoute': machineRef.extend({ address: z.string().min(1).max(2048) }),
  'machines.reorderRoutes': machineRef.extend({
    origins: z.array(z.string().url().max(2048)).min(1).max(16),
  }),
  'machines.removeRoute': machineRef.extend({ origin: z.string().url().max(2048) }),
  'machines.precheck': z.object({ machineId: z.string().min(1).max(200).optional() }).strict(),
  'machines.preferences': z.undefined(),
  'machines.setAuto': z.object({ enabled: z.boolean() }).strict(),
  'machines.setPreference': machineRef.extend({ tier: machineAutoPreferenceSchema }),
  'machines.rememberProjectHost': z
    .object({ projectKey: z.string().min(1).max(1024), machineId: z.string().min(1).max(200) })
    .strict(),
  'machines.setAllowAgents': machineRef.extend({ allowed: z.boolean() }),
  'machines.query': machineRef.extend({ query: remoteQuerySchema }),
  /** What the computer last answered to this query, or null. Asks nothing of the computer. */
  'machines.remembered': machineRef.extend({ query: remoteQuerySchema }),
  'machines.command': machineRef.extend({ command: remoteCommandEnvelopeSchema }),
} as const
export interface MachinesRpcResults {
  'machines.list': MachineView[]
  'machines.localSnapshot': MachinesLocalSnapshot
  'machines.discover': MachineDiscovery[]
  'machines.add': MachineView
  'machines.sshHosts': string[]
  'machines.sshCheck': SshCheckResult
  'machines.sshSetup': SshSetupResult
  /** False when there was nothing left to cancel. */
  'machines.sshCancel': boolean
  'machines.sshProgress': SshSetupProgress | null
  'machines.pair': MachinePairingView
  'machines.pairStatus': MachinePairingView
  'machines.connect': MachineView
  'machines.stopConnecting': void
  'machines.remembered': unknown
  'machines.rename': MachineView
  'machines.remove': { removed: boolean }
  'machines.addRoute': MachineView
  'machines.reorderRoutes': MachineView
  'machines.removeRoute': MachineView
  'machines.precheck': MachineView[]
  'machines.preferences': MachinesPreferences
  'machines.setAuto': MachinesPreferences
  'machines.setPreference': MachinesPreferences
  'machines.rememberProjectHost': MachinesPreferences
  'machines.setAllowAgents': MachineView
  'machines.query': MachineOperationResult
  'machines.command': MachineOperationResult
}
export const machineEventsParamsSchema = machineRef.extend({
  sessionId: z.string().min(1).max(200),
  fromSeq: z.number().int().nonnegative().optional(),
  desktop: z.literal(true).optional(),
})
/** Standard stream.subscribe/unsubscribe; every frame carries its host scope. */
export interface MachineEventsFrame {
  machineId: string
  message: RemoteServerMessage
}
export const machineEventsFrameSchema = z
  .object({
    machineId: z.string().min(1).max(200),
    message: remoteServerMessageSchema,
  })
  .strict()
