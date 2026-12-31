import { z } from 'zod'
import {
  approvalOptionSchema,
  permissionModeSchema,
  sessionStatusSchema,
  timestampSchema,
} from './common'
import {
  backgroundTaskKindSchema,
  backgroundTaskStatusSchema,
  subagentFields,
} from './background-task'
import { slashCommandListSchema } from './slash-commands'

/**
 * Normalized stream events emitted by every provider adapter. Native CLI
 * output is mapped onto this union in `@ari/providers`; the engine and UI
 * never see provider-specific shapes.
 */
const textDeltaSchema = z.object({
  type: z.literal('text-delta'),
  text: z.string(),
  streamId: z.string().optional(),
  replace: z.boolean().optional(),
})
const thinkingDeltaSchema = z.object({
  type: z.literal('thinking-delta'),
  text: z.string(),
  streamId: z.string().optional(),
  replace: z.boolean().optional(),
})
const toolStartedSchema = z.object({
  type: z.literal('tool-started'),
  callId: z.string(),
  name: z.string(),
  argsJson: z.string(),
})
const toolCompletedSchema = z.object({
  type: z.literal('tool-completed'),
  callId: z.string(),
  resultJson: z.string(),
  isError: z.boolean(),
})
const toolProgressSchema = z.object({
  type: z.literal('tool-progress'),
  callId: z.string(),
  resultJson: z.string(),
})

/** What a native sub-agent did; it belongs in the sub-agent's transcript, not the parent's. */
export const subagentActivitySchema = z.discriminatedUnion('type', [
  textDeltaSchema,
  thinkingDeltaSchema,
  toolStartedSchema,
  toolProgressSchema,
  toolCompletedSchema,
])
export type SubagentActivity = z.infer<typeof subagentActivitySchema>

export const agentEventSchema = z.discriminatedUnion('type', [
  textDeltaSchema,
  thinkingDeltaSchema,
  z.object({
    type: z.literal('image-output'),
    dataBase64: z.string().min(1),
    mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/),
    name: z.string().min(1),
  }),
  z.object({
    type: z.literal('image-output-path'),
    path: z.string().min(1),
    mimeType: z.string().regex(/^image\/[a-z0-9.+-]+$/),
    name: z.string().min(1),
  }),
  toolStartedSchema,
  toolProgressSchema,
  toolCompletedSchema,
  /**
   * Output of a native sub-agent (Claude Code's Agent/Task tool), keyed by the
   * background task id of the call that started it. Never parent transcript.
   */
  z.object({
    type: z.literal('subagent-activity'),
    taskId: z.string().min(1),
    event: subagentActivitySchema,
  }),
  z.object({
    type: z.literal('approval-requested'),
    providerThreadId: z.string().optional(),
    providerTurnId: z.string().optional(),
    providerItemId: z.string().optional(),
    /** The native sub-agent that asked, as its background task id; absent for the agent itself. */
    taskId: z.string().min(1).optional(),
    approvalId: z.string(),
    toolName: z.string(),
    summaryJson: z.string(),
    /**
     * The choices the provider offered, in its own order. A provider that
     * advertises only one flavor of each kind still lists them here, so every
     * approval is answered by naming an option rather than by a coarser
     * intent the adapter would have to guess at.
     */
    options: z.array(approvalOptionSchema).default([]),
  }),
  z.object({
    type: z.literal('input-requested'),
    inputId: z.string(),
    prompt: z.string(),
    choicesJson: z.string().nullable(),
  }),
  z.object({
    type: z.literal('session-ref'),
    /** Provider-native session/thread id to resume on later turns. */
    ref: z.string().min(1),
  }),
  /**
   * The user's answer changed how much the session may do unasked — a
   * persistent grant on an approval. The engine stores it on the session so
   * later turns, each a fresh agent process, start in the mode the user chose.
   */
  z.object({ type: z.literal('permission-mode'), mode: permissionModeSchema }),
  z.object({
    type: z.literal('usage'),
    /** Every prompt token the model read, cache hits and cache writes included. */
    inputTokens: z.number().nonnegative(),
    outputTokens: z.number().nonnegative(),
    /** The share of `inputTokens` served from the provider's prompt cache. */
    cachedInputTokens: z.number().nonnegative().optional(),
    costUsd: z.number().nullable(),
  }),
  /**
   * How full the model's context window is after its latest call. A gauge,
   * not a delta: each reading replaces the one before it, where `usage` adds.
   */
  z.object({
    type: z.literal('context-usage'),
    usedTokens: z.number().nonnegative(),
    /** Window size when the provider reports it; null defers to the catalog. */
    windowTokens: z.number().positive().nullable(),
  }),
  /**
   * A sub-agent or background shell the agent's own harness runs, opened,
   * updated or ended. Reported beside the tool events of the call that started
   * it, which still render as before; this only tracks that it runs on.
   */
  z.object({
    type: z.literal('background-task'),
    nativeTaskId: z.string().optional(),
    providerThreadId: z.string().optional(),
    providerTurnId: z.string().optional(),
    providerItemId: z.string().optional(),
    id: z.string().min(1),
    kind: backgroundTaskKindSchema,
    label: z.string(),
    status: backgroundTaskStatusSchema,
    /** Current activity or how it ended; absent keeps the last one. */
    detail: z.string().nullable().optional(),
    ...subagentFields,
  }),
  /**
   * The agent started or finished a run nobody prompted: a finished sub-agent
   * or shell woke it between turns. Live state only, never journaled.
   */
  z.object({ type: z.literal('between-turns'), working: z.boolean() }),
  z.object({ type: z.literal('status'), status: sessionStatusSchema }),
  /** The agent read a steered message, at this point of its reply. */
  z.object({ type: z.literal('message-read'), messageId: z.string() }),
  /**
   * A steered message left the transport. `unsent`: the agent never read it and
   * no longer can. `unknown`: whether it was read cannot be told.
   */
  z.object({
    type: z.literal('message-dropped'),
    messageId: z.string(),
    outcome: z.enum(['unsent', 'unknown']),
  }),
  /**
   * The slash commands the provider offers this session now, replacing any
   * list it reported before (ACP `available_commands_update`, Claude's
   * `commands_changed`). Cached per session for the composer's "/" menu;
   * never journaled.
   */
  z.object({ type: z.literal('commands'), commands: slashCommandListSchema }),
  /**
   * Something the user must know that did not fail the turn — a requested
   * model the harness does not offer, so the reply came from a different one.
   * Distinct from `error` on purpose: `error` settles the turn as failed, and
   * a turn that ran on the wrong model still ran.
   */
  z.object({ type: z.literal('notice'), message: z.string() }),
  z.object({
    type: z.literal('error'),
    message: z.string(),
    rawJson: z.string().nullable(),
    /** The provider no longer has the conversation this turn asked it to resume. */
    reason: z.literal('conversation-missing').optional(),
  }),
  z.object({
    type: z.literal('done'),
    stopReason: z.enum(['completed', 'interrupted', 'error']).optional(),
  }),
])
export type AgentEvent = z.infer<typeof agentEventSchema>

/** A timestamped agent event as delivered over IPC. */
export const timedAgentEventSchema = z.object({
  at: timestampSchema,
  event: agentEventSchema,
})
export type TimedAgentEvent = z.infer<typeof timedAgentEventSchema>
