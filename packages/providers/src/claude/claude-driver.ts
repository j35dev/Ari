import type {
  CanUseTool,
  ElicitationResult,
  Options,
  PermissionResult,
  Query,
  SDKMessage,
  SDKUserMessage,
} from '@anthropic-ai/claude-agent-sdk'
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { createLogger } from '@ari/shared/logger'
import type {
  AdapterApprovalDecision,
  AdapterSession,
  CommandListRequest,
  Driver,
  ProviderAdapter,
  ToolGuard,
} from '../driver'
import { ONE_SHOT_PROVIDER_CAPABILITIES } from '../driver'
import { ConversationMissingError, saysConversationMissing } from '../missing-conversation'
import { loadImageData, missingImagesNote, stagedImagesOf } from '../attachments'
import { teardownChild } from '../teardown'
import { parseAskUserQuestions, encodeQuestionnaire, replyAskUser } from '../acp/client-requests'
import { parsePlanExit, replyPlanExit } from '../acp/client-requests'
import { parseElicitationForm, replyElicitation } from '../acp/client-requests'
import { ACP_PROVIDER_DEFAULT_EFFORT } from '../acp/thought'
import { resolveOfferedModel } from '../catalogs'
import { AsyncQueue } from './async-queue'
import { ClaudeBackgroundTasks } from './background-tasks'
import { CLAUDE_APPROVAL_OPTIONS, ClaudeMessageMapper, type NativeLine } from './mapper'
import { claudeSdkExecutable } from './executable'
import { claudeSessionPool, type ClaudeSessionPool } from './session-pool'
import type { ClaudeSessionProcess } from './session'
import { LATE_READ_MS, SteeredMessages } from './steered'
import type { SlashCommand } from '@ari/contracts/slash-commands'
import { claudeSlashCommands } from '../slash-commands'
import { discoverExtensions } from '../extensions/inventory'
import { realDetectEnvironment } from '../types'

// Retain the old transport for explicit rollback and the JSONL fixture recorder.
export { ClaudeCliDriver, argvSafeText, buildClaudeArgs, buildUserFrame } from './cli-driver'
export { claudeSessionPool, ClaudeSessionPool } from './session-pool'

const log = createLogger('providers:claude-sdk')
const CAPABILITIES = {
  ...ONE_SHOT_PROVIDER_CAPABILITIES,
  steering: 'live',
  liveResponses: 'approvals-and-input',
  nativeChildren: {
    ...ONE_SHOT_PROVIDER_CAPABILITIES.nativeChildren,
    visibility: 'lifecycle',
    approvals: true,
  },
  processContinuity: 'between-turns',
  terminalStatus: 'explicit',
} as const

/** Small SDK seam: test streams need not implement unrelated query control methods. */
export type ClaudeQuery = AsyncIterable<SDKMessage> &
  Pick<Query, 'interrupt' | 'close'> & {
    /** Present on the SDK's query, missing from its published types. */
    cancelAsyncMessage?: (uuid: string) => Promise<boolean>
  } & Partial<
    Pick<
      Query,
      | 'initializationResult'
      | 'supportedCommands'
      | 'setModel'
      | 'stopTask'
      | 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET'
    >
  >
export type ClaudeMcpServers = NonNullable<Options['mcpServers']>
export interface ClaudeDriverOptions {
  /** Roll back only failures before any prompt is submitted. */
  fallback?: Driver
  pool?: ClaudeSessionPool | null
  query?: (input: { prompt: AsyncIterable<SDKUserMessage>; options: Options }) => ClaudeQuery
  mcpServers?: (session: AdapterSession) => ClaudeMcpServers
  onAuthRequired?: (wall: {
    label: string
    logins: {
      methodId: string
      name: string
      description: string
      command: string
      args: string[]
    }[]
  }) => void
}

function sdkMode(mode: AdapterSession['permissionMode']): NonNullable<Options['permissionMode']> {
  return mode === 'full' ? 'bypassPermissions' : mode === 'allow-edits' ? 'acceptEdits' : 'default'
}

export function buildClaudeOptions(session: AdapterSession, binaryPath: string): Options {
  return {
    cwd: session.workspacePath,
    pathToClaudeCodeExecutable: claudeSdkExecutable(binaryPath),
    ...(session.modelId && session.modelId !== 'default' ? { model: session.modelId } : {}),
    // The installed harness/catalog owns supported effort values, including newer levels.
    ...(session.effort && session.effort !== ACP_PROVIDER_DEFAULT_EFFORT
      ? { effort: session.effort as Options['effort'] }
      : {}),
    // Session-scoped: the user's own settings files are never written.
    ...(session.speed === 'fast' ? { settings: { fastMode: true } } : {}),
    ...(session.resumeOf ? { resume: session.resumeOf } : {}),
    systemPrompt: {
      type: 'preset',
      preset: 'claude_code',
      ...(session.instructions ? { append: session.instructions } : {}),
    },
    settingSources: ['user', 'project', 'local'],
    permissionMode: sdkMode(session.permissionMode),
    ...(session.permissionMode === 'full' ? { allowDangerouslySkipPermissions: true } : {}),
    includePartialMessages: true,
    // Subagent prose is journaled into the subagent's own transcript, never the parent's.
    forwardSubagentText: true,
    // Ari stops background agents itself (`stopTask`). Without saying so, Claude
    // ends all of them whenever a reply is interrupted.
    perTaskStopAffordance: true,
    // Repeats each message as Claude reads it, which is how Ari knows it did.
    extraArgs: { 'replay-user-messages': null },
    env: session.runtimeEnv ?? { ...process.env },
    ...(session.toolGuard ? { hooks: guardHooks(session.toolGuard) } : {}),
  }
}

/**
 * Asks the guard before every tool call, sub-agents' included. A hook decides
 * ahead of the permission mode, so this holds under full access too. `block`
 * keeps a call from running when the hook itself fails, and stops a Claude Code
 * too old to promise that from starting at all.
 */
function guardHooks(guard: ToolGuard): NonNullable<Options['hooks']> {
  return {
    PreToolUse: [
      {
        onFailure: 'block',
        hooks: [
          (input) => {
            if (input.hook_event_name !== 'PreToolUse') return Promise.resolve({})
            const reason = guard({ tool: input.tool_name, input: input.tool_input })
            return Promise.resolve(
              reason === null
                ? {}
                : {
                    hookSpecificOutput: {
                      hookEventName: 'PreToolUse' as const,
                      permissionDecision: 'deny' as const,
                      permissionDecisionReason: reason,
                    },
                  },
            )
          },
        ],
      },
    ],
  }
}

export function buildClaudeUserMessage(
  text: string,
  images: { dataBase64: string; mimeType: string }[] = [],
): SDKUserMessage {
  const content: unknown[] = []
  if (text) content.push({ type: 'text', text })
  for (const image of images) {
    content.push({
      type: 'image',
      source: { type: 'base64', media_type: image.mimeType, data: image.dataBase64 },
    })
  }
  return {
    type: 'user',
    message: { role: 'user', content } as SDKUserMessage['message'],
    parent_tool_use_id: null,
    session_id: '',
    uuid: randomUUID(),
  }
}

/** What the CLI says about why it asks. The SDK passes these on but does not type them. */
interface AskReason {
  decisionReasonType?: string
  matchedAskRule?: unknown
  requiresUserInteraction?: boolean
}
/** Asks someone set up on purpose, which full access does not answer for them. */
const DELIBERATE_ASKS = new Set(['rule', 'hook', 'classifier', 'permissionPromptTool'])

/**
 * Whether full access answers this ask. `bypassPermissions` still asks when
 * Claude's own safety check cannot read a command, such as `cd x; rm -f y/*`,
 * and no "always allow" can settle that check. The user already chose not to be
 * asked; only their own ask rules and hooks still reach them.
 */
function fullAccessAllows(toolName: string, reason: AskReason): boolean {
  return (
    toolName !== 'ExitPlanMode' &&
    toolName !== 'AskUserQuestion' &&
    reason.matchedAskRule === undefined &&
    reason.requiresUserInteraction !== true &&
    !DELIBERATE_ASKS.has(reason.decisionReasonType ?? '')
  )
}

/** How long a message may wait behind other work before Ari says why. */
const WAITING_NOTICE_MS = 8_000

interface PendingPermission {
  toolName: string
  input: Record<string, unknown>
  suggestions: Parameters<CanUseTool>[2]['suggestions']
  /** The background agent asking, when it is not the conversation itself. */
  taskId: string | null
  finish: (result: PermissionResult) => void
}
interface Turn {
  events: AsyncQueue<AgentEvent>
  uuids: Set<string>
  completed: boolean
  interrupted: boolean
  /** Stop ended this reply only; its background agents and shells run on. */
  keptWorkers: boolean
  steered: SteeredMessages
  /** The end of a reply, kept back while a message Claude accepted is unread. */
  heldEnd: { events: AgentEvent[]; timer: ReturnType<typeof setTimeout> | null } | null
  /** Stop is still finding out what became of unread messages. */
  stopping: boolean
}

const FAST_MODE_BLOCKED: Record<string, string> = {
  free: 'this account does not include it',
  extra_usage_disabled: 'usage credits are turned off for this account',
  model_not_allowed: 'it is not allowed for this model',
  not_first_party: 'this provider does not offer it',
  disabled_by_env: 'it is turned off on this computer',
  preference: 'it is turned off for this organization',
  network_error: 'its availability could not be checked',
}

/**
 * Says once, not on every turn, why a turn that asked for fast mode did not get
 * it. Claude Code finishes such a turn at standard speed by itself.
 */
function fastModeNotices(): (line: NativeLine) => AgentEvent[] {
  let said: string | null = null
  const say = (message: string): AgentEvent[] => {
    if (message === said) return []
    said = message
    return [{ type: 'notice', message }]
  }
  return (line) => {
    // "Fast mode disabled · Out of usage credits" arrives as a notification.
    if (line.type === 'system' && line.subtype === 'notification')
      return line.text && /fast mode/i.test(line.text) ? say(line.text) : []
    if (line.type !== 'result') return []
    if (line.fast_mode_state === 'cooldown')
      return say('Fast mode reached its rate limit, so Claude is using standard speed for now.')
    const reason = line.fast_mode_disabled_reason
    if (line.fast_mode_state !== 'off' || reason === 'pending') return []
    const why = reason === undefined ? undefined : FAST_MODE_BLOCKED[reason]
    return say(`Claude used standard speed: fast mode is not available${why ? `, ${why}` : ''}.`)
  }
}

/** Owns one query and reader across results. A turn never awaits query teardown. */
function openClaudeSession(
  session: AdapterSession,
  options: Options,
  createQuery: NonNullable<ClaudeDriverOptions['query']>,
  onAuthRequired?: ClaudeDriverOptions['onAuthRequired'],
): ClaudeSessionProcess {
  const input = new AsyncQueue<SDKUserMessage>()
  const mapper = new ClaudeMessageMapper()
  const tasks = new ClaudeBackgroundTasks()
  const permissions = new Map<string, PendingPermission>()
  const startupEvents: AgentEvent[] = []
  const inputs = new Map<string, { reply: (value: string) => void; cancel: () => void }>()
  const children: ChildProcessWithoutNullStreams[] = []
  const treeKills = new Set<Promise<void>>()
  let active: Turn | null = null
  let stoppingSubagents: 'all' | 'foreground' | null = null
  /** A stopped reply Ari already settled, whose own result is still to come. */
  let stoppedReplyOpen = false
  let closed = false
  let conversationMissing = false
  let sessionRef: string | null = session.resumeOf
  let lastActivity = Date.now()
  let interruptFallback: ReturnType<typeof setTimeout> | null = null
  let waitingNotice: ReturnType<typeof setTimeout> | null = null
  /** A run Claude started by itself is under way. */
  let autonomousRunning = false
  /** The host was last told that such a run is under way. */
  let autonomousTold = false
  let planMode = false
  /** Before the first prompt, a cold start says `init` without any run. */
  let prompted = false
  let reportedBackgroundWork = false
  let streamIsAutonomous = false
  let backgroundHandler: ClaudeSessionProcess['onBackground'] = null
  let endedHandler: ClaudeSessionProcess['onEnded'] = null
  const pendingBackground: AgentEvent[] = []

  const emit = (events: AgentEvent[], turn = active): void => {
    lastActivity = Date.now()
    if (turn) for (const event of events) turn.events.push(event)
    else if (backgroundHandler) backgroundHandler(events)
    else pendingBackground.push(...events)
  }
  const tellAutonomous = (working: boolean): void => {
    if (working === autonomousTold) return
    autonomousTold = working
    emit([{ type: 'between-turns', working }], null)
  }
  const denyPending = (keepWorkers = false): void => {
    for (const pending of [...permissions.values()])
      if (!keepWorkers || pending.taskId === null)
        pending.finish({ behavior: 'deny', message: 'Claude turn ended or was interrupted.' })
    for (const input of [...inputs.values()]) input.cancel()
  }
  function waitForInput<T>(
    event: Extract<AgentEvent, { type: 'input-requested' }>,
    signal: AbortSignal,
    reply: (value: string) => T,
    cancelled: T,
  ): Promise<T> {
    return new Promise<T>((resolve) => {
      const abort = (): void => finish(cancelled)
      const finish = (answer: T): void => {
        if (!inputs.delete(event.inputId)) return
        signal.removeEventListener('abort', abort)
        resolve(answer)
      }
      inputs.set(event.inputId, { reply: (value) => finish(reply(value)), cancel: abort })
      signal.addEventListener('abort', abort, { once: true })
      if (closed || signal.aborted) {
        abort()
        return
      }
      emit([event])
    })
  }
  const clearInterruptFallback = (): void => {
    if (interruptFallback) clearTimeout(interruptFallback)
    interruptFallback = null
  }
  const clearWaitingNotice = (): void => {
    if (waitingNotice) clearTimeout(waitingNotice)
    waitingNotice = null
  }
  const canUseTool: CanUseTool = (toolName, toolInput, callback) => {
    if (closed || callback.signal.aborted)
      return Promise.resolve({ behavior: 'deny', message: 'Claude session closed.' })
    if (session.permissionMode === 'full' && !planMode && fullAccessAllows(toolName, callback))
      return Promise.resolve({ behavior: 'allow', updatedInput: toolInput })
    const id = `claude-${randomUUID()}`
    return new Promise<PermissionResult>((resolve) => {
      const abort = (): void =>
        finish({ behavior: 'deny', message: 'Claude permission request cancelled.' })
      const finish = (result: PermissionResult): void => {
        if (!permissions.delete(id)) return
        callback.signal.removeEventListener('abort', abort)
        resolve(result)
      }
      // A subagent's request stays answerable here, and says whose it is.
      const taskId = tasks.taskIdOf(callback.agentID)
      permissions.set(id, {
        toolName,
        input: toolInput,
        suggestions: callback.suggestions,
        taskId,
        finish,
      })
      callback.signal.addEventListener('abort', abort, { once: true })
      if (callback.signal.aborted) {
        abort()
        return
      }
      if (toolName === 'ExitPlanMode') {
        const planContent =
          typeof toolInput['plan'] === 'string'
            ? toolInput['plan']
            : parsePlanExit(toolInput).planContent
        emit([
          {
            type: 'input-requested',
            inputId: id,
            prompt: 'Approve this plan?',
            choicesJson: encodeQuestionnaire({ kind: 'plan-approval', questions: [], planContent }),
          },
        ])
      } else if (toolName === 'AskUserQuestion') {
        const questions = parseAskUserQuestions(toolInput)
        emit([
          {
            type: 'input-requested',
            inputId: id,
            prompt: questions.map((q) => q.question).join('\n'),
            choicesJson: encodeQuestionnaire({ kind: 'questionnaire', questions }),
          },
        ])
      } else {
        emit([
          {
            type: 'approval-requested',
            approvalId: id,
            toolName,
            summaryJson: JSON.stringify(toolInput),
            // A choice the CLI would not keep is not offered.
            options: CLAUDE_APPROVAL_OPTIONS.filter(
              (option) =>
                option.kind !== 'allow_always' || callback.suppressAlwaysAllowRule !== true,
            ),
            ...(sessionRef ? { providerThreadId: sessionRef } : {}),
            providerItemId: callback.toolUseID,
            ...(taskId ? { taskId } : {}),
          },
        ])
      }
    })
  }

  const runtime = createQuery({
    prompt: input,
    options: {
      ...options,
      canUseTool,
      onElicitation: (request, callback) => {
        const form = parseElicitationForm(request)
        if (form.url) return Promise.resolve({ action: 'cancel' as const })
        return waitForInput<ElicitationResult>(
          {
            type: 'input-requested',
            inputId: `claude-${randomUUID()}`,
            prompt: form.message || form.questions[0]?.question || 'Question',
            choicesJson: encodeQuestionnaire({ kind: 'questionnaire', questions: form.questions }),
          },
          callback.signal,
          (value) => replyElicitation(form.questions, value) as ElicitationResult,
          { action: 'cancel' },
        )
      },
      stderr: (text) => {
        if (session.resumeOf !== null && saysConversationMissing(text)) conversationMissing = true
        log.debug('claude stderr', { text: text.slice(0, 500) })
      },
      // Capture the actual CLI child. Windows kills must reach its tool/MCP descendants
      // before TerminateProcess loses the ancestry needed by taskkill /T.
      spawnClaudeCodeProcess: (spawnOptions) => {
        const isJs = /\.[cm]?js$/i.test(options.pathToClaudeCodeExecutable ?? '')
        const child = spawn(isJs ? process.execPath : spawnOptions.command, spawnOptions.args, {
          cwd: spawnOptions.cwd,
          env: { ...spawnOptions.env, ...(isJs ? { ELECTRON_RUN_AS_NODE: '1' } : {}) },
          stdio: ['pipe', 'pipe', 'pipe'],
          windowsHide: true,
        })
        if (process.platform === 'win32') {
          const kill = child.kill.bind(child)
          child.kill = (signal) => {
            if (child.exitCode !== null || child.signalCode !== null) return false
            if (!child.pid) return kill(signal)
            const killing = new Promise<void>((resolve) => {
              const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
                windowsHide: true,
              })
              killer.once('error', () => {
                kill(signal)
                resolve()
              })
              killer.once('exit', (code) => {
                if (code !== 0) kill(signal)
                resolve()
              })
            })
            treeKills.add(killing)
            void killing.then(() => treeKills.delete(killing))
            return true
          }
        }
        children.push(child)
        return child
      },
    },
  })

  const fastMode = session.speed === 'fast' ? fastModeNotices() : null

  async function pump(): Promise<void> {
    try {
      for await (const message of runtime) {
        const native = message as unknown as NativeLine
        if (
          native.type === 'system' &&
          native.subtype === 'background_tasks_changed' &&
          Array.isArray(native.tasks)
        )
          reportedBackgroundWork = native.tasks.length > 0
        if (native.type === 'system' && native.subtype === 'init')
          sessionRef = native.session_id ?? sessionRef
        if (native.type === 'system' && native.permissionMode)
          planMode = native.permissionMode === 'plan'
        const turn = active
        // Autonomous task notifications and stale results must not settle a newly submitted turn.
        const ids = [
          ...(native.user_message_uuids ?? []),
          ...(native.user_message_uuid ? [native.user_message_uuid] : []),
        ]
        if (ids.length > 0) streamIsAutonomous = !turn || !ids.some((id) => turn.uuids.has(id))
        else if (native.origin) streamIsAutonomous = native.origin.kind !== 'human'
        const otherTurn = !!turn && streamIsAutonomous
        const target = otherTurn ? null : turn
        // A background subagent's own output is not the parent waking up.
        if (
          !target &&
          native.parent_tool_use_id == null &&
          (native.type === 'assistant' ||
            native.type === 'stream_event' ||
            // Each run opens with this, well before its first words.
            (native.type === 'system' &&
              native.subtype === 'init' &&
              prompted &&
              !stoppedReplyOpen))
        )
          autonomousRunning = true
        // The rest of a reply the user stopped is not new work.
        if (autonomousRunning && !target && !stoppedReplyOpen) tellAutonomous(true)
        const background = tasks.observe(native)
        const mapped = mapper.map(message)
        if (mapped.some((event) => event.type === 'error' && event.reason !== undefined))
          conversationMissing = true
        let events = [
          // Claude read nothing in a conversation that is gone.
          ...((conversationMissing
            ? target?.steered.unsent(target.steered.unread)
            : target?.steered.observe(native)) ?? []),
          ...background,
          ...mapped,
        ]
        // A message that kept this reply open has started another one.
        if (
          target?.heldEnd &&
          (target.steered.unread.length === 0 ||
            events.some((event) => event.type === 'message-read'))
        )
          releaseEnd(target)
        if (fastMode && target) events.unshift(...fastMode(native))
        if (target) {
          stoppedReplyOpen = false
          clearWaitingNotice()
        } else if (stoppedReplyOpen && native.parent_tool_use_id == null) {
          // The rest of a reply the user stopped; only its workers still report.
          events = events.filter(
            (event) => event.type === 'background-task' || event.type === 'subagent-activity',
          )
          if (native.type === 'result') stoppedReplyOpen = false
        }
        if (native.type === 'result' && target?.interrupted) {
          for (const event of events) if (event.type === 'done') event.stopReason = 'interrupted'
        }
        if (stoppingSubagents && native.type === 'system' && native.subtype === 'task_started') {
          const late = tasks.interruptSubagents(stoppingSubagents === 'foreground')
          events.push(...late.events)
          for (const taskId of late.nativeIds) {
            void runtime.stopTask?.(taskId).catch((error: unknown) => {
              log.warn('Claude late subagent stop failed', { error: String(error) })
              if (stoppingSubagents !== 'foreground') void shutdown()
            })
          }
        }
        if (
          events.some(
            (event) =>
              event.type === 'error' &&
              /authentication_failed|not logged in|invalid.*(?:token|key)|token.*expired|unauthenticated|authentication.*(?:expired|required)|login required|please.*log.?in|401/i.test(
                event.message,
              ),
          )
        ) {
          onAuthRequired?.({
            label: 'Claude Code',
            logins: [
              {
                methodId: 'claude-login',
                name: 'Claude Code',
                description: 'Sign in with your existing Claude Code account.',
                command: options.pathToClaudeCodeExecutable!,
                args: ['auth', 'login'],
              },
            ],
          })
        }
        const held = native.type === 'result' && target !== null && holdsEnd(target)
        if (held) {
          const end = events.filter((event) => event.type === 'done')
          events = events.filter((event) => event.type !== 'done')
          releaseEnd(target)
          target.heldEnd = {
            events: end,
            timer: target.interrupted
              ? null
              : setTimeout(() => void giveUpUnread(target), LATE_READ_MS),
          }
        }
        emit(events, target)
        // A result ends whichever run is under way: a message Claude reads in
        // the middle of its own run is answered by that same run.
        if (native.type === 'result' && native.parent_tool_use_id == null) {
          autonomousRunning = false
          tellAutonomous(false)
        }
        if (native.type === 'result' && target && !held) finish(target)
      }
      if (!closed && active)
        emit([
          { type: 'error', message: 'Claude SDK stream ended before a result.', rawJson: null },
          { type: 'done', stopReason: 'error' },
        ])
    } catch (error) {
      if (!closed)
        emit([
          { type: 'error', message: `Claude SDK stream failed: ${String(error)}`, rawJson: null },
          { type: 'done', stopReason: 'error' },
        ])
    } finally {
      clearInterruptFallback()
      tellAutonomous(false)
      closed = true
      input.end()
      denyPending()
      active?.events.end()
      active = null
      void shutdown()
      endedHandler?.()
    }
  }
  /** Whether a result is not the end yet: Claude still has a message to start on, or to give back. */
  const holdsEnd = (turn: Turn): boolean =>
    turn.steered.unread.length > 0 && (turn.interrupted ? turn.stopping : true)
  const releaseEnd = (turn: Turn): AgentEvent[] => {
    const events = turn.heldEnd?.events ?? []
    if (turn.heldEnd?.timer) clearTimeout(turn.heldEnd.timer)
    turn.heldEnd = null
    return events
  }
  const finish = (turn: Turn, events: AgentEvent[] = []): void => {
    if (turn.completed) return
    clearInterruptFallback()
    clearWaitingNotice()
    emit(events, turn)
    turn.completed = true
    turn.events.end()
    if (active === turn) active = null
  }
  /** Ends a reply that was held open, once nothing is left to wait for. */
  const finishHeld = (turn: Turn): void => {
    if (turn.heldEnd && !holdsEnd(turn)) finish(turn, releaseEnd(turn))
  }
  /** Takes back messages Claude has not read; whether each was taken back. */
  const cancel = async (turn: Turn, uuids: readonly string[]): Promise<boolean[]> => {
    const cancelled = await Promise.all(
      uuids.map((uuid) =>
        (runtime.cancelAsyncMessage?.(uuid) ?? Promise.resolve(false)).catch((error: unknown) => {
          log.warn('Claude queued input could not be cancelled', { error: String(error) })
          return false
        }),
      ),
    )
    emit(turn.steered.unsent(uuids.filter((_, index) => cancelled[index])), turn)
    return cancelled
  }
  /** Claude accepted a message and then never started on it. */
  const giveUpUnread = async (turn: Turn): Promise<void> => {
    await cancel(turn, turn.steered.unread)
    // Still held: it did not start meanwhile. What could not be taken back has no known fate.
    if (turn.heldEnd) finish(turn, releaseEnd(turn))
  }
  const hasWorkers = (): boolean => tasks.running().length > 0 || reportedBackgroundWork
  /** Ends a stopped reply now and leaves the query to the workers it started. */
  const settleStopped = (turn: Turn, resultOwed: boolean): void => {
    if (closed || active !== turn) return
    clearInterruptFallback()
    clearWaitingNotice()
    emit([{ type: 'done', stopReason: 'interrupted' }], turn)
    turn.completed = true
    turn.events.end()
    active = null
    stoppedReplyOpen = resultOwed
    tellAutonomous(false)
    // Its late output must not be taken for the next message's answer.
    streamIsAutonomous = true
    if (resultOwed) autonomousRunning = true
  }
  let shuttingDown: Promise<void> | null = null
  const shutdown = (): Promise<void> => {
    if (shuttingDown) return shuttingDown
    closed = true
    clearInterruptFallback()
    clearWaitingNotice()
    input.end()
    denyPending()
    if (active) releaseEnd(active)
    active?.events.end()
    active = null
    try {
      runtime.close()
    } catch (error) {
      log.warn('claude query close failed', { error: String(error) })
    }
    shuttingDown = Promise.all(children.map((child) => teardownChild(child))).then(async () => {
      await Promise.all(treeKills)
    })
    return shuttingDown
  }
  const controls = {
    respondApproval: (id: string, decision: AdapterApprovalDecision): void => {
      const pending = permissions.get(id)
      if (!pending) return
      const choice = typeof decision === 'object' ? decision.optionId : decision
      if (choice !== 'allow' && choice !== 'always-allow') {
        pending.finish({ behavior: 'deny', message: 'Denied by user in Ari.' })
        return
      }
      const updates =
        pending.toolName === 'ExitPlanMode'
          ? [
              {
                type: 'setMode' as const,
                mode: sdkMode(session.permissionMode),
                destination: 'session' as const,
              },
            ]
          : choice === 'always-allow'
            ? pending.suggestions?.length
              ? pending.suggestions.map((suggestion) => ({
                  ...suggestion,
                  destination: 'session' as const,
                }))
              : [
                  {
                    type: 'addRules' as const,
                    rules: [{ toolName: pending.toolName }],
                    behavior: 'allow' as const,
                    destination: 'session' as const,
                  },
                ]
            : undefined
      pending.finish({
        behavior: 'allow',
        updatedInput: pending.input,
        ...(updates ? { updatedPermissions: updates } : {}),
      })
    },
    respondInput: (id: string, value: string): void => {
      const input = inputs.get(id)
      if (input) {
        input.reply(value)
        return
      }
      const pending = permissions.get(id)
      if (pending?.toolName === 'ExitPlanMode') {
        const answer = replyPlanExit(value) as { outcome: string; feedback?: string }
        if (answer.outcome === 'approved') controls.respondApproval(id, 'allow')
        else
          pending.finish({
            behavior: 'deny',
            message:
              answer.feedback ??
              (answer.outcome === 'abandoned'
                ? 'The user abandoned this plan.'
                : 'The user requested changes to the plan.'),
            ...(answer.outcome === 'abandoned' ? { interrupt: true } : {}),
          })
        return
      }
      if (pending?.toolName !== 'AskUserQuestion') return
      const answer = replyAskUser(parseAskUserQuestions(pending.input), value) as {
        answers: Record<string, unknown>
      }
      pending.finish({
        behavior: 'allow',
        updatedInput: {
          ...pending.input,
          answers: Object.fromEntries(
            Object.entries(answer.answers).map(([question, value]) => [
              question,
              Array.isArray(value) ? value.join(', ') : value,
            ]),
          ),
        },
      })
    },
  }
  const ready = (async () => {
    const initialization = await runtime.initializationResult?.()
    if (session.modelId && session.modelId !== 'default' && initialization?.models?.length) {
      const offered = resolveOfferedModel(
        session.modelId,
        initialization.models.map((model) => ({
          id: model.value,
          label: model.displayName,
          aliases: model.resolvedModel ? [model.resolvedModel] : [],
        })),
      )
      if (offered !== session.modelId) {
        if (!runtime.setModel) throw new Error('Claude SDK cannot apply the requested model')
        await runtime.setModel(offered ?? undefined)
      }
      if (offered === null) {
        const fallback =
          initialization.models.find((model) => model.value === 'default')?.resolvedModel ??
          'the CLI default model'
        startupEvents.push({
          type: 'notice',
          message: `"${session.modelId}" is not offered by this agent, so this turn ran on ${fallback}.`,
        })
      }
    }
    if (session.resumeOf && runtime.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET) {
      const usage = await runtime.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({
        skipBehaviors: true,
      })
      mapper.seedUsage(usage.session.total_cost_usd, usage.session.model_usage)
    }
  })()
  // The driver awaits readiness before submitting prompt bytes; keep rejection handled
  // while the stream pump is still reporting the same startup failure.
  void ready.catch(() => undefined)
  // The composer's "/" menu: the session's commands, refreshed by `commands_changed`.
  void ready
    .then(async () => {
      const commands = await runtime.supportedCommands?.()
      if (commands && !closed) emit([mapper.commandsEvent(commands)])
    })
    .catch((error: unknown) =>
      log.debug('Claude command list unavailable', { error: String(error) }),
    )
  const ended = pump().catch((error: unknown) =>
    log.warn('claude query cleanup failed', { error: String(error) }),
  )
  return {
    transport: 'sdk',
    ready,
    lostConversation: async () => {
      // The CLI says why on its way out, just behind the handshake it broke off.
      if (!conversationMissing)
        await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 1_000))])
      return conversationMissing
    },
    ...controls,
    get closed() {
      return closed
    },
    get sessionRef() {
      return sessionRef
    },
    get lastActivity() {
      return lastActivity
    },
    get hasRunningTasks() {
      return (
        tasks.running().length > 0 ||
        permissions.size > 0 ||
        inputs.size > 0 ||
        autonomousRunning ||
        reportedBackgroundWork
      )
    },
    get hasPendingResponses() {
      return permissions.size > 0 || inputs.size > 0
    },
    get onBackground() {
      return backgroundHandler
    },
    set onBackground(handler) {
      backgroundHandler = handler
      if (handler && pendingBackground.length > 0) handler(pendingBackground.splice(0))
    },
    get onEnded() {
      return endedHandler
    },
    set onEnded(handler) {
      endedHandler = handler
    },
    shutdown,
    stopSubagents: () => {
      if (closed) return 0
      const stopped = tasks.interruptSubagents()
      emit(stopped.events)
      for (const taskId of stopped.nativeIds) {
        void runtime
          .stopTask?.(taskId)
          .catch((error: unknown) =>
            log.warn('Claude subagent stop failed', { error: String(error) }),
          )
      }
      return stopped.events.length
    },
    beginTurn: (prompt, park, continuing = false) => {
      if (closed || active) throw new Error('Claude query is unavailable for a new turn')
      const turn: Turn = {
        events: new AsyncQueue(),
        uuids: new Set(),
        completed: false,
        interrupted: false,
        keptWorkers: false,
        steered: new SteeredMessages(),
        heldEnd: null,
        stopping: false,
      }
      active = turn
      prompted = true
      stoppingSubagents = null
      streamIsAutonomous = autonomousRunning
      // The background handler stays: what Claude was already doing goes on
      // beside this turn, and must be seen while it does.
      endedHandler = null
      for (const task of tasks.running()) turn.events.push(task)
      for (const event of startupEvents.splice(0)) turn.events.push(event)
      if (sessionRef) turn.events.push({ type: 'session-ref', ref: sessionRef })
      // A resumed CLI can replay a pending question before the first prompt.
      // Surface those callbacks immediately once the host has its turn adapter.
      for (const event of pendingBackground.splice(0)) {
        if (event.type === 'approval-requested') {
          if (permissions.has(event.approvalId)) turn.events.push(event)
        } else if (event.type === 'input-requested') {
          if (permissions.has(event.inputId) || inputs.has(event.inputId)) turn.events.push(event)
        } else if (event.type !== 'session-ref') pendingBackground.push(event)
      }
      const submit = (message: SDKUserMessage): boolean => {
        if (message.uuid) turn.uuids.add(message.uuid)
        return input.push(message)
      }
      if (prompt) submit(prompt as SDKUserMessage)
      // Claude reads this only between steps of what it is already doing, and
      // one long command can hold that up for minutes.
      if (prompt && autonomousRunning)
        waitingNotice = setTimeout(() => {
          waitingNotice = null
          if (active === turn && !turn.interrupted)
            emit(
              [
                {
                  type: 'notice',
                  message:
                    'Still busy with an earlier step. Your message is waiting and gets read next.',
                },
              ],
              turn,
            )
        }, WAITING_NOTICE_MS)
      let parked = false
      return {
        ...controls,
        capabilities: () => ({
          ...CAPABILITIES,
          processContinuity: park ? 'between-turns' : 'turn-only',
        }),
        start: () => turn.events,
        continuesBackgroundWork: () => continuing,
        keepsBackgroundWork: () => parked,
        keptWorkersOnStop: () => turn.keptWorkers,
        steer: async (text, attachments = [], messageId) => {
          if (active !== turn || turn.interrupted || (!text && attachments.length === 0))
            return false
          const { loaded, missing } = await loadImageData([...attachments])
          if (active !== turn || turn.interrupted) return false
          const message = buildClaudeUserMessage(text + missingImagesNote(missing), loaded)
          if (!submit(message)) return false
          turn.steered.add(message.uuid!, messageId)
          return messageId === undefined ? true : 'pending'
        },
        withdraw: async (messageId) => {
          const uuid = turn.steered.uuidOf(messageId)
          if (uuid === undefined || closed) return false
          const cancelled = (await runtime.cancelAsyncMessage?.(uuid)) === true
          if (cancelled) turn.steered.unsent([uuid])
          finishHeld(turn)
          return cancelled
        },
        interrupt: (stop) => {
          if (active !== turn || turn.interrupted) return
          turn.interrupted = true
          turn.stopping = true
          if (turn.heldEnd?.timer) clearTimeout(turn.heldEnd.timer)
          clearWaitingNotice()
          // A second Stop while the last one is still unanswered means the CLI
          // hangs; closing it is then the only way to give the chat back.
          const keepWorkers = stop?.keepWorkers === true && !stoppedReplyOpen
          turn.keptWorkers = keepWorkers
          stoppingSubagents = keepWorkers ? 'foreground' : 'all'
          denyPending(keepWorkers)
          const subagents = tasks.interruptSubagents(keepWorkers)
          emit(subagents.events, turn)
          for (const taskId of subagents.nativeIds) {
            void runtime.stopTask?.(taskId).catch((error: unknown) => {
              // The interrupt itself ends a foreground agent, often before this.
              if (keepWorkers) {
                log.debug('Claude foreground agent already stopped', { error: String(error) })
                return
              }
              log.warn('Claude subagent stop failed; closing its query', { error: String(error) })
              emit([{ type: 'done', stopReason: 'interrupted' }], turn)
              turn.events.end()
              void shutdown()
            })
          }
          // A crashed/hung CLI can acknowledge interrupt without delivering result.
          // Wake the turn before cleanup; quit must never wait forever on that stream.
          interruptFallback = setTimeout(() => {
            interruptFallback = null
            if (active !== turn || turn.completed) return
            // Killing a slow command can take longer than this. Closing the
            // query would take every background agent down with it.
            if (keepWorkers && hasWorkers()) {
              settleStopped(turn, true)
              return
            }
            emit([{ type: 'done', stopReason: 'interrupted' }], turn)
            turn.events.end()
            active = null
            void shutdown()
          }, 2_000)
          void runtime
            .interrupt()
            .then(async (receipt) => {
              const queued = receipt?.still_queued.filter((id) => turn.uuids.has(id))
              // One sent just before Stop can reach Claude just after it, too
              // late for the receipt to name, and would start a reply of its own.
              const left = [...new Set([...(queued ?? []), ...turn.steered.unread])]
              if (!(queued ? left.length > 0 : turn.uuids.size > 1)) {
                turn.stopping = false
                finishHeld(turn)
                return
              }
              if (queued && runtime.cancelAsyncMessage) {
                const cancelled = await cancel(turn, left)
                if (keepWorkers && (cancelled.every(Boolean) || hasWorkers())) {
                  turn.stopping = false
                  // The prompt never started, so no result will answer for it.
                  const prompt = left.indexOf([...turn.uuids][0]!)
                  if (cancelled[prompt]) settleStopped(turn, autonomousRunning)
                  else finishHeld(turn)
                  return
                }
              }
              // Closing this query is the only other way to keep input it
              // already accepted from running after Stop.
              emit(turn.steered.unsent(queued ?? []), turn)
              emit([{ type: 'done', stopReason: 'interrupted' }], turn)
              turn.events.end()
              void shutdown()
            })
            .catch((error: unknown) => {
              emit(
                [
                  {
                    type: 'error',
                    message: `Claude interrupt failed: ${String(error)}`,
                    rawJson: null,
                  },
                  { type: 'done', stopReason: 'error' },
                ],
                turn,
              )
              turn.events.end()
              void shutdown()
            })
        },
        dispose: async () => {
          if (turn.completed && !closed && park?.()) {
            parked = true
            return
          }
          await shutdown()
        },
      }
    },
  }
}

export class ClaudeDriver implements Driver {
  readonly kind = 'claude' as const
  readonly systemInstructions = true
  readonly toolGuard = 'enforced' as const
  constructor(
    private readonly binaryPath: string,
    private readonly options: ClaudeDriverOptions = {},
  ) {}
  capabilities() {
    return {
      ...CAPABILITIES,
      processContinuity: this.options.pool === null ? 'turn-only' : 'between-turns',
    } as const
  }
  hasLiveSession(sessionId: string): boolean {
    return (
      (this.options.pool === undefined ? claudeSessionPool : this.options.pool)?.hasTransport(
        sessionId,
        'sdk',
      ) ?? false
    )
  }
  async create(session: AdapterSession): Promise<ProviderAdapter> {
    // The compatibility transports cannot ask about a call before it runs.
    if (session.toolGuard) return this.createSdk(session)
    if (
      !this.hasLiveSession(session.sessionId) &&
      this.options.fallback?.hasLiveSession?.(session.sessionId)
    )
      return this.options.fallback.create(session)
    try {
      return await this.createSdk(session)
    } catch (error) {
      if (
        !this.options.fallback ||
        error instanceof ConversationMissingError ||
        /authentication|log.?in|sign.?in|credential|token.*expired/i.test(String(error))
      )
        throw error
      log.warn(
        'Claude SDK startup failed before prompt submission; using compatibility transport',
        { error: String(error) },
      )
      return this.options.fallback.create(session)
    }
  }
  /** Asks a control-only query for the commands; no prompt, no model tokens. */
  async listCommands(request: CommandListRequest): Promise<SlashCommand[]> {
    const env = request.runtimeEnv ?? { ...process.env }
    const [commands, inventory] = await Promise.all([
      withClaudeQuery(this.binaryPath, request.workspacePath, env, (runtime) =>
        runtime.supportedCommands(),
      ),
      discoverExtensions({
        provider: 'claude',
        workspacePath: request.workspacePath,
        env: { ...realDetectEnvironment(), vars: env },
      }).catch(() => ({ records: [] })),
    ])
    const skills = inventory.records
      .filter((record) => record.kind === 'skill')
      .map((record) => record.name)
    return claudeSlashCommands(commands, { skills })
  }

  private async createSdk(session: AdapterSession): Promise<ProviderAdapter> {
    const pool = this.options.pool === undefined ? claudeSessionPool : this.options.pool
    const options = buildClaudeOptions(session, this.binaryPath)
    const mcpServers = this.options.mcpServers?.(session)
    const key = JSON.stringify([
      'sdk',
      this.binaryPath,
      session.workspacePath,
      session.modelId,
      session.effort ?? null,
      session.speed ?? null,
      session.permissionMode,
      session.instructions ?? null,
      session.runtimeEnv ?? null,
      mcpServers ?? null,
      session.toolGuard !== undefined,
    ])
    const reused = pool?.take(session.sessionId, key, session.resumeOf) ?? null
    const { loaded, missing } = await loadImageData(stagedImagesOf(session))
    const process =
      reused ??
      openClaudeSession(
        session,
        { ...options, ...(mcpServers ? { mcpServers } : {}) },
        this.options.query ?? (await import('@anthropic-ai/claude-agent-sdk')).query,
        this.options.onAuthRequired
          ? (wall) =>
              this.options.onAuthRequired?.({
                ...wall,
                logins: wall.logins.map((login) => ({ ...login, command: this.binaryPath })),
              })
          : undefined,
      )
    try {
      await process.ready
      return process.beginTurn(
        buildClaudeUserMessage(session.prompt + missingImagesNote(missing), loaded),
        pool ? () => pool.put(session.sessionId, key, process) : undefined,
        reused !== null,
      )
    } catch (error) {
      const missing =
        session.resumeOf !== null && reused === null && (await process.lostConversation?.())
      await process.shutdown()
      if (missing) throw new ConversationMissingError(session.resumeOf!)
      throw error
    }
  }
}

/**
 * One short completion for Ari's own housekeeping (session titles): a single
 * turn with no tools, MCP servers, settings files or saved session, so the
 * user's hooks, CLAUDE.md and history never see it. Resolves the reply text;
 * rejects on failure or after `timeoutMs`.
 */
export async function claudeOneShot(
  binaryPath: string,
  request: {
    system: string
    prompt: string
    model: string
    cwd: string
    env: Record<string, string | undefined>
    timeoutMs?: number
  },
): Promise<string> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  const abortController = new AbortController()
  const timer = setTimeout(() => abortController.abort(), request.timeoutMs ?? 30_000)
  try {
    const run = query({
      prompt: request.prompt,
      options: {
        cwd: request.cwd,
        pathToClaudeCodeExecutable: claudeSdkExecutable(binaryPath),
        model: request.model,
        systemPrompt: request.system,
        tools: [],
        mcpServers: {},
        strictMcpConfig: true,
        settingSources: [],
        maxTurns: 1,
        persistSession: false,
        env: request.env,
        abortController,
      },
    })
    for await (const message of run) {
      if (message.type !== 'result') continue
      if (message.subtype === 'success' && !message.is_error) return message.result
      throw new Error(`Claude one-shot ended with ${message.subtype}`)
    }
    throw new Error('Claude one-shot ended without a result')
  } finally {
    clearTimeout(timer)
  }
}

/** Read-only SDK control queries: no prompt, no model tokens, no ACP process. */
export async function withClaudeQuery<T>(
  binaryPath: string,
  cwd: string,
  env: Record<string, string | undefined>,
  operation: (runtime: Query) => Promise<T>,
  timeoutMs = 45_000,
): Promise<T> {
  const { query } = await import('@anthropic-ai/claude-agent-sdk')
  let runtime!: Query
  const session: AdapterSession = {
    sessionId: 'claude-probe',
    workspacePath: cwd,
    runtimeEnv: env,
    prompt: '',
    modelId: null,
    permissionMode: 'ask',
    resumeOf: null,
  }
  const process = openClaudeSession(
    session,
    {
      ...buildClaudeOptions(session, binaryPath),
      tools: [],
      strictMcpConfig: true,
      mcpServers: {},
    },
    (input) => {
      runtime = query(input)
      return runtime
    },
  )
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      operation(runtime),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error('Claude SDK probe timed out')), timeoutMs)
      }),
    ])
  } finally {
    clearTimeout(timer)
    await process.shutdown()
  }
}
