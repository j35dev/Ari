import type { AgentEvent } from '@ari/contracts/agent-event'
import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import type { SlashCommand } from '@ari/contracts/slash-commands'
import type { Detection } from './types'

/** Supported by Ari's transport, not merely by the provider's native CLI. */
export interface ProviderCapabilities {
  steering: 'live' | 'follow-up' | false | 'unknown'
  liveResponses: 'approvals' | 'approvals-and-input' | false | 'unknown'
  responsesAfterReconnect: boolean | 'unknown'
  nativeChildren: {
    visibility: 'lifecycle' | 'full' | false | 'unknown'
    inspect: boolean | 'unknown'
    message: boolean | 'unknown'
    stop: boolean | 'unknown'
    approvals: boolean | 'unknown'
  }
  nativeFork: boolean | 'unknown'
  nativeHandoff: boolean | 'unknown'
  processContinuity: 'between-turns' | 'turn-only' | 'unknown'
  terminalStatus: 'explicit' | 'inferred' | 'unknown'
}

/** Missing declarations never enable a control. Unknown requires discovery. */
export const UNKNOWN_PROVIDER_CAPABILITIES: Readonly<ProviderCapabilities> = Object.freeze({
  steering: 'unknown',
  liveResponses: 'unknown',
  responsesAfterReconnect: false,
  nativeChildren: Object.freeze({
    visibility: 'unknown',
    inspect: false,
    message: false,
    stop: false,
    approvals: false,
  }),
  nativeFork: false,
  nativeHandoff: false,
  processContinuity: 'unknown',
  terminalStatus: 'unknown',
})

/** A one-shot adapter has no writable controls or process continuity. */
export const ONE_SHOT_PROVIDER_CAPABILITIES: Readonly<ProviderCapabilities> = Object.freeze({
  ...UNKNOWN_PROVIDER_CAPABILITIES,
  steering: false,
  liveResponses: false,
  nativeChildren: Object.freeze({
    ...UNKNOWN_PROVIDER_CAPABILITIES.nativeChildren,
    visibility: false,
  }),
  processContinuity: 'turn-only',
  terminalStatus: 'inferred',
})

/** Read the created adapter for the actual transport; drivers may fall back. */
export function getProviderCapabilities(
  provider: Pick<ProviderAdapter | Driver, 'capabilities'>,
): ProviderCapabilities {
  const capabilities = provider.capabilities?.() ?? UNKNOWN_PROVIDER_CAPABILITIES
  return { ...capabilities, nativeChildren: { ...capabilities.nativeChildren } }
}

/** One staged image handed to an adapter; `path` is null when unresolvable. */
export interface SessionAttachment {
  id: string
  name: string
  mimeType: string
  path: string | null
}

/**
 * An MCP server the host wants this session to have, in no provider's own
 * shape. Values are final: any secret is already in `env` or `headers`, so
 * this must never be logged or written to disk.
 */
export type SessionMcpServer =
  | { kind: 'stdio'; name: string; command: string; args: string[]; env: Record<string, string> }
  | { kind: 'http'; name: string; url: string; headers: Record<string, string> }

/** A tool an agent is about to use, by the provider's own name for it. */
export interface ToolGuardCall {
  tool: string
  input: unknown
  /**
   * What will read the command, when the tool's name does not say so. The same
   * text can be harmless in one shell and not in another; `unknown` asks for a
   * command that is safe in all of them.
   */
  shell?: 'posix' | 'powershell' | 'cmd' | 'unknown'
}
/**
 * Decides a tool call before it runs: null lets it go on to the provider's
 * usual permission flow, a string blocks it and is the reason the agent reads.
 */
export type ToolGuard = (call: ToolGuardCall) => string | null

/** One turn of work handed to a provider adapter. */
export interface AdapterSession {
  /** Ari-side session id (journal owner). */
  sessionId: string
  workspacePath: string
  /** Complete per-session process environment; never mutate process.env. */
  runtimeEnv?: Record<string, string | undefined>
  prompt: string
  /** Hidden conversation history inside prompt; argv fallbacks may trim only this portion. */
  handoff?: string
  modelId: string | null
  permissionMode: PermissionMode
  /**
   * Thought/reasoning level id advertised by the harness, when the user
   * picked one. Absent/null leaves the agent's own default.
   */
  effort?: string | null
  /** A faster speed this model offers; absent/null is the provider's standard speed. */
  speed?: string | null
  /** Provider-native session id to resume, when continuing a thread. */
  resumeOf: string | null
  /**
   * What the host application wants the agent to know about its environment.
   * Only passed to drivers that declare {@link Driver.systemInstructions}:
   * they deliver it through the provider's system channel, where it reads as
   * configuration rather than as text of unknown origin inside the user's
   * message. One line, no line breaks.
   */
  instructions?: string | null
  /**
   * Staged images for this turn. Transports with an image channel send the
   * bytes; one-shot CLIs reference the staged files in text instead. Absent
   * (or empty) when the turn carries none.
   */
  attachments?: SessionAttachment[]
  /**
   * Set when this turn is a slash command the provider runs through its own
   * method instead of as prompt text (a `run: 'rpc'` entry). `prompt` still
   * holds the command as typed. Drivers without such methods never get one.
   */
  command?: { name: string; args: string }
  /**
   * Extra MCP servers for this session, on top of the host's own. The host's
   * per-driver `mcpServers` option reads them here and hands them over in the
   * shape that transport takes; a transport with no MCP channel ignores them.
   */
  mcpServers?: SessionMcpServer[]
  /**
   * Asked about every tool call, whatever the permission mode. A driver that
   * declares {@link Driver.toolGuard} must fail the turn rather than run it on a
   * transport that cannot ask.
   */
  toolGuard?: ToolGuard
}

/** Where a driver looks for a session's slash commands before a turn has run. */
export interface CommandListRequest {
  sessionId: string
  workspacePath: string
  runtimeEnv?: Record<string, string | undefined>
}

/** What became of a steering message; see {@link ProviderAdapter.steer}. */
export type SteerOutcome = boolean | 'pending'

export interface ProviderAdapter {
  capabilities?(): Readonly<ProviderCapabilities>
  start(): AsyncIterable<AgentEvent>
  /** Stops the turn. `keepWorkers` asks to leave its background agents running. */
  interrupt(stop?: { keepWorkers?: boolean }): void
  /** Whether the last Stop left background agents running, as asked. */
  keptWorkersOnStop?(): boolean
  dispose(): Promise<void>
  /**
   * After dispose: whether the agent's process was kept for the session's
   * next turn, so sub-agents and shells it runs in the background live on.
   * Absent or false means they ended with the turn.
   */
  keepsBackgroundWork?(): boolean
  /** This turn reused the process and native tasks of the preceding turn. */
  continuesBackgroundWork?(): boolean
  /**
   * Answers a pending in-band approval request (M16.8). Optional: one-shot
   * CLIs without an approval channel cannot act on decisions.
   */
  respondApproval?(approvalId: string, decision: AdapterApprovalDecision): void
  /**
   * Steers a running turn with an additional user message mid-flight
   * (M17.1). Optional: transports without a writable control channel
   * cannot accept steering.
   *
   * Resolves true when the adapter confirms acceptance — inside the running
   * turn or as a prompt chained onto it. This is not proof of consumption or
   * completed effects. False means confirmed refusal or no submission (missing
   * channel, unavailable stdin); the caller may keep the message queued.
   * Throws/rejects when submission may have happened but its acknowledgement
   * is unavailable. Preserve that uncertain outcome; do not automatically
   * resubmit it or turn a steering error into a terminal stream error.
   *
   * With a `messageId` an adapter that can see when the agent reads the message
   * answers `pending` instead of true, and then reports `message-read` or
   * `message-dropped` in its stream before `done`. Messages must reach the
   * agent in the order of the calls.
   *
   * `attachments` are the message's staged images. A transport with an image
   * channel sends the bytes; the others name the staged files in the text.
   */
  steer?(
    text: string,
    attachments?: readonly SessionAttachment[],
    messageId?: string,
  ): SteerOutcome | Promise<SteerOutcome>
  /**
   * Takes back a `pending` message. Resolves true only when the agent will
   * never read it; nothing more is then reported about it.
   */
  withdraw?(messageId: string): Promise<boolean>
  /**
   * Answers a pending `input-requested` question. Optional: one-shot CLIs
   * without an input channel cannot act on the answer.
   */
  respondInput?(inputId: string, value: string): void
}

/**
 * Decision vocabulary shared with the `approval.respond` command contract.
 *
 * The string form is the coarse intent vocabulary, kept while adapters
 * migrate. `{ optionId }` names the exact option the provider offered, which
 * is the only form that can distinguish two options of one kind — Codex
 * advertises both a session-scoped and a prefix-scoped persistent grant as
 * `allow_always`, and picking between them by kind is a guess.
 */
export type AdapterApprovalDecision = 'allow' | 'deny' | 'always-allow' | { optionId: string }

export interface Driver {
  kind: DriverKind
  /** A parked native process should keep its transport on the next turn. */
  hasLiveSession?(sessionId: string): boolean
  /** Preflight discovery may be unknown until create selects a transport. */
  capabilities?(): Readonly<ProviderCapabilities>
  /** True when {@link AdapterSession.instructions} reaches the provider's system prompt. */
  systemInstructions?: boolean
  /**
   * How far this driver honours {@link AdapterSession.toolGuard}. `enforced`
   * means no call runs without it; `partial` means the provider can still run
   * some calls without asking. Absent when it cannot ask at all.
   */
  toolGuard?: 'enforced' | 'partial'
  create(session: AdapterSession): Promise<ProviderAdapter>
  /**
   * The provider's slash commands without starting a model turn. Adapters
   * report later changes as `commands` events. Absent when the provider only
   * advertises them inside a running session.
   */
  listCommands?(request: CommandListRequest): Promise<SlashCommand[]>
}

export type { Detection }
