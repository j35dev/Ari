import { z } from 'zod'
import { LOCAL_VOICE_IDS, type LocalVoiceId } from './aria-voices'
import { triageRpcParams, type TriageRpcResults } from './triage'
import { slackConfigureSchema, type SlackSnapshot, type SlackMutationResult } from './slack'
import { machinesRpcParams, type MachinesRpcResults } from './machines'
import { cloneIdSchema, type CloneSource, type ProjectClone } from './remote-projects'
import { coworkRpcParams, type CoworkRpcResults } from './cowork'
import { profileRpcParams, type ProfileRpcResults } from './profile'
import { botIdSchema, botsRpcParams, teamIdSchema, type BotsRpcResults } from './bots'
import { chiefsRpcParams, type ChiefsRpcResults } from './chiefs'
import { botComputerRpcParams, type BotComputerRpcResults } from './bot-computer'
import { orchestrationParams, type OrchestrationResults } from './orchestration'
import { commandSchema } from './commands'
import { MAX_ATTACHMENT_BASE64_CHARS, MAX_ATTACHMENTS } from './attachments'
import type { AttachmentRef } from './attachments'
import type { Message } from './message'
import type { BankedReset } from './usage-reset'
import { driverKindSchema, permissionModeSchema } from './common'
import type { DriverKind } from './common'
import type { SlashCommand } from './slash-commands'
import { endpointFlavorSchema, endpointModelSchema } from './endpoint'
import type { DiscoveredModel, EndpointModel } from './endpoint'
import type { Project, ProjectDiscovery, ProjectPlace } from './project'
import { projectAgentSchema } from './project'
import type { Settings } from './settings'
import { settingsUpdateSchema, themeIdSchema } from './settings'
import {
  customThemeSchema,
  customThemeIdSchema,
  type CustomTheme,
  type ThemeLibraryEvent,
} from './themes'
import { customWidgetIdSchema, type WidgetLibraryEvent } from './widgets'
import { frontendIdSchema, type FrontendLibraryEvent } from './frontends'
export { sessionSummarySchema } from './session'
import type { SessionSummary } from './session'
export type { SessionSummary } from './session'
import type { ChildTask, CreatedProject } from './agent-control'
import { sourceControlSchemas } from './source-control'
import { gitMutationSchema } from './git-mutation'
import type { GitHistoryEntry, GitMutationOutcome } from './git-mutation'
import type {
  GitReviewFile,
  GitReviewManifest,
  HostConnection,
  RequestCheckout,
  SourceControlError,
  SourceControlStatus,
  SourceControlConnection,
  ChangeRequest,
} from './source-control'
export { sourceControlSchemas, gitMutationSchema }
/** File metadata for a turn whose complete patch is too large for chat. */
export interface GitTurnDiffSummary {
  baseOid: string
  headOid: string
  files: GitReviewFile[]
}
export type { GitMutation, GitMutationOutcome, GitHistoryEntry } from './git-mutation'
export type {
  ChangeRequest,
  ChangeRequestCapabilities,
  HostConnection,
  RequestCheckout,
  GitComparison,
  GitReviewFile,
  GitReviewManifest,
  GitReviewNote,
  SourceControlError,
  SourceControlProvider,
  SourceControlRepository,
  SourceControlStatus,
  SourceControlConnection,
  SourceControlConnect,
  ChangeRequestAction,
} from './source-control'

/**
 * The RPC surface between renderer and engine. Method names are an allowlist;
 * every payload is validated in the main process before a handler runs.
 */

/** What `session.commands` answers: the menu's entries and where they came from. */
export interface SessionCommands {
  commands: SlashCommand[]
  /** The provider the list belongs to. */
  driverKind: DriverKind | null
  /**
   * False when the provider's own commands are not known yet, e.g. an ACP
   * agent that only advertises them once a session is open.
   */
  complete: boolean
  /** A sentence for the menu when the list is partial or the provider gives none. */
  note: string | null
}

/** A banked reset on the desktop, with the id that spends this one and not another. */
export interface BankedCredit extends BankedReset {
  creditId?: string
}

/** Banked rate-limit resets the signed-in account can redeem. */
export interface ProviderResetCredits {
  availableCount: number
  /** Epoch ms of the soonest expiry, when the provider reports one. */
  nextExpiresAt: number | null
  /** One entry per reset, soonest first. Omitted when the provider sent only a count. */
  credits?: BankedCredit[]
  /** Claude grant id. Codex redeems by idempotency key and omits this. */
  nextCreditId?: string
}

/** What the provider said happened to one redemption attempt. */
export const resetCreditOutcomeSchema = z.enum([
  'reset',
  'nothingToReset',
  'noCredit',
  'alreadyRedeemed',
])
export type ResetCreditOutcome = z.infer<typeof resetCreditOutcomeSchema>

/** Subscription allowance, separate from session token and cost accounting. */
export interface ProviderAllowance {
  kind: string
  status: 'available' | 'unavailable' | 'error'
  windows: { label: string; usedPercent: number; resetsAt: number | null; resetText?: string }[]
  /** Present when the provider reports a reset bank, including a zero balance. */
  resetCredits?: ProviderResetCredits | null
  updatedAt: number | null
  checkedAt: number
  detail: string
}

/** `default` or an account slug; checked against the stored accounts by the handler. */
const accountIdParam = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/)

const percentSchema = z.number().finite().min(0).max(100)
const codexWindowSchema = z.object({
  usedPercent: percentSchema,
  windowDurationMins: z.number().positive().nullable(),
  resetsAt: z.number().finite().nullable(),
})
/** Native Codex account/read limits response; unknown fields are ignored. */
export const codexAllowanceSchema = z.object({
  rateLimits: z.object({
    primary: codexWindowSchema.nullable(),
    secondary: codexWindowSchema.nullable(),
  }),
})
/** `account/rateLimits/read` field `rateLimitResetCredits`. Absent when unsupported. */
export const codexResetCreditsSchema = z.object({
  availableCount: z.number().int().nonnegative(),
  credits: z
    .array(
      z.object({
        status: z.string(),
        expiresAt: z.number().finite().nullable().optional(),
        resetType: z.string().optional().catch(undefined),
        title: z.string().nullable().optional().catch(undefined),
      }),
    )
    .nullable()
    .optional(),
})
/** Read-only Grok billing extension used by its terminal's /usage view. */
export const grokAllowanceSchema = z.object({
  config: z
    .object({
      creditUsagePercent: percentSchema.optional(),
      currentPeriod: z.object({ type: z.string(), end: z.string().optional() }).optional(),
      monthlyLimit: z.object({ val: z.number().nonnegative().default(0) }).optional(),
      used: z.object({ val: z.number().nonnegative().default(0) }).optional(),
      billingPeriodEnd: z.string().optional(),
    })
    .nullable(),
})

/** Categorized music failures: retry behavior keys off these, UI stays simple. */
export const musicErrorCodeSchema = z.enum([
  'TRACK_UNAVAILABLE',
  'NETWORK_ERROR',
  'STREAM_EXPIRED',
  'RUNTIME_MISSING',
  'RUNTIME_UPDATE_REQUIRED',
  'RUNTIME_DOWNLOAD_FAILED',
  'RUNTIME_INTEGRITY_FAILED',
  'RESOLVE_TIMEOUT',
  'PLAYBACK_ERROR',
])
export type MusicErrorCode = z.infer<typeof musicErrorCodeSchema>

/** User-facing wording per code; never names internal tooling. */
export function musicErrorMessage(code: MusicErrorCode): string {
  switch (code) {
    case 'TRACK_UNAVAILABLE':
      return "This track isn't available."
    case 'NETWORK_ERROR':
      return 'Check your connection and try again.'
    case 'RESOLVE_TIMEOUT':
      return 'The request timed out. Check your connection and try again.'
    case 'RUNTIME_MISSING':
    case 'RUNTIME_DOWNLOAD_FAILED':
      return "Couldn't set up music. Check your internet connection and try again."
    case 'RUNTIME_UPDATE_REQUIRED':
    case 'RUNTIME_INTEGRITY_FAILED':
      return 'Music needs a moment. Please try again.'
    case 'STREAM_EXPIRED':
    case 'PLAYBACK_ERROR':
      return "This track can't be played."
  }
}

/** One track served by the focus music engine. */
export const focusTrackSchema = z.object({
  id: z.string().min(1),
  title: z.string().min(1),
  artist: z.string().default(''),
  /** Station/program source for streams; empty for plain tracks. */
  station: z.string().default(''),
  /** Original playable URL (YouTube watch URL, stream path). */
  sourceUrl: z.string().optional(),
  artworkUrl: z.string().optional(),
  durationMs: z.number().int().nonnegative().optional(),
})
export type FocusTrack = z.infer<typeof focusTrackSchema>

/** Ari-owned playlist of source references (never a YouTube-account playlist). */
export const ariPlaylistSchema = z.object({
  id: z.string().min(1),
  name: z.string().min(1).max(48),
  tracks: z.array(focusTrackSchema).max(200),
})
export type AriPlaylist = z.infer<typeof ariPlaylistSchema>

export const focusUrlResolveSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('track'), track: focusTrackSchema }),
  z.object({
    kind: z.literal('playlist'),
    name: z.string().min(1),
    tracks: z.array(focusTrackSchema).min(1).max(200),
  }),
  z.object({
    kind: z.literal('invalid'),
    error: z.string().min(1),
    code: musicErrorCodeSchema.optional(),
  }),
])
export type FocusUrlResolve = z.infer<typeof focusUrlResolveSchema>

/**
 * Snapshot of the focus music engine. `available` false means this device
 * cannot play music at all — the ADE keeps working and the pill degrades to
 * the timer alone. A helper that still has to be downloaded is `setup`. Capability flags let the UI hide
 * search/volume where the backend does not support them.
 */
export const focusMusicStateSchema = z.object({
  available: z.boolean(),
  playing: z.boolean(),
  track: focusTrackSchema.nullable(),
  volume: z.number().int().min(0).max(100).nullable(),
  positionMs: z.number().int().nonnegative().nullable().default(null),
  durationMs: z.number().int().nonnegative().nullable().default(null),
  supportsSearch: z.boolean(),
  supportsVolume: z.boolean(),
  shuffle: z.boolean().default(false),
  /** The one-time helper download: it starts by itself on first real use. */
  setup: z.enum(['done', 'needed', 'running']).default('done'),
  /** 0 to 1 while `setup` is running, once the size is known. */
  setupProgress: z.number().min(0).max(1).nullable().default(null),
  /** The current track is still being fetched. */
  loading: z.boolean().default(false),
  hasNext: z.boolean().default(false),
  detail: z.string().default(''),
})
export type FocusMusicState = z.infer<typeof focusMusicStateSchema>

export const projectPlaceSchema = z.object({
  name: z.string().trim().min(1).max(120),
  /** The folder the new project's folder goes in. */
  parent: z.string().min(1).max(32_767).optional(),
})

export const sessionCreateParamsSchema = z.object({
  projectId: z.string(),
  title: z.string(),
  driverKind: driverKindSchema,
  modelId: z.string().nullable(),
  permissionMode: permissionModeSchema,
  effort: z.string().min(1).nullable().optional(),
  speed: z.string().min(1).nullable().optional(),
  lead: z.boolean().optional(),
  /** Auto isolates a new root when its project folder is occupied. */
  workspaceMode: z.enum(['auto', 'isolated', 'shared']).optional(),
})
export type SessionCreateParams = z.infer<typeof sessionCreateParamsSchema>

/** One per-session row of the `usage.summary` dashboard payload. */
export const usageRowSchema = z.object({
  sessionId: z.string(),
  title: z.string(),
  driverKind: z.string(),
  updatedAt: z.number(),
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  /** Provider-reported cost sum; null while no event carried a price. */
  costUsd: z.number().nullable(),
})
export type UsageRow = z.infer<typeof usageRowSchema>

export const usageSummarySchema = z.object({
  /** Sessions with recorded tokens, newest first; empty until any usage lands. */
  rows: z.array(usageRowSchema),
  totals: usageRowSchema.pick({ inputTokens: true, outputTokens: true, costUsd: true }),
})
export type UsageSummary = z.infer<typeof usageSummarySchema>

/** Live state of one in-app browser tab. */
export const browserTabStateSchema = z.object({
  id: z.string().min(1),
  url: z.string(),
  title: z.string(),
  canGoBack: z.boolean(),
  canGoForward: z.boolean(),
  loading: z.boolean(),
  error: z.string().nullable(),
  reveal: z.boolean().optional(),
})
export type BrowserTabState = z.infer<typeof browserTabStateSchema>

/** One ancestor of a picked element, so the agent sees the component it sits in. */
export const pickedElementAncestorSchema = z.object({
  tag: z.string().max(64),
  selector: z.string().max(1024),
})
export type PickedElementAncestor = z.infer<typeof pickedElementAncestorSchema>

/**
 * One DOM node picked from the in-app browser for the next agent turn. The
 * required fields are the original pick payload; the rest describe the
 * component around it (id, classes, React component, ancestors, computed
 * style) for frontend work and are optional so drafts saved by older builds
 * still hydrate.
 */
export const pickedElementSchema = z.object({
  url: z.string(),
  selector: z.string(),
  tag: z.string(),
  text: z.string(),
  role: z.string().nullable(),
  ariaLabel: z.string().nullable(),
  html: z.string(),
  x: z.number(),
  y: z.number(),
  width: z.number(),
  height: z.number(),
  id: z.string().max(256).optional(),
  classes: z.array(z.string().max(256)).max(32).optional(),
  /** Nearest React component name, when the page exposes one (dev builds). */
  component: z.string().max(256).nullable().optional(),
  /** Outermost-first chain from the document root down to the element's parent. */
  ancestors: z.array(pickedElementAncestorSchema).max(12).optional(),
  /** Compact, relevant computed styles, `property: value; ...`. */
  styles: z.string().max(2000).optional(),
})
export type PickedElement = z.infer<typeof pickedElementSchema>

/** Stream names the renderer may subscribe to. */
export const streamNames = [
  'themes.changed',
  'widgets.changed',
  'frontends.changed',
  'projects.changed',
  'speech.progress',
  'orchestration.changed',
  'session.events',
  'terminal.data',
  'providers.updates',
  'app.updates',
  'browser.updated',
  'remote.updates',
  'machines.events',
  'machines.updates',
  'app.navigate',
  'scm.changed',
  'slack.updates',
  'cowork.updates',
  'profile.updates',
  'chiefs.changed',
] as const
export type StreamName = (typeof streamNames)[number]

export interface SpeechModel {
  kind?: 'stt' | 'tts'
  id: string
  name: string
  description: string
  /** What the model is good for, in plain words; `name` is what its makers call it. */
  title?: string
  /** Measured by us on the same recordings for every model, not claimed by its makers. */
  speed?: 'fastest' | 'fast' | 'steady'
  accuracy?: 'good' | 'better' | 'best'
  /** Reads sound as it comes, so words keep up with the speaker. */
  live?: boolean
  license?: string
  /** How long text took after the last dictations on this computer, in milliseconds. */
  wait?: number
  languages: string[]
  filename: string
  size: number
  sha256: string | null
  repository: string | null
  revision: string | null
  /** The one to take on this computer, for the language it is set to. */
  recommended?: boolean
  /** Replaced by a better one: only offered to those who have it. */
  retired?: boolean
  partial?: { size: number; updatedAt: number }
  installed: false | { path: string; source: 'ari' | 'handy' | 'other' }
}

export interface SpeechStatus {
  engine: 'missing' | 'downloading' | 'ready' | 'error'
  engineError?: string | null
  /** An inspection must confirm missing or mismatched files before a download is offered. */
  engineInstallable?: boolean
  engineReinstallable?: boolean
  model: SpeechModel | null
  /** Whether speech to text is switched on, ready or not. */
  enabled?: boolean
  loading?: boolean
  ready: boolean
  error?: string | null
}

export interface SpeechProgress {
  id: string
  /** `paused` keeps what was downloaded, also across restarts; `cancelled` removed it. */
  phase: 'downloading' | 'verifying' | 'installing' | 'paused' | 'complete' | 'cancelled' | 'error'
  received: number
  total: number
  error?: string
  status?: SpeechStatus
}

/** The main process asking to show a session or open speech configuration. */
const navigationId = z.string().min(1).max(128)
export const appOpenTargetSchema = z.discriminatedUnion('view', [
  z.object({ view: z.literal('session'), sessionId: navigationId }).strict(),
  z.object({ view: z.literal('aria'), sessionId: navigationId }).strict(),
  z.object({ view: z.literal('settings') }).strict(),
  z
    .object({
      view: z.literal('changes'),
      projectId: navigationId,
      sessionId: navigationId.optional(),
    })
    .strict(),
])
export type AppOpenTarget = z.infer<typeof appOpenTargetSchema>
export const appOpenReceiptSchema = z
  .object({
    requestId: navigationId,
    target: appOpenTargetSchema,
    status: z.enum(['applied', 'unavailable', 'stale', 'superseded', 'failed', 'unconfirmed']),
    reason: z
      .enum([
        'no_consumer',
        'disconnected',
        'expired',
        'target_changed',
        'scope_changed',
        'user_navigation',
        'new_request',
        'load_failed',
        'observation_failed',
        'consumer_replaced',
        'ack_timeout',
      ])
      .optional(),
    observed: z
      .object({
        target: appOpenTargetSchema,
        mode: z.enum(['chat', 'settings', 'sidebar', 'page']),
      })
      .strict()
      .optional(),
  })
  .strict()
  .refine((receipt) =>
    receipt.status === 'applied'
      ? receipt.observed !== undefined &&
        JSON.stringify(receipt.target) === JSON.stringify(receipt.observed.target) &&
        (receipt.target.view === 'settings'
          ? receipt.observed.mode === 'settings'
          : receipt.target.view === 'changes'
            ? ['sidebar', 'page'].includes(receipt.observed.mode)
            : receipt.observed.mode === 'chat')
      : receipt.observed === undefined,
  )
export type AppOpenReceipt = z.infer<typeof appOpenReceiptSchema>
export const navigateFrameSchema = z.union([
  z.object({ sessionId: navigationId }).strict(),
  /** A bot's chat: its session is not in the session list, so the Bots space opens on the bot. */
  z.object({ botId: botIdSchema }).strict(),
  z.object({ teamId: teamIdSchema }).strict(),
  /** A shared team: its thread when one is named, else its home. */
  z
    .object({
      cowork: z.object({ teamId: navigationId, threadId: navigationId.nullable() }).strict(),
    })
    .strict(),
  z.object({ settingsSection: z.literal('speech') }).strict(),
  z
    .object({
      kind: z.literal('app.open'),
      requestId: navigationId,
      consumerId: navigationId,
      expiresAt: z.number().int().positive(),
      target: appOpenTargetSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal('app.open.cancel'),
      requestId: navigationId,
      consumerId: navigationId,
    })
    .strict(),
])
export type NavigateFrame = z.infer<typeof navigateFrameSchema>
export type AppOpenFrame = Extract<NavigateFrame, { kind: 'app.open' }>
export const appNavigationValidationSchema = z.discriminatedUnion('allowed', [
  z.object({ allowed: z.literal(true) }).strict(),
  z.object({ allowed: z.literal(false), receipt: appOpenReceiptSchema }).strict(),
])

/** A session in which something really goes on, as its own saved state has it. */
export interface RunningSession {
  sessionId: string
  /** Live events up to this one are already in it. */
  lastSeq: number
  /** The running turn; its start is null when that is not known. */
  turn: { startedAt: number | null } | null
  /** Ids of what waits for the user. */
  approvals: string[]
  inputs: string[]
  /** Ids of the messages waiting to be read; '' for one from before they had any. */
  queued: string[]
  /** Native sub-agents still at work. */
  subagents: { taskId: string; startedAt: number }[]
  betweenTurns: boolean
}

/** Payload delivered on the session.events stream. */
export interface SessionEventFrame {
  sessionId: string
  /** One live journal event. Absent on replay and sentinel frames. */
  event?: unknown
  /**
   * The journal replay a (re)subscribe asked for, in seq order. It goes to
   * that subscriber alone, usually split across several bounded frames for
   * long sessions so neither side of the pipe serializes in bulk.
   */
  events?: unknown[]
  /**
   * A local open, sent instead of `events`: the saved messages and every
   * other event as of `seq`, as JSON text. Live events at or below `seq`
   * are already in it. A delegation card's `anchor` is the transcript part
   * it follows, `{ messageId, parts }`.
   */
  snapshot?: {
    seq: number
    messages: string[]
    controls: { json: string; anchor: string | null }[]
  }
  /**
   * With a `snapshot`: it holds the newest messages only. `earlier` follows from a
   * paired computer, `earlierSaved` from this one when `newestFirst` was asked for.
   */
  earlierFollows?: boolean
  /**
   * The messages before a paired computer's `snapshot`, oldest first. Each page
   * was read at its own `seq`, so it already holds later text than the snapshot.
   * Null when they could not be read.
   */
  earlier?: { seq: number; messages: Message[] }[] | null
  /** The messages before this computer's `snapshot`, oldest first and as of its `seq`. */
  earlierSaved?: string[]
  /** True on the frame carrying `events`, `snapshot`, `earlier` or `earlierSaved`. */
  replay?: boolean
  /** Sentinel: the replay attempt ended; this alone does not imply success. */
  replayDone?: boolean
  /** Terminal outcome. Absent on older hosts, whose sentinel implied completion. */
  replayOutcome?: 'complete' | 'incomplete'
  /** Runtime-owned turn at the terminal boundary; journal execution is not live. */
  liveTurnId?: string | null
  /**
   * The agent started (true) or finished (false) working with no turn, woken by
   * a sub-agent or shell of its own. Alone on a live frame, and restated beside
   * `replayDone`. Never journaled: no such work survives a restart.
   */
  betweenTurns?: boolean
}

/** Payload delivered on the terminal.data stream. */
export interface TerminalDataFrame {
  id: string
  data: string
  exited?: boolean
  replay?: boolean
}

/** One account a provider can run as. */
export interface ProviderAccountRow {
  /** `default` for the CLI's own sign-in, otherwise the account's slug. */
  id: string
  label: string
  isDefault: boolean
  /** The account new turns run as. */
  active: boolean
  /** Who the CLI says it is signed in as; null when it could not say. */
  identity: { signedIn: boolean; email: string | null; plan: string | null } | null
}

export interface ProviderAccountsResult {
  /** False for providers whose sign-in cannot be kept per account. */
  supported: boolean
  accounts: ProviderAccountRow[]
  /** Why the requested change did not happen; the list is still current. */
  error?: string
}

/**
 * Payload delivered on the providers.updates stream: fresh detection rounds
 * (with update availability), catalog refresh notifications, and one-shot
 * sign-in signals.
 */
export type ProvidersUpdateFrame =
  /**
   * `checked` lists the kinds this round looked for again: absent for all of
   * them, empty when only update availability was refreshed.
   */
  | { type: 'detections'; detections: RpcResults['providers.detect']; checked?: DriverKind[] }
  | { type: 'catalog'; at: number }
  /**
   * A provider's accounts changed. `active` is true when that changes who the
   * provider now runs as (a switch, or the account in use signing in or out);
   * false for an account merely added, removed or signed in beside it.
   */
  | { type: 'accounts'; kind: DriverKind; active: boolean }
  /** A provider refused a turn for want of a login; sign in to unblock it. */
  | { type: 'auth.required'; kind: DriverKind; label: string; logins: ProviderLoginMethod[] }
  /** Install/upgrade accepted; Settings and toasts can show a spinner immediately. */
  | { type: 'install.started'; kind: DriverKind; operation: 'install' | 'upgrade' }
  | {
      type: 'install.phase'
      kind: DriverKind
      phase: 'queued' | 'waiting' | 'preparing' | 'downloading' | 'installing' | 'verifying'
      message: string
    }
  /** One line of live install/upgrade output. */
  | { type: 'install.progress'; kind: DriverKind; stream: 'stdout' | 'stderr'; text: string }
  /** Operation finished; `ok` reflects the post-run re-detect, not just exit code. */
  | {
      type: 'install.settled'
      kind: DriverKind
      operation: 'install' | 'upgrade'
      ok: boolean
      reason: string | null
      truncated: boolean
      /** Bounded raw updater output for the optional Details disclosure. */
      details?: string
      /** First line of `--version` after the mandatory re-probe. */
      version?: string | null
    }

/**
 * Payload delivered on the app.updates stream: the desktop shell's own
 * auto-update lifecycle. Ari never downloads a release unasked — `available`
 * is the renderer's cue to offer the update, and only an explicit
 * `app.update.download` moves bytes.
 */
export type AppUpdateFrame =
  /** A check is in flight; `manual` distinguishes a user click from the timer. */
  | { type: 'checking'; manual: boolean }
  /** Check finished and this build is current. */
  | { type: 'none'; at: number }
  /**
   * A newer release exists and has not been downloaded. `releaseUrl` is set
   * when this build cannot install updates itself (an unsigned macOS build):
   * `app.update.download` then opens that release page instead.
   */
  | { type: 'available'; version: string; currentVersion: string; releaseUrl?: string }
  | { type: 'download.started'; version: string }
  | { type: 'download.progress'; percent: number }
  /** Downloaded and staged; `app.update.install` will relaunch into it. */
  | { type: 'downloaded'; version: string }
  /** Check, download, or install failed. Never fatal — the app keeps running. */
  | { type: 'error'; message: string }

/**
 * One login a provider told Ari it can run. The command is the agent's own
 * CLI performing its own OAuth; Ari only spawns it in a terminal — it never
 * sees, stores, or forwards a credential.
 */
export const providerLoginMethodSchema = z.object({
  methodId: z.string().min(1),
  name: z.string().min(1),
  description: z.string(),
  command: z.string().min(1),
  args: z.array(z.string()),
  /** Variables the command needs so it signs in the account in use, not the default one. */
  env: z.record(z.string(), z.string()).optional(),
})
export type ProviderLoginMethod = z.infer<typeof providerLoginMethodSchema>
export const providerLoginMethodsSchema = z.array(providerLoginMethodSchema)

/** One reasoning level a model advertises. */
export const catalogEffortSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  description: z.string().optional(),
  /** The level the agent uses when the session names none. */
  current: z.boolean().optional(),
})
export type CatalogEffortInfo = z.infer<typeof catalogEffortSchema>

/** One speed a model offers above its provider's standard one. */
export const catalogSpeedSchema = z.object({
  id: z.string().min(1).max(64),
  label: z.string().min(1),
  /** What it gives and costs, in the provider's terms. */
  description: z.string().optional(),
})
export type CatalogSpeedInfo = z.infer<typeof catalogSpeedSchema>

/** One model entry in a driver's picker catalog. */
export const catalogModelSchema = z.object({
  id: z.string().min(1),
  label: z.string().min(1),
  /** Short context-window hint rendered beside the label, e.g. `200k`. */
  contextHint: z.string().optional(),
  /** One-line summary in the agent's own words, shown under the label. */
  description: z.string().optional(),
  /** Other ids that resolve to this same model (version-less family pointers). */
  aliases: z.array(z.string().min(1)).optional(),
  /** Superseded within its family; the picker collapses these behind a disclosure. */
  isLegacy: z.boolean().optional(),
  /** Reasoning levels this model accepts, when the source knows them. */
  efforts: z.array(catalogEffortSchema).optional(),
  /** `fallback` is a provisional static guess, not the agent's own answer. */
  effortsSource: z.enum(['agent', 'fallback']).optional(),
  /** Faster speeds this model accepts; absent when it has only the standard one. */
  speeds: z.array(catalogSpeedSchema).optional(),
})
export type CatalogModelInfo = z.infer<typeof catalogModelSchema>

/**
 * One path component of a hidden checkpoint ref (`refs/ari/<session>/<turn>`).
 * Mirrors the name rules enforced by @ari/engine/git.
 */
export const checkpointComponentSchema = z
  .string()
  .min(1)
  .max(128)
  .regex(/^[A-Za-z0-9][A-Za-z0-9._-]*$/)
  .refine((v) => !v.includes('..') && !v.endsWith('.lock'), {
    message: 'invalid checkpoint ref component',
  })

/** Hard ceiling for `search.content` results regardless of requested maxResults. */
export const SEARCH_CONTENT_MAX_RESULTS = 200

/**
 * Ceiling on a provider config payload. These are hand-written settings files —
 * the largest documented one is a few kilobytes — so a cap this generous still
 * refuses anything that is really a pasted transcript or a binary.
 */
export const PROVIDER_CONFIG_MAX_CHARS = 256 * 1024

/** A single content-search hit: file path relative to the searched root. */
export const contentMatchSchema = z.object({
  path: z.string().min(1),
  line: z.number().int().min(1),
  text: z.string(),
})
export type ContentSearchMatch = z.infer<typeof contentMatchSchema>

/**
 * Capability scope for the file RPCs (`fs.list` / `fs.readTextFile` /
 * `fs.writeTextFile`): exactly one of a registered project or a session,
 * plus a workspace-relative path (`.` for the scope root). The renderer
 * never sends an absolute path — the main process resolves the scope root
 * from its own trusted stores and jails the relative path inside it.
 */
export const fsScopeSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
    path: z.string().min(1),
  })
  .refine((v) => (v.projectId !== undefined) !== (v.sessionId !== undefined), {
    message: 'exactly one of projectId or sessionId is required',
  })
export type FsScope = z.infer<typeof fsScopeSchema>

/**
 * Capability scope for the git RPCs: exactly one of a registered project or
 * a session. Operations run at the scope root — the renderer never sends a
 * working directory. Repo-relative pathspecs (e.g. `git.add` paths) stay
 * caller-supplied; git itself refuses ones escaping the worktree.
 */
export const gitScopeSchema = z
  .object({
    projectId: z.string().min(1).optional(),
    sessionId: z.string().min(1).optional(),
  })
  .refine((v) => (v.projectId !== undefined) !== (v.sessionId !== undefined), {
    message: 'exactly one of projectId or sessionId is required',
  })
export type GitScope = z.infer<typeof gitScopeSchema>

export type SourceControlResult<T> =
  { ok: true; value: T } | { ok: false; error: SourceControlError }
/** Cheap branch state for persistent chrome: the titlebar Git control reads only this. */
export interface GitSummary {
  branch: string | null
  changedFiles: number
  /**
   * Uncommitted lines added and removed against HEAD, new files included.
   * Absent on older engines and where there is no HEAD to compare with.
   */
  additions?: number
  deletions?: number
  upstream: string | null
  ahead: number
  behind: number
  /** Whether any Git remote is configured. */
  hasRemote: boolean
  operation: SourceControlStatus['operation']
  /** Absent on older engines; false keeps generic Git remotes on commit/push flows. */
  canCreateRequest?: boolean
  requestKind?: 'pull' | 'merge'
}

/** The open pull request for the current branch, as the GitHub CLI reports it. */
export interface GitPullRequest {
  number: number
  title: string
  url: string
  state: 'open' | 'closed' | 'merged'
  isDraft: boolean
}

/** One-click Git flows; each runs its steps in order and stops at the first failure. */
export const gitShipActionSchema = z.enum([
  'commit',
  'commit_push',
  'commit_push_pr',
  'push',
  'push_pr',
  'pull',
  'create_pr',
  'fetch',
])
export type GitShipAction = z.infer<typeof gitShipActionSchema>

export interface GitShipOutcome {
  committed: string | null
  pushed: boolean
  pulled: boolean
  prUrl: string | null
}

/** One tool Settings → Source control reports on: installed, its version, who it is signed in as. */
export interface SourceControlTool {
  installed: boolean
  version: string | null
  /** Signed-in account; null when signed out or the tool has no sign-in. */
  account: string | null
  /** One plain sentence on its state, for the settings row. */
  detail: string
}

export interface SourceControlEnvironment {
  git: SourceControlTool
  github: SourceControlTool
  gitlab: SourceControlTool
  connections?: SourceControlConnection[]
}

export interface SourceControlContext {
  workspace?: { kind: 'project' | 'managed-worktree'; path: string }
  status: SourceControlStatus
  refs: string[]
  commits: GitHistoryEntry[]
  stashes: GitHistoryEntry[]
  turns: { turnId: string; stable: boolean; error?: string }[]
}

/**
 * Outcome for the mutating git RPCs (`git.add` / `git.commit` / `git.push`):
 * failures come back as data instead of being thrown across IPC.
 */
export type GitActionResult = { ok: true } | { ok: false; error: string }

/** One pull request or issue as returned by `github.list` / `github.view`. */
export interface GitHubHubItem {
  kind: 'pr' | 'issue'
  number: number
  title: string
  url: string
  state: string
  isDraft: boolean
  author: string
  labels: { name: string; color?: string }[]
  updatedAt: string
  headRefName?: string
  baseRefName?: string
  body: string
  additions?: number
  deletions?: number
}

/**
 * Outcome for the `app.update.*` RPCs. A refusal is data, not an exception:
 * updates are unavailable in dev builds and while another update step runs,
 * and both are ordinary answers the renderer renders as text.
 */
export interface UpdateStart {
  started: boolean
  reason: string | null
}

/** Invoke-method parameter schemas. The result side is typed via
 * {@link RpcResults}; zod validates results only at development boundaries.
 */
export const rpcParams = {
  ...triageRpcParams,
  'slack.get': z.undefined(),
  'slack.configure': slackConfigureSchema,
  'slack.disconnect': z.undefined(),
  'slack.forget': z.undefined(),
  ...orchestrationParams,
  ping: z.undefined(),
  'app.info': z.undefined(),
  'app.navigation.consumer': z
    .object({ consumerId: navigationId, connected: z.boolean() })
    .strict(),
  'app.navigation.validate': z
    .object({ consumerId: navigationId, requestId: navigationId })
    .strict(),
  'app.navigation.ack': z
    .object({ consumerId: navigationId, receipt: appOpenReceiptSchema })
    .strict(),
  /** Kick a release check now; unpackaged builds reply `started: false`. */
  'app.update.check': z.undefined(),
  /** Begin downloading the release announced on the last `available` frame. */
  'app.update.download': z.undefined(),
  /** Quit and relaunch into a release already staged by `download`. */
  'app.update.install': z.undefined(),
  'session.list': z.undefined(),
  /** What goes on already when a window opens; from then on it follows `session.events`. */
  'session.running': z.undefined(),
  'aria.open': sessionCreateParamsSchema
    .omit({ projectId: true, title: true, lead: true })
    .optional(),
  'aria.newChat': z.undefined(),
  'session.create': sessionCreateParamsSchema,
  'session.load': z.object({ sessionId: z.string().min(1) }),
  'session.workspace': z.object({ sessionId: z.string().min(1) }),
  /**
   * The "/" menu's commands for this session: Ari's own, then what its
   * provider offers. Answers from the per-session cache when it has one;
   * `refresh` asks the provider again (no model turn is started).
   */
  'session.commands': z.object({
    sessionId: z.string().min(1),
    refresh: z.boolean().optional(),
  }),
  /** The children this session delegated to, with their state and last report. */
  'session.tasks': z.object({ sessionId: z.string().min(1) }),
  /** Stop every running session below this one; the session itself is left alone. */
  'session.stopChildren': z.object({ sessionId: z.string().min(1) }),
  /** Continue a session whose last turn failed, once `at` (epoch ms) arrives. */
  'session.resume.schedule': z.object({
    sessionId: z.string().min(1),
    at: z.number().int().positive(),
  }),
  'session.resume.cancel': z.object({ sessionId: z.string().min(1) }),
  'session.resume.get': z.object({ sessionId: z.string().min(1) }),
  'session.destroy': z.object({ sessionId: z.string().min(1) }),
  'session.emptyArchive': z.object({ sessionIds: z.array(z.string().min(1)) }),
  /** Sessions another agent already has on disk; `projectId` scopes to one registered project. */
  'sessions.importable': z.object({ projectId: z.string().min(1).optional() }),
  'sessions.import': z.object({
    candidateId: z.string().min(1),
    /** Defaults to the project whose folder matches the session's own cwd. */
    projectId: z.string().min(1).optional(),
  }),
  'usage.summary': z.undefined(),
  'providers.allowance': z.object({ kind: driverKindSchema }),
  'providers.consumeResetCredit': z.object({
    kind: driverKindSchema,
    creditId: z
      .string()
      .regex(/^[a-z0-9_-]{1,40}$/)
      .optional(),
  }),
  'usage.ccusage': z.object({
    subcommand: z.enum(['daily', 'monthly', 'blocks']).optional(),
    /** Only the last daily report Ari kept, at once and however old; never starts a scan. */
    saved: z.boolean().optional(),
  }),
  'focus.music.search': z.object({ query: z.string().min(1).max(200) }),
  'focus.music.browse': z.undefined(),
  'focus.music.resolve': z.object({ url: z.string().min(8).max(2048) }),
  'focus.music.stream': z.object({ trackId: z.string().min(1).max(2048) }),
  'focus.music.runtime': z.undefined(),
  'focus.playlists.list': z.undefined(),
  'focus.playlists.get': z.object({ id: z.string().min(1) }),
  'focus.playlists.create': z.object({
    name: z.string().min(1).max(48),
    tracks: z.array(focusTrackSchema).max(200).optional(),
  }),
  'focus.playlists.rename': z.object({ id: z.string().min(1), name: z.string().min(1).max(48) }),
  'focus.playlists.remove': z.object({ id: z.string().min(1) }),
  'focus.playlists.update': z.object({
    id: z.string().min(1),
    tracks: z.array(focusTrackSchema).max(200),
  }),
  'command.dispatch': z.object({ command: commandSchema }),
  /**
   * Stages pasted/dropped images in the main process (the sandboxed renderer
   * cannot hand file paths to the engine). Returns refs for `turn.start`.
   */
  'attachments.stage': z.object({
    files: z
      .array(
        z.object({
          name: z.string().min(1).max(128),
          mimeType: z.string().min(1).max(128),
          dataBase64: z.string().min(1).max(MAX_ATTACHMENT_BASE64_CHARS),
        }),
      )
      .min(1)
      .max(MAX_ATTACHMENTS),
  }),
  /** Reads staged bytes back as base64 for transcript thumbnails. */
  'attachments.read': z.object({ id: z.string().min(1).max(128) }),
  /** `brief` goes by files alone, in milliseconds: no versions and no update info. */
  'providers.detect': z.object({ brief: z.boolean().optional() }).optional(),
  'providers.rescan': z.undefined(),
  'providers.accounts': z.object({
    kind: driverKindSchema,
    /** Ask each CLI again who it is, rather than reuse a recent answer. */
    fresh: z.boolean().optional(),
    /** Start no CLI at all: identities come from what is already known. */
    brief: z.boolean().optional(),
  }),
  'providers.accounts.add': z.object({ kind: driverKindSchema, label: z.string().min(1).max(80) }),
  'providers.accounts.activate': z.object({ kind: driverKindSchema, id: accountIdParam }),
  'providers.accounts.signIn': z.object({ kind: driverKindSchema, id: accountIdParam }),
  'providers.accounts.signOut': z.object({ kind: driverKindSchema, id: accountIdParam }),
  'providers.accounts.remove': z.object({ kind: driverKindSchema, id: accountIdParam }),
  /** `fresh` asks the agents and the registry now, rather than when their answers age out. */
  'providers.models': z.object({ fresh: z.boolean().optional() }).optional(),
  /**
   * Thought/reasoning levels for one kind, optionally resolved against a
   * specific model. Effort is per-model on some agents (OpenCode advertises
   * `effort` only for reasoning-capable models), so the picker re-queries
   * with the selected model instead of trusting the default-model probe.
   */
  'providers.efforts': z.object({
    kind: driverKindSchema,
    modelId: z.string().min(1).max(256).nullish(),
  }),
  'providers.plan': z.object({ kind: driverKindSchema }),
  'providers.install': z.object({
    kind: driverKindSchema,
    operation: z.enum(['install', 'upgrade']),
  }),
  'providers.cancelInstall': z.object({ kind: driverKindSchema }),
  'providers.authProbe': z.object({ kind: driverKindSchema }),
  'providers.login': z.object({ kind: driverKindSchema }),
  /**
   * Claude and Codex sign in through Ari's account sign-in; other agents run
   * one of the logins `providers.login` returned, named by `methodId`.
   */
  'providers.setupTerminal': z.object({
    kind: driverKindSchema.exclude(['ari-core']),
    methodId: z.string().min(1).optional(),
  }),
  'providers.configFiles': z.object({ kind: driverKindSchema }),
  'providers.extensionInventory': z.object({
    kind: driverKindSchema,
    workspacePath: z.string().nullable(),
  }),
  'providers.readExtensionFile': z.object({
    kind: driverKindSchema,
    workspacePath: z.string().nullable(),
    path: z.string().min(1),
  }),
  /** Shows an agent's config folder (no path), or one of its listed files, in the OS file manager. */
  'providers.revealPath': z.object({
    kind: driverKindSchema,
    workspacePath: z.string().nullable(),
    path: z.string().min(1).nullable(),
  }),
  'ariCore.mcp.list': z.undefined(),
  'ariCore.mcp.upsert': z.object({
    id: z.string().min(1).optional(),
    name: z.string().min(1).optional(),
    command: z.string().min(1).optional(),
    args: z.array(z.string()).optional(),
    env: z.record(z.string(), z.string()).optional(),
    disabled: z.boolean().optional(),
  }),
  'ariCore.mcp.remove': z.object({ id: z.string().min(1) }),
  'ariCore.skills.trust': z.object({
    workspacePath: z.string().min(1),
    trusted: z.boolean(),
  }),
  'providers.readConfig': z.object({ kind: driverKindSchema, fileId: z.string().min(1) }),
  'providers.writeConfig': z.object({
    kind: driverKindSchema,
    fileId: z.string().min(1),
    content: z.string().max(PROVIDER_CONFIG_MAX_CHARS),
  }),
  'window.minimize': z.undefined(),
  'window.toggleMaximize': z.undefined(),
  'window.toggleFullScreen': z.undefined(),
  'window.close': z.undefined(),
  'window.captionMetrics': z.undefined(),
  'theme.apply': z.object({ themeId: themeIdSchema, customTheme: customThemeSchema.optional() }),
  'theme.list': z.object({}).strict(),
  'theme.install': z
    .object({
      theme: customThemeSchema,
      preview: z.boolean().default(false),
      /** Exported file contents keyed by sha256, from a theme file import. */
      assetData: z
        .record(z.string().regex(/^[a-f0-9]{64}$/), z.string().max(17_000_000))
        .optional(),
    })
    .strict(),
  'theme.export': z.object({ id: customThemeIdSchema }).strict(),
  'theme.remove': z.object({ id: customThemeIdSchema }).strict(),
  'widget.list': z.object({}).strict(),
  'widget.setEnabled': z.object({ id: customWidgetIdSchema, enabled: z.boolean() }).strict(),
  'widget.remove': z.object({ id: customWidgetIdSchema }).strict(),
  'frontend.list': z.object({}).strict(),
  /** The window came up, or crashed on the way. A custom frontend that does not come up is taken back out. */
  'frontend.ready': z.object({ problem: z.string().max(2000).optional() }).strict(),
  'frontend.select': z.object({ id: frontendIdSchema.nullable() }).strict(),
  'frontend.remove': z.object({ id: frontendIdSchema }).strict(),
  'frontend.openFolder': z.object({ id: frontendIdSchema }).strict(),
  // A null cwd asks the desktop host to start a local shell in its home directory.
  'terminal.create': z.object({ id: z.string().min(1), cwd: z.string().min(1).nullable() }),
  'terminal.write': z.object({ id: z.string().min(1), data: z.string() }),
  'terminal.resize': z.object({
    id: z.string().min(1),
    cols: z.number().int().positive(),
    rows: z.number().int().positive(),
  }),
  'terminal.kill': z.object({ id: z.string().min(1) }),
  'browser.open': z.object({ id: z.string().min(1), url: z.string().max(2048).optional() }),
  'browser.navigate': z.object({ id: z.string().min(1), url: z.string().min(1).max(2048) }),
  'browser.go': z.object({
    id: z.string().min(1),
    action: z.enum(['back', 'forward', 'reload']),
  }),
  'browser.close': z.object({
    id: z.string().min(1),
    /** Close only a tab with nothing loaded: main knows, a panel only guesses. */
    ifBlank: z.boolean().optional(),
  }),
  'browser.layout': z.object({
    id: z.string().min(1),
    visible: z.boolean(),
    x: z.number(),
    y: z.number(),
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
  }),
  'browser.pick': z.object({ id: z.string().min(1) }),
  'browser.cancelPick': z.object({ id: z.string().min(1) }),
  'browser.capture': z.object({ id: z.string().min(1) }),
  'project.list': z.undefined(),
  'project.discover': z.undefined(),
  'project.add': z.object({ path: z.string().min(1), name: z.string().optional() }),
  'project.open': z.object({ path: z.string().min(1), name: z.string().optional() }),
  /**
   * A new empty folder with Git. Without `parent` it is made where Aria's
   * `project create` would make it.
   */
  'project.create': projectPlaceSchema,
  /** Where `project.create` would put that project, without making anything. */
  'project.place': projectPlaceSchema,
  /** The same clone another machine can be asked for (`remote-projects.ts`), on this one. */
  'project.clone': z
    .object({
      cloneId: cloneIdSchema,
      url: z.string().min(1).max(2048),
      name: z.string().trim().min(1).max(120).optional(),
    })
    .strict(),
  'project.clone.get': z.object({ cloneId: cloneIdSchema }).strict(),
  'project.clone.cancel': z.object({ cloneId: cloneIdSchema }).strict(),
  /** Where another machine could clone this project from, without this PC's sign-in. */
  'project.cloneSource': z.object({ id: z.string().min(1) }).strict(),
  'project.rename': z.object({ id: z.string().min(1), name: z.string().trim().min(1).max(120) }),
  'project.close': z.object({ id: z.string().min(1) }),
  'project.setDefaultAgent': z.object({
    id: z.string().min(1),
    value: projectAgentSchema.nullable(),
  }),
  /** The command each new worktree of the project starts with; blank clears it. */
  'project.setSetupCommand': z.object({ id: z.string().min(1), command: z.string().max(2000) }),
  'project.remove': z.object({ id: z.string().min(1) }),
  /** Slots a project ahead of `beforeId` in the sidebar (null = last). */
  'project.move': z.object({ id: z.string().min(1), beforeId: z.string().min(1).nullable() }),
  'dialog.pickFolder': z.object({ defaultPath: z.string().min(1).optional() }),
  'dialog.pickFile': z.object({ defaultPath: z.string().min(1).max(1024).optional() }),
  'shell.revealPath': z.object({ path: z.string().min(1) }),
  /** Code editors installed on this machine. */
  'editors.list': z.undefined(),
  /** Opens a project folder or a session's workspace in an installed editor. */
  'editors.open': gitScopeSchema.extend({ editor: z.string().min(1).max(64) }),
  /** Opens a URL in the OS browser; only http/https/mailto reach openExternal. */
  'shell.openUrl': z.object({ url: z.string().min(1).max(2048) }),
  /** A clicked chat file or folder. Relative paths resolve in the local session's workspace. */
  'shell.openLocalFile': z.object({
    path: z.string().min(1).max(4096),
    sessionId: z.string().min(1).optional(),
    /** Show the file in its folder instead of opening it. */
    reveal: z.boolean().optional(),
  }),
  /**
   * A file an agent shared in chat (an `ari-file` block). Relative paths resolve
   * in the local session's workspace; the result's URL serves the bytes to the
   * preview panel.
   */
  'sharedFile.resolve': z.object({
    path: z.string().min(1).max(4096),
    sessionId: z.string().min(1).optional(),
  }),
  'files.index': z
    .object({ projectId: z.string().min(1).optional(), sessionId: z.string().min(1).optional() })
    .refine(
      (value) => value.projectId !== undefined || value.sessionId !== undefined,
      'Project or session is required',
    ),
  'search.content': gitScopeSchema.extend({
    query: z.string().min(1),
    maxResults: z.number().int().positive().max(SEARCH_CONTENT_MAX_RESULTS).optional(),
  }),
  'endpoints.list': z.undefined(),
  'endpoints.upsert': z.object({
    id: z.string(),
    name: z.string().min(1),
    baseUrl: z.string().url(),
    flavor: endpointFlavorSchema,
    model: z.string().min(1),
    /** Omitted = keep the stored list; provided = replace it wholesale. */
    models: z.array(endpointModelSchema).optional(),
    // Omitted on update = keep the stored key; null clears it.
    apiKey: z.string().nullable().optional(),
    headers: z.record(z.string(), z.string()).default({}),
  }),
  'endpoints.remove': z.object({ id: z.string().min(1) }),
  'endpoints.test': z.object({
    /** Saved endpoint whose stored key should be used when `apiKey` is null. */
    id: z.string().min(1).optional(),
    baseUrl: z.string().url(),
    flavor: endpointFlavorSchema,
    apiKey: z.string().nullable().default(null),
  }),
  /**
   * Queries an endpoint's own model listing. `id` names a saved endpoint, so
   * its stored key is reused; `persist` (default true) writes the merged list
   * back. The settings form probes with `persist: false` — it must not save an
   * endpoint the user has not submitted yet.
   */
  'endpoints.discoverModels': z.object({
    id: z.string().min(1).optional(),
    baseUrl: z.string().url(),
    flavor: endpointFlavorSchema,
    apiKey: z.string().nullable().default(null),
    persist: z.boolean().default(true),
  }),
  /** Replaces an endpoint's model list (manual adds and removals). */
  'endpoints.setModels': z.object({
    id: z.string().min(1),
    models: z.array(endpointModelSchema),
    /** Optional new default model; must exist in `models`. */
    defaultModel: z.string().min(1).optional(),
  }),
  'settings.get': z.undefined(),
  'aria.voice.status': z.undefined(),
  'aria.voice.warm': z.undefined(),
  'aria.voice.stop': z.undefined(),
  /** Says one line in a voice, so the user can choose. Settles when it has been heard. */
  'aria.voice.preview': z.object({ voice: z.enum(LOCAL_VOICE_IDS) }),
  'aria.voice.read': z.object({ sessionId: z.string().min(1), messageId: z.string().min(1) }),
  'aria.voice.arm': z.object({ sessionId: z.string().min(1), text: z.string().min(1).max(100000) }),
  'speech.groq.status': z.undefined(),
  'speech.groq.key': z.object({ key: z.string().trim().min(1).max(512).nullable() }).strict(),
  'speech.status': z.undefined(),
  'speech.models': z.undefined(),
  'speech.engine.download': z.undefined(),
  'speech.engine.check': z.undefined(),
  'speech.engine.reinstall': z.undefined(),
  'speech.engine.cancel': z.undefined(),
  'speech.download': z.object({ modelId: z.string().min(1) }),
  /** Stops a download and keeps what arrived. `engine` names the speech engine here and below. */
  'speech.pause': z.object({ modelId: z.string().min(1) }),
  /** Stops a download, running or paused, and removes what arrived. */
  'speech.cancel': z.object({ modelId: z.string().min(1) }),
  'speech.select': z
    .object({ modelId: z.string().optional(), path: z.string().optional() })
    .refine((value) => Boolean(value.modelId) !== Boolean(value.path), 'Choose a model id or path'),
  'speech.remove': z.object({ modelId: z.string().min(1) }),
  'speech.discard': z.object({ modelId: z.string().min(1) }),
  'speech.transcribe': z.object({
    pcm: z
      .union([z.instanceof(Float32Array), z.array(z.number().finite().min(-1).max(1))])
      .refine((pcm) => pcm.length > 0, 'Recording is empty'),
    language: z.string().max(20).optional(),
    /** The running recording this is the whole of, when `speech.listen` followed it. */
    listening: z.string().max(64).optional(),
  }),
  /**
   * Adds sound to a recording that is still running and answers with the words
   * so far. What is read here need not be read again at the end. An empty clip
   * only loads the model.
   */
  'speech.listen': z.object({
    listening: z.string().min(1).max(64),
    /** Where the clip starts in the recording, in samples at 16 kHz. */
    from: z.number().int().min(0),
    pcm: z
      .instanceof(Float32Array)
      .refine((pcm) => pcm.length <= 30 * 16_000, 'Send up to 30 seconds'),
    /** False when nobody sees the words so far and reading only saves time at the end. */
    shown: z.boolean().optional(),
  }),
  'settings.update': settingsUpdateSchema,
  'git.status': gitScopeSchema,
  'scm.summary': gitScopeSchema.extend({ requestId: z.string().min(1).max(128).optional() }),
  'scm.requests': gitScopeSchema.extend({ requestId: z.string().min(1).max(128).optional() }),
  'scm.checkout': gitScopeSchema.extend({
    number: z.number().int().positive().max(1_000_000),
    requestId: z.string().min(1).max(128).optional(),
  }),
  'scm.status': gitScopeSchema.extend({ requestId: z.string().min(1).max(128).optional() }),
  'scm.review': gitScopeSchema.extend({
    comparison: sourceControlSchemas.comparison,
    requestId: z.string().min(1).max(128).optional(),
  }),
  'scm.diff': gitScopeSchema.extend({
    snapshotId: sourceControlSchemas.oid,
    path: sourceControlSchemas.path,
    context: z.number().int().min(0).max(1000).default(3),
    requestId: z.string().min(1).max(128).optional(),
  }),
  'scm.mutate': gitScopeSchema.extend({ action: gitMutationSchema }),
  'scm.ship': gitScopeSchema.extend({
    action: gitShipActionSchema,
    message: z.string().max(8000).optional(),
    /** Files to commit; omitted commits every change. */
    paths: z.array(sourceControlSchemas.path).min(1).max(2000).optional(),
  }),
  /** Has Claude write a commit message for the chosen files; omitted describes every change. */
  'scm.commitMessage': gitScopeSchema.extend({
    paths: z.array(sourceControlSchemas.path).min(1).max(2000).optional(),
  }),
  'scm.pullRequest': gitScopeSchema.extend({ refresh: z.boolean().optional() }),
  'scm.environment': z.undefined(),
  'scm.connect': sourceControlSchemas.connect,
  'scm.disconnect': z.object({ id: z.string().min(1).max(128) }),
  'scm.request': gitScopeSchema.extend({
    number: z.number().int().positive().max(1_000_000),
    requestId: z.string().min(1).max(128).optional(),
  }),
  'scm.requestDiff': gitScopeSchema.extend({
    number: z.number().int().positive().max(1_000_000),
    requestId: z.string().min(1).max(128).optional(),
  }),
  'scm.requestAction': gitScopeSchema.extend({
    number: z.number().int().positive().max(1_000_000),
    action: sourceControlSchemas.requestAction,
  }),
  'scm.cancel': z.object({ requestId: z.string().min(1).max(128) }),
  'git.diffWorktree': gitScopeSchema,
  'git.turnDiff': z.object({
    sessionId: checkpointComponentSchema,
    turnId: checkpointComponentSchema,
  }),
  'git.turnDiffFile': z.object({
    sessionId: checkpointComponentSchema,
    baseOid: sourceControlSchemas.oid,
    headOid: sourceControlSchemas.oid,
    path: sourceControlSchemas.path,
    oldPath: sourceControlSchemas.path.optional(),
  }),
  'git.add': gitScopeSchema.extend({
    /** Repo-relative pathspecs passed to `git add --`; `['.']` stages everything. */
    paths: z.array(z.string().min(1)).min(1),
  }),
  'git.commit': gitScopeSchema.extend({
    message: z.string().min(1),
  }),
  'git.push': gitScopeSchema.extend({
    /** Remote name; defaults to `origin` in the handler. */
    remote: z.string().min(1).optional(),
  }),
  'git.createPr': gitScopeSchema.extend({
    title: z.string().min(1).max(300),
    body: z.string().max(8000).optional(),
    base: z.string().min(1).max(200).optional(),
  }),
  'github.list': gitScopeSchema.extend({
    kind: z.enum(['pr', 'issue']),
    state: z.enum(['open', 'closed', 'all']).default('open'),
    limit: z.number().int().min(1).max(100).default(50),
  }),
  'github.view': gitScopeSchema.extend({
    kind: z.enum(['pr', 'issue']),
    number: z.number().int().positive().max(1_000_000),
  }),
  'fs.list': fsScopeSchema,
  'fs.readTextFile': fsScopeSchema.extend({
    maxBytes: z.number().int().positive().optional(),
  }),
  'fs.writeTextFile': fsScopeSchema.extend({
    content: z.string(),
  }),
  'plan.get': z.object({ sessionId: z.string().min(1) }),
  'scripts.list': gitScopeSchema,
  ...machinesRpcParams,
  ...coworkRpcParams,
  ...profileRpcParams,
  ...botsRpcParams,
  ...chiefsRpcParams,
  ...botComputerRpcParams,
  'remote.status': z.undefined(),
  /**
   * Turning remote access on is the act that starts the gateway and records
   * the choice; there is no path that starts one without the other.
   */
  'remote.enable': z.object({ port: z.number().int().min(0).max(65535).optional() }),
  'remote.disable': z.undefined(),
  /** Mint a single-use invitation to show as a QR code. */
  'remote.invite': z.object({ method: z.enum(['tailscale', 'connect', 'link']) }).optional(),
  'remote.cancelInvite': z.undefined(),
  /**
   * The user's decision on the device that asked. All current/future projects are included.
   * `confirmationCode` is the code the prompt showed when they decided, so an
   * approval cannot land on a device that replaced the request in between.
   */
  'remote.approve': z.object({
    invitationId: z.string().min(1),
    confirmationCode: z.string().min(1),
    /** Legacy snapshot; cannot narrow the local all-project grant. */
    projectIds: z.array(z.string().min(1)).default([]),
    allowTerminal: z.boolean().default(false),
  }),
  'remote.deny': z.object({ invitationId: z.string().min(1) }),
  'remote.revokeDevice': z.object({ deviceId: z.string().min(1) }),
  /** Changes explicit terminal access; all current/future projects remain included. */
  'remote.updateDeviceGrants': z.object({
    deviceId: z.string().min(1),
    projectIds: z.array(z.string().min(1)).default([]),
    allowTerminal: z.boolean(),
  }),
  /**
   * Turns phone access on over an internet link and starts making it. A link
   * that is already in use keeps working until the new one has been checked.
   */
  'remote.link.use': z.object({ kind: z.enum(['stable', 'quick', 'custom']) }).strict(),
  /** Re-reads what the fixed link is waiting for, and carries on once it is there. */
  'remote.link.check': z.undefined(),
  /** Opens the page for the step the fixed link is waiting for. */
  'remote.link.continue': z.undefined(),
  /** Drops a new link that is still being made, or takes the link in use down. */
  'remote.link.cancel': z.undefined(),
  'remote.link.off': z.undefined(),
  /** The user's own Cloudflare address. A missing token keeps the saved one. */
  'remote.link.custom': z
    .object({
      address: z.string().trim().min(1).max(300),
      token: z.string().trim().max(4_000).optional(),
    })
    .strict(),
  /**
   * Tailscale Serve (P3). The desktop owns the mapping; these methods only
   * read its state and ask for it to be added or removed.
   */
  'remote.tailscale.status': z.undefined(),
  /** Expose the gateway without replacing another application's mount implicitly. */
  'remote.tailscale.enable': z
    .object({
      httpsPort: z.number().int().min(1).max(65535).optional(),
      replace: z
        .object({
          origin: z.string().url().max(200),
          mountPath: z.literal('/'),
          target: z.string().max(4096),
          kind: z.enum(['proxy', 'path', 'text']),
        })
        .strict()
        .refine(({ kind, target }) => kind === 'text' || target.length > 0, {
          message: 'Proxy and path targets must not be empty',
          path: ['target'],
        })
        .optional(),
    })
    .strict()
    .optional(),
  /** Remove Ari's Serve mapping, leaving the user's own mappings alone. */
  'remote.tailscale.disable': z.undefined(),
  'remote.connect.status': z.undefined(),
  'remote.connect.configure': z.object({ origin: z.string().url().max(200) }).strict(),
  'remote.connect.signIn': z.object({ computerName: z.string().trim().min(1).max(64) }).strict(),
  'remote.connect.signOut': z.undefined(),
  'stream.subscribe': z.object({
    id: z.string().min(1),
    name: z.enum(streamNames),
    params: z.record(z.string(), z.unknown()),
  }),
  'stream.unsubscribe': z.object({ id: z.string().min(1) }),
} satisfies Record<string, z.ZodType>

export type RpcMethod = keyof typeof rpcParams

export interface RpcResults
  extends
    OrchestrationResults,
    MachinesRpcResults,
    CoworkRpcResults,
    ProfileRpcResults,
    BotsRpcResults,
    ChiefsRpcResults,
    BotComputerRpcResults,
    TriageRpcResults {
  'slack.get': SlackSnapshot
  'slack.configure': SlackMutationResult
  'slack.disconnect': SlackMutationResult
  'slack.forget': SlackMutationResult
  ping: { pong: boolean; at: number }
  'app.navigation.consumer': { registered: boolean }
  'app.navigation.validate': z.infer<typeof appNavigationValidationSchema>
  'app.navigation.ack': { acknowledged: boolean }
  'app.info': {
    platform: string
    homeDir: string
    cwd: string
    version: string
  }
  /**
   * `started: false` with a reason is the expected answer in dev builds and
   * when an operation is already running — not an error.
   */
  'app.update.check': UpdateStart
  'app.update.download': UpdateStart
  'app.update.install': UpdateStart
  'session.list': SessionSummary[]
  'session.running': RunningSession[]
  'aria.open': { sessionId: string }
  'aria.newChat': { sessionId: string }
  'session.create': {
    sessionId: string
    /** The shell running the project's setup command in the session's new worktree. */
    setupTerminal?: { id: string; cwd: string; command: string }
  }
  'session.load': unknown
  'session.workspace': { path: string | null }
  'session.commands': SessionCommands
  'session.tasks': ChildTask[]
  'session.stopChildren': { stopped: number }
  'session.resume.schedule': { at: number }
  'session.resume.cancel': { cancelled: boolean }
  /** `at` is null when nothing is scheduled for the session. */
  'session.resume.get': { at: number | null }
  'session.destroy': { destroyed: boolean }
  'session.emptyArchive': { deletedIds: string[] }
  /**
   * Sessions another agent has on disk and Ari could replay. `imported` is
   * derived from the Ari journals' own provider refs, so it cannot drift from
   * what actually exists.
   */
  'sessions.importable': {
    kind: 'pi'
    id: string
    candidateId: string
    cwd: string
    title: string
    startedAt: number
    updatedAt: number
    messageCount: number
    imported: boolean
  }[]
  /** Failure is data: no matching project and an already-imported session are both expected. */
  'sessions.import':
    | { ok: true; sessionId: string; title: string; messageCount: number }
    | { ok: false; error: string }
  'usage.summary': UsageSummary
  'providers.allowance': ProviderAllowance
  /** `ok` false is a refusal; `error` is already worded for the user. */
  'providers.consumeResetCredit':
    | { ok: true; outcome: ResetCreditOutcome; allowance: ProviderAllowance }
    | { ok: false; error: string }
  /**
   * A report from ccusage, the community usage analyzer, run out-of-process.
   * `ok` false carries the failure reason, or no reason when `saved` found
   * nothing. `at` is when the scan behind the report began.
   */
  'usage.ccusage': { ok: boolean; output: string; error: string | null; at: number | null }
  /** Focus music engine (local playback); control failures arrive as data, never throws. */
  'focus.music.search': { tracks: FocusTrack[]; error?: string; code?: MusicErrorCode }
  'focus.music.browse': { tracks: FocusTrack[]; error?: string }
  'focus.music.resolve': FocusUrlResolve
  /** Direct audio URL for renderer playback; null with error when unresolvable. */
  'focus.music.stream': { url: string | null; error?: string; code?: MusicErrorCode }
  /** Helper download state; drives the "Preparing Focus Music…" notice. */
  'focus.music.runtime': {
    state: 'ready' | 'downloading' | 'missing' | 'unavailable'
    detail: string
    /** 0 to 1 while downloading, once the size is known. */
    progress?: number | null
  }
  'focus.playlists.list': { playlists: AriPlaylist[] }
  'focus.playlists.get': { playlist: AriPlaylist | null }
  'focus.playlists.create': { playlist: AriPlaylist | null; error?: string }
  'focus.playlists.rename': { playlist: AriPlaylist | null; error?: string }
  'focus.playlists.remove': { ok: boolean; error?: string }
  'focus.playlists.update': { playlist: AriPlaylist | null; error?: string }
  /**
   * A rejected command resolves with `accepted: false` rather than throwing;
   * `reason` carries the decider's explanation for the renderer to surface.
   */
  'command.dispatch': { accepted: boolean; reason?: string }
  'attachments.stage': { attachments: AttachmentRef[] }
  'attachments.read': {
    attachment: { name: string; mimeType: string; size: number; dataBase64: string } | null
  }
  'providers.detect': {
    kind: string
    /** True when a binary was resolved on disk; independent of authStatus. */
    installed: boolean
    binaryPath: string | null
    version: string | null
    authStatus: string
    /** Why authStatus is 'unknown'; never carries credential values. */
    authReason?: string
    /** Newest version published upstream; null when unknown or not checkable. */
    latestVersion?: string | null
    /** True when latestVersion > version; null when either side is unknown. */
    updateAvailable?: boolean | null
    /** False when turned off in settings; the row then reports nothing installed. */
    enabled?: boolean
    /** Whether binaryPath is the user's own choice or what the PATH search found. */
    pathSource?: 'custom' | 'auto'
    /** What is wrong with a path the user chose; blocking when `installed` is false. */
    pathProblem?: string
    /** Every install the PATH search found, the one it would use first. */
    candidates?: string[]
    /** The vendor's own desktop app found on this computer, e.g. `Claude`. */
    desktopApp?: string
    /** How turns reach the CLI: over ACP, or as one-shot command line runs. */
    transport?: { mode: 'acp' | 'cli' | 'sdk'; label: string; note?: string; available?: boolean }
  }[]
  /** `providers.detect` without the cache: every CLI is looked for and probed again. */
  'providers.rescan': RpcResults['providers.detect']
  /** The accounts a provider can run as; `fresh` asks each CLI again who it is. */
  'providers.accounts': ProviderAccountsResult
  'providers.accounts.add': ProviderAccountsResult
  /** Makes an account the one new turns run as. */
  'providers.accounts.activate': ProviderAccountsResult
  /** Starts the provider's own sign-in terminal for the selected account. */
  'providers.accounts.signIn': RpcResults['providers.setupTerminal']
  'providers.accounts.signOut': ProviderAccountsResult
  /** Forgets an extra account and deletes its home, sign-in included. */
  'providers.accounts.remove': ProviderAccountsResult
  /**
   * Merged model catalogs per driver kind, sourced live from the provider
   * (`source: 'live'`), a cached refresh (`'cache'`), the bundled snapshot
   * (`'snapshot'`), or static defaults (`'static'`).
   */
  'providers.models': {
    kind: string
    source: 'live' | 'cache' | 'snapshot' | 'static'
    models: CatalogModelInfo[]
    /**
     * The model a session without a pick runs on, as the agent reported it
     * (Claude follows its CLI settings); null until the agent has answered.
     */
    defaultModelId?: string | null
    /** Thought/reasoning levels the harness advertised; empty when it has none. */
    efforts: { id: string; label: string; description?: string; current?: boolean }[]
    /**
     * Permission modes the harness advertised over ACP, each mapped onto the
     * Ari mode it behaves like (codex `yolo` → `full`); empty when none were
     * discovered, in which case the picker falls back to Ari's own vocabulary.
     */
    modes: {
      id: string
      label: string
      description?: string
      ariMode: 'ask' | 'allow-edits' | 'full'
      current?: boolean
    }[]
  }[]
  /**
   * Thought/reasoning levels for one kind, resolved live against the
   * requested model when given; empty when the harness has no selector.
   */
  'providers.efforts': {
    efforts: { id: string; label: string; description?: string; current?: boolean }[]
  }
  /**
   * The literal argv Ari would run to install or upgrade a provider CLI, so
   * the confirm dialog can show the exact command before anything executes.
   * `null` when the kind has no known install channel.
   */
  'providers.plan': {
    manager: string
    installCommand: string[]
    upgradeCommand: string[]
    display: string
    /** A program the install command needs that this computer lacks, with where to get it. */
    prerequisite?: { program: string; label: string; url: string } | null
  } | null
  /** Accepted = the operation started; rejected when one is already running. */
  'providers.install': { started: boolean; reason?: string }
  'providers.cancelInstall': { cancelled: boolean }
  /**
   * Preflight: opens a throwaway ACP connection to answer whether the agent is
   * already signed in, reusing whatever harness exists before any login is
   * offered. `ready` means the existing harness already works; `auth-required`
   * carries the logins the agent advertises (empty when it offers none).
   */
  'providers.authProbe':
    | { status: 'ready'; label: string; version?: string | null }
    | { status: 'auth-required'; label: string; logins: ProviderLoginMethod[] }
    | { status: 'unknown'; reason: string }
  /**
   * The logins Ari can offer for a provider, resolved from the agent's own
   * `authMethods`. Returns the same exact command/args the terminal pane will
   * run, so a confirm dialog and the actual launch can never drift.
   */
  'providers.login': { label: string; logins: ProviderLoginMethod[] }
  /**
   * The agent's own configuration files Ari can show and edit — the vendor's
   * format, read and written verbatim. `null` dir means Ari has no confirmed
   * layout for that agent, which is different from having one that is empty.
   */
  'providers.configFiles': {
    dir: string | null
    files: {
      id: string
      label: string
      path: string
      format: 'json' | 'toml' | 'markdown'
      description: string
      exists: boolean
      /** UTF-8 byte size on disk; 0 when absent. */
      size: number
    }[]
  }
  'providers.readConfig': { content: string; exists: boolean; path: string; truncated: boolean }
  /** Failure comes back as data: an invalid path or unparseable JSON is expected. */
  'providers.writeConfig': { ok: true; bytesWritten: number } | { ok: false; error: string }
  'providers.extensionInventory': {
    records: {
      kind: 'mcp' | 'skill' | 'plugin'
      scope: 'user' | 'project' | 'plugin' | 'ari'
      provider: DriverKind
      id: string
      name: string
      summary?: string
      sourcePath: string | null
      transport?: 'stdio' | 'http' | 'sse' | 'unknown'
      command?: string
      /** MCP argv after the command, credentials masked. */
      args?: string[]
      /** Env var names only; values never leave the main process. */
      envKeys?: string[]
      /** HTTP/SSE endpoint without query or credentials. */
      url?: string
      disabled: boolean
      delivery: 'delegated' | 'injected' | 'hosted'
      problem?: 'missing-binary' | 'unreadable' | 'duplicate-name' | 'untrusted-project'
    }[]
    truncated: boolean
  }
  'providers.readExtensionFile': { content: string; truncated: boolean }
  /** False when the folder does not exist yet (the agent never wrote it). */
  'providers.revealPath': { revealed: boolean }
  'ariCore.mcp.list': {
    servers: {
      id: string
      name: string
      command: string
      args: string[]
      envKeys: string[]
      disabled: boolean
    }[]
  }
  'ariCore.mcp.upsert': {
    id: string
    name: string
    command: string
    args: string[]
    envKeys: string[]
    disabled: boolean
  }
  'ariCore.mcp.remove': { removed: boolean }
  'ariCore.skills.trust': { trusted: boolean }
  'window.minimize': { done: boolean }
  'window.toggleMaximize': { maximized: boolean }
  'window.toggleFullScreen': { done: boolean }
  'window.close': { done: boolean }
  /** How far a maximized window's right edge runs past the display edge, in px. */
  'window.captionMetrics': { overflow: number }
  /** Native chrome repainted for the given theme (overlay + OS scheme hint). */
  'theme.apply': { applied: boolean }
  'theme.list': ThemeLibraryEvent
  'theme.install': ThemeLibraryEvent
  'theme.export': { theme: CustomTheme; assetData: Record<string, string> }
  'theme.remove': ThemeLibraryEvent
  'widget.list': WidgetLibraryEvent
  'widget.setEnabled': WidgetLibraryEvent
  'widget.remove': WidgetLibraryEvent
  'frontend.list': FrontendLibraryEvent
  'frontend.ready': { ok: true }
  'frontend.select': FrontendLibraryEvent
  'frontend.remove': FrontendLibraryEvent
  'frontend.openFolder': { opened: boolean }
  'terminal.create': { created: boolean }
  'providers.setupTerminal':
    { ok: true; id: string; cwd: string; title: string } | { ok: false; error: string }
  'terminal.write': { written: boolean }
  'terminal.resize': { resized: boolean }
  'terminal.kill': { killed: boolean }
  'browser.open': BrowserTabState
  'browser.navigate': { ok: true; tab: BrowserTabState } | { ok: false; error: string }
  'browser.go': BrowserTabState
  'browser.close': { closed: boolean }
  'browser.layout': { applied: boolean }
  'browser.pick':
    { ok: true; element: PickedElement; pngBase64: string | null } | { ok: false; error: string }
  'browser.cancelPick': { cancelled: boolean }
  /** A JPEG still of the page as a data URL; null when the guest has no frame. */
  'browser.capture': { dataUrl: string | null }
  'project.list': Project[]
  'project.discover': ProjectDiscovery
  'project.add': Project
  'project.open': Project
  'project.create': CreatedProject
  'project.place': ProjectPlace
  'project.clone': ProjectClone
  'project.clone.get': ProjectClone | null
  'project.clone.cancel': { cancelled: boolean }
  'project.cloneSource': CloneSource
  'project.rename': Project | null
  'project.close': Project | null
  'project.setDefaultAgent': Project | null
  'project.setSetupCommand': Project | null
  'project.remove': { removed: boolean }
  'project.move': Project | null
  /** Native folder picker; `path` is null when the user cancels (clean no-op). */
  'dialog.pickFolder': { path: string | null }
  /** Native file picker for an executable; `path` is null when the user cancels. */
  'dialog.pickFile': { path: string | null }
  'shell.revealPath': { revealed: boolean }
  'editors.list': { editors: { id: string; label: string }[] }
  'editors.open': { opened: true } | { opened: false; reason: string }
  'shell.openUrl': { opened: boolean }
  'shell.openLocalFile': { opened: true } | { opened: false; reason: string }
  'sharedFile.resolve':
    | {
        found: true
        /** `ari-shared-file://` address of the bytes; supports range requests. */
        url: string
        name: string
        path: string
        size: number
        modifiedAt: number
      }
    | { found: false; reason: string }
  'files.index': { paths: string[] }
  'search.content': ContentSearchMatch[]
  'endpoints.list': {
    id: string
    name: string
    baseUrl: string
    flavor: string
    /** Default model used when a session does not name one explicitly. */
    model: string
    /** Every model this endpoint serves; always contains `model`. */
    models: EndpointModel[]
    apiKeyCipher: string | null
  }[]
  'endpoints.upsert': { id: string; name: string }
  'endpoints.remove': { removed: boolean }
  'endpoints.test': { ok: boolean; latencyMs: number; message: string }
  /** `error` is null on success; `saved` is true when the list was persisted. */
  'endpoints.discoverModels': {
    models: DiscoveredModel[]
    error: string | null
    saved: boolean
  }
  'endpoints.setModels': { models: EndpointModel[]; defaultModel: string } | null
  'settings.get': Settings
  'aria.voice.status': {
    /** The local voice that would speak now, or null when none is on this computer. */
    voice: LocalVoiceId | null
    loaded: boolean
    error: string | null
  }
  'aria.voice.preview': { played: boolean }
  'aria.voice.warm': { warming: boolean }
  'aria.voice.stop': { stopped: boolean }
  'aria.voice.read': { speaking: boolean }
  'aria.voice.arm': { armed: boolean }
  'speech.groq.status': { configured: boolean; encryptionAvailable: boolean }
  'speech.groq.key': { saved: boolean }
  'speech.status': SpeechStatus
  'speech.models': SpeechModel[]
  'speech.engine.download': { started: boolean }
  'speech.engine.check': SpeechStatus
  'speech.engine.reinstall': { started: boolean }
  'speech.engine.cancel': { cancelled: boolean }
  'speech.download': { started: boolean }
  'speech.pause': { paused: boolean }
  'speech.cancel': { cancelled: boolean }
  'speech.select': SpeechStatus
  'speech.remove': { removed: boolean }
  'speech.discard': { discarded: boolean }
  'speech.transcribe': { text: string }
  /**
   * Null when the local model is not loaded or is busy: nothing was taken, send
   * it again. Otherwise continue from `received`, whatever was sent.
   */
  'speech.listen': {
    received: number
    text: { settled: string; fresh: string } | null
  } | null
  'settings.update': Settings
  'scm.summary': SourceControlResult<GitSummary>
  'scm.requests': SourceControlResult<HostConnection>
  'scm.checkout': SourceControlResult<RequestCheckout>
  'scm.status': SourceControlResult<SourceControlContext>
  'scm.review': SourceControlResult<GitReviewManifest>
  'scm.diff': SourceControlResult<string>
  'scm.mutate': SourceControlResult<GitMutationOutcome>
  'scm.ship': SourceControlResult<GitShipOutcome>
  'scm.commitMessage': SourceControlResult<string>
  'scm.pullRequest': SourceControlResult<GitPullRequest | null>
  'scm.environment': SourceControlEnvironment
  'scm.connect': SourceControlResult<SourceControlConnection>
  'scm.disconnect': SourceControlResult<boolean>
  'scm.request': SourceControlResult<ChangeRequest>
  'scm.requestDiff': SourceControlResult<string>
  'scm.requestAction': SourceControlResult<{ message: string }>
  'scm.cancel': { cancelled: boolean }
  'git.status': {
    isRepo: boolean
    branch: string | null
    files: { path: string; staged: boolean; kind: string }[]
    error?: string
  }
  'git.diffWorktree': { diffText: string; error?: string }
  'git.turnDiff': { diffText: string | null; summary?: GitTurnDiffSummary; error?: string }
  'git.turnDiffFile': { diffText: string | null; tooLarge?: boolean; error?: string }
  'git.add': GitActionResult
  'git.commit': GitActionResult
  'git.push': GitActionResult
  /** `url` is null when gh succeeded without printing one; error explains failures. */
  'git.createPr': { ok: boolean; url: string | null; error?: string }
  'github.list': { ok: boolean; items: GitHubHubItem[]; error?: string }
  'github.view': { ok: boolean; item: GitHubHubItem | null; error?: string }
  'fs.list': { name: string; type: 'file' | 'dir'; size: number }[]
  'fs.readTextFile': { content: string; truncated: boolean }
  'fs.writeTextFile': { bytesWritten: number }
  /**
   * One session's structured plan (per-session `.ari-todo-<sessionId>.json`
   * written by Ari Core's `todo_write`). `items: null` when no plan exists.
   * Without `sessionId` the legacy shared `.ari-todo.json` is read.
   */
  'plan.get': {
    items: { text: string; status: 'pending' | 'in_progress' | 'done' }[] | null
    error?: string
  }
  /** npm-style scripts declared in the folder's package.json (M21.3). */
  'scripts.list': { scripts: { name: string; command: string }[]; error?: string }
  'remote.status': RemoteState
  'remote.enable': RemoteState
  'remote.disable': RemoteState
  'remote.invite': RemoteState
  'remote.cancelInvite': RemoteState
  'remote.approve': RemoteState
  'remote.deny': RemoteState
  'remote.revokeDevice': RemoteState
  'remote.updateDeviceGrants': RemoteState
  'remote.link.use': RemoteState
  'remote.link.check': RemoteState
  'remote.link.continue': RemoteState
  'remote.link.cancel': RemoteState
  'remote.link.off': RemoteState
  'remote.link.custom': RemoteState
  'remote.tailscale.status': TailscaleState
  /**
   * Enabling Serve exposes the running gateway, so both fresh states come
   * back. The refusal travels in `tailscale.error`: a re-read after a failed
   * enable would report a healthy tailnet with nothing served, which reads as
   * "the button did nothing".
   */
  'remote.tailscale.enable': { remote: RemoteState; tailscale: TailscaleState }
  'remote.tailscale.disable': TailscaleState
  'remote.connect.status': RemoteConnectState
  'remote.connect.configure': RemoteConnectState
  'remote.connect.signIn': RemoteConnectState
  'remote.connect.signOut': RemoteConnectState
  'stream.subscribe': { subscribed: boolean }
  'stream.unsubscribe': { unsubscribed: boolean }
}

/** A device the user approved, as the desktop's settings list shows it. */
export interface RemoteDeviceView {
  deviceId: string
  displayName: string
  /** Compatibility view of the registered projects; allProjects governs local access. */
  projectIds: string[]
  allProjects?: boolean
  pairedAt: number
  lastSeenAt: number | null
  allowTerminal?: boolean
  /** It last connected through an internet link that no longer exists, so it cannot come back. */
  oldLink?: boolean
}

export type PhoneLinkKind = 'stable' | 'quick' | 'custom'

/** What the fixed link still needs from the user, in the order it needs it. */
export type PhoneLinkStep =
  'install' | 'open' | 'sign-in' | 'connect' | 'approve-computer' | 'allow'

/** One internet address for phones, from being asked for to being checked. */
export interface PhoneLinkRoute {
  kind: PhoneLinkKind
  /**
   * 'waiting' needs the user (see `step`); 'checking' has an address that has
   * not answered from the internet yet; only 'online' has.
   */
  status: 'waiting' | 'downloading' | 'starting' | 'checking' | 'online' | 'failed'
  step: PhoneLinkStep | null
  address: string | null
  error: string | null
}

export interface PhoneLinkState {
  /** The link phones use now. */
  current: PhoneLinkRoute | null
  /** Its replacement, while that is being made and checked. */
  next: PhoneLinkRoute | null
  /** The local port a user's own Cloudflare address has to point at. */
  port: number
  custom: { address: string | null; hasToken: boolean }
}

/** Hosted identity and tunnel status; credentials never cross the renderer boundary. */
export interface RemoteConnectState {
  phase:
    | 'unconfigured'
    | 'signed-out'
    | 'awaiting-approval'
    | 'provisioning'
    | 'missing-cloudflared'
    | 'connecting'
    | 'ready'
    | 'denied'
    | 'error'
  origin: string | null
  computerName: string | null
  computerId: string | null
  clientUrl: string | null
  error: string | null
  browserUrl: string | null
  expiresAt: number | null
  cloudflaredAvailable: boolean
}

/** The device waiting for the user's decision, with the code both show. */
export interface RemotePairingRequestView {
  invitationId: string
  displayName: string
  confirmationCode: string
  expiresAt: number
}

/**
 * Everything the desktop shows about remote access, in one object.
 *
 * Sent whole rather than as deltas: it is small, it is rendered as one panel,
 * and a partial update that a client fails to apply leaves the user reading a
 * pairing prompt for a device that already paired.
 */
export interface RemoteState {
  enabled: boolean
  /** The loopback origin the gateway serves, or null when it is not running. */
  origin: string | null
  /**
   * The address to put in the QR code, once one exists. Null means no address
   * is reachable from a phone yet — the gateway is loopback-only until
   * Tailscale or a tunnel is in front of it, and saying so is better than
   * showing a QR code that leads nowhere.
   */
  clientUrl: string | null
  /** Exact origins currently allowed to call, the loopback one included. */
  allowedOrigins: string[]
  devices: RemoteDeviceView[]
  /** The invitation on screen, if the user has one open. */
  invitation: {
    invitationId: string
    url: string
    /** What an installed app's user types; `null` once wrong guesses disabled it. */
    code?: string | null
    expiresAt: number
  } | null
  pending: RemotePairingRequestView | null
  /** Why the gateway is not running, when the user asked it to be. */
  error: string | null
  /** The internet link for phones. Absent from hosts that do not offer one. */
  link?: PhoneLinkState
}

/**
 * Tailscale Serve as the desktop last read it (P3).
 *
 * Declared here rather than beside its implementation because it crosses IPC;
 * `apps/desktop/src/main/tailscale.ts` is the one that produces it. `origin` is
 * null until this machine is on a tailnet, and `serving` is true only while a
 * Serve mapping for Ari's own loopback port exists.
 */
export interface TailscaleState {
  installed: boolean
  /** The tailnet DNS name this machine is reachable at, when known. */
  dnsName: string | null
  /** Selected HTTPS origin, including a non-default port. */
  origin: string | null
  /** Whether a Serve mapping for our port already exists. */
  serving: boolean
  /** Why the last attempt failed, in a sentence a user can read. */
  error: string | null
  /** Additive fields are optional for older IPC fixtures; current status always emits them. */
  httpsPort?: number
  /** Root mount's observed target at the selected port, when present. */
  target?: string | null
  targetListening?: boolean | null
  /** Whether the observed root matches Ari's separate persisted ownership record. */
  owned?: boolean
  conflicts?: TailscaleServeMapping[]
  /** A wholly unused HTTPS port, or null if no candidate is available. */
  suggestedHttpsPort?: number | null
}

export interface TailscaleServeMapping {
  origin: string
  httpsPort: number
  mountPath: string | null
  target: string
  kind: 'proxy' | 'path' | 'text' | 'tcp'
  /** TCP connectivity to a loopback target; null for files/text/nonlocal targets. */
  listening: boolean | null
}

/** Payload shape for events delivered on a subscribed stream. */
export interface StreamFrame<P = unknown> {
  id: string
  name: StreamName
  payload: P
}

/**
 * One payload for several subscriptions on the same stream, sent over IPC once
 * instead of once per subscriber; the preload fans it out as {@link StreamFrame}s.
 */
export interface StreamBatchFrame<P = unknown> {
  ids: string[]
  name: StreamName
  payload: P
}
