import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import type { AgentEvent } from '@ari/contracts/agent-event'
import { createLogger } from '@ari/shared/logger'
import { formatUnknownError } from '@ari/shared/result'
import type { SlashCommand } from '@ari/contracts/slash-commands'
import type {
  AdapterApprovalDecision,
  AdapterSession,
  CommandListRequest,
  Driver,
  ProviderAdapter,
} from '../driver'
import { getProviderCapabilities, UNKNOWN_PROVIDER_CAPABILITIES } from '../driver'
import { ConversationMissingError, saysConversationMissing } from '../missing-conversation'
import { AcpAuthRequiredError, AcpConnection, AcpConnectionError } from './connection'
import { acpSessionPool, type AcpSessionPool } from './session-pool'
import type { AcpChildProcess, AcpLaunch, AcpMcpServer } from './connection'
import {
  encodeQuestionnaire,
  isAskUserQuestionMethod,
  isExitPlanModeMethod,
  isQuestionPermission,
  parseAskUserQuestions,
  parseElicitationForm,
  parsePlanExit,
  questionsFromPermission,
  replyAskUser,
  replyAskUserCancelled,
  replyElicitation,
  replyElicitationCancel,
  replyPermissionCancelled,
  replyPermissionChoice,
  replyPlanExit,
} from './client-requests'
import {
  ACP_PROVIDER_DEFAULT_EFFORT,
  findThoughtOption,
  looksLikeThoughtAxis,
  thoughtEffortsFromSession,
} from './thought'
import type { EffortCatalog } from './thought'
import { classifyAgentMode, findModeOption, pickAgentMode } from './modes'
export { pickAgentMode } from './modes'
import {
  loadImageData,
  missingImagesNote,
  stagedImagesOf,
  textWithAttachments,
} from '../attachments'
import type { CatalogModel } from '../catalogs'
import {
  ANTIGRAVITY_MODEL_RESTRICTION,
  antigravityModels,
  antigravitySessionModel,
  isAntigravityGeminiModel,
} from '../antigravity/policy'
import {
  liveCatalogOf,
  resolveOfferedModel,
  setDynamicEfforts,
  setDynamicModels,
} from '../catalogs'
import {
  AcpUpdateFolder,
  configOptionsFromUpdate,
  currentModelId,
  flattenConfigOptionValues,
  stopReasonEvents,
} from './protocol'
import type {
  AcpConfigOption,
  AcpInitializeResult,
  AcpNewSessionResult,
  AcpRequestPermission,
  AcpTerminalLogin,
} from './protocol'

const log = createLogger('providers:acp')

/** Approval vocabulary shared with `approval.respond` commands. */
export type { AdapterApprovalDecision }

/**
 * Reports that the agent refused for want of a login, with whatever logins it
 * advertised. Called at most once per turn, on the handshake or mid-turn, so a
 * host can offer sign-in without parsing error text.
 */
export type AcpAuthRequiredHandler = (wall: { label: string; logins: AcpTerminalLogin[] }) => void

export interface AcpAdapter extends ProviderAdapter {
  /** Answers a pending `session/request_permission` originated approval. */
  respondApproval(approvalId: string, decision: AdapterApprovalDecision): void
  /** Answers a pending `input-requested` question (elicitation, ask-user, plan). */
  respondInput(inputId: string, value: string): void
  /**
   * Thought/reasoning levels the session advertises after the model pick was
   * applied. Effort is per-model on some agents (OpenCode exposes `effort`
   * only for reasoning-capable models), so the host refreshes the kind's
   * live effort catalog from this: the picker re-queries after a model
   * switch instead of trusting the default-model probe forever.
   */
  advertisedEfforts: EffortCatalog
  /**
   * The models this session's agent advertises, in the agent's own vocabulary.
   * The host installs these as the kind's live catalog: discovery from the
   * runtime that actually runs is the only list guaranteed to be accepted.
   */
  advertisedModels: CatalogModel[]
}

/**
 * Connects the ACP agent, opens the session bound to the workspace, applies
 * model + permission-mode config options when the agent advertises them,
 * and returns an adapter whose event stream folds session updates.
 *
 * The prompt is sent on the first `start()` pull; permission requests are
 * bridged to Ari's approval flow and parked until respondApproval arrives
 * (or the turn ends/cancels).
 */
export async function createAcpAdapter(
  launch: AcpLaunch,
  session: AdapterSession,
  spawn?: (childLaunch: AcpLaunch, cwd: string) => AcpChildProcess,
  onAuthRequired?: AcpAuthRequiredHandler,
  mcpServers: AcpMcpServer[] = [],
  sessionMeta: Record<string, unknown> | null = null,
  /** Parks the connection between turns instead of ending it; null ends it. */
  pool: AcpSessionPool | null = null,
): Promise<AcpAdapter> {
  const antigravity = /^antigravity\b/i.test(launch.label)
  if (
    antigravity &&
    session.modelId !== null &&
    session.modelId !== 'default' &&
    !isAntigravityGeminiModel(session.modelId)
  )
    throw new Error(ANTIGRAVITY_MODEL_RESTRICTION)
  const pendingPermissions = new Map<
    string,
    {
      options: AcpRequestPermission['options']
      kind: string | undefined
      resolve: (outcome: unknown) => void
    }
  >()
  const permissionMode = session.permissionMode
  /** The session's mode, or an "always allow" the user gave this kind of tool. */
  const allowsWithoutAsking = (kind: string | undefined): boolean =>
    autoAllows(permissionMode, kind) ||
    (kind !== undefined && ALWAYS_ALLOWED_KINDS.get(session.sessionId)?.has(kind) === true)
  const pendingInputs = new Map<
    string,
    {
      resolve: (outcome: unknown) => void
      toResult: (value: string) => unknown
      cancelResult: unknown
    }
  >()
  let permissionSeq = 0
  let inputSeq = 0

  let folder = new AcpUpdateFolder(Date.now, { preserveStreams: true })
  let nativeChildVisibility: 'lifecycle' | 'unknown' = 'unknown'
  let failed = false
  let disposed = false
  const queue: AgentEvent[] = []
  let notify: (() => void) | null = null
  const push = (events: AgentEvent[]): void => {
    if (events.length === 0) return
    if (events.some((event) => event.type === 'background-task' && event.kind === 'subagent')) {
      nativeChildVisibility = 'lifecycle'
    }
    queue.push(...events)
    notify?.()
    notify = null
  }

  const parkInput = (
    prompt: string,
    choicesJson: string,
    toResult: (value: string) => unknown,
    cancelResult: unknown,
  ): Promise<unknown> => {
    return new Promise((resolve) => {
      const inputId = `acp-in-${++inputSeq}`
      pendingInputs.set(inputId, { resolve, toResult, cancelResult })
      push([{ type: 'input-requested', inputId, prompt, choicesJson }])
    })
  }

  const onRequestPermission = (request: AcpRequestPermission): Promise<unknown> => {
    request = {
      ...request,
      toolCall: { ...folder.pendingToolCall(request.toolCall?.toolCallId), ...request.toolCall },
    }
    if (isQuestionPermission(request.options)) {
      const title = request.toolCall?.title ?? request.toolCall?.kind ?? 'Choose an option'
      const questions = questionsFromPermission(title, request.options)
      return parkInput(
        title,
        encodeQuestionnaire({ kind: 'questionnaire', questions }),
        (value) => replyPermissionChoice(request.options, value),
        replyPermissionCancelled(),
      )
    }
    // Agents keep their own default when the mode selector was absent or
    // unmapped, and some ask regardless — a Full-auto turn must not park those
    // on the user. Answer inline with the agent's own allow option, mirroring
    // respondApproval's allow preference; an agent that offers no allow option
    // gets the same cancelled outcome a dismissal produces.
    if (allowsWithoutAsking(request.toolCall?.kind)) {
      const optionId = optionFor(request.options, ['allow_once', 'allow_always'])
      log.debug('acp: auto-approved by permission mode', {
        mode: permissionMode,
        kind: request.toolCall?.kind,
      })
      return Promise.resolve(
        optionId !== undefined
          ? { outcome: { outcome: 'selected', optionId } }
          : { outcome: { outcome: 'cancelled' } },
      )
    }
    return new Promise((resolve) => {
      const approvalId = `acp-perm-${++permissionSeq}`
      pendingPermissions.set(approvalId, {
        options: request.options,
        kind: request.toolCall?.kind,
        resolve,
      })
      push([
        {
          type: 'approval-requested',
          approvalId,
          toolName: request.toolCall?.title ?? request.toolCall?.kind ?? 'tool',
          summaryJson: JSON.stringify({
            kind: request.toolCall?.kind ?? null,
            rawInput: request.toolCall?.rawInput ?? null,
            locations: request.toolCall?.locations ?? [],
            // Still read by ApprovalCard's always-allow probe; the structured
            // `options` below is the contract that replaces it.
            options: request.options ?? [],
          }),
          options: approvalOptions(request.options),
        },
      ])
    })
  }

  const onClientRequest = (method: string, params: unknown): Promise<unknown> => {
    if (isAskUserQuestionMethod(method)) {
      const questions = parseAskUserQuestions(params)
      const prompt = questions[0]?.question ?? 'Question'
      return parkInput(
        questions.length > 1 ? `${questions.length} questions` : prompt,
        encodeQuestionnaire({ kind: 'questionnaire', questions }),
        (value) => replyAskUser(questions, value),
        replyAskUserCancelled(),
      )
    }
    if (isExitPlanModeMethod(method)) {
      const plan = parsePlanExit(params)
      return parkInput(
        'Approve this plan?',
        encodeQuestionnaire({
          kind: 'plan-approval',
          questions: [],
          ...(plan.planContent.length > 0 ? { planContent: plan.planContent } : {}),
        }),
        replyPlanExit,
        { outcome: 'cancelled' },
      )
    }
    if (method === 'elicitation/create') {
      const form = parseElicitationForm(params)
      if (form.url) return Promise.resolve(replyElicitationCancel())
      const prompt =
        form.message.length > 0 ? form.message : (form.questions[0]?.question ?? 'Question')
      return parkInput(
        form.questions.length > 1 ? form.message || `${form.questions.length} questions` : prompt,
        encodeQuestionnaire({ kind: 'questionnaire', questions: form.questions }),
        (value) => replyElicitation(form.questions, value),
        replyElicitationCancel(),
      )
    }
    return Promise.resolve({ outcome: { outcome: 'cancelled' } })
  }

  /**
   * Keeps an auth wall recognizable through the setup-failure wrapping, and
   * reports it once so the host can offer the agent's own logins instead of
   * leaving the user to guess at an expired session.
   */
  const setupFailure = (error: unknown): Error => {
    if (error instanceof ConversationMissingError) return error
    if (error instanceof AcpAuthRequiredError) {
      onAuthRequired?.({ label: launch.label, logins: error.logins })
      return new AcpAuthRequiredError(formatAcpSetupError(error), error.logins)
    }
    return new Error(formatAcpSetupError(error), { cause: error })
  }

  const effectiveLaunch = launchForSession(launch, session)
  const permissionEnv = launch.permissionModeEnv?.[session.permissionMode] ?? {}
  const effectiveRuntimeEnv = session.runtimeEnv
    ? { ...session.runtimeEnv, ...permissionEnv }
    : undefined
  // A connection parked by this session's previous turn is reused when it was
  // started the same way: same command, folder, tools and environment.
  const poolKey = JSON.stringify([
    effectiveLaunch.command,
    effectiveLaunch.args,
    effectiveLaunch.env ?? null,
    session.workspacePath,
    effectiveRuntimeEnv ?? null,
    mcpServers,
    sessionMeta,
  ])
  const pooled = pool?.take(session.sessionId, poolKey) ?? null
  if (!pooled) await pool?.waitForRelease(session.sessionId)
  if (pooled) {
    folder = pooled.folder
    // The engine ends what earlier turns left open; the folder starts over.
    folder.beginTurn()
  }
  let connection: AcpConnection
  if (pooled) {
    connection = pooled.connection
  } else {
    try {
      connection = await AcpConnection.connect({
        launch: effectiveLaunch,
        ...(effectiveRuntimeEnv ? { runtimeEnv: effectiveRuntimeEnv } : {}),
        cwd: session.workspacePath,
        ...(spawn !== undefined ? { spawn } : {}),
        ...(mcpServers.length > 0 ? { mcpServers } : {}),
        ...(sessionMeta !== null ? { sessionMeta } : {}),
      })
    } catch (error) {
      throw setupFailure(error)
    }
  }

  connection.onRequestPermission = onRequestPermission
  connection.onClientRequest = onClientRequest
  // Session updates stay unhooked until after session/load returns. The spec
  // says the agent replays the whole prior conversation as session/update
  // notifications before that call resolves; folding them here would reprint
  // turn 1's answer as the start of turn 2. Ari already has that transcript
  // in the journal.

  /**
   * Resumes the agent's persisted session when possible so multi-turn context
   * survives Ari's spawn-per-turn model; otherwise opens a fresh one. Prefer
   * `session/resume` (no history replay) when advertised, then `session/load`.
   * A conversation the agent no longer has fails the start, so the turn can run
   * again with Ari's history; any other failure degrades to a fresh session. The
   * `resumed` flag tells {@link resolveSelectors} whether an absent mode/model
   * selector means "the agent has none" or "session/load answered with the
   * empty body the spec allows".
   */
  const openSession = async (): Promise<{ created: AcpNewSessionResult; resumed: boolean }> => {
    const resumeId = session.resumeOf
    if (typeof resumeId === 'string' && resumeId.length > 0) {
      let missing = false
      if (sessionResumeSupported(connection.initialize)) {
        try {
          return {
            created: await connection.resumeSession(resumeId, session.workspacePath),
            resumed: true,
          }
        } catch (error) {
          missing = isMissingSession(error)
          log.warn('acp: session/resume failed; trying session/load', {
            resumeId,
            error: String(error instanceof Error ? error.message : error),
          })
        }
      }
      if (connection.initialize.agentCapabilities?.loadSession === true) {
        try {
          return {
            created: await connection.loadSession(resumeId, session.workspacePath),
            resumed: true,
          }
        } catch (error) {
          missing = isMissingSession(error)
          log.warn('acp: session/load failed', {
            resumeId,
            error: String(error instanceof Error ? error.message : error),
          })
        }
      }
      if (missing) throw new ConversationMissingError(resumeId)
    }
    return { created: await connection.newSession(session.workspacePath), resumed: false }
  }

  let created: AcpNewSessionResult
  let resumed: boolean
  if (pooled) {
    // The agent session is still open in this process: no load, no replay.
    created = { sessionId: pooled.sessionId, configOptions: pooled.selectors.configOptions }
    resumed = true
  } else {
    try {
      const opened = await openSession()
      created = opened.created
      resumed = opened.resumed
    } catch (error) {
      await connection.shutdown()
      throw setupFailure(error)
    }
    // pi-acp can emit its startup prelude as a regular agent message when the
    // client does not consume the copy carried in session/new metadata. The
    // response is delivered before pi-acp's deferred notification, so the
    // folder has the exact prelude before that notification can be folded.
    folder.setStartupInfo(created._meta?.piAcp?.startupInfo)
  }
  if (antigravity) {
    try {
      const config = pooled?.selectors.configOptions ?? created.configOptions ?? []
      session = {
        ...session,
        modelId: antigravitySessionModel(
          session.modelId,
          currentModelId(config),
          modelsFromConfigOptions(config),
        ),
      }
    } catch (error) {
      // A bare kill() would end only the cmd.exe that started the agent.
      await connection.shutdown()
      throw setupFailure(error)
    }
  }
  const sessionId = created.sessionId as string
  // The pick as the agent names it: a registry id resolves to the agent's row,
  // and the agent then reporting that row is the pick taking effect.
  const pickedModel =
    session.modelId === null
      ? null
      : (resolveOfferedModel(
          session.modelId,
          modelsFromConfigOptions(created.configOptions ?? []),
        ) ?? session.modelId)
  const drift = new ModelDriftWatch(pickedModel, currentModelId(created.configOptions ?? null))
  let modelConfigured = !antigravity
  connection.onSessionUpdate = (notification) => {
    if (disposed || failed) return
    const events = folder.fold(notification)
    if (events.some((event) => event.type === 'error')) {
      // A fatal update ends the stream even if the adapter forgot to answer
      // session/prompt. Do not leave a stale request timing out behind it.
      failed = true
      connection.cancel(sessionId)
      push([...events, { type: 'done' }])
      return
    }
    push(events)
    // The agent announcing a configuration move has no transcript surface, but
    // a model it switched to on its own is something the user has to hear.
    const moved = configOptionsFromUpdate(notification)
    if (moved !== null) {
      // A resumed CLI can report its old default while the Gemini selector
      // is being applied. No inference has started yet.
      if (!modelConfigured) return
      const modelId = currentModelId(moved)
      if (antigravity && modelId !== null && !isAntigravityGeminiModel(modelId)) {
        failed = true
        connection.cancel(sessionId)
        push([
          { type: 'error', message: ANTIGRAVITY_MODEL_RESTRICTION, rawJson: null },
          { type: 'done' },
        ])
        return
      }
      const notice = drift.observe(moved)
      if (notice !== null) push([notice])
    }
  }
  // Publish the agent's session id so Ari can resume it via session/load on
  // the next turn instead of losing all context.
  push([{ type: 'session-ref', ref: sessionId }])

  const selectors = pooled
    ? {
        configOptions: pooled.selectors.configOptions,
        availableModes: pooled.selectors.availableModes,
      }
    : resolveSelectors(launch.label, created, resumed)
  // A reused session already holds the model, mode and effort it last took;
  // only what changed since is sent again.
  const lastApplied = pooled?.applied ?? null
  let appliedSpeed = lastApplied?.speed ?? null
  try {
    const applied =
      lastApplied && lastApplied.modelId === session.modelId
        ? ({ kind: 'unchanged' } as const)
        : await applyModel(connection, sessionId, selectors.configOptions, session.modelId)
    if (antigravity && (applied.kind === 'unavailable' || applied.kind === 'skipped'))
      throw new Error(
        'Antigravity could not select the requested Gemini model; refusing to use another model.',
      )
    // The pick did not reach the agent, so a different model is about to
    // answer. Say it in the transcript: the composer still shows the pick.
    if (applied.kind === 'unavailable' && session.modelId !== null) {
      if (session.effort)
        throw new Error(
          `Cannot apply reasoning effort ${session.effort}: model ${session.modelId} is unavailable.`,
        )
      push([modelUnavailableNotice(session.modelId, applied.offered)])
    }
    // A model switch can reshape the session's own selectors: OpenCode only
    // advertises `effort` for reasoning-capable models, so the options that
    // came back with the switch replace the default-model vocabulary for
    // everything below (permission modes, thought level) and for the picker.
    // An empty reply carries no information (older agents answer `{}`), so it
    // must not wipe the vocabulary the session opened with.
    if (applied.kind === 'applied' && applied.refreshed !== null) {
      selectors.configOptions = applied.refreshed
      LEARNED_SELECTORS.set(launch.label, {
        configOptions: selectors.configOptions,
        availableModes: selectors.availableModes,
      })
    }
    if (!lastApplied || lastApplied.permissionMode !== session.permissionMode)
      await applyPermissionMode(
        connection,
        sessionId,
        selectors.configOptions,
        selectors.availableModes,
        session.permissionMode,
      )
    if (!lastApplied || lastApplied.effort !== (session.effort ?? null))
      await applyThoughtLevel(
        connection,
        sessionId,
        selectors.configOptions,
        selectors.availableModes,
        session.effort ?? null,
        launch.label,
      )
    const speed = session.speed ?? null
    const already = pooled ? null : fastModeOption(selectors.configOptions)?.currentValue
    if (speed !== appliedSpeed || (speed === null && already === 'on')) {
      if (await applyFastMode(connection, sessionId, selectors.configOptions, speed !== null))
        appliedSpeed = speed
      else if (speed !== null)
        push([
          {
            type: 'notice',
            message: 'Fast mode could not be turned on here, so this ran at standard speed.',
          },
        ])
    }
    if (antigravity) {
      const actualModel = currentModelId(selectors.configOptions)
      if (actualModel !== null && !isAntigravityGeminiModel(actualModel))
        throw new Error('Antigravity did not confirm a Gemini model for this session.')
    }
    modelConfigured = true
  } catch (error) {
    await connection.shutdown()
    throw setupFailure(error)
  }

  /**
   * Releases anything the turn was still waiting on. Parked permission
   * requests must be answered before the process goes away, or the agent sits
   * on a request whose client has already left.
   */
  const releasePending = (): void => {
    for (const pending of pendingPermissions.values())
      pending.resolve({ outcome: { outcome: 'cancelled' } })
    pendingPermissions.clear()
    // Answer parked interactive requests as a JSON-RPC *success* cancel.
    // A method-not-found or a dropped request is what Grok reads as
    // "the client disconnected"; plan mode then stays stuck.
    for (const pending of pendingInputs.values()) pending.resolve(pending.cancelResult)
    pendingInputs.clear()
  }

  // Staged images ride the first prompt as ACP image blocks; unreadable
  // entries are named in text instead of dropped silently.
  const { loaded, missing } = await loadImageData(stagedImagesOf(session))
  const promptText = session.prompt + missingImagesNote(missing)
  const promptImages = loaded.map((img) => ({ data: img.dataBase64, mimeType: img.mimeType }))

  // ACP has no generic mid-turn injection method. Agents that advertise the
  // steering extension take `_session/steering` while a prompt is running;
  // for everyone else the text is chained as the next `session/prompt` the
  // moment the current one reports its stop reason. Only the turn's first
  // prompt carries images; steered follow-ups are text-only (the engine never
  // steers an imaged message — it stays queued).
  const steeredTexts: string[] = []
  const steeringExtension = sessionSteeringSupported(connection.initialize)
  /** A prompt is live, so a steer can still join the turn it belongs to. */
  let promptInFlight = false
  /** False once the last prompt settled (or the user stopped the turn). */
  let acceptingSteer = true
  /**
   * Texts accepted as steering that never reached the agent. `steer` already
   * answered true for them, so the engine has dequeued them as delivered; an
   * error event is the only way left to say they did not arrive.
   */
  const lostSteeringEvents = (lost: string[]): AgentEvent[] =>
    lost.length === 0
      ? []
      : [
          {
            // A notice, not an error: failing the turn would hold every other
            // queued message. The steered text is already in the transcript.
            type: 'notice',
            message: `steering lost after transport failure: ${lost.join(' | ')}`,
          },
        ]
  const launchPrompt = (
    text: string,
    images: { data: string; mimeType: string }[] = [],
    /** The text came from `steer`, so the engine has already dequeued it. */
    steered = false,
  ): void => {
    if (failed || disposed) return
    promptInFlight = true
    void connection
      .prompt(sessionId, text, { images })
      .then((stopReason) => {
        promptInFlight = false
        if (disposed || failed) return
        // The transport died while this prompt ran, so nothing can be chained
        // onto it. Drain the buffer *and* report it: shifting first and then
        // bailing on `closed` threw the text away without a word.
        if (connection.closed) {
          acceptingSteer = false
          push([
            ...lostSteeringEvents(steeredTexts.splice(0)),
            ...folder.endPrompt('cancelled'),
            ...stopReasonEvents(stopReason),
          ])
          return
        }
        const next = acceptingSteer ? steeredTexts.shift() : undefined
        if (next === undefined) {
          // The last prompt settled: a steer arriving after this point can no
          // longer be delivered, so the engine must keep it queued.
          const lost = acceptingSteer ? [] : steeredTexts.splice(0)
          acceptingSteer = false
          push([
            ...lostSteeringEvents(lost),
            ...folder.endPrompt(stopReason),
            ...stopReasonEvents(stopReason),
          ])
          return
        }
        log.debug('acp steering chained at the turn boundary', { sessionId })
        launchPrompt(next, [], true)
      })
      .catch((error: unknown) => {
        promptInFlight = false
        if (disposed || failed) return
        failed = true
        acceptingSteer = false
        log.debug('acp prompt failed', { error: String(error) })
        // A token can expire mid-turn, so the sign-in path has to be reachable
        // from here too — not just from the handshake.
        if (error instanceof AcpAuthRequiredError) {
          onAuthRequired?.({ label: launch.label, logins: error.logins })
        }
        // Texts consumed as steering but never delivered must not vanish. That
        // includes this prompt's own text when the transport refused to take
        // it: the message was already dequeued on the strength of `steer`
        // answering true, so silence here loses it for good.
        const lost = steered ? [text, ...steeredTexts.splice(0)] : steeredTexts.splice(0)
        push([
          ...lostSteeringEvents(lost),
          ...folder.endPrompt('cancelled'),
          {
            type: 'error',
            message:
              error instanceof AcpConnectionError ? error.message : formatUnknownError(error),
            rawJson: null,
          },
          { type: 'done' },
        ])
      })
  }

  /**
   * Injects one text into the live prompt through the ACP steering extension.
   * `promptRequired` or an explicit refusal keeps the text queued. Lost
   * acknowledgements remain uncertain; they must not imply safe resubmission.
   */
  const injectSteer = async (text: string): Promise<boolean> => {
    try {
      const result = (await connection.requestExtension('_session/steering', {
        sessionId,
        prompt: [{ type: 'text', text }],
        // Opt out of the adapter's detached-turn fallback: if its turn already
        // settled, the engine must keep the message queued for the next turn.
        _meta: { steering: { idleBehavior: 'promptRequired' } },
      })) as { outcome?: string } | null
      if (result?.outcome === 'injected') {
        log.debug('acp steering injected into the live turn', { sessionId })
        return true
      }
      if (result?.outcome === 'promptRequired') {
        log.debug('acp steering not injected', { sessionId, outcome: result.outcome })
        return false
      }
      throw new AcpConnectionError(
        'ACP steering response did not confirm delivery or refusal',
        null,
        'uncertain',
      )
    } catch (error) {
      log.debug('acp steering request failed', {
        sessionId,
        error: formatUnknownError(error),
      })
      if (
        error instanceof AcpConnectionError &&
        (error.requestOutcome === 'refused' || error.requestOutcome === 'not_submitted')
      )
        return false
      throw error
    }
  }

  const iterator = (async function* generate(): AsyncGenerator<AgentEvent, void, undefined> {
    // The turn's prompt rides out on first pull; its completion closes the stream
    // — after any steered follow-ups have been chained onto it.
    launchPrompt(promptText, promptImages)

    while (true) {
      while (queue.length > 0) {
        const event = queue.shift()
        if (event === undefined) continue
        yield event
        if (event.type === 'done') return
      }
      if (connection.closed && queue.length === 0) {
        yield {
          type: 'error',
          message: `${launch.label} ended before completing the turn`,
          rawJson: null,
        }
        yield { type: 'done' }
        return
      }
      await new Promise<void>((resolve) => {
        notify = resolve
        if (queue.length > 0 || connection.closed) resolve()
      })
    }
  })()

  /** Set once dispose parked the process, so its background work lives on. */
  let parked = false

  return {
    capabilities: () => ({
      ...UNKNOWN_PROVIDER_CAPABILITIES,
      steering: steeringExtension ? 'live' : 'follow-up',
      liveResponses: 'approvals-and-input',
      nativeChildren: {
        ...UNKNOWN_PROVIDER_CAPABILITIES.nativeChildren,
        visibility: nativeChildVisibility,
      },
      processContinuity: pool ? 'between-turns' : 'turn-only',
      terminalStatus: 'explicit',
    }),
    start: () => ({ [Symbol.asyncIterator]: () => iterator }),
    keepsBackgroundWork: () => parked,
    interrupt: () => {
      // Unpark anything the turn is waiting on first: the agent sits on its
      // question until the client answers, so a bare session/cancel leaves
      // the prompt — and the turn — hanging. Cancelled answers let it finish.
      acceptingSteer = false
      releasePending()
      connection.cancel(sessionId)
    },
    steer: (message, attachments = []) => {
      // A steered message names its staged images in text; the image blocks
      // belong to the prompt that opens a turn.
      const text = textWithAttachments(message, attachments)
      // A steer belongs to the prompt that is running right now. Once the
      // last prompt has settled nothing would deliver a buffered text, so the
      // caller must keep the message queued and run it as the next turn.
      if (connection.closed || !acceptingSteer || text.length === 0) return false
      if (steeringExtension) {
        // Before the first prompt is written (or after it settled) the agent
        // sees an idle session, not a turn to join.
        return promptInFlight ? injectSteer(text) : false
      }
      steeredTexts.push(text)
      return true
    },
    respondApproval: (approvalId, decision) => {
      const pending = pendingPermissions.get(approvalId)
      if (pending === undefined) return
      pendingPermissions.delete(approvalId)
      const optionId =
        typeof decision === 'string' ? optionForKind(pending.options, decision) : decision.optionId
      // The agent keeps its own persistent grant only as long as its process,
      // so Ari remembers it for this kind of tool for the rest of the session,
      // as the Claude driver's session rules do. It never widens the session's
      // permission mode. A mode switch (Claude's plan exit) reuses the kind to
      // name a mode, not a grant; "other" names no tool in particular.
      const chosen = (pending.options ?? []).find((option) => option.optionId === optionId)
      // A plain "allow" can fall back to the agent's only allow option, which
      // may be a persistent one. That is not the user asking for a wider grant.
      const askedForAlways = typeof decision !== 'string' || decision === 'always-allow'
      if (
        askedForAlways &&
        chosen?.kind === 'allow_always' &&
        pending.kind !== undefined &&
        pending.kind !== 'switch_mode' &&
        pending.kind !== 'other'
      ) {
        const kinds = ALWAYS_ALLOWED_KINDS.get(session.sessionId) ?? new Set<string>()
        kinds.add(pending.kind)
        ALWAYS_ALLOWED_KINDS.set(session.sessionId, kinds)
      }
      pending.resolve(
        optionId !== undefined
          ? { outcome: { outcome: 'selected', optionId } }
          : { outcome: { outcome: 'cancelled' } },
      )
    },
    respondInput: (inputId, value) => {
      const pending = pendingInputs.get(inputId)
      if (pending === undefined) return
      pendingInputs.delete(inputId)
      // An empty answer is the UI's dismissal (Cancel/Skip): the user skipped
      // the question, so the agent gets the same cancelled outcome as a Stop.
      // An accepted-but-empty reply would read as a real answer.
      if (value.trim().length === 0) {
        pending.resolve(pending.cancelResult)
        return
      }
      pending.resolve(pending.toResult(value))
    },
    dispose: async () => {
      disposed = true
      acceptingSteer = false
      releasePending()
      // A consumer can end a stream before the adapter's prompt RPC replies.
      // Wake the iterator as well as retiring the RPC; neither owns a live turn.
      push([{ type: 'done', stopReason: 'interrupted' }])
      // With a pool the process stays up for the session's next turn, so the
      // agent's background shells and sub-agents keep running. Only a prompt
      // still in flight (a stopped turn) is cancelled.
      if (pool && !failed && connection.reusable && !promptInFlight) {
        pool.put(
          session.sessionId,
          {
            key: poolKey,
            connection,
            sessionId,
            folder,
            selectors: {
              configOptions: selectors.configOptions,
              availableModes: selectors.availableModes,
            },
            applied: {
              modelId: session.modelId,
              permissionMode,
              effort: session.effort ?? null,
              speed: appliedSpeed,
            },
            lastActivity: Date.now(),
          },
          {
            // Nobody can answer between turns: the session's mode decides.
            onRequestPermission: (request) => {
              const optionId = allowsWithoutAsking(request.toolCall?.kind)
                ? optionFor(request.options, ['allow_once', 'allow_always'])
                : undefined
              return Promise.resolve(
                optionId !== undefined
                  ? { outcome: { outcome: 'selected', optionId } }
                  : { outcome: { outcome: 'cancelled' } },
              )
            },
          },
        )
        parked = true
        return
      }
      // Cancel first so the agent can stop its own tools and children in
      // order; the ladder in shutdown() is what guarantees they are gone.
      if (!connection.closed) connection.cancel(sessionId)
      await connection.shutdown()
    },
    advertisedEfforts: thoughtEffortsFromSession({
      configOptions: selectors.configOptions,
      modes:
        selectors.availableModes.length > 0
          ? { availableModes: selectors.availableModes }
          : undefined,
    }),
    advertisedModels: antigravity
      ? antigravityModels(modelsFromConfigOptions(selectors.configOptions))
      : modelsFromConfigOptions(selectors.configOptions),
  }
}

/**
 * The models an agent's own `model` selector offers, in its own vocabulary —
 * `sonnet`, `opus[1m]`, `gpt-5.6-sol` — rather than the vendor ids a registry
 * uses. These are the exact strings {@link applyModel} has to send back, so
 * they are also the only list the picker can offer without risking a refusal.
 */
export function modelsFromConfigOptions(configOptions: AcpConfigOption[]): CatalogModel[] {
  const option = findModelOption(configOptions)
  const values = flattenConfigOptionValues(option?.options ?? [])
  return values.flatMap((value) =>
    typeof value.value === 'string' && value.value.length > 0
      ? [
          describeAdvertisedModel(
            value.value,
            value.groupName ? `${value.groupName} / ${value.name ?? value.value}` : value.name,
            value.description,
          ),
        ]
      : [],
  )
}

/**
 * Reads the reasoning levels each advertised model accepts in the probe's own
 * session, one `session/set_config_option` at a time, then restores the model
 * the session started on. The default row reuses the initial answer; agents
 * that gate the effort selector per model cannot be enumerated any other way.
 * A refused switch leaves that row unresolved so the picker can still ask the
 * agent on demand; a timeout or lost connection ends the probe with what it
 * has, since every remaining row would wait out the same deadline.
 */
export async function attachModelEfforts(
  connection: AcpConnection,
  created: AcpNewSessionResult,
  models: CatalogModel[],
  defaultEfforts: EffortCatalog,
): Promise<void> {
  const sessionId = created.sessionId
  const configOptions = created.configOptions ?? []
  const modelOption = findModelOption(configOptions)
  const defaultId = currentModelId(configOptions)
  const initial = rowEfforts(defaultEfforts)
  const defaultRow = models.find((model) => model.id === defaultId)
  if (initial !== undefined && defaultRow !== undefined) {
    defaultRow.efforts = initial
    defaultRow.effortsSource = 'agent'
  }
  const configId = modelOption?.id
  if (sessionId === undefined || configId === undefined || models.length < 2) return

  let refreshed = configOptions
  let probed = 0
  for (const model of models) {
    if (probed >= MAX_MODEL_EFFORT_PROBES) break
    if (model.id === defaultId || model.efforts !== undefined) continue
    probed += 1
    try {
      const next = (await connection.setConfigOption(sessionId, configId, model.id)) ?? []
      const efforts = rowEfforts(thoughtEffortsFromSession({ configOptions: next }))
      if (efforts !== undefined) {
        model.efforts = efforts
        model.effortsSource = 'agent'
      }
      refreshed = next
    } catch (error) {
      log.debug('model effort probe skipped', { model: model.id, error: String(error) })
      // Only an agent's JSON-RPC refusal carries a code.
      if (!(error instanceof AcpConnectionError) || error.code === null) return
    }
  }
  if (defaultId !== null && refreshed !== configOptions) {
    try {
      await connection.setConfigOption(sessionId, configId, defaultId)
    } catch (error) {
      log.debug('could not restore the probe session model', {
        model: defaultId,
        error: String(error),
      })
    }
  }
}

const MAX_MODEL_EFFORT_PROBES = 24

function rowEfforts(catalog: EffortCatalog): CatalogModel['efforts'] {
  if (catalog.options.length === 0) return undefined
  return catalog.options.map((option) => ({
    ...option,
    ...(catalog.currentId === option.id ? { current: true } : {}),
  }))
}

/**
 * Turns one advertised option into a picker row. Claude names its rows by
 * family alone (`Opus`) and puts the version in the description
 * (`Opus 5.5 · Best for everyday, complex tasks`), so a description built as
 * `<name> <more> · <tagline>` is split: its head is the fuller label, the rest
 * the tagline.
 * Anything else keeps the agent's name and carries the description whole.
 */
export function describeAdvertisedModel(
  id: string,
  name: string | undefined,
  description: string | undefined,
): CatalogModel {
  const base = typeof name === 'string' && name.trim().length > 0 ? name.trim() : id
  const text = typeof description === 'string' ? description.trim() : ''
  const [head = '', ...rest] = text.split(' · ')
  // Both the separator and the word break are required: without them any
  // sentence that happens to open with the name ("Grok is great for coding")
  // would become the label.
  const versioned = rest.length > 0 && head.toLowerCase().startsWith(`${base.toLowerCase()} `)
  const label = versioned ? head : base
  const tagline = versioned ? rest.join(' · ') : text
  // `opus[1m]` is the agent's own way of naming a context window.
  const context = /\[(\d+[km])\]$/i.exec(id)?.[1]
  return {
    id,
    label,
    ...(tagline.length > 0 && tagline !== label ? { description: tagline } : {}),
    ...(context !== undefined ? { contextHint: context.toLowerCase() } : {}),
  }
}

/** True when the agent advertised `session/resume` (no history replay). */
export function sessionResumeSupported(initialize: AcpInitializeResult): boolean {
  const resume = initialize.agentCapabilities?.sessionCapabilities?.resume
  return (
    resume === true || (resume !== null && typeof resume === 'object' && !Array.isArray(resume))
  )
}

/**
 * True when the agent advertises the ACP steering extension: a
 * `_session/steering` request joins the prompt that is already running
 * instead of waiting for it to finish.
 */
export function sessionSteeringSupported(initialize: AcpInitializeResult): boolean {
  return initialize._meta?.steering?.supported === true
}

/**
 * Tool-call kinds that mutate the workspace. `allow-edits` auto-approves these
 * and still asks for everything else (commands, fetches); ACP's own kind set
 * is read/edit/move/search/think/execute/fetch/delete.
 */
const MUTATING_KINDS = new Set(['edit', 'move', 'delete'])

/**
 * Whether the session's permission mode answers this request without the user.
 * `full` approves everything; `allow-edits` only the file-mutation kinds.
 */
/**
 * Tool kinds (ACP `toolCall.kind`) the user answered with an "always allow",
 * per Ari session. Kept here rather than in the agent, whose own grant ends
 * with its process.
 */
const ALWAYS_ALLOWED_KINDS = new Map<string, Set<string>>()

function autoAllows(mode: PermissionMode, kind: string | undefined): boolean {
  if (mode === 'full') return true
  if (mode === 'allow-edits') return typeof kind === 'string' && MUTATING_KINDS.has(kind)
  return false
}

function formatAcpSetupError(error: unknown): string {
  if (error instanceof AcpConnectionError) return error.message
  return `ACP transport unavailable: ${formatUnknownError(error)}`
}

/**
 * The agent's own choices, in its own order, as Ari's structured option list.
 * Several options may share a kind — a session-scoped and a prefix-scoped
 * grant are both `allow_always` — so the id is carried through untouched and
 * is the only thing that identifies which one the user picked. An option
 * without an id cannot be answered by name and is dropped rather than
 * guessed at.
 */
function approvalOptions(
  options: AcpRequestPermission['options'],
): { optionId: string; name: string; kind: string | null }[] {
  return (options ?? []).flatMap((option) => {
    const optionId = option.optionId
    if (typeof optionId !== 'string' || optionId.length === 0) return []
    return [
      {
        optionId,
        name: typeof option.name === 'string' && option.name.length > 0 ? option.name : optionId,
        kind: typeof option.kind === 'string' && option.kind.length > 0 ? option.kind : null,
      },
    ]
  })
}

/**
 * Permission options carry semantic kinds; map a decision onto whichever
 * flavor the agent offered, in priority order. Falls back to undefined so
 * the caller can cancel instead of fabricating an option id.
 */
function optionFor(options: AcpRequestPermission['options'], kinds: string[]): string | undefined {
  const list = options ?? []
  for (const kind of kinds) {
    const match = list.find((o) => o.kind === kind && typeof o.optionId === 'string')
    if (match !== undefined) return match.optionId
  }
  return undefined
}

/**
 * Maps the coarse decision vocabulary onto the agent's own options. Only for
 * callers that never learned which options were offered — an agent that
 * advertises two grants of one kind (a session-scoped and a prefix-scoped
 * `allow_always`) is answered by whichever comes first, which may not be what
 * the user meant. Callers holding the offered list answer by exact optionId.
 */
function optionForKind(
  options: AcpRequestPermission['options'],
  decision: 'allow' | 'deny' | 'always-allow',
): string | undefined {
  return optionFor(
    options,
    decision === 'deny'
      ? ['reject_once', 'reject_always']
      : decision === 'always-allow'
        ? ['allow_always', 'allow_once']
        : ['allow_once', 'allow_always'],
  )
}

/** The mode/model selectors an agent advertises for a session. */
interface AcpSelectors {
  configOptions: AcpConfigOption[]
  availableModes: { id?: string; name?: string }[]
}

/**
 * Selector vocabulary learned per agent, keyed by launch label.
 *
 * `session/load` is specified to answer with an empty body, so a resumed
 * session usually advertises no mode selector at all — and Ari spawns a fresh
 * agent process per turn. Without this cache the second turn of a session can
 * never move the agent's mode, which is how a session started in Ask mode left
 * opencode parked in `plan` and answering every later prompt with "exit plan
 * mode first" — an instruction Ari's UI has no way to follow. The vocabulary is
 * a property of the agent, not of one session, so any earlier `session/new` in
 * this run supplies it. Only consulted for resumed sessions: a fresh
 * `session/new` that advertises nothing genuinely supports nothing, and pushing
 * an unsupported request at it would just burn the call's timeout.
 */
const LEARNED_SELECTORS = new Map<string, AcpSelectors>()

/** Prefers what this open advertised; a resume falls back to the learned vocabulary. */
function resolveSelectors(
  label: string,
  created: AcpNewSessionResult,
  resumed: boolean,
): AcpSelectors {
  const configOptions = created.configOptions ?? []
  const availableModes = created.modes?.availableModes ?? []
  if (configOptions.length > 0 || availableModes.length > 0) {
    const learned = LEARNED_SELECTORS.get(label)
    const merged: AcpSelectors = {
      configOptions: configOptions.length > 0 ? configOptions : (learned?.configOptions ?? []),
      availableModes: availableModes.length > 0 ? availableModes : (learned?.availableModes ?? []),
    }
    LEARNED_SELECTORS.set(label, merged)
    return merged
  }
  if (!resumed) return { configOptions: [], availableModes: [] }
  return LEARNED_SELECTORS.get(label) ?? { configOptions: [], availableModes: [] }
}

/** Test seam: drops the learned vocabulary and grants so cases cannot leak into each other. */
export function __resetLearnedAcpSelectors(): void {
  LEARNED_SELECTORS.clear()
  ALWAYS_ALLOWED_KINDS.clear()
}

/**
 * What {@link applyModel} managed to do with the session's model pick.
 * `unavailable` is the case that used to vanish into `log.debug`: the agent
 * advertises models, just not that one, so the turn runs on whatever the
 * agent defaults to.
 */
type ModelApplyOutcome =
  /** `refreshed` holds the selectors the agent returned with the switch, or null when it said nothing useful. */
  | { kind: 'applied'; refreshed: AcpConfigOption[] | null }
  | { kind: 'skipped' }
  | { kind: 'unavailable'; offered: string[] }

async function applyModel(
  connection: AcpConnection,
  sessionId: string,
  configOptions: AcpConfigOption[],
  modelId: string | null,
): Promise<ModelApplyOutcome> {
  if (modelId === null) return { kind: 'skipped' }
  const option = findModelOption(configOptions)
  if (option === null || option.options === undefined) return { kind: 'skipped' }
  // A pick from the registry's list names the model its own way; match it to
  // the agent's row for that same model before calling it unavailable.
  const value = resolveOfferedModel(modelId, modelsFromConfigOptions(configOptions)) ?? undefined
  if (value === undefined) {
    // `default` is also Ari's own placeholder id (`CLI_DEFAULT_MODELS`), used
    // when no live catalog has landed. An agent that does not offer it has
    // nothing to be told and nothing to warn about.
    if (modelId === 'default') return { kind: 'skipped' }
    log.debug('acp: requested model not advertised by agent', { modelId })
    return {
      kind: 'unavailable',
      offered: flattenConfigOptionValues(option.options)
        .map((v) => v.value)
        .filter((v): v is string => typeof v === 'string' && v.length > 0),
    }
  }
  try {
    // The reply carries the selectors as they stand *after* the switch, which
    // is how a per-model effort axis is discovered. Older agents answer `{}`;
    // an empty list says nothing, so it is reported as no refresh at all.
    const refreshed = await connection.setConfigOption(sessionId, option.id as string, value)
    return {
      kind: 'applied',
      refreshed:
        refreshed !== null && refreshed !== undefined && refreshed.length > 0 ? refreshed : null,
    }
  } catch (error) {
    log.debug('acp: set_config_option(model) failed', { error: String(error) })
    // The agent took the request and refused it — from the user's side that is
    // the same outcome as never offering the model: a different one answered.
    return { kind: 'unavailable', offered: [] }
  }
}

/**
 * The line a user sees when their model pick did not reach the agent. Names
 * the pick and what actually ran, because "the model is not available" alone
 * leaves the composer still showing the pick as active.
 */
function modelUnavailableNotice(modelId: string, offered: string[]): AgentEvent {
  const fallback =
    offered.length > 0
      ? `the agent's default. It offers: ${offered.join(', ')}`
      : "the agent's default"
  return {
    type: 'notice',
    message: `"${modelId}" is not offered by this agent, so this turn ran on ${fallback}.`,
  }
}

/**
 * Watches the agent's own account of which model is running, so a session that
 * moves off the user's pick says so instead of answering from a model the
 * composer still shows as something else.
 *
 * `config_option_update` used to fall through {@link AcpUpdateFolder}'s default
 * branch, which made the move invisible. The watch is transition-based rather
 * than "current value differs from the pick": agents that echo their pre-set
 * `currentValue` after a successful `set_config_option` would otherwise put a
 * ⚠ on every ordinary turn.
 */
class ModelDriftWatch {
  readonly #picked: string | null
  /** The last model the agent itself reported; the baseline before any move. */
  #agentModel: string | null

  constructor(picked: string | null, advertised: string | null) {
    this.#picked = picked
    this.#agentModel = advertised
  }

  /** Folds one round of advertised options into a notice, when one is due. */
  observe(configOptions: AcpConfigOption[] | null | undefined): AgentEvent | null {
    const current = currentModelId(configOptions)
    if (current === null || current === this.#agentModel) return null
    this.#agentModel = current
    // Moving onto the model the user asked for is the pick taking effect, not
    // news. A session with no pick has nothing to be right or wrong about.
    if (this.#picked === null || current === this.#picked) return null
    return {
      type: 'notice',
      message: `The agent moved to "${current}"; this session was set to "${this.#picked}".`,
    }
  }
}
/**
 * Maps Ari permission modes onto whatever mode selector the agent exposes
 * (config options preferred, legacy `session/set_mode` fallback). Sends nothing
 * when {@link pickAgentMode} finds no safe target, so an unrecognized agent
 * keeps its own default rather than being guessed into the wrong mode.
 */
async function applyPermissionMode(
  connection: AcpConnection,
  sessionId: string,
  configOptions: AcpConfigOption[],
  availableModes: { id?: string; name?: string }[],
  mode: PermissionMode,
): Promise<void> {
  const option = findModeOption(configOptions)
  if (option !== null && option.options !== undefined && option.id !== undefined) {
    const values = flattenConfigOptionValues(option.options)
    const candidates = values.map((value) => value.value)
    const chosen = safePermissionTarget(
      candidates,
      mode,
      values.map((value) => value.name),
    )
    if (chosen === null) return
    try {
      await connection.setConfigOption(sessionId, option.id, chosen)
    } catch (error) {
      if (mode !== 'full') throw error
      log.debug('acp: set_config_option(mode) failed', { error: String(error) })
    }
    return
  }
  const candidates = availableModes.map((availableMode) => availableMode.id)
  const chosen = safePermissionTarget(
    candidates,
    mode,
    availableModes.map((availableMode) => availableMode.name),
  )
  if (chosen === null) return
  try {
    await connection.setMode(sessionId, chosen)
  } catch (error) {
    if (mode !== 'full') throw error
    log.debug('acp: set_mode failed', { error: String(error) })
  }
}

function safePermissionTarget(
  candidates: (string | undefined)[],
  mode: PermissionMode,
  labels: (string | undefined)[] = [],
): string | null {
  // ACP ids are opaque. Muse's human labels carry the permission vocabulary
  // even when ids such as `onRequest` do not. Return the exact id, not the label.
  const vocabulary = candidates.map((candidate, index) =>
    candidate === undefined ? undefined : `${candidate} ${labels[index] ?? ''}`.trim(),
  )
  const resolve = (target: PermissionMode): string | null => {
    const picked = pickAgentMode(vocabulary, target)
    return picked === null ? null : (candidates[vocabulary.indexOf(picked)] ?? null)
  }
  const chosen = resolve(mode)
  if (chosen !== null || mode === 'full') return chosen
  const conservative = resolve('ask')
  if (conservative !== null) return conservative
  const hasPermissionMode = vocabulary.some(
    (candidate) => typeof candidate === 'string' && classifyAgentMode(candidate) !== null,
  )
  if (hasPermissionMode) throw new Error(`ACP agent offers no safe mode for ${mode}`)
  return null
}

/** The `model`-category select option, if the agent exposes one. */
function findModelOption(configOptions: AcpConfigOption[]): AcpConfigOption | null {
  return configOptions.find((o) => o.category === 'model' && o.type === 'select') ?? null
}

/**
 * Applies the user's thought/reasoning pick onto the agent's own selector.
 * Config options (`thought_level`, or id aliases like `effort`) are preferred;
 * a thinking-shaped `session/set_mode` axis (pi) is the fallback. Unknown
 * values or refused selectors fail setup so the session cannot silently run at a lower level.
 */
async function applyThoughtLevel(
  connection: AcpConnection,
  sessionId: string,
  configOptions: AcpConfigOption[],
  availableModes: { id?: string; name?: string }[],
  effort: string | null,
  launchLabel: string,
): Promise<void> {
  if (effort === null || effort.length === 0) return
  const option = findThoughtOption(configOptions)
  if (option !== null && option.id !== undefined) {
    const advertised = flattenConfigOptionValues(option.options ?? [])
    const wireEffort =
      effort === ACP_PROVIDER_DEFAULT_EFFORT && advertised.some((value) => value.value === '')
        ? ''
        : effort
    if (advertised.length > 0 && !advertised.some((v) => v.value === wireEffort)) {
      throw new Error(`Reasoning effort ${effort} is not advertised by this model.`)
    }
    await connection.setConfigOption(sessionId, option.id, wireEffort)
    return
  }
  const ids = availableModes
    .map((m) => m.id)
    .filter((v): v is string => typeof v === 'string' && v.length > 0)
  if (looksLikeThoughtAxis(ids) && ids.includes(effort)) {
    await connection.setMode(sessionId, effort)
    return
  }
  // Grok documents configId `reasoning_effort` even when session/new omitted the
  // option (or listed it with an empty options array for an unsupported model).
  if (!/^grok\b/i.test(launchLabel))
    throw new Error(`This model exposes no selector for reasoning effort ${effort}.`)
  await connection.setConfigOption(sessionId, 'reasoning_effort', effort)
}

/** The Codex adapter's on/off switch, listed only while its model has a fast tier. */
function fastModeOption(configOptions: AcpConfigOption[]): AcpConfigOption | null {
  return configOptions.find((option) => option.id === 'fast-mode') ?? null
}

/**
 * Sets the switch; false when it is not there or refused to turn on, which never
 * fails the turn. Failing to turn it off does: that would go on costing more unasked.
 */
async function applyFastMode(
  connection: AcpConnection,
  sessionId: string,
  configOptions: AcpConfigOption[],
  on: boolean,
): Promise<boolean> {
  // No switch means standard speed. A kept adapter still remembers an earlier
  // "on", so that is not recorded as turned off until the switch is back.
  if (fastModeOption(configOptions) === null) return false
  try {
    await connection.setConfigOption(sessionId, 'fast-mode', on ? 'on' : 'off')
    return true
  } catch (error) {
    if (!on) throw error
    log.warn('acp: fast mode was refused', { error: String(error) })
    return false
  }
}

/** Codex calls its Fast tier `priority`; its adapter can ask for that one only. */
function needsNativeTier(kind: DriverKind, speed: string | null | undefined): boolean {
  return kind === 'codex' && !!speed && speed !== 'priority' && speed !== 'fast'
}

/** Grok's `--effort` is a top-level `grok` flag, before `agent stdio`. */
export function launchWithEffort(launch: AcpLaunch, effort: string | null): AcpLaunch {
  if (effort === null || effort.length === 0) return launch
  if (!/^grok\b/i.test(launch.label)) return launch
  if (launch.args.includes('--effort')) return launch
  return { ...launch, args: ['--effort', effort, ...launch.args] }
}

/** Apply the native sandbox boundary before starting or reusing an ACP process. */
export function launchForSession(launch: AcpLaunch, session: AdapterSession): AcpLaunch {
  const env = launch.permissionModeEnv?.[session.permissionMode]
  const args = [
    ...(launch.sessionArgs ?? []),
    ...(launch.permissionModeArgs?.[session.permissionMode] ?? []),
  ]
  return launchWithEffort(
    {
      ...launch,
      ...(env ? { env: { ...launch.env, ...env } } : {}),
      ...(args.length > 0 ? { args: [...launch.args, ...args] } : {}),
    },
    session.effort ?? null,
  )
}

/**
 * Whether an ACP setup failure is worth retrying on the legacy CLI driver.
 * Auth walls are not: both transports read the same credential store, so the
 * retry cannot succeed and only replaces an actionable "sign in again" with
 * whichever timeout the unauthenticated CLI happens to hit first.
 */
export function shouldFallBack(error: unknown): boolean {
  return !(error instanceof AcpAuthRequiredError || error instanceof ConversationMissingError)
}

/** ACP's own "resource not found", which a load or resume can only mean of its session. */
const RESOURCE_NOT_FOUND = -32002
/** `data.code` of agents that answer with a general error code: Grok, Qoder. */
const MISSING_SESSION_CODES = ['FS_NOT_FOUND', 'INVALID_SESSION_IDENTIFIER', 'NO_SESSIONS_FOUND']

/** Whether a refused `session/load` or `session/resume` says the session is gone. */
export function isMissingSession(error: unknown): boolean {
  if (!(error instanceof AcpConnectionError) || error.requestOutcome !== 'refused') return false
  if (error instanceof AcpAuthRequiredError) return false
  if (error.code === RESOURCE_NOT_FOUND) return true
  const data = error.data as { code?: unknown } | null | undefined
  if (MISSING_SESSION_CODES.includes(String(data?.code))) return true
  return saysConversationMissing(`${error.message} ${JSON.stringify(error.data ?? '')}`)
}

/**
 * Installs the model list a session's agent advertised as the kind's live
 * catalog, so the picker offers what the runtime that will actually run
 * accepts rather than what a registry says exists.
 *
 * This matters most when the throwaway probe *failed*: an agent whose npx
 * package is not cached yet under `--no-install` still runs fine on a real
 * turn, and the snapshot the picker fell back to in the meantime names models
 * that agent refuses outright. An agent advertising nothing changes nothing —
 * an empty list must never replace a usable catalog.
 */
export function publishAdvertisedModels(kind: DriverKind, models: CatalogModel[]): void {
  if (models.length === 0) return
  setDynamicModels(kind, 'live', withKnownEfforts(models, liveCatalogOf(kind)?.models ?? []))
  log.info('catalog taken from the session agent', { kind, count: models.length })
}

/**
 * A turn's selector reports levels for the model it runs on only, so rows the
 * catalog probe already resolved keep theirs; otherwise the first turn would
 * erase them and the live cache would persist the loss.
 */
function withKnownEfforts(models: CatalogModel[], known: CatalogModel[]): CatalogModel[] {
  const byId = new Map(known.map((model) => [model.id, model]))
  return models.map((advertised) => {
    const prior = byId.get(advertised.id)
    // An agent's own list never names speeds, so the probe's stay.
    const model = prior?.speeds === undefined ? advertised : { ...advertised, speeds: prior.speeds }
    if (model.efforts !== undefined || prior?.efforts === undefined) return model
    return {
      ...model,
      efforts: prior.efforts,
      ...(prior.effortsSource !== undefined ? { effortsSource: prior.effortsSource } : {}),
    }
  })
}

/**
 * Driver that prefers the ACP transport and transparently falls back to the
 * legacy one-shot CLI driver whenever ACP is disabled, unresolvable, or its
 * connect/session handshake fails. Registration-time wiring lives in
 * {@link resolveAcpLaunch}; the fallback keeps every provider usable even
 * while adapters drift — except for the auth walls {@link shouldFallBack}
 * excludes, which propagate as {@link AcpAuthRequiredError}.
 */
/**
 * Installs the thought/reasoning levels the running session advertises after
 * its model pick, so the effort picker follows model switches. An empty
 * catalog clears a stale overlay (a model without effort genuinely offers
 * none); kinds with a static fallback (Grok, Ari Core) fall back to it.
 */
export function publishAdvertisedEfforts(kind: DriverKind, efforts: EffortCatalog): void {
  setDynamicEfforts(kind, efforts)
  log.info('effort catalog taken from the session agent', { kind, count: efforts.options.length })
}

/**
 * The `_meta` an agent's `session/new`, `load` and `resume` take to add to its
 * system prompt, for the agents known to honour one. The Claude adapter
 * forwards `systemPrompt` preset options to the Agent SDK; Antigravity's
 * native server advertises a namespaced append extension. ACP itself defines
 * no such field, so other agents get nothing here.
 */
export function systemInstructionsMeta(
  kind: DriverKind,
  instructions: string | null | undefined,
): Record<string, unknown> | null {
  if ((kind !== 'claude' && kind !== 'antigravity') || !instructions) return null
  if (kind === 'antigravity') return { antigravity: { systemPrompt: { append: instructions } } }
  return { systemPrompt: { append: instructions } }
}

export class AcpDriver implements Driver {
  hasLiveSession(sessionId: string): boolean {
    return acpSessionPool.has(sessionId) || (this.fallback?.hasLiveSession?.(sessionId) ?? false)
  }
  readonly kind: DriverKind
  readonly systemInstructions: boolean
  /** ACP agents run most tools without asking, so only the fallback can hold them back. */
  readonly toolGuard?: 'enforced' | 'partial'

  capabilities() {
    return this.launch === null && this.fallback
      ? getProviderCapabilities(this.fallback)
      : UNKNOWN_PROVIDER_CAPABILITIES
  }

  constructor(
    kind: DriverKind,
    private readonly launch: AcpLaunch | null,
    private readonly fallback: Driver | null,
    /** Notified whenever the agent refuses for want of a login. */
    private readonly onAuthRequired: AcpAuthRequiredHandler | null = null,
    private readonly mcpServers: (session: AdapterSession) => AcpMcpServer[] = () => [],
  ) {
    this.kind = kind
    if (fallback?.toolGuard) this.toolGuard = fallback.toolGuard
    // Every available path must take them, including an ACP-only provider.
    this.systemInstructions =
      systemInstructionsMeta(kind, 'probe') !== null &&
      (fallback?.systemInstructions === true || (fallback === null && launch !== null))
  }

  /**
   * ACP agents advertise commands only inside an open session, so the list
   * arrives with the first turn. Before that, a fallback that can list its
   * commands without a turn (Codex's app-server) speaks for the provider; an
   * ACP adapter handles the same names when they are sent as the prompt.
   */
  async listCommands(request: CommandListRequest): Promise<SlashCommand[]> {
    if (!this.fallback?.listCommands) return []
    return this.fallback.listCommands(request)
  }

  async create(session: AdapterSession): Promise<ProviderAdapter> {
    // A prior ACP fallback may still own live native agents. Reuse that
    // process rather than opening the same conversation in a second transport.
    if (this.fallback?.hasLiveSession?.(session.sessionId)) return this.fallback.create(session)
    const guarded = session.toolGuard !== undefined && this.toolGuard !== undefined
    if (this.fallback && (guarded || needsNativeTier(this.kind, session.speed))) {
      // The parked adapter must let go of the thread first.
      await acpSessionPool.release(session.sessionId)
      return this.fallback.create(session)
    }
    if (this.launch !== null) {
      try {
        const adapter = await createAcpAdapter(
          this.launch,
          session,
          undefined,
          this.onAuthRequired ?? undefined,
          this.mcpServers(session),
          systemInstructionsMeta(this.kind, session.instructions),
          acpSessionPool,
        )
        log.info('turn started over ACP', { kind: this.kind, launch: this.launch.label })
        publishAdvertisedEfforts(this.kind, adapter.advertisedEfforts)
        publishAdvertisedModels(this.kind, adapter.advertisedModels)
        return adapter
      } catch (error) {
        if (this.fallback === null || !shouldFallBack(error)) throw error
        log.warn('ACP transport failed; using legacy CLI driver', {
          kind: this.kind,
          error: String(error instanceof Error ? error.message : error),
        })
      }
    }
    if (this.fallback === null) {
      throw new Error(`no transport available for ${this.kind}`)
    }
    return this.fallback.create(session)
  }
}
export { acpSessionPool, AcpSessionPool } from './session-pool'
