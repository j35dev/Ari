import { open, readFile, readdir, realpath, stat } from 'node:fs/promises'
import { homedir, hostname, tmpdir } from 'node:os'
import { basename, dirname, isAbsolute, join, resolve, sep } from 'node:path'
import {
  app,
  BrowserWindow,
  dialog,
  ipcMain,
  Notification,
  shell,
  safeStorage,
  type WebContents,
  type IpcMainEvent,
} from 'electron'
import type * as NodePty from '@lydell/node-pty'
import { ControlFailure } from '@ari/contracts/agent-control'
import type { JournalEvent } from '@ari/contracts/events'
import type { DriverKind } from '@ari/contracts/common'
import type { ResetChoice } from '@ari/contracts/usage-reset'
import { cliKindSchema } from '@ari/contracts/settings'
import {
  antigravityModels,
  antigravitySessionModel,
  ANTIGRAVITY_MODEL_RESTRICTION,
  isAntigravityGeminiModel,
} from '@ari/providers/antigravity/policy'
import { driverKindSchema } from '@ari/contracts/common'
import type { NavigateFrame, RpcResults, SessionEventFrame } from '@ari/contracts/rpc'
import type { Project } from '@ari/contracts/project'
import type { ProvidersUpdateFrame } from '@ari/contracts/rpc'
import type { AppUpdateFrame } from '@ari/contracts/rpc'
import type { Settings } from '@ari/contracts/settings'
import { createLogger } from '@ari/shared/logger'
import { CoworkService, registerCoworkRpc } from './cowork'
import { registerCoworkHostRpc } from './cowork-host'
import { createCoworkHost } from './cowork-host-electron'
import { CoworkProfiles } from './cowork-profile'
import { ActivityLog, ProfileStore } from './profile'
import { CoworkAgents } from './cowork-agents'
import { CoworkFiles } from './cowork-files'
import { assignedNotice, coworkNotice } from './cowork-notices'
import { IPC_METHODS, isTrustedIpcSender } from './ipc-methods'
import { Engine } from './engine'
import { RemoteService } from './remote'
import { filePushStorage, RemotePush } from './remote-push'
import { MachinesService } from './machines'
import { SSH_ROUTE_AUDIENCE } from '@ari/contracts/route-auth'
import { registerMachinesRpc, subscribeMachineStream } from './machines-rpc'
import {
  BotService,
  ComputerService,
  registerBotsRpc,
  registerComputerRpc,
  registerTeamsRpc,
  TeamService,
} from './bots'
import { ChiefService, registerChiefsRpc } from './chiefs'
import {
  startWebMcpServer,
  webSessionServer,
  webStdioServers,
  type WebMcpHandle,
} from './bots/web-mcp'
import { createPageSearch } from './bots/web-page-search'
import {
  MarketplaceService,
  registerMarketplaceRpc,
  toAcpMcpServers,
  toCoreMcpServers,
  toPiMcpServers,
  toSdkMcpServers,
} from './marketplace'
import { isBotSession } from '@ari/contracts/bots'
import { RemoteConnectService } from './remote-connect'
import { forkRemoteSession } from './remote-fork'
import { catalogEfforts, catalogModes, remoteCatalogProviders } from './remote-catalog'
import { cachedEffortLookup } from './remote-efforts'
import { hostSecretBox, resolveSecretBox, safeStorageBox } from './secret-box'
import { RemoteOrigins } from './remote-origins'
import { TailscaleServe, type TailscaleState } from './tailscale'
import { TailscaleFunnel } from './tailscale-funnel'
import { PhoneLink } from './phone-link'
import { probeLink } from './phone-link-probe'
import { CoworkTunnel, ensureCloudflared } from './cowork-tunnel'
import { mobileWebRoot } from './mobile-web-root'
import { descendantIds } from './subtree-ids'
import { destroyArchivedRecord, emptyArchive, type ArchiveRow } from './empty-archive'
import { startAgentRuntime, dropSessionResources, revokeArchivedSessions } from './agent-runtime'
import { registerOrchestrationRpc } from './orchestration-runtime'
import { AttachmentStore } from './attachments'
import { SnapshotsService } from './snapshots/service'
import { createSession, type SessionCreateDeps } from './session-create'
import { launchEffortLookup } from './launch-efforts'
import { createProject, defaultProjectsFolder, placeProject } from './project-create'
import { ProjectClones, readCloneSource } from './project-clone'
import { MachineAgents } from './machine-agents'
import { MachineAgentsStore } from './machine-agents-store'
import { RemoteAgents } from './remote-agents'
import { FoundRepositoryList } from './found-repositories'
import { repositoryIdentities } from './remote-host-metadata'
import { AriaThread } from './aria-thread'
import { TriageService } from './triage/service'
import { TriageCaseStore } from './triage/case-store'
import { TriageSource } from './triage/source'
import { TriageGitHub } from './triage/github'
import { collectContext } from './triage/diagnostics'
import { triageLog, runTriageChecks, stopTriageChecks, saveTriageBuild } from './triage/runtime'

declare const __ARI_BUILD_COMMIT__: string | null
import { createExternalTaskHost } from './external/task-host'
import { SlackService } from './integrations/slack/service'
import { ProjectContextCache, ProjectSelection, originRemote } from './project-context'
import { WalkCache } from './file-index'
import {
  commit as gitCommit,
  performGitAction,
  push as gitPush,
  stage as gitStage,
} from './git-actions'
import { ensureParentDir, writeTextFile } from './fs-write'
import { resolveInsideRoots, resolveScopedPath } from './path-jail'
import { RunningTurnCounter } from './running-turns'
import { SessionNotifier } from './session-notifier'
import { ResumeSchedule, routineHost } from './resume-schedule'
import { controlCliApproval } from '@ari/engine/control-cli'
import { sentByPerson } from '@ari/engine/dispatcher'
import { helmBotsBlock, helmBotTeamsBlock, helmChiefsBlock, helmSnapshot } from '@ari/engine/helm'
import { initialReadModel } from '@ari/engine/projection'
import { modelTitleStrategy } from '@ari/engine/title'
import type { SessionListEntry } from '@ari/engine/session-store'
import { onMachine } from '@ari/engine/control-machines'
import { ManagedWorkspaces } from '@ari/engine/git'
import type { MachineView } from '@ari/contracts/machines'
import { isHelmSession, isHiddenProjectId } from '@ari/contracts/helm'
import { isChatProjectId } from '@ari/contracts/loose'
import type { CreatedProject, HelmProject } from '@ari/contracts/agent-control'
import { RpcRegistry } from './rpc-registry'
import { AppNavigation } from './app-navigation'
import { newestFirst } from './newest-first'
import { streamSessionReplay } from './session-replay'
import { fetchAllowanceReading, ProviderAllowanceReader } from './provider-allowance'
import { resetCreditId, resetCreditService } from './reset-credits'
import { searchProjectContent } from './content-search'
import { SourceControlHost } from './source-control-host'
import { SourceControlLive } from './source-control-live'
import { listScripts } from './scripts-list'
import { registerMusicEngine } from './music-engine'
import { CcusageReports } from './ccusage/reports'
import { CcusageTool } from './ccusage/tool'
import { VoiceService } from './speech/voice-service'
import { VoiceTurn } from './speech/voice-turn'
import { GroqKeyStore } from './speech/groq-key'
import { GroqSpeech } from './speech/groq'
import { voiceModel } from './speech/voice-model'
import { SpeechService } from './speech/service'
import { grantSpeechMicrophone } from './speech/permissions'
import { createPullRequest } from './gh-pr'
import { writeCommitMessage } from './commit-message'
import { installedEditors, openInEditor } from './editors'
import { listHubItems, viewHubItem } from './github-hub'
import {
  getEndpointStore,
  botsRoot,
  getChatFolders,
  getProjectStore,
  getSessionStore,
  getSettingsStore,
  getHostingService,
  loadProject,
  sessionsRoot,
} from './store'
import { WorktreeRoots } from './worktree-roots'
import {
  TerminalService,
  ptyUnavailableReason,
  type PtyFactory,
  type PtyLike,
} from './terminal-service'
import { BrowserService, hideGuestsOnShellReset } from './browser-service'
import { clearBotBrowser, hostedBrowserGuestFactory } from './browser-electron'
import { startBrowserMcpServer, writeBrowserMcpProxy, type BrowserMcpHandle } from './browser-mcp'
import { buildExtensionInventory, readInventoriedSkill } from './extension-inventory'
import {
  ensureProjectWatched,
  getIndexedFiles,
  sameRoot,
  stopWatchingProject,
  stopWatchingUnder,
  watchedFiles,
} from './watcher-bridge'
import { createAppUpdater } from './updater'
import type { UpdateController } from './update-controller'
import { applyThemeToWindow, registerWindowControls } from './window'
import { ThemeLibrary } from './theme-library'
import type { FrontendLibrary } from './frontends'
import type { FrontendLibraryEvent } from '@ari/contracts/frontends'
import { WidgetLibrary } from './widget-library'
import { getThemeAssetStore } from './theme-asset-protocol'
import { resolveCustomTheme } from '@ari/ui/custom-themes'
import { themeOf } from '@ari/ui/themes'
import { DriverRegistry } from '@ari/providers/registry'
import {
  ClaudeDriver,
  ClaudeCliDriver,
  claudeOneShot,
  claudeSessionPool,
  type ClaudeMcpServers,
  withClaudeQuery,
} from '@ari/providers/claude'
import { probeClaudeCatalog } from '@ari/providers/claude/catalog'
import { CodexDriver } from '@ari/providers/codex'
import { probeCodexModelCatalog } from '@ari/providers/codex/model-catalog'
import { OpencodeDriver } from '@ari/providers/opencode'
import {
  OpencodeSdkDriver,
  opencodeServerPool,
  resolveOpencodeTransport,
} from '@ari/providers/opencode/sdk'
import { opencodeGeneration, readOpencodeCatalog } from '@ari/providers/opencode/catalog'
import { GrokDriver } from '@ari/providers/grok'
import { PiDriver } from '@ari/providers/pi'
import { probePiCatalog } from '@ari/providers/pi/catalog'
import { QoderDriver, qoderSessionPool } from '@ari/providers/qoder'
import { HermesDriver } from '@ari/providers/hermes'
import type { DetectEnvironment, Detection } from '@ari/providers/types'
import { openLocalFileLink, resolveLocalFileTarget } from './local-file-link'
import { sharedFileUrl } from './shared-file-protocol'
import { processEnvWithPath, resolveDetectionEnvironment } from '@ari/providers/shell-env'
import { CatalogService } from '@ari/providers/catalog-service'
import {
  agentDefaultModel,
  catalogSource,
  effortsFor,
  modelsFor,
  modesFor,
  resolveOfferedModel,
  setAgentDefaultModel,
  setDynamicEfforts,
  setDynamicModes,
} from '@ari/providers/catalogs'
import { agentModesFromSession } from '@ari/providers/acp/modes'
import {
  mergeEffortCatalogs,
  thoughtEffortsFromMeta,
  thoughtEffortsFromSession,
} from '@ari/providers/acp/thought'
import { createUpdateChecker } from '@ari/providers/updates'
import { missingPrerequisite, planFor } from '@ari/providers/package-manager'
import { ProviderProbes, ProviderUpdates } from './provider-updates'
import { providerUpdateSessions } from './provider-update-sessions'
import { programOnPath } from '@ari/providers/install'
import { checkNativeLatest, nativeCheckCommand } from './provider-update-checks'
import {
  AcpDriver,
  acpSessionPool,
  attachModelEfforts,
  modelsFromConfigOptions,
} from '@ari/providers/acp'
import { resolveAcpLaunch, probeLaunch, probeSessionMeta } from '@ari/providers/acp/launches'
import { openProviderSetupTerminal } from './provider-setup'
import { ProviderAccounts } from './provider-accounts'
import { detectConnection, driverLabelOf, unavailableReason } from './provider-connections'
import { detectDriver, detectionRound, forgetVersions } from '@ari/providers/detector'
import { providerEnvironment, setProviderEnvironment } from './provider-env'
import type { AcpLaunch, AcpMcpServer } from '@ari/providers/acp/connection'
import { currentModelId } from '@ari/providers/acp/protocol'
import type { AcpTerminalLogin } from '@ari/providers/acp/protocol'
import {
  ProviderAuthState,
  probeProviderAuth,
  resolveProviderLogins,
  toLoginMethods,
} from './provider-auth'
import type { AuthProbeConnection, AuthProbeDeps } from './provider-auth'
import {
  listProviderConfigFiles,
  providerRevealTarget,
  readProviderConfig,
  writeProviderConfig,
} from './provider-config'
import { importPiSessionCandidate, listImportableSessions } from './session-import'
import type { SessionImportDeps } from './session-import'
import type { AdapterSession, Driver, SessionMcpServer } from '@ari/providers/driver'
import { AriCoreDriver } from '@ari/ari-core/driver'
import { McpServerStore, mergeCoreMcp, publicMcpServer } from '@ari/ari-core/mcp-servers'
import { sanitizeMcpSegment } from '@ari/ari-core/mcp-tools'
import {
  listAriCoreSkills,
  readTrustedSkillRoots,
  setWorkspaceSkillTrust,
} from '@ari/ari-core/skills'
import { BUILT_IN_TOOLS } from '@ari/ari-core/tools'
import { FileConversationStore } from '@ari/ari-core/conversation-store'
import type { McpServerConfig } from '@ari/ari-core/mcp-servers'
import { todoFilenameFor } from '@ari/ari-core/todo'

const log = createLogger('desktop:rpc')
let speechService: SpeechService | null = null

/** `ARI_OPENCODE_TRANSPORT`: `sdk` (default), `acp`, or `cli`. */
function opencodeTransport(): ReturnType<typeof resolveOpencodeTransport> {
  return resolveOpencodeTransport(process.env['ARI_OPENCODE_TRANSPORT'])
}

/** OpenCode's catalog from its shared server; null when the server cannot start. */
async function probeOpencodeServerCatalog(
  binaryPath: string,
  version: string | null,
  env: Record<string, string | undefined>,
): Promise<Awaited<ReturnType<typeof readOpencodeCatalog>> | null> {
  try {
    return await readOpencodeCatalog({
      binary: binaryPath,
      generation: opencodeGeneration(version, binaryPath),
      env,
      directory: homedir(),
    })
  } catch (error) {
    log.debug('OpenCode server catalog failed; trying ACP', { error: String(error) })
    return null
  }
}

/**
 * Providers that can advertise their own model lists. ACP adapters that
 * resolve through npx are probed with `--no-install`.
 */
function modelProbeKinds(): DriverKind[] {
  if (process.env['ARI_ACP'] === '0')
    return opencodeTransport() === 'sdk' ? ['codex', 'opencode', 'pi'] : ['codex', 'pi']
  return ALL_CLI_KINDS
}

/**
 * How long a catalog probe waits for the agent to start. The same ceiling a
 * real session gets: at boot six probes start together, and Claude's adapter
 * (npx resolution plus a Node start) took 11 s alone on a busy machine, so a
 * tighter budget dropped exactly the probe whose reasoning levels matter most.
 */
const PROBE_HANDSHAKE_MS = 45_000

/** Reads the agent's advertised models through its native or ACP transport. */
async function probeProviderModels(
  kind: DriverKind,
): Promise<RpcResults['providers.models'][number]['models'] | null> {
  if (providerUpdatesRef?.unavailable(kind)) return null
  return providerProbes.run(kind, () => readProviderModels(kind))
}

async function readProviderModels(
  kind: DriverKind,
): Promise<RpcResults['providers.models'][number]['models'] | null> {
  const environment = await resolveDetectionEnvironment()
  const detection = await detectConfigured(kind, environment)
  if (!detection.binaryPath) return null
  // Detection searches the enriched PATH, so the probe processes must run with
  // it too: a shim found there is only runnable if the child can also resolve
  // the runtime it shells out to (GUI launches inherit a thin process PATH).
  const probeEnv = { ...processEnvWithPath(environment.pathEnv), ...providerEnvironment(kind) }
  if (kind === 'pi') {
    const catalog = await probePiCatalog(detection.binaryPath, homedir(), probeEnv)
    setDynamicEfforts(kind, catalog.efforts)
    setDynamicModes(kind, { currentId: null, options: [] })
    setAgentDefaultModel(kind, catalog.defaultModelId)
    return catalog.models
  }
  if (kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp') {
    const catalog = await probeClaudeCatalog(detection.binaryPath, homedir(), probeEnv)
    setDynamicEfforts(kind, catalog.efforts)
    setDynamicModes(kind, catalog.modes)
    setAgentDefaultModel(kind, catalog.defaultModelId)
    return catalog.models
  }

  if (kind === 'opencode' && opencodeTransport() === 'sdk') {
    const catalog = await probeOpencodeServerCatalog(
      detection.binaryPath,
      detection.version,
      probeEnv,
    )
    if (catalog !== null && catalog.models.length > 0) {
      setDynamicEfforts(kind, catalog.efforts)
      // Permissions are rules on the session here, not agent modes to pick.
      setDynamicModes(kind, { currentId: null, options: [] })
      setAgentDefaultModel(kind, catalog.defaultModelId)
      return catalog.models
    }
  }

  if (kind === 'codex') {
    try {
      const catalog = await probeCodexModelCatalog(detection.binaryPath, homedir(), {
        env: probeEnv,
      })
      if (catalog.models.length > 0) {
        setDynamicEfforts(kind, catalog.efforts)
        setAgentDefaultModel(kind, catalog.defaultModelId)
        return catalog.models
      }
    } catch (error) {
      log.debug('native Codex model probe failed; trying ACP fallback', {
        error: String(error),
      })
    }
  }

  // The ACP transport is what ARI_ACP=0 opts out of; Codex's native probe
  // above is not ACP and has already had its chance.
  if (process.env['ARI_ACP'] === '0') return null

  const launch = resolveAcpLaunch(
    kind,
    {
      cliBinaryPath: detection.binaryPath,
    },
    environment,
  )
  if (launch === null) return null
  const { AcpConnection } = await import('@ari/providers/acp/connection')
  // npx launches must not pull packages just to enumerate models;
  // probeLaunch strips consent so --no-install actually holds.
  const probe = probeLaunch(launch)
  const connection = await AcpConnection.connect({
    launch: probe,
    sessionMeta: probeSessionMeta(kind),
    cwd: homedir(),
    initializeTimeoutMs: PROBE_HANDSHAKE_MS,
    // probeEnv adds the PATH detection resolved, but `connect` spreads
    // runtimeEnv last — so the launch's own variables go back on top. Without
    // that, a CODEX_PATH inherited from the host would beat the binary
    // detection actually found and the probe would read the wrong install.
    runtimeEnv: { ...probeEnv, ...probe.env },
  })
  try {
    const created = await connection.newSession(homedir())
    if (kind === 'antigravity') {
      const config = created.configOptions ?? []
      const offered = modelsFromConfigOptions(config)
      const current = currentModelId(config)
      const modelId = antigravitySessionModel(null, current, offered)
      const selector = config.find((option) => option.category === 'model')
      if (modelId !== current && selector?.id) {
        const refreshed = await connection.setConfigOption(
          created.sessionId as string,
          selector.id,
          modelId,
        )
        if (refreshed?.length) created.configOptions = refreshed
      }
    }
    const offeredModels = modelsFromConfigOptions(created.configOptions ?? [])
    const models = kind === 'antigravity' ? antigravityModels(offeredModels) : offeredModels
    // Same throwaway session: thought_level / effort, plus Grok's
    // initialize `_meta.modelState` reasoningEfforts when configOptions omit them.
    const efforts = mergeEffortCatalogs(
      thoughtEffortsFromSession(created),
      thoughtEffortsFromMeta(connection.initialize._meta),
    )
    setDynamicEfforts(kind, efforts)
    // Per-model levels are gated by the agent, so read them while the session
    // is open; the picker can then switch models without a second handshake.
    await attachModelEfforts(connection, created, models, efforts)
    // And the permission-mode selector, so the picker can offer the harness's
    // own modes (codex `yolo`, claude `bypassPermissions`) instead of guessing.
    setDynamicModes(kind, agentModesFromSession(created))
    // A fresh session names no model, so its current value is the one a
    // session without a pick will run on — Claude's follows the CLI settings.
    setAgentDefaultModel(kind, currentModelId(created.configOptions))
    return models
  } finally {
    await connection.shutdown()
  }
}

/**
 * Thought/reasoning levels for one kind resolved against a specific model.
 * Effort is per-model on some agents (OpenCode's `effort` option appears
 * only for reasoning-capable models), so the picker asks with the selected
 * model rather than trusting the default-model catalog probe. Throws on
 * transport failure so the caller keeps its catalog fallback.
 */
async function probeEffortsForModel(
  kind: DriverKind,
  modelId: string | null | undefined,
): Promise<{ id: string; label: string; description?: string; current?: boolean }[]> {
  if (providerUpdatesRef?.unavailable(kind)) return []
  return providerProbes.run(kind, () => readEffortsForModel(kind, modelId))
}

async function readEffortsForModel(
  kind: DriverKind,
  modelId: string | null | undefined,
): Promise<{ id: string; label: string; description?: string; current?: boolean }[]> {
  if (
    kind === 'antigravity' &&
    modelId &&
    modelId !== 'default' &&
    !isAntigravityGeminiModel(modelId)
  )
    throw new Error(ANTIGRAVITY_MODEL_RESTRICTION)
  const environment = await resolveDetectionEnvironment()
  const detection = await detectConfigured(kind, environment)
  if (!detection.binaryPath) return []
  if (kind === 'pi') {
    const catalog = await probePiCatalog(detection.binaryPath, homedir(), {
      ...processEnvWithPath(environment.pathEnv),
      ...providerEnvironment(kind),
    })
    const offered =
      modelId && modelId !== 'default'
        ? resolveOfferedModel(modelId, catalog.models)
        : catalog.defaultModelId
    if (offered === null) return []
    return (catalog.models.find((model) => model.id === offered)?.efforts ?? []).map((option) => ({
      ...option,
      ...(offered === catalog.defaultModelId && option.id === catalog.efforts.currentId
        ? { current: true }
        : {}),
    }))
  }
  if (kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp') {
    const catalog = await probeClaudeCatalog(detection.binaryPath, homedir(), {
      ...processEnvWithPath(environment.pathEnv),
      ...providerEnvironment(kind),
    })
    const offered =
      modelId && modelId !== 'default' ? resolveOfferedModel(modelId, catalog.models) : 'default'
    if (offered === null)
      throw new Error(
        `Model ${modelId} is not advertised by the effort probe; refusing to use the default model's effort support.`,
      )
    const model = catalog.models.find((model) => model.id === offered)
    return model?.efforts ?? catalog.efforts.options
  }
  if (kind === 'opencode' && opencodeTransport() === 'sdk') {
    const catalog = await probeOpencodeServerCatalog(detection.binaryPath, detection.version, {
      ...processEnvWithPath(environment.pathEnv),
      ...providerEnvironment(kind),
    })
    if (catalog !== null) {
      const id = modelId && modelId !== 'default' ? modelId : catalog.defaultModelId
      const model = catalog.models.find((entry) => entry.id === id)
      if (model !== undefined) return model.efforts ?? []
      if (id === null) return catalog.efforts.options
    }
  }
  if (process.env['ARI_ACP'] === '0') return []
  const launch = resolveAcpLaunch(kind, { cliBinaryPath: detection.binaryPath }, environment)
  if (launch === null) return []
  const { AcpConnection } = await import('@ari/providers/acp/connection')
  const probeEnv = { ...processEnvWithPath(environment.pathEnv), ...providerEnvironment(kind) }
  const probe = probeLaunch(launch)
  const connection = await AcpConnection.connect({
    launch: probe,
    sessionMeta: probeSessionMeta(kind),
    cwd: homedir(),
    initializeTimeoutMs: PROBE_HANDSHAKE_MS,
    runtimeEnv: { ...probeEnv, ...probe.env },
  })
  try {
    const created = await connection.newSession(homedir())
    let configOptions = created.configOptions ?? []
    if (kind === 'antigravity')
      modelId = antigravitySessionModel(
        modelId ?? null,
        currentModelId(configOptions),
        modelsFromConfigOptions(configOptions),
      )
    if (typeof modelId === 'string' && modelId.length > 0) {
      const modelOption = configOptions.find((o) => o.category === 'model' && o.type === 'select')
      // Matched the way a turn applies it, so a registry id asks for the
      // levels of the agent's row for that model, not the default model's.
      const offered = resolveOfferedModel(modelId, modelsFromConfigOptions(configOptions))
      if (modelOption?.id !== undefined && offered === null && modelId !== 'default')
        throw new Error(
          `Model ${modelId} is not advertised by the effort probe; refusing to use the default model's effort support.`,
        )
      if (modelOption?.id !== undefined && offered !== null) {
        const refreshed = await connection.setConfigOption(
          created.sessionId as string,
          modelOption.id,
          offered,
        )
        if (refreshed !== null && refreshed !== undefined && refreshed.length > 0) {
          configOptions = refreshed
        }
      }
    }
    const catalog = mergeEffortCatalogs(
      thoughtEffortsFromSession({ ...created, configOptions }),
      thoughtEffortsFromMeta(connection.initialize._meta),
    )
    if (catalog.options.length > 0) setDynamicEfforts(kind, catalog)
    return catalog.options.map((option) => ({
      id: option.id,
      label: option.label,
      ...(option.description !== undefined ? { description: option.description } : {}),
      ...(catalog.currentId === option.id ? { current: true as const } : {}),
    }))
  } finally {
    await connection.shutdown()
  }
}

/**
 * Every CLI kind probed by `providers.detect`, regardless of hydration state,
 * so the providers grid is complete even while drivers are still registering.
 */
const ALL_CLI_KINDS: DriverKind[] = [
  'claude',
  'codex',
  'opencode',
  'grok',
  'pi',
  'hermes',
  'qoder',
  'muse',
  'antigravity',
]
/** CLIs plus Ari Core — catalogs, detections, and the effort chip all use this. */
const ALL_PROVIDER_KINDS: DriverKind[] = [...ALL_CLI_KINDS, 'ari-core']

let settingsLoaded: Promise<unknown> | null = null

/** Resolves once settings are read from disk; until then `current` is only the defaults. */
function settingsReady(): Promise<unknown> {
  settingsLoaded ??= getSettingsStore()
    .load()
    .catch((error: unknown) => {
      // Not remembered: one failed read must not leave every provider on
      // "detection failed" until Ari is restarted.
      log.warn('settings load failed; detecting with what is in memory', { error: String(error) })
      settingsLoaded = null
    })
  return settingsLoaded
}

/** One provider's detection with the user's connection settings applied. */
async function detectConfigured(kind: DriverKind, env: DetectEnvironment): Promise<Detection> {
  await settingsReady()
  // Verification unfreezes this only after the updater has exited.
  if (providerUpdatesRef?.installing(kind)) {
    const previous = providerUpdatesRef.preservedDetection(kind)
    if (previous) return previous
  }
  // The account's variables go in with the rest, so the sign-in looked for is
  // the one of the account in use.
  const account = providerEnvironment(kind)
  const separateAccount = Object.keys(account).length > 0
  return providerProbes.run(kind, () =>
    detectConnection(
      kind,
      { ...env, vars: { ...env.vars, ...account }, separateAccount },
      getSettingsStore().current,
    ),
  )
}

/** Short cache so mount-time detect calls from several views share one probe round. */
let detectionCache: { at: number; value: Promise<RpcResults['providers.detect']> } | null = null
const DETECTION_CACHE_TTL_MS = 30_000

/** Live auth walls + preflight verdicts per provider (M29.3). */
const providerAuth = new ProviderAuthState()

/**
 * Preflight seam for {@link probeProviderAuth}. Npx launches get
 * `--no-install`, so checking a login never downloads a package.
 */
const authProbeDeps: AuthProbeDeps = {
  detections: () => probeAllDetections(),
  connect: async (kind, binaryPath): Promise<AuthProbeConnection | null> => {
    if (kind === 'pi') {
      return {
        terminalLogins: [],
        newSession: async (cwd) => {
          const environment = await resolveDetectionEnvironment()
          const catalog = await probePiCatalog(binaryPath, cwd, {
            ...processEnvWithPath(environment.pathEnv),
            ...providerEnvironment(kind),
          })
          if (catalog.defaultModelId === null) throw new Error('Pi has no active model.')
        },
        shutdown: () => Promise.resolve(),
      }
    }
    if (kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp') {
      const logins: AcpTerminalLogin[] = [
        {
          methodId: 'claude-login',
          name: 'Claude Code',
          description: 'Sign in with Claude Code.',
          command: binaryPath,
          args: ['auth', 'login'],
        },
      ]
      return {
        terminalLogins: logins,
        newSession: (cwd) =>
          withClaudeQuery(
            binaryPath,
            cwd,
            { ...process.env, ...providerEnvironment(kind) },
            async (runtime) => {
              const account = await runtime.accountInfo()
              if (
                !account.email &&
                !account.organization &&
                (!account.tokenSource || account.tokenSource === 'none') &&
                (!account.apiKeySource || account.apiKeySource === 'none') &&
                (!account.apiProvider || account.apiProvider === 'firstParty')
              ) {
                throw Object.assign(new Error('Claude Code requires sign-in.'), {
                  code: -32000,
                  logins,
                })
              }
              return account
            },
            20_000,
          ),
        shutdown: () => Promise.resolve(),
      }
    }
    const launch = resolveAcpLaunch(kind, {
      cliBinaryPath: binaryPath,
    })
    if (launch === null) return null
    const { AcpConnection } = await import('@ari/providers/acp/connection')
    return AcpConnection.connect({
      launch: probeLaunch(launch),
      sessionMeta: probeSessionMeta(kind),
      cwd: homedir(),
      initializeTimeoutMs: 20_000,
      runtimeEnv: providerEnvironment(kind),
    })
  },
  cwd: () => homedir(),
}

/** Enriched detections (update info) cached for an hour; refreshed in background. */
let updateCache: { at: number; value: RpcResults['providers.detect'] } | null = null
const UPDATE_CACHE_TTL_MS = 60 * 60 * 1000
/** Bumped to drop in-flight enrichments that raced an install/re-scan. */
let enrichGeneration = 0
let enrichInFlight: Promise<RpcResults['providers.detect']> | null = null

let providerUpdatesRef: ProviderUpdates | null = null
/** The person's profile and activity, once the team services are built. */
let profileRef: ProfileStore | null = null
let activityRef: ActivityLog | null = null
const providerProbes = new ProviderProbes()

const updateChecker = createUpdateChecker({
  latestFor: async (detection) => {
    if (!nativeCheckCommand(detection)) return undefined
    // Do not let background update checks hold the executable being replaced.
    if (
      providerUpdatesRef?.unavailable(detection.kind) &&
      !providerUpdatesRef.verifying(detection.kind)
    )
      return detection.latestVersion ?? null
    return providerProbes.run(detection.kind, async () => {
      const env = await resolveDetectionEnvironment()
      if (
        providerUpdatesRef?.unavailable(detection.kind) &&
        !providerUpdatesRef.verifying(detection.kind)
      )
        return detection.latestVersion ?? null
      return checkNativeLatest(detection, processEnvWithPath(env.pathEnv))
    })
  },
})

function mergeUpdateFields(
  raw: RpcResults['providers.detect'],
  enriched: RpcResults['providers.detect'],
): RpcResults['providers.detect'] {
  const byKind = new Map(enriched.map((detection) => [detection.kind, detection]))
  return raw.map((detection) => {
    const match = byKind.get(detection.kind)
    // Update info describes one install; a row now pointing at another binary
    // would otherwise be offered an update it already has, or denied one.
    if (match === undefined || match.version !== detection.version) return detection
    return {
      ...detection,
      latestVersion: match.latestVersion,
      updateAvailable: match.updateAvailable,
    }
  })
}

/**
 * Session titles and commit messages come from Claude Haiku through the installed Claude Code,
 * signed in as the active Claude account. Without a usable Claude Code this
 * rejects, and the title strategy falls back to tidying the prompt.
 */
async function askHaiku(system: string, prompt: string): Promise<string> {
  const claude = (await rawDetections()).find((detection) => detection.kind === 'claude')
  if (!claude?.binaryPath || claude.authStatus === 'unauthenticated') {
    throw new Error('Claude Code is not available')
  }
  const environment = await resolveDetectionEnvironment()
  return claudeOneShot(claude.binaryPath, {
    system,
    prompt,
    model: 'haiku',
    // Neutral ground: no project CLAUDE.md or hooks near this call.
    cwd: tmpdir(),
    env: { ...processEnvWithPath(environment.pathEnv), ...providerEnvironment('claude') },
  })
}

/** One kind's detection; a probe that throws becomes a row saying so, not a failed round. */
async function detectSafely(kind: DriverKind, env: DetectEnvironment): Promise<Detection> {
  try {
    return await detectConfigured(kind, env)
  } catch (error) {
    log.error('detection crashed', { kind, error: String(error) })
    return {
      kind,
      installed: false,
      binaryPath: null,
      version: null,
      authStatus: 'unknown',
      authReason: 'Detection failed - see logs.',
    }
  }
}

function rawDetections(force = false): Promise<RpcResults['providers.detect']> {
  if (force) {
    detectionCache = null
    // A forced round (rescan, after an install) reads versions again too.
    forgetVersions()
  }
  if (detectionCache === null || Date.now() - detectionCache.at > DETECTION_CACHE_TTL_MS) {
    // GUI-launched processes inherit a minimal PATH; the enriched env layers
    // in login-shell + version-manager dirs so terminal-installed CLIs resolve.
    detectionCache = {
      at: Date.now(),
      value: resolveDetectionEnvironment().then((env: DetectEnvironment) => {
        const round = detectionRound(env)
        return Promise.all(ALL_PROVIDER_KINDS.map((kind) => detectSafely(kind, round)))
      }),
    }
  }
  return detectionCache.value
}

/**
 * `checked` names the kinds this round looked for again, so a settings page
 * waiting on one provider is not answered by a round about another. Absent
 * means all of them; empty means only update info changed.
 */
function publishDetections(
  detections: RpcResults['providers.detect'],
  checked?: readonly DriverKind[],
): void {
  rpcRegistryRef?.publish('providers.updates', {
    type: 'detections',
    detections,
    ...(checked === undefined ? {} : { checked: [...checked] }),
  } satisfies ProvidersUpdateFrame)
}

function startEnrichment(
  detections: RpcResults['providers.detect'],
): Promise<RpcResults['providers.detect']> {
  const generation = ++enrichGeneration
  const promise = updateChecker
    .enrich(detections as Detection[])
    .then((enriched) => {
      if (generation !== enrichGeneration) return enriched
      updateCache = { at: Date.now(), value: enriched }
      publishDetections(enriched, [])
      return enriched
    })
    .catch((error: unknown) => {
      log.debug('update enrichment failed', { error: String(error) })
      if (generation === enrichGeneration) publishDetections(detections, [])
      return detections
    })
  enrichInFlight = promise
  void promise.finally(() => {
    if (enrichInFlight === promise) enrichInFlight = null
  })
  return promise
}

function probeAllDetections(): Promise<RpcResults['providers.detect']> {
  const pending = rawDetections()
  void pending
    .then((detections) => {
      if (updateCache !== null && Date.now() - updateCache.at < UPDATE_CACHE_TTL_MS) return
      void startEnrichment(detections)
    })
    .catch((error: unknown) => log.debug('detection failed', { error: String(error) }))
  return pending.then((detections) => {
    if (updateCache !== null && Date.now() - updateCache.at < UPDATE_CACHE_TTL_MS) {
      return mergeUpdateFields(detections, updateCache.value)
    }
    return detections
  })
}

let redetectQueue: Promise<unknown> = Promise.resolve()

/** Rounds that replace the detection cache run one at a time, each on the last one's result. */
function queueRound<T>(round: () => Promise<T>): Promise<T> {
  const done = redetectQueue.then(round)
  redetectQueue = done.catch(() => undefined)
  return done
}

/**
 * Looks for providers again after a rescan or a connection setting change:
 * all of them, or only `kinds` so one edited path is not held up by the
 * slowest CLI on the machine. The fresh rows go out at once and again when
 * update info lands. A full round also re-registers every driver; the caller
 * of a partial one does that itself, without waiting its turn here.
 */
function redetect(kinds?: readonly DriverKind[]): Promise<RpcResults['providers.detect']> {
  return queueRound(async () => {
    let detections: RpcResults['providers.detect']
    if (kinds === undefined) {
      detections = await rawDetections(true)
      if (driverRegistryRef !== null) hydrateDrivers(driverRegistryRef)
    } else {
      const env = detectionRound(await resolveDetectionEnvironment())
      // A changed path or a finished update: these kinds read their version again.
      forgetVersions(kinds)
      const fresh = await Promise.all(kinds.map((kind) => detectSafely(kind, env)))
      // Read after the probes, so whatever landed while they ran is kept. The
      // last round however old: its other rows are only carried over, and
      // waiting on a full re-probe is the delay this avoids.
      const previous = await (detectionCache?.value ?? rawDetections())
      detections = previous.map((row) => fresh.find((next) => next.kind === row.kind) ?? row)
      detectionCache = { at: Date.now(), value: Promise.resolve(detections) }
    }
    const known =
      updateCache === null ? detections : mergeUpdateFields(detections, updateCache.value)
    publishDetections(known, kinds)
    void startEnrichment(detections)
    return known
  })
}

/** Force a re-probe + enrichment and publish the result (post-install auto-sync). */
function refreshDetections(): Promise<RpcResults['providers.detect']> {
  // Wrapped so the queue is held for the probes only, not for the registry
  // lookup that follows them.
  return queueRound(async () => {
    updateCache = null
    enrichGeneration += 1
    return { enriched: startEnrichment(await rawDetections(true)) }
  }).then((round) => round.enriched)
}

/** One provider by its files alone. No program is started, so nothing waits on a slow one. */
async function detectBriefly(kind: DriverKind): Promise<Detection> {
  const env = await resolveDetectionEnvironment()
  await settingsReady()
  const account = providerEnvironment(kind)
  return detectConnection(
    kind,
    {
      ...env,
      vars: { ...env.vars, ...account },
      separateAccount: Object.keys(account).length > 0,
    },
    getSettingsStore().current,
    (of, from, options) => detectDriver(of, from, { ...options, readVersion: false }),
  )
}

async function detectionsForClient(): Promise<RpcResults['providers.detect']> {
  const detections = await probeAllDetections()
  if (updateCache !== null && Date.now() - updateCache.at < UPDATE_CACHE_TTL_MS) {
    return mergeUpdateFields(detections, updateCache.value)
  }
  if (enrichInFlight !== null) return enrichInFlight
  return detections
}

/**
 * Module-level hook so the detection round can publish stream frames without
 * threading the registry through every helper; set during registerRpc.
 */
let rpcRegistryRef: RpcRegistry | null = null
let driverRegistryRef: DriverRegistry | null = null
/** Process-wide like the detection cache: its samples are per provider, not per window. */
let allowanceReaderRef: ProviderAllowanceReader | null = null
let accountsRef: ProviderAccounts | null = null
let engineRef: Engine | null = null
let catalogServiceRef: CatalogService | null = null

/**
 * The accounts each provider can run as, built once per process. Switching the
 * one in use changes who every later process for that provider runs as, so
 * what was remembered about the previous account (its usage, a refused
 * sign-in, whether it is signed in at all) is dropped and looked up again.
 */
function providerAccounts(userData: string): ProviderAccounts {
  accountsRef ??= new ProviderAccounts({
    root: join(userData, 'provider-accounts'),
    settings: () => getSettingsStore().current,
    update: (patch) => getSettingsStore().update(patch),
    detectEnvironment: () => resolveDetectionEnvironment(),
    binaryPath: async (kind) => (await detectBriefly(kind)).binaryPath,
    busy: async (kind) => {
      const engine = engineRef
      if (engine === null) return false
      const sessions = await getSessionStore().listSessions()
      return sessions.some(
        (session) => session.driverKind === kind && engine.hasLiveTurn(session.id),
      )
    },
    changed: (kind, what) => {
      if (what === 'active') {
        providerAuth.clear(kind)
        allowanceReaderRef?.forget(kind)
        // Another account can be on another plan, with other models.
        void redetect([kind])
          .then(() => catalogServiceRef?.refresh())
          .catch((error: unknown) =>
            log.warn('redetect after an account switch failed', { error: String(error) }),
          )
      }
      rpcRegistryRef?.publish('providers.updates', {
        type: 'accounts',
        kind,
        active: what === 'active',
      } satisfies ProvidersUpdateFrame)
    },
  })
  return accountsRef
}
/**
 * Built once per process: a second window must not arm a second check timer,
 * so the controller rebinds to whichever registry is current when it speaks.
 */
let appUpdaterRef: UpdateController | null = null
/**
 * Remote access as well is process-wide: a second window must show the same
 * gateway and the same paired devices rather than starting its own listener
 * on a port the first one already holds.
 */
/** Set once a runtime has started in this process; see `AgentRuntimeOptions.recover`. */
let agentRuntimeStarted = false
/** Set once the bot service exists; event publication starts before it does. */
let botsRef: BotService | null = null
let chiefsRef: ChiefService | null = null
let teamsRef: TeamService | null = null
let remoteRef: RemoteService | null = null
/** Web Push to paired phones; outlives a window, as the gateway does. */
let remotePushRef: RemotePush | null = null
/** Aria's chat, for the remote gateway, which is built before the thread is. */
let ariaRef: AriaThread | null = null
function ariaThread(): AriaThread {
  if (ariaRef === null) throw new Error('Aria is still starting on this computer.')
  return ariaRef
}
let machinesRef: MachinesService | null = null
/** Agents that sessions here run on those computers. */
let machineAgentsRef: MachineAgents | null = null
/** Whose clones this PC's own window asks for, beside those of paired devices. */
const LOCAL_CLONES = 'local'
let remoteConnectRef: RemoteConnectService | null = null

function requireRemote(): RemoteService {
  if (remoteRef === null) throw new Error('Phone access is still starting on this computer.')
  return remoteRef
}

/** The port the gateway is bound to, or the one settings name before it runs. */
function gatewayPort(): number {
  const origin = remoteRef?.state().origin ?? null
  const bound = origin === null ? Number.NaN : Number(new URL(origin).port)
  return Number.isInteger(bound) && bound > 0 ? bound : getSettingsStore().current.remote.port
}

interface RemoteServices {
  origins: RemoteOrigins
  tailscale: TailscaleServe
  link: PhoneLink
}
let remoteServicesRef: RemoteServices | null = null

/**
 * Tailscale Serve and the origins it contributes, built once per process.
 *
 * Shared rather than per-window because the running gateway reads its allowlist
 * from the {@linkcode RemoteOrigins} instance: a second window refreshing a
 * private copy would leave the listener trusting an origin set nobody updates.
 */
function remoteServices(): RemoteServices {
  if (remoteServicesRef !== null) return remoteServicesRef
  const userData = app.getPath('userData')
  const tailscale: TailscaleServe = new TailscaleServe({
    port: gatewayPort,
    profileDir: userData,
    ours: (mapping) => funnel.owns(mapping),
  })
  const funnel = new TailscaleFunnel({ serve: tailscale, profileDir: userData })
  // The same program and folder Team hosting uses, so it is downloaded once.
  const cloudflared = join(userData, 'cowork-host', 'cloudflared')
  const link = new PhoneLink({
    file: join(userData, 'remote', 'phone-link.json'),
    listen: (options) => requireRemote().startLink(options),
    unlisten: () => requireRemote().stopLink(),
    tunnel: (changed) =>
      new CoworkTunnel({
        binary: () => ensureCloudflared({ dir: cloudflared }),
        home: join(cloudflared, 'home'),
        onChange: changed,
      }),
    funnel,
    probe: probeLink,
    secrets: () => {
      if (!safeStorage.isEncryptionAvailable()) return null
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
        return null
      return safeStorageBox(safeStorage)
    },
    remember: async (kind) => {
      const store = getSettingsStore()
      const next = kind ?? 'none'
      if ((store.current.remote.link ?? 'none') !== next)
        await store.update({ remote: { link: next } })
    },
    devices: () => remoteRef?.state().devices ?? [],
    forget: (deviceId) => void remoteRef?.revokeDevice(deviceId),
    openExternal: (url) => shell.openExternal(url),
    onChange: () => void remoteRef?.publish(),
  })
  remoteServicesRef = {
    tailscale,
    link,
    origins: new RemoteOrigins({
      status: () => tailscale.status(),
      configured: () => getSettingsStore().current.remote.allowedOrigins,
      remember: async (origin) => {
        const store = getSettingsStore()
        if (store.current.remote.allowedOrigins.includes(origin)) return
        await store.update({
          remote: { allowedOrigins: [...store.current.remote.allowedOrigins, origin] },
        })
      },
    }),
  }
  return remoteServicesRef
}

/** Answer for update RPCs that arrive before any window registered the RPC layer. */
const REFUSED = { started: false, reason: 'The update service is not running.' }

/**
 * Arms the periodic release check. Called once the first window has painted,
 * so a check never competes with the launch animation. The controller is
 * process-wide; the call is a no-op after the first.
 */
export function startAppUpdateChecks(): void {
  appUpdaterRef?.start()
}

/**
 * Records a provider's live auth wall and tells the renderer, so a refused
 * turn can offer the agent's own sign-in instead of only reporting failure.
 * The wall outranks any cached preflight verdict.
 */
function publishAuthWall(
  kind: DriverKind,
  wall: { label: string; logins: AcpTerminalLogin[] },
): void {
  providerAuth.recordWall(kind, wall.label, wall.logins)
  log.info('provider needs a login', { kind, logins: wall.logins.map((l) => l.methodId) })
  rpcRegistryRef?.publish('providers.updates', {
    type: 'auth.required',
    kind,
    label: wall.label,
    logins: toLoginMethods(wall.logins, kind),
  } satisfies ProvidersUpdateFrame)
}

let browserMcpHandle: BrowserMcpHandle | null = null
let browserMcpProxyPath: string | null = null

/** The SDK uses the same browser endpoint and per-session bearer as ACP. */
function browserClaudeServers(session: { sessionId: string }): ClaudeMcpServers {
  const handle = browserMcpHandle
  if (!handle) return {}
  return {
    'ari-browser': {
      type: 'http',
      url: handle.url,
      headers: { Authorization: `Bearer ${handle.tokenFor(session.sessionId)}` },
    },
  }
}

/** ACP entries for one session: its own bearer token, so it drives its own tab. */
function browserAcpServers(session: { sessionId: string }): AcpMcpServer[] {
  const handle = browserMcpHandle
  const proxyPath = browserMcpProxyPath
  if (handle === null || proxyPath === null) return []
  const token = handle.tokenFor(session.sessionId)
  return [
    {
      type: 'http',
      name: 'ari-browser',
      url: handle.url,
      headers: [{ name: 'Authorization', value: `Bearer ${token}` }],
    },
    {
      name: 'ari-browser',
      command: process.execPath,
      args: [proxyPath],
      env: [
        { name: 'ELECTRON_RUN_AS_NODE', value: '1' },
        { name: 'ARI_BROWSER_MCP_URL', value: handle.url },
        { name: 'ARI_BROWSER_MCP_TOKEN', value: token },
        { name: 'ARI_SESSION_ID', value: session.sessionId },
      ],
    },
  ]
}

let webMcpHandle: WebMcpHandle | null = null
let webMcpProxyPath: string | null = null

/** A bot's fast web tools (`ari-web`), ahead of its own connections. */
function botWebServers(session: { id: string; projectId: string }): SessionMcpServer[] {
  return webMcpHandle !== null && isBotSession(session)
    ? [webSessionServer(webMcpHandle, session.id)]
    : []
}

/** `ari-web` over stdio too, for a transport that cannot take it over HTTP. */
function webStdioTwins(servers: readonly SessionMcpServer[] | undefined): SessionMcpServer[] {
  return webMcpProxyPath === null
    ? []
    : webStdioServers(servers, { path: webMcpProxyPath, execPath: process.execPath })
}

/** Ari's browser plus the session's own servers: a bot's connections. */
function sessionAcpServers(session: AdapterSession): AcpMcpServer[] {
  return [
    ...browserAcpServers(session),
    ...toAcpMcpServers(session.mcpServers),
    ...toAcpMcpServers(webStdioTwins(session.mcpServers)),
  ]
}

/** Ari Core gets the same per-session stdio entry. */
function browserCoreServers(session: { sessionId: string }): McpServerConfig[] {
  const handle = browserMcpHandle
  const proxyPath = browserMcpProxyPath
  if (handle === null || proxyPath === null) return []
  return [
    {
      id: 'ari-browser',
      name: 'ari-browser',
      command: process.execPath,
      args: [proxyPath],
      env: {
        ELECTRON_RUN_AS_NODE: '1',
        ARI_BROWSER_MCP_URL: handle.url,
        ARI_BROWSER_MCP_TOKEN: handle.tokenFor(session.sessionId),
        ARI_SESSION_ID: session.sessionId,
      },
      disabled: false,
    },
  ]
}

const hydrateGenerations = new Map<DriverKind, number>()

/**
 * Registers each installed CLI driver as its detection resolves, preferring
 * the ACP transport (M16) with the legacy one-shot CLI driver as automatic
 * fallback inside {@link AcpDriver}. Detection is concurrent and runs in the
 * background — the RPC surface is fully usable the instant this runs.
 *
 * Runs again whenever an install or a connection setting changes what a kind
 * resolves to; a kind that no longer resolves is dropped, so a provider turned
 * off stops taking turns at once rather than at the next restart.
 */
function hydrateDrivers(registry: DriverRegistry, only?: readonly DriverKind[]): void {
  const candidates: {
    kind: Exclude<DriverKind, 'ari-core'>
    make?: (bin: string) => Driver
  }[] = [
    { kind: 'claude', make: (bin) => new ClaudeDriver(bin) },
    { kind: 'codex', make: (bin) => new CodexDriver(bin) },
    { kind: 'opencode', make: (bin) => new OpencodeDriver(bin) },
    { kind: 'grok', make: (bin) => new GrokDriver(bin) },
    { kind: 'pi' },
    { kind: 'hermes', make: (bin) => new HermesDriver(bin) },
    { kind: 'qoder' },
    { kind: 'muse' },
    { kind: 'antigravity' },
  ]
  // Claimed before anything is awaited: a round already in flight for a kind
  // (the one from start-up, say) must lose to this one however long it takes.
  const rounds = candidates
    .filter((candidate) => only === undefined || only.includes(candidate.kind))
    .map((candidate) => {
      const generation = (hydrateGenerations.get(candidate.kind) ?? 0) + 1
      hydrateGenerations.set(candidate.kind, generation)
      return { candidate, generation }
    })
  // A full round reads the shared detection round that providers.detect and
  // the catalog wait on too, rather than spawning every CLI a second time.
  const shared = only === undefined ? rawDetections() : null
  const found = resolveDetectionEnvironment().then((env) =>
    Promise.all(
      rounds.map(async ({ candidate, generation }) => {
        try {
          const row = (await shared)?.find((detection) => detection.kind === candidate.kind)
          const detection = row ?? (await detectConfigured(candidate.kind, env))
          // A later round already speaks for this kind's current settings.
          if (generation !== hydrateGenerations.get(candidate.kind)) return
          if (!detection.binaryPath) {
            registry.unregister(candidate.kind)
            return
          }
          if (candidate.kind === 'claude' && process.env['ARI_CLAUDE_TRANSPORT'] !== 'acp') {
            registry.register(
              new ClaudeDriver(detection.binaryPath, {
                fallback: new AcpDriver(
                  'claude',
                  resolveAcpLaunch('claude', { cliBinaryPath: detection.binaryPath }),
                  new ClaudeCliDriver(detection.binaryPath),
                  (wall) => publishAuthWall('claude', wall),
                  sessionAcpServers,
                ),
                mcpServers: (session) => ({
                  ...toSdkMcpServers(session.mcpServers),
                  ...browserClaudeServers(session),
                }),
                onAuthRequired: (wall) => publishAuthWall('claude', wall),
              }),
            )
            log.info('driver registered', {
              kind: candidate.kind,
              version: detection.version,
              transport: 'claude-agent-sdk',
            })
            return
          }
          if (candidate.kind === 'opencode') {
            registry.register(opencodeDriver(detection.binaryPath, detection.version))
            return
          }
          if (candidate.kind === 'pi') {
            registry.register(
              new PiDriver(detection.binaryPath, {
                mcpServers: (session) => {
                  const handle = browserMcpHandle
                  if (!handle) return toPiMcpServers(session.mcpServers)
                  return {
                    ...toPiMcpServers(session.mcpServers),
                    'ari-browser': {
                      url: handle.url,
                      headers: { Authorization: `Bearer ${handle.tokenFor(session.sessionId)}` },
                      exposure: 'direct',
                    },
                  }
                },
              }),
            )
            log.info('driver registered', {
              kind: 'pi',
              version: detection.version,
              transport: 'pi-native-rpc',
            })
            return
          }
          const launch: AcpLaunch | null = resolveAcpLaunch(candidate.kind, {
            cliBinaryPath: detection.binaryPath,
          })
          const fallback =
            candidate.kind === 'claude'
              ? new ClaudeCliDriver(detection.binaryPath)
              : (candidate.make?.(detection.binaryPath) ?? null)
          const useQoderSdk =
            candidate.kind === 'qoder' && process.env['ARI_QODER_TRANSPORT'] !== 'acp'
          if (launch === null && fallback === null && !useQoderSdk) {
            registry.unregister(candidate.kind)
            return
          }
          const acpDriver = new AcpDriver(
            candidate.kind,
            launch,
            fallback,
            (wall) => publishAuthWall(candidate.kind, wall),
            sessionAcpServers,
          )
          registry.register(
            useQoderSdk
              ? new QoderDriver(detection.binaryPath, {
                  fallback: acpDriver,
                  mcpServers: (session) => ({
                    ...toSdkMcpServers(session.mcpServers),
                    ...Object.fromEntries(
                      browserAcpServers(session).flatMap((server) =>
                        'type' in server && server.type === 'http'
                          ? [
                              [
                                server.name,
                                {
                                  type: 'http' as const,
                                  url: server.url,
                                  headers: Object.fromEntries(
                                    server.headers.map((header) => [header.name, header.value]),
                                  ),
                                },
                              ],
                            ]
                          : [],
                      ),
                    ),
                  }),
                  onAuthRequired: () =>
                    publishAuthWall('qoder', {
                      label: 'Qoder sign-in expired. Sign in again with the detected CLI.',
                      logins: [
                        {
                          methodId: 'qoder-login',
                          name: 'Sign in to Qoder',
                          description: 'Use the CLI login to restore this account.',
                          command: detection.binaryPath!,
                          args: ['login'],
                        },
                      ],
                    }),
                })
              : acpDriver,
          )
          log.info('driver registered', {
            kind: candidate.kind,
            version: detection.version,
            transport: useQoderSdk
              ? 'qoder-agent-sdk'
              : launch === null
                ? 'cli'
                : fallback === null
                  ? 'acp'
                  : 'acp+fallback',
          })
        } catch (error) {
          log.error('driver detection failed', { kind: candidate.kind, error: String(error) })
        }
      }),
    ),
  )
  // Whether a Chief can be held to its rule depends on the drivers just found.
  void found
    .then(() => chiefsRef?.announce())
    .catch((error: unknown) => log.warn('chiefs not announced', { error: String(error) }))
}

/**
 * OpenCode's driver chain: its own server (OpenCode 2 or classic, by the
 * detected version), falling back to ACP when the server cannot start, and ACP
 * in turn to one-shot `run --format json`. `ARI_OPENCODE_TRANSPORT` pins one.
 */
function opencodeDriver(binaryPath: string, version: string | null): Driver {
  const transport = opencodeTransport()
  const cli = new OpencodeDriver(binaryPath)
  const launch =
    transport === 'cli' ? null : resolveAcpLaunch('opencode', { cliBinaryPath: binaryPath })
  const acp =
    launch === null
      ? cli
      : new AcpDriver(
          'opencode',
          launch,
          cli,
          (wall) => publishAuthWall('opencode', wall),
          sessionAcpServers,
        )
  const generation = opencodeGeneration(version, binaryPath)
  log.info('driver registered', {
    kind: 'opencode',
    version,
    transport:
      transport === 'sdk'
        ? `opencode-${generation}-server+${launch === null ? 'cli' : 'acp'}`
        : launch === null
          ? 'cli'
          : 'acp+fallback',
  })
  return transport === 'sdk'
    ? new OpencodeSdkDriver(binaryPath, { generation, fallback: acp })
    : acp
}

/**
 * Wires the engine + RPC registry to Electron IPC synchronously: every handler
 * exists before the first renderer invoke can land; payloads are validated in
 * the registry; stream frames are delivered over a single dedicated channel
 * with per-subscription ids.
 */
export const STREAM_CHANNEL = 'ari:stream'

/** Structural type for the lazily-loaded pty module (@lydell/node-pty). */
type NodePtyModule = Pick<typeof NodePty, 'spawn'>

export interface EngineHandle {
  engine: Engine
  registry: DriverRegistry
  remote: RemoteService
  shutdown(): Promise<void>
  invoke: (method: string, params?: unknown) => Promise<unknown>
  publishFrontends: (event: FrontendLibraryEvent) => void
}

export function openSpeechSettings(contents: WebContents): void {
  if (contents.isDestroyed()) return
  const win = BrowserWindow.fromWebContents(contents)
  if (win?.isMinimized()) win.restore()
  win?.show()
  win?.focus()
  rpcRegistryRef?.publish('app.navigate', { settingsSection: 'speech' } satisfies NavigateFrame)
}

type Size = { width: number; height: number }
/** The largest scale at which a layout of this size still fits inside the window. */
function emulatedScale(win: BrowserWindow, size: Size): number {
  const [width, height] = win.getContentSize() as [number, number]
  return Math.min(1, width / size.width, height / size.height)
}
/** Lays the page out at another size without touching the user's window. */
function emulateSize(contents: WebContents, win: BrowserWindow, size: Size): void {
  contents.enableDeviceEmulation({
    screenPosition: 'desktop',
    screenSize: size,
    viewPosition: { x: 0, y: 0 },
    deviceScaleFactor: 0,
    viewSize: size,
    scale: emulatedScale(win, size),
  })
}
function emulatedArea(win: BrowserWindow, size: Size) {
  const scale = emulatedScale(win, size)
  return {
    x: 0,
    y: 0,
    width: Math.round(size.width * scale),
    height: Math.round(size.height * scale),
  }
}

export interface RegisterRpcOptions {
  /** Notified whenever the live mid-turn count changes (tray status). */
  onRunningCount?: (runningCount: number) => void
  /** Notified with the stored settings after every successful `settings.update`. */
  onSettingsChanged?: (settings: Settings) => void
  /**
   * Gate for start-up work nothing on screen needs yet (agent runtime with its
   * session recovery, browser MCP server); typically the window's first paint.
   * Absent means start at once.
   */
  backgroundReady?: Promise<void>
  /** `ari host serve`: no screen to notify on, and reached over SSH alone. */
  host?: boolean
  onSessionEvent?: (sessionId: string, event: JournalEvent) => void
  /** Agent-built replacements for the window. */
  frontends?: FrontendLibrary
}

/** Hard ceiling for `fs.readTextFile` regardless of the requested maxBytes. */
const FS_READ_MAX_BYTES = 512 * 1024

/** Bytes sniffed for NUL to decide a payload is binary. */
const FS_BINARY_SNIFF_BYTES = 2048

/**
 * Cached loader for node-pty. `@lydell/node-pty` is only a resolver stub for the
 * platform-specific `@lydell/node-pty-<platform>-<arch>` package, so a packaging
 * slip leaves it genuinely unloadable. Keep the reason: the terminal reports it
 * verbatim rather than opening to a dead cursor.
 */
let ptyModule: NodePtyModule | null = null
let ptyLoadError: string | null = null
let ptyLoadPromise: Promise<NodePtyModule | null> | null = null
function loadPtyModule(): Promise<NodePtyModule | null> {
  ptyLoadPromise ??= import('@lydell/node-pty').then(
    (m) => m,
    (error: unknown) => {
      ptyLoadError = error instanceof Error ? error.message : String(error)
      log.error('node-pty failed to load', { error: ptyLoadError })
      return null
    },
  )
  return ptyLoadPromise
}
void loadPtyModule().then((m) => {
  ptyModule = m
})

export function registerRpc(contents: WebContents, options: RegisterRpcOptions = {}): EngineHandle {
  let stopping = false
  let shutdownPromise: Promise<void> | null = null
  const shutdownTasks: (() => void | Promise<unknown>)[] = []
  const shutdown = (): Promise<void> => {
    if (shutdownPromise) return shutdownPromise
    stopping = true
    shutdownPromise = Promise.allSettled(shutdownTasks.map(async (close) => close())).then(
      async (results) => {
        for (const result of results) {
          if (result.status === 'rejected')
            log.warn('runtime resource failed to close', { error: result.reason as unknown })
        }
        // All producers have stopped before the final conversation save and worker close.
        await getSessionStore().close()
      },
    )
    return shutdownPromise
  }
  // Also covers a synchronous startup error before the handle can be returned.
  app.once('before-quit', () => void shutdown())
  const rpcRegistry = new RpcRegistry({
    send: (frame) => {
      if (!contents.isDestroyed()) contents.send(STREAM_CHANNEL, frame)
    },
    sendBatch: (frame) => {
      if (!contents.isDestroyed()) contents.send(STREAM_CHANNEL, frame)
    },
  })
  rpcRegistryRef = rpcRegistry
  const themeLibrary = new ThemeLibrary(
    getSettingsStore(),
    (event) => {
      rpcRegistry.publish('themes.changed', event)
      options.onSettingsChanged?.(getSettingsStore().current)
    },
    getThemeAssetStore(),
    async (size) => {
      const win = BrowserWindow.fromWebContents(contents)
      if (!win || win.isDestroyed()) throw new Error("Ari's window is closed.")
      if (win.isMinimized() || !win.isVisible())
        throw new Error(
          "Ari's window is minimized or hidden. Ask the user to show it, then try again.",
        )
      if (size) emulateSize(contents, win, size)
      try {
        // Let a preview requested just before this paint and finish its reveal.
        await new Promise((resolve) => setTimeout(resolve, 1200))
        const image = await contents.capturePage(size ? emulatedArea(win, size) : undefined)
        if (image.isEmpty()) throw new Error('The window could not be captured. Try again.')
        const { width, height } = image.getSize()
        return { png: image.toPNG(), width, height }
      } finally {
        if (size && !contents.isDestroyed()) contents.disableDeviceEmulation()
      }
    },
  )
  const widgetLibrary = new WidgetLibrary(getSettingsStore(), (event) => {
    rpcRegistry.publish('widgets.changed', event)
    options.onSettingsChanged?.(getSettingsStore().current)
  })
  const speech = (speechService ??= new SpeechService(app.getPath('userData'), getSettingsStore()))
  speech.publish = (frame) => {
    rpcRegistryRef?.publish('speech.progress', frame)
    // Automatic setup writes the store directly; the global shortcut host
    // must hear when that model becomes usable, too.
    if (frame.phase === 'complete' || frame.phase === 'error' || frame.phase === 'cancelled') {
      options.onSettingsChanged?.(getSettingsStore().current)
    }
  }
  const groqKey = new GroqKeyStore(join(app.getPath('userData'), 'speech', 'groq-key.enc'))
  const groq = new GroqSpeech(() => groqKey.read())
  speech.groq = groq
  const voice = new VoiceService(getSettingsStore(), speech, groq, contents)
  voice.publish = (frame) => rpcRegistryRef?.publish('speech.progress', frame)
  const voiceTurn = new VoiceTurn(
    (text, follow) => void voice.speak(text, { follow }),
    () =>
      getSettingsStore().current.experimental.ariaEnabled &&
      getSettingsStore().current.ariaVoice.mode === 'voice-replies',
    () => getSettingsStore().current.ariaVoice.progress,
  )
  const played = (
    event: IpcMainEvent,
    params: { id?: unknown; generation?: unknown; error?: unknown },
  ) => {
    if (
      event.sender !== contents ||
      !Number.isInteger(params?.id) ||
      !Number.isInteger(params?.generation)
    )
      return
    voice.played(
      params.id as number,
      params.generation as number,
      typeof params.error === 'string' ? params.error : undefined,
    )
  }
  ipcMain.on('ari:ariaVoice.played', played)
  shutdownTasks.push(() => {
    voice.dispose()
    ipcMain.removeListener('ari:ariaVoice.played', played)
  })
  grantSpeechMicrophone(contents.session)
  app.once('will-quit', () => speech.dispose())
  appUpdaterRef ??= createAppUpdater((frame) => rpcRegistryRef?.publish('app.updates', frame))

  // The registry exists immediately with Ari Core attached; CLI drivers are
  // added as background detection completes. Nothing waits on that to answer.
  const accounts = providerAccounts(app.getPath('userData'))
  setProviderEnvironment((kind) => accounts.env(kind))
  const driverRegistry = new DriverRegistry()
  const coreDir = join(app.getPath('userData'), 'ari-core')
  const mcpStore = new McpServerStore({ dir: coreDir })
  let mcpStoreReady: Promise<void> | null = null
  const ensureMcpStore = (): Promise<void> => {
    mcpStoreReady ??= mcpStore.load().then(() => undefined)
    return mcpStoreReady
  }
  void ensureMcpStore()
  const ariCoreDriver = new AriCoreDriver(getEndpointStore(), {
    // Ari Core owns its transcript (it has no provider-side thread to
    // resume), so conversation memory is persisted per session on disk.
    conversations: new FileConversationStore(join(coreDir, 'conversations')),
    skills: { homeDir: homedir(), trustDir: coreDir },
    mcpServers: (session) => {
      for (const server of mcpStore.list()) {
        if (!server.disabled && sanitizeMcpSegment(server.name) === 'ari_browser') {
          log.warn('mcp server name is reserved', {
            server: server.name,
            reason: 'reserved-name',
          })
        }
      }
      return mergeCoreMcp(mcpStore.list(), [
        ...browserCoreServers(session),
        ...toCoreMcpServers(session.mcpServers),
        ...toCoreMcpServers(webStdioTwins(session.mcpServers)),
      ])
    },
  })
  driverRegistry.register(ariCoreDriver)
  // The in-memory defaults are on; a stored choice takes it back off before
  // any turn can reach the registry.
  void settingsReady().then(() => {
    if (!getSettingsStore().current.ariCore.enabled) driverRegistry.unregister('ari-core')
  })
  driverRegistryRef = driverRegistry
  hydrateDrivers(driverRegistry)

  // Model catalogs: bundled snapshot serves the first paint; a background
  // models.dev refresh plus live ACP probes (agents advertising their own
  // model lists) upgrade the pickers without any restart.
  const catalogService = new CatalogService({
    cachePath: join(app.getPath('userData'), 'model-catalog.json'),
    liveCachePath: join(app.getPath('userData'), 'agent-catalogs.json'),
    probeModels: probeProviderModels,
    probeKinds: modelProbeKinds(),
    // Shares the 30 s detection cache, so this adds no `--version` spawns of its own.
    cliVersion: async (kind) =>
      (await rawDetections()).find((detection) => detection.kind === kind)?.version ?? null,
    appVersion: app.getVersion(),
    // The composer mounts before the six background ACP handshakes finish.
    // Invalidate its first empty read when those config options land.
    onUpdated: (at) =>
      rpcRegistry.publish('providers.updates', {
        type: 'catalog',
        at,
      } satisfies ProvidersUpdateFrame),
  })
  catalogServiceRef = catalogService
  catalogService.start()
  // One answer per model for the life of the app: each ask is a full agent
  // handshake, and the composer's chip asks on every mount and catalog frame.
  const effortsForModel = cachedEffortLookup(probeEffortsForModel)
  const launchEffortsForModel = launchEffortLookup({
    known: (kind, modelId) => {
      if (kind === 'ari-core') return []
      // These legacy transports cannot apply an effort selector.
      const legacyOpencode =
        kind === 'opencode' &&
        (opencodeTransport() === 'cli' ||
          (opencodeTransport() === 'acp' &&
            (process.env['ARI_ACP'] === '0' || process.env['ARI_ACP_OPENCODE'] === '0')))
      if (
        legacyOpencode ||
        (kind === 'hermes' &&
          (process.env['ARI_ACP'] === '0' || process.env['ARI_ACP_HERMES'] === '0'))
      )
        return []
      const model = modelsFor(kind).find(
        (entry) => entry.id === modelId || (modelId != null && entry.aliases?.includes(modelId)),
      )
      return model?.effortsSource === 'agent' ? model.efforts : undefined
    },
    probe: async (kind, modelId) => {
      if (kind === 'codex') {
        const models = await probeProviderModels(kind)
        const model = models?.find(
          (entry) => entry.id === modelId || (modelId != null && entry.aliases?.includes(modelId)),
        )
        if (model?.efforts !== undefined) return model.efforts
      }
      return probeEffortsForModel(kind, modelId)
    },
  })

  // The running-turn counter feeds the tray from the same event flow the
  // renderer subscribes to; no extra engine coupling. Imports use the same
  // publisher after their journals are complete, so session lists refresh.
  const runningTurns = new RunningTurnCounter()
  // One live OS notification per session: a newer one replaces it rather than
  // stacking, and holding the reference keeps its click handler alive.
  const liveNotifications = new Map<string, Notification>()
  const notifier = new SessionNotifier({
    store: getSessionStore(),
    enabled: () =>
      options.host !== true &&
      getSettingsStore().current.notifications.desktop &&
      Notification.isSupported(),
    // On macOS the app outlives its window; a destroyed webContents throws on
    // use, and with nothing on screen nobody is looking.
    focused: () =>
      !contents.isDestroyed() && (BrowserWindow.fromWebContents(contents)?.isFocused() ?? false),
    show: (sessionId, notice) => {
      liveNotifications.get(sessionId)?.close()
      const notification = new Notification({ ...notice, silent: true })
      notification.on('click', () => {
        const window = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents)
        if (window) {
          if (window.isMinimized()) window.restore()
          window.show()
          window.focus()
        }
        const teamId = teamsRef?.teamIdForSession(sessionId)
        if (teamId !== undefined) {
          rpcRegistry.publish('app.navigate', { teamId } satisfies NavigateFrame)
          return
        }
        // Permanent bot chats have their own entry point in the Bots space.
        void (botsRef?.botIdForSession(sessionId) ?? Promise.resolve(null))
          .catch(() => null)
          .then((botId) =>
            rpcRegistry.publish(
              'app.navigate',
              (botId !== null ? { botId } : { sessionId }) satisfies NavigateFrame,
            ),
          )
      })
      notification.on('close', () => {
        if (liveNotifications.get(sessionId) === notification) liveNotifications.delete(sessionId)
      })
      liveNotifications.set(sessionId, notification)
      notification.show()
    },
  })
  const publishSessionEvent = (sessionId: string, event: JournalEvent): void => {
    voiceTurn.observe(event)
    options.onSessionEvent?.(sessionId, event)
    const payload: SessionEventFrame = { sessionId, event }
    // A pane subscribes to one session; the shell's feeds name none and get
    // them all. Without the filter every pane received every running
    // session's deltas only to drop them.
    rpcRegistry.publish('session.events', payload, (params) => {
      const wanted = params['sessionId']
      return typeof wanted !== 'string' || wanted === sessionId
    })
    if (options.onRunningCount && runningTurns.push(event)) {
      options.onRunningCount(runningTurns.count)
    }
    // Bots see the event first: a quiet routine that had nothing to say must
    // not raise the "finished" notification every other turn gets.
    const bots = botsRef
    // A team says so when one of its members' turns stops to wait on the user.
    void teamsRef?.observe(sessionId, event)
    if (bots === null) void notifier.observe(sessionId, event)
    else
      void bots.observe(sessionId, event).then((skip) => {
        if (!skip) void notifier.observe(sessionId, event)
      })
    // A phone that asked to be told; it decides for itself what is worth sending.
    void remotePushRef?.observe(sessionId, event)
  }
  const publishBetweenTurns = (sessionId: string, working: boolean): void => {
    const payload: SessionEventFrame = { sessionId, betweenTurns: working }
    rpcRegistry.publish('session.events', payload, (params) => {
      const wanted = params['sessionId']
      return typeof wanted !== 'string' || wanted === sessionId
    })
  }
  // Composer image staging: pasted/dropped bytes land here keyed by id; only
  // refs cross IPC and journals, so history replay never replays megabytes.
  const attachmentStore = new AttachmentStore(join(app.getPath('userData'), 'attachments'))
  const snapshots = new SnapshotsService(contents, app.getPath('userData'), attachmentStore)
  shutdownTasks.push(() => snapshots.dispose())
  void settingsReady().then(() => snapshots.initialize(getSettingsStore().current))

  let runtime: Awaited<ReturnType<typeof startAgentRuntime>> | null = null
  const appNavigation = new AppNavigation({
    registry: rpcRegistry,
    validate: async (callerId, target) => {
      if (!runtime) throw new Error('Navigation runtime is unavailable.')
      await runtime.service.validateAppOpen(callerId, target)
    },
  })
  contents.on('render-process-gone', () => appNavigation.reset())
  contents.on('did-start-navigation', (_event, _url, _inPlace, isMainFrame) => {
    if (isMainFrame) appNavigation.reset()
  })
  contents.once('destroyed', () => appNavigation.reset())
  shutdownTasks.push(() => appNavigation.reset())
  const projectContext = new ProjectContextCache()
  const projectSelection = new ProjectSelection()
  const refreshProjectContext = async (): Promise<void> => {
    try {
      await projectContext.refresh(
        (await getProjectStore().load()).map((project) => ({
          projectId: project.id,
          path: project.path,
        })),
      )
    } catch (error) {
      log.warn('project context refresh failed', { error: String(error) })
    }
  }
  // Turns use the last completed read; an unmounted folder never holds up Aria.
  void refreshProjectContext()
  const projectContextTimer = setInterval(() => void refreshProjectContext(), 30_000)
  projectContextTimer.unref()
  contents.once('destroyed', () => clearInterval(projectContextTimer))
  // Every project the user has added, as Aria reaches them.
  const helmProjects = async (rows?: readonly SessionListEntry[]): Promise<HelmProject[]> => {
    const projects = (await getProjectStore().load()).map((project) => ({
      projectId: project.id,
      name: project.name,
      path: project.path,
      available: project.status === 'ok',
      open: project.open,
      lastOpenedAt: project.lastOpenedAt,
      ...projectContext.get(project.id),
      ...(project.defaultAgent === undefined ? {} : { defaultAgent: project.defaultAgent }),
    }))
    return projectSelection.withHistory(projects, rows ?? (await getSessionStore().listSessions()))
  }
  let controlStarting = false
  const firstRuntime = !agentRuntimeStarted
  agentRuntimeStarted = true
  const projectFolder = async (projectId: string): Promise<string | null> => {
    await getProjectStore().load()
    const project = getProjectStore().get(projectId)
    return project?.status === 'ok' ? project.path : null
  }
  const workspaces = new ManagedWorkspaces(
    join(app.getPath('userData'), 'worktrees'),
    undefined,
    projectFolder,
  )
  const machineAgentSettings = new MachineAgentsStore(
    join(app.getPath('userData'), 'machines', 'agents.json'),
  )
  const connectMachine = async (machineId: string, start: boolean): Promise<MachineView> => {
    if (!machinesRef) throw new Error('The machines service has shut down.')
    return machinesRef.connect(machineId, start)
  }
  const machineAgents: MachineAgents = new MachineAgents({
    dir: join(app.getPath('userData'), 'machines', 'agent-code'),
    saved: machineAgentSettings,
    machines: {
      list: () => machinesRef?.list() ?? [],
      query: async (machineId, query) => machinesRef!.query(machineId, query),
      command: async (machineId, command) => machinesRef!.command(machineId, command),
      mayAnswerLater: (machineId) => machinesRef?.mayAnswerLater(machineId) ?? true,
      connect: (machineId) => connectMachine(machineId, false),
      reach: (machineId) => connectMachine(machineId, true),
    },
    store: getSessionStore(),
    workspaces,
    project: async (projectId) => {
      const path = await projectFolder(projectId)
      return path === null ? null : { name: getProjectStore().get(projectId)!.name, path }
    },
    repositoryKey: async (path) => {
      const identity = await repositoryIdentities.read(path)
      return (identity?.origin ?? identity)?.canonicalKey ?? null
    },
    cloneSource: readCloneSource,
    record: (sessionId, event) => engine.record(sessionId, event),
    tell: async (sessionId, text, key) => {
      const { service } = await controlReady
      const sent = await service.invoke(sessionId, 'session.message', {
        targetSessionId: 'parent',
        text,
        idempotencyKey: key,
      })
      // Nobody is there to hear it, or it says too much: trying again changes nothing.
      if (!sent.ok)
        log.warn('message of an agent on another machine was not passed on', {
          sessionId,
          code: sent.error.code,
        })
    },
    ended: (sessionId, reason) => engine.endMachineWork(sessionId, reason),
    connected: (sessionId) => {
      engine.drainMachine(sessionId)
      void controlReady
        .then(async ({ service, orchestration }) => {
          await service.deliverPendingCoordination(sessionId)
          const parentId = (await getSessionStore().loadOutline(sessionId))?.session
            ?.parentSessionId
          if (parentId) await orchestration.schedule(parentId)
        })
        .catch((error: unknown) =>
          log.warn('what waited for a machine was not delivered', {
            sessionId,
            error: String(error),
          }),
        )
    },
  })
  machineAgentsRef = machineAgents
  shutdownTasks.push(async () => {
    if (machineAgentsRef === machineAgents) machineAgentsRef = null
    await machineAgents.close()
  })
  const releaseProviderConnections = async (sessionId: string): Promise<void> => {
    await Promise.all([
      acpSessionPool.release(sessionId),
      claudeSessionPool.release(sessionId),
      qoderSessionPool.release(sessionId),
    ])
  }
  // Built before the engine so a bot's turn can ask it for that bot's servers.
  let marketplaceBox: ReturnType<typeof resolveSecretBox> | null = null
  const marketplace = new MarketplaceService({
    userData: app.getPath('userData'),
    secretBox: () =>
      (marketplaceBox ??= resolveSecretBox({
        storage: safeStorage,
        keyDir: join(app.getPath('userData'), 'secrets'),
      })),
  })
  // Bots' computers: their own browser tab, and a cloud desktop when allowed.
  let computerBrowsers: BrowserService | null = null
  const computers = new ComputerService({
    botsDir: botsRoot(),
    dir: join(app.getPath('userData'), 'computers'),
    secretBox: () =>
      (marketplaceBox ??= resolveSecretBox({
        storage: safeStorage,
        keyDir: join(app.getPath('userData'), 'secrets'),
      })),
    browsers: () => computerBrowsers,
    stdioProxy: () => writeBrowserMcpProxy(join(app.getPath('userData'), 'computers')),
  })
  shutdownTasks.push(() => computers.dispose())
  const engine: Engine = new Engine({
    store: getSessionStore(),
    registry: driverRegistry,
    publish: publishSessionEvent,
    publishBetweenTurns,
    titleStrategy: modelTitleStrategy(askHaiku),
    releaseProviderConnection: releaseProviderConnections,
    backgroundAdapter: (sessionId) =>
      qoderSessionPool.controls(sessionId) ?? claudeSessionPool.controls(sessionId),
    // Workspace resolution lives here so the engine never guesses: ad-hoc
    // sessions run against the home directory; project sessions resolve the
    // registered folder path by id.
    resolveWorkspace: async (projectId) => {
      if (projectId === 'adhoc') return homedir()
      if (isChatProjectId(projectId)) return getChatFolders().ensure(projectId)
      await getProjectStore().load()
      return getProjectStore().get(projectId)?.path ?? null
    },
    resolveAttachmentPath: (id) => attachmentStore.pathFor(id),
    stageOutputImage: async (image) => {
      const attachment = (await attachmentStore.stage([image]))[0]
      if (attachment === undefined) throw new Error('provider image was not staged')
      return attachment
    },
    runtimeEnvironment: async (session) => {
      // A bot can be pinned to one provider account; everything else runs as the active one.
      const account = isBotSession(session)
        ? ((await botsRef?.botForSession(session))?.accountId ?? null)
        : null
      return {
        ...(await controlReady).environment(session),
        ...(account === null
          ? providerEnvironment(session.driverKind)
          : providerAccounts(app.getPath('userData')).env(session.driverKind, account)),
      }
    },
    botPersona: async (session) => (await botsRef?.persona(session)) ?? null,
    chief: async (session) => (await chiefsRef?.persona(session.id)) ?? null,
    chiefsEnabled: () => getSettingsStore().current.chiefs.enabled,
    sessionMcpServers: async (session) => {
      if (!isBotSession(session)) return marketplace.sessionServers(session)
      // Every chat of a bot drives that bot's own browser tab.
      browserMcpHandle?.bindBot(session.id, session.projectId)
      return [
        ...botWebServers(session),
        ...(await computers.sessionServers(session)),
        ...(await marketplace.sessionServers(session)),
      ]
    },
    ariaEnabled: () => getSettingsStore().current.experimental.ariaEnabled,
    respondControlApproval: (id, decision) => runtime?.approvals.respond(id, decision) ?? false,
    canRespondControlApproval: (id) => runtime?.approvals.isPending(id) ?? false,
    authorizeTurn: async (session) => (await controlReady).authorizeTurn(session),
    turnContext: async (session) => {
      if (isBotSession(session)) return (await botsRef?.turnContext(session)) ?? null
      if (!isHelmSession(session) || !getSettingsStore().current.experimental.ariaEnabled)
        return null
      const chiefsOn = getSettingsStore().current.chiefs.enabled
      const all = await getSessionStore().listSessions()
      const rows =
        chiefsOn || !chiefsRef ? all : (await chiefsRef.mark(all)).filter((row) => !row.chief)
      const projects = await (await controlReady).service.projects(session, rows)
      const names = new Map(projects.map((project) => [project.projectId, project.name]))
      const snapshot = await helmSnapshot(
        {
          rows,
          state: async (id) => (await getSessionStore().loadOutline(id)) ?? initialReadModel(),
          load: (id) => getSessionStore().load(id),
          projectName: (id) => names.get(id) ?? null,
        },
        await getSessionStore().load(session.id),
        projects,
      )
      // The roster is a hint; a bot that cannot be read leaves the rest intact.
      const bots = await (botsRef?.list() ?? Promise.resolve([])).catch(() => [])
      const roster = helmBotsBlock(
        bots.map(({ bot, status }) => ({ botId: bot.id, name: bot.name, role: bot.role, status })),
      )
      const teams = await (teamsRef?.list() ?? Promise.resolve([])).catch(() => [])
      const botNames = new Map(bots.map(({ bot }) => [bot.id, bot.name]))
      const teamRoster = helmBotTeamsBlock(
        teams.map(({ team, workingBotIds }) => ({
          teamId: team.id,
          name: team.name,
          members: team.botIds.map((id) => ({
            name: botNames.get(id) ?? id,
            lead: id === team.leadBotId,
            working: workingBotIds.includes(id),
          })),
        })),
      )
      const chiefs = chiefsOn
        ? await (chiefsRef?.list() ?? Promise.resolve([])).catch(() => [])
        : []
      const leads = helmChiefsBlock(
        chiefs
          .filter((view) => view.projectAvailable)
          .map(({ chief, projectName, status }) => ({
            chiefId: chief.id,
            name: chief.name,
            project: projectName ?? chief.projectId,
            status,
          })),
      )
      const name = (await profileRef?.name().catch(() => '')) ?? ''
      const who = name ? `The user's name is ${name}.` : null
      return [snapshot, leads, roster, teamRoster, who].filter((part) => part !== null).join('\n\n')
    },
    deliversResults: () => {
      const { enabled, autoDeliverResults } = getSettingsStore().current.delegation
      return enabled && autoDeliverResults
    },
    autoApprove: (request) => {
      const { enabled, autoApproveCli } = getSettingsStore().current.delegation
      return enabled && autoApproveCli ? controlCliApproval(request) : null
    },
    machines: machineAgents,
    driverBlocked: (kind) => {
      const updating = providerUpdatesRef?.unavailable(kind)
      if (updating) return updating
      const current = getSettingsStore().current
      const cli = cliKindSchema.safeParse(kind)
      const enabled =
        kind === 'ari-core'
          ? current.ariCore.enabled
          : cli.success
            ? current.providers[cli.data].enabled
            : true
      if (!enabled) return unavailableReason(kind, undefined, false)
      return null
    },
    driverUnavailable: async (kind) => {
      const rows = await rawDetections()
      return unavailableReason(kind, rows.find((row) => row.kind === kind) as Detection | undefined)
    },
  })
  engineRef = engine
  providerUpdatesRef = new ProviderUpdates({
    ...providerUpdateSessions({
      list: () => getSessionStore().listSessions(),
      liveTurn: (id) => engine.hasLiveTurn(id),
      backgroundWork: (id) =>
        claudeSessionPool.hasBackgroundWork(id) ||
        qoderSessionPool.hasBackgroundWork(id) ||
        acpSessionPool.hasBackgroundWork(id),
      probesBusy: (kind) => providerProbes.busy(kind),
      release: async (id) => {
        if (
          engine.hasLiveTurn(id) ||
          claudeSessionPool.hasBackgroundWork(id) ||
          qoderSessionPool.hasBackgroundWork(id) ||
          acpSessionPool.hasBackgroundWork(id)
        )
          return false
        await releaseProviderConnections(id)
        return true
      },
    }),
    prepare: async (kind) => {
      // A running server holds the binary open, which blocks replacing it on Windows.
      if (kind === 'opencode') await opencodeServerPool.shutdownAll()
      const rows = await redetect([kind])
      await enrichInFlight
      const before = rows.find((row) => row.kind === kind) as Detection | undefined
      const env = await resolveDetectionEnvironment()
      return {
        before,
        plan: planFor(kind, before?.binaryPath ?? null),
        env: processEnvWithPath(env.pathEnv),
      }
    },
    detect: async (kind) =>
      (await refreshDetections()).find((row) => row.kind === kind) as Detection | undefined,
    publish: (frame) => rpcRegistryRef?.publish('providers.updates', frame),
    updated: () => {
      hydrateDrivers(driverRegistry)
      void catalogService.refresh()
    },
  })
  shutdownTasks.push(() => providerUpdatesRef?.shutdown())
  // Agent connections outlive their turn so background shells and sub-agents
  // keep running; what they report between turns lands in the transcript.
  for (const pool of [acpSessionPool, claudeSessionPool, qoderSessionPool]) {
    pool.onBackground = (sessionId, events) => engine.recordBackground(sessionId, events)
    // A parked process that ends takes its background shells and sub-agents along.
    pool.onEnded = (sessionId) => {
      return engine
        .releaseBackgroundTasks(sessionId, 'The agent process ended')
        .catch((error: unknown) =>
          log.warn('background tasks could not be closed', { sessionId, error: String(error) }),
        )
    }
  }
  shutdownTasks.push(async () => {
    // ACP dispose parks its transport; the process owner closes it before
    // waiting for the cancelled turn's stream and again after late startup.
    await engine.shutdown(async () => {
      await Promise.all([
        acpSessionPool.shutdownAll(),
        claudeSessionPool.shutdownAll(),
        qoderSessionPool.shutdownAll(),
        opencodeServerPool.shutdownAll(),
      ])
    })
  })
  const sessionDeps: SessionCreateDeps = {
    loadProject,
    chats: getChatFolders(),
    createSession: (session) => engine.createSession(session),
    prepareRootWorkspace: async (session, mode, baseSnapshotCommit) =>
      (await controlReady).prepareRootWorkspace(session, mode, baseSnapshotCommit),
  }
  // Bots: records, permanent chats, memory and routines. Each bot's chat is a
  // session in a hidden project (see `getProjectStore`), so the engine runs it
  // like any other while every list of projects and sessions leaves it out.
  const bots = new BotService({
    teamReplies: () => teamsRef?.replies() ?? Promise.resolve([]),
    tellTeam: async (teamId, text) => teamsRef?.send(teamId, text),
    dir: botsRoot(),
    store: getSessionStore(),
    createSession: async (session) => {
      await loadProject(session.projectId)
      await engine.createSession(session)
    },
    dispatch: (command, origin) => engine.dispatch(command, origin),
    destroySession: (sessionId) => destroySession(sessionId),
    onDelete: (botId) => computers.forget(botId),
    closeBrowser: async (botId) => {
      browserMcpHandle?.closeBot(botId)
      await clearBotBrowser(botId)
    },
  })
  botsRef = bots
  // Work a deleted bot started must not report to Aria once its chat is gone.
  getSessionStore().isRetiredCoordinator = (sessionId) => bots.isRetiredSession(sessionId)
  // Teams: group chats of bots, each member answering from its own thread
  // session. A round that ends while nobody is looking raises one notification.
  const teams = new TeamService({
    dir: join(botsRoot(), 'teams'),
    bots,
    notify: (team, notice) => {
      if (!notifier.options.enabled() || notifier.options.focused()) return
      const key = team.id
      liveNotifications.get(key)?.close()
      const notification = new Notification({ ...notice, silent: true })
      notification.on('click', () => {
        const window = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents)
        if (!window) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        rpcRegistry.publish('app.navigate', { teamId: team.id } satisfies NavigateFrame)
      })
      notification.on('close', () => {
        if (liveNotifications.get(key) === notification) liveNotifications.delete(key)
      })
      liveNotifications.set(key, notification)
      notification.show()
    },
  })
  teamsRef = teams
  shutdownTasks.push(() => {
    bots.dispose()
    if (botsRef === bots) botsRef = null
    if (teamsRef === teams) teamsRef = null
  })
  // Chiefs: one named lead per project, each an ordinary session there.
  const chiefs = new ChiefService({
    path: join(app.getPath('userData'), 'chiefs.json'),
    store: getSessionStore(),
    enabled: () => getSettingsStore().current.chiefs.enabled,
    project: async (projectId) => {
      await getProjectStore().load()
      const project = getProjectStore().get(projectId)
      return project ? { name: project.name, available: project.status === 'ok' } : null
    },
    createSession: (input) =>
      createSession(sessionDeps, { ...input, lead: true, workspaceMode: 'shared' }),
    defaultPermissionMode: () => getSettingsStore().current.sessions.defaultPermissionMode,
    dispatch: (command) => engine.dispatch(command),
    rule: (kind) => {
      const driver = driverRegistry.get(kind)
      return driver && (driver.toolGuard ?? 'instructions')
    },
    // Before the runtime is up nothing runs; its start announces every Chief again.
    tasks: async (sessionId) =>
      runtime
        ? (await runtime.orchestration.invoke(sessionId, 'orchestration.view', { sessionId }, true))
            .tasks
        : [],
    publish: (frame) => rpcRegistry.publish('chiefs.changed', frame),
    onRoom: (sessionId) => {
      engine.retryQueued()
      void runtime?.orchestration.schedule(sessionId).catch(() => undefined)
    },
  })
  chiefsRef = chiefs
  shutdownTasks.push(() => {
    if (chiefsRef === chiefs) chiefsRef = null
  })
  // An archive follows a session's delegated children, and archived runs lose
  // their control grants.
  const cascadeArchive = async (sessionId: string, archived: boolean): Promise<void> => {
    const sessions = await getSessionStore().listSessions()
    const parents = new Set([sessionId])
    let found = true
    while (found) {
      found = false
      for (const child of sessions) {
        if (!parents.has(child.id) && child.parentSessionId && parents.has(child.parentSessionId)) {
          parents.add(child.id)
          found = true
          await engine.dispatch({ type: 'session.update', sessionId: child.id, archived })
        }
      }
    }
    if (archived) {
      await revokeArchivedSessions(parents, async (id) => {
        if (runtime) await runtime.revoke(id)
        else {
          browserMcpHandle?.revoke(id)
          webMcpHandle?.revoke(id)
        }
        if (!runtime) await releaseProviderConnections(id)
      })
    }
  }
  // Timed prompts outlive a session turn and a restart: they are journaled in
  // their own file, and the control runtime schedules into the same store.
  const resumeSchedule: ResumeSchedule = new ResumeSchedule({
    enabled: async (id) =>
      !isHelmSession((await getSessionStore().loadExisting(id))?.session) ||
      getSettingsStore().current.experimental.ariaEnabled,
    path: join(app.getPath('userData'), 'resume-schedule.json'),
    store: getSessionStore(),
    dispatch: (command) => engine.dispatch(command),
  })
  const resumeReady: Promise<void> = resumeSchedule.load().then(() => {
    if (!stopping) resumeSchedule.start()
  })
  const backgroundReady = options.backgroundReady ?? Promise.resolve()
  // The runtime's start-up recovery replays every delegated session; turns
  // and agent-control calls wait on it, the first paint does not.
  const environmentReady = backgroundReady.then(() => {
    if (stopping) throw new Error('Ari is shutting down')
    return resolveDetectionEnvironment()
  })
  const controlReady = Promise.all([environmentReady, getSettingsStore().load(), resumeReady]).then(
    async ([environment]) => {
      if (stopping) throw new Error('Ari is shutting down')
      controlStarting = true
      await engine.restoreMachineTurns()
      runtime = await startAgentRuntime({
        userData: app.getPath('userData'),
        cliPath: app.isPackaged
          ? join(process.resourcesPath, 'agent-cli', 'ari.cjs')
          : join(app.getAppPath(), 'resources', 'cli', 'ari.cjs'),
        executable: process.execPath,
        version: app.getVersion(),
        engine,
        store: getSessionStore(),
        workspaces,
        baseEnv: processEnvWithPath(environment.pathEnv),
        policy: () => getSettingsStore().current.delegation,
        ariaEnabled: () => getSettingsStore().current.experimental.ariaEnabled,
        recover: firstRuntime,
        machines: machineAgents,
        onDrop: async (id, reason) => {
          browserMcpHandle?.revoke(id)
          webMcpHandle?.revoke(id)
          if (reason === 'release') await machineAgents.forgotten(id)
          if (reason === 'destroy') {
            const session = (await getSessionStore().loadExisting(id))?.session
            if (onMachine(session)) await machineAgents.forget(session)
          }
          await dropSessionResources(id, reason, releaseProviderConnections, async (id) => {
            const session =
              reason === 'destroy' ? (await getSessionStore().loadExisting(id))?.session : null
            const roots: string[] = []
            if (session?.workspace?.kind === 'managed-worktree') roots.push(session.workspace.path)
            // A startup retry has no session sidecar left to name its workspace.
            const managedRoot = workspaces.rootDir
            for (const project of await readdir(managedRoot, { withFileTypes: true }).catch(
              () => [],
            )) {
              if (project.isDirectory()) roots.push(join(managedRoot, project.name, id))
            }
            for (const root of new Set(roots)) {
              await terminals
                .killInWorkspace(root)
                .catch((error: unknown) =>
                  log.warn('workspace terminal cleanup failed', { root, error: String(error) }),
                )
              await stopWatchingUnder(root).catch((error: unknown) =>
                log.warn('workspace watcher cleanup failed', { root, error: String(error) }),
              )
            }
            await sourceControlLive.dropSession(id, roots)
          })
        },
        routines: routineHost(resumeSchedule),
        projects: helmProjects,
        themes: themeLibrary,
        bots: (callerId, method, params) => bots.agentControl(callerId, method, params),
        botTeams: (callerId, method, params) => teams.agentControl(callerId, method, params),
        chiefs: chiefs.control(),
        chiefMaxAgents: (sessionId) => chiefs.maxAgents(sessionId),
        widgets: widgetLibrary,
        ...(options.frontends ? { frontends: options.frontends } : {}),
        openApp: (callerId, target, requestId, signal) =>
          appNavigation.open(callerId, target, requestId, signal),
        createProject: async (input, onProgress) => {
          const result = await createProject(
            {
              projects: getProjectStore(),
              home: homedir(),
              userData: app.getPath('userData'),
              ...(onProgress === undefined ? {} : { onProgress }),
            },
            input,
          )
          const project = getProjectStore().get(result.projectId)
          if (project?.status === 'ok') void ensureProjectWatched(project)
          void refreshProjectContext()
          rpcRegistry.publish('projects.changed', {})
          return result
        },
        projectAgentDefaults: () => ({
          permissionMode: getSettingsStore().current.sessions.defaultPermissionMode,
        }),
        effortsForModel: launchEffortsForModel,
        setProjectDefault: async (id, agent) =>
          (await getProjectStore().setDefaultAgent(id, agent)) !== null,
        providers: async () => {
          const detections = await probeAllDetections()
          const endpoints = await getEndpointStore().load()
          return ALL_PROVIDER_KINDS.map((kind) => ({
            driverKind: kind,
            defaultModelId:
              agentDefaultModel(kind) ??
              (modelsFor(kind).some((model) => model.id === 'default') ? 'default' : null),
            available:
              driverRegistry.get(kind) !== null &&
              (kind === 'ari-core'
                ? endpoints.length > 0
                : detections.some((d) => d.kind === kind && d.binaryPath !== null)),
            models:
              kind === 'ari-core'
                ? endpoints.flatMap((endpoint) =>
                    endpoint.models.map((model) => ({
                      id: `ep:${endpoint.id}:${model.id}`,
                      label: `${endpoint.name} / ${model.label}`,
                    })),
                  )
                : modelsFor(kind).map((model) => ({
                    id: model.id,
                    label: model.label,
                    ...(model.aliases === undefined ? {} : { aliases: model.aliases }),
                    ...(model.efforts === undefined ? {} : { efforts: model.efforts }),
                  })),
          }))
        },
      })
      // Settle turns the previous process left open before the runtime counts
      // as ready: a send that resumes the session must not land behind a turn
      // no live process will ever finish.
      if (firstRuntime)
        await engine
          .recoverInterruptedTurns()
          .catch((error: unknown) =>
            log.warn('interrupted turns were not settled', { error: String(error) }),
          )
      return runtime
    },
  )
  void controlReady.catch(() => log.error('Agent control runtime failed to start'))
  // Delegated work queued before the restart runs now that the gate is up.
  void controlReady
    .then(() => (stopping ? undefined : machineAgents.start()))
    .catch((error: unknown) =>
      log.warn('agents on other machines were not picked up', { error: String(error) }),
    )
  void controlReady
    .then(() => engine.drainHeld())
    .catch((error: unknown) =>
      log.warn('held delegated work did not resume', { error: String(error) }),
    )
  shutdownTasks.push(() => {
    resumeSchedule.close()
    // An in-flight startup still owns a listener; close it once it returns.
    return controlStarting
      ? controlReady.then(
          (handle) => handle.close(),
          () => undefined,
        )
      : undefined
  })

  const ptyFactory: PtyFactory = (file, args, options) => {
    if (!ptyModule) throw new Error(ptyUnavailableReason(ptyLoadError))
    const raw = ptyModule.spawn(file, args, {
      name: options.name,
      cwd: options.cwd,
      env: options.env,
      // System ConPTY can drop the mouse modes used by fullscreen apps like Pi.
      ...(process.platform === 'win32' ? { useConptyDll: true } : {}),
    })
    // Bridge node-pty's event properties onto the service's callback style.
    const dataListeners: ((data: string) => void)[] = []
    const exitListeners: ((code: number) => void)[] = []
    raw.onData((data) => dataListeners.forEach((l) => l(data)))
    raw.onExit((_e) => exitListeners.forEach((l) => l(0)))
    const pty: PtyLike = {
      get pid() {
        // ConPTY sets this asynchronously once its output worker connects.
        return raw.pid
      },
      write: (data) => raw.write(data),
      resize: (cols, rows) => raw.resize(cols, rows),
      kill: () => raw.kill(),
      onData: (cb) => dataListeners.push(cb),
      onExit: (cb) => exitListeners.push(() => cb(0)),
    }
    return pty
  }
  const terminals = new TerminalService(
    {
      onData: (id, data) => rpcRegistry.publish('terminal.data', { id, data }),
      onExit: (id) => rpcRegistry.publish('terminal.data', { id, data: '', exited: true }),
    },
    ptyFactory,
  )
  shutdownTasks.push(() => terminals.close())
  contents.once('destroyed', () => void terminals.close())
  const openSignInTerminal = async (
    signIn: Parameters<typeof openProviderSetupTerminal>[0]['signIn'],
  ): Promise<RpcResults['providers.setupTerminal']> => {
    ptyModule = await loadPtyModule()
    if (!ptyModule) return { ok: false, error: 'The terminal backend is unavailable.' }
    const { pathEnv } = await resolveDetectionEnvironment()
    // The host chooses the login program and its cwd. The renderer attaches
    // to this PTY by id to use the running sign-in program.
    return openProviderSetupTerminal({
      signIn,
      terminals,
      homeDir: homedir(),
      platform: process.platform,
      pathEnv,
    })
  }
  const browsers = new BrowserService(hostedBrowserGuestFactory(contents), (state) =>
    rpcRegistry.publish('browser.updated', state),
  )
  hideGuestsOnShellReset(contents, browsers)
  computerBrowsers = browsers
  shutdownTasks.push(() => browsers.dispose())
  contents.once('destroyed', () => {
    browsers.dispose()
    browserMcpHandle = null
    browserMcpProxyPath = null
  })
  let browserStarting = false
  const browserReady = backgroundReady
    .then(() => {
      if (stopping) return null
      browserStarting = true
      return startBrowserMcpServer(browsers)
    })
    .then(async (handle) => {
      if (!handle) return
      if (stopping || contents.isDestroyed()) {
        handle.close()
        return
      }
      browserMcpProxyPath = await writeBrowserMcpProxy(app.getPath('userData'))
      browserMcpHandle = handle
      if (stopping || contents.isDestroyed()) {
        handle.close()
        browserMcpHandle = null
        browserMcpProxyPath = null
        return
      }
      contents.once('destroyed', () => handle.close())
    })
    .catch((error: unknown) => log.warn('browser mcp failed to start', { error: String(error) }))
  shutdownTasks.push(async () => {
    browserMcpHandle?.close()
    if (browserStarting) await browserReady
  })
  // Bots read the web through ari-web: keyless search and parallel page reads.
  let pageSearch: ReturnType<typeof createPageSearch> | null = null
  let webStarting = false
  const webReady = backgroundReady
    .then(async () => {
      if (stopping) return
      webStarting = true
      pageSearch = createPageSearch()
      const handle = await startWebMcpServer({
        pageSearch: (query) => pageSearch?.search(query) ?? Promise.resolve([]),
      })
      webMcpProxyPath = await writeBrowserMcpProxy(app.getPath('userData'), 'web-mcp-proxy.mjs')
      if (stopping) handle.close()
      else webMcpHandle = handle
    })
    .catch((error: unknown) => log.warn('web mcp failed to start', { error: String(error) }))
  shutdownTasks.push(async () => {
    if (webStarting) await webReady
    webMcpHandle?.close()
    webMcpHandle = null
    pageSearch?.close()
  })

  const r = rpcRegistry
  r.register('app.navigation.consumer', ({ consumerId, connected }) =>
    appNavigation.consumer(consumerId, connected),
  )
  r.register('app.navigation.validate', ({ consumerId, requestId }) =>
    appNavigation.validate(consumerId, requestId),
  )
  r.register('app.navigation.ack', ({ consumerId, receipt }) =>
    appNavigation.acknowledge(consumerId, receipt),
  )
  r.register('ping', () => ({ pong: true, at: Date.now() }))

  // P0 path jail: renderer-supplied absolute paths are untrusted input. Every
  // privileged handler below that touches the disk resolves its path through
  // the registered project folders plus managed session worktrees (the same
  // roots writes use) and refuses anything outside — canonicalized through
  // symlinks, fail-closed. `project.add`/`project.open` define roots and the
  // OS picker sources them, so they stay outside the jail by construction.
  const worktreeRoots = new WorktreeRoots({
    sessionDirs: () => readdir(sessionsRoot()).catch(() => []),
    collect: async () => {
      const roots: string[] = []
      for (const summary of await getSessionStore().listSessions()) {
        if (summary.workspaceKind !== 'managed-worktree') continue
        const session = (await getSessionStore().loadOutline(summary.id))?.session
        if (session?.workspace?.kind === 'managed-worktree') roots.push(session.workspace.path)
      }
      return roots
    },
  })
  getSessionStore().subscribe((event) => {
    if (event.type === 'session.created') worktreeRoots.invalidate()
  })

  async function collectFsRoots(): Promise<string[]> {
    await getProjectStore().load()
    const roots = getProjectStore()
      .list()
      .map((p) => p.path)
    return [...roots, ...getChatFolders().existingRoots(), ...(await worktreeRoots.get())]
  }

  /** Resolves a renderer-supplied path inside the jail; throws when outside. */
  async function jailPath(target: string): Promise<string> {
    return resolveInsideRoots(resolve(target), await collectFsRoots())
  }

  /**
   * Resolves a capability scope (git/fs RPCs) to a trusted root — a
   * registered project by id, or a session's workspace. Unknown scopes and
   * unavailable workspaces throw instead of touching the disk.
   */
  async function resolveScopeRoot(params: {
    projectId?: string
    sessionId?: string
  }): Promise<string> {
    if (params.projectId !== undefined) {
      await getProjectStore().load()
      const project = getProjectStore().get(params.projectId)
      if (!project) throw new Error(`unknown project: ${params.projectId}`)
      return project.path
    }
    if (params.sessionId !== undefined) {
      const { session } = await getSessionStore().load(params.sessionId)
      if (!session) throw new Error('unknown session')
      if (session.machine)
        throw new ControlFailure(
          'managed_worktree_missing',
          `The files of this chat are on ${session.machine.name}.`,
        )
      const workspace = await engine.workspace(session)
      if (!workspace) throw new Error('session workspace is unavailable')
      return workspace
    }
    throw new Error('projectId or sessionId is required')
  }

  /**
   * Resolves an `fs.*` capability scope to a trusted root — a registered
   * project by id, or a session's workspace — then jails the relative path
   * inside that root only (never the union of all roots). Unknown scopes
   * and unavailable workspaces throw instead of touching the disk.
   */
  async function resolveFsScope(params: {
    projectId?: string
    sessionId?: string
    path: string
  }): Promise<string> {
    return resolveScopedPath(await resolveScopeRoot(params), params.path)
  }

  r.register('app.info', () => ({
    platform: process.platform,
    homeDir: homedir(),
    cwd: process.cwd(),
    version: app.getVersion(),
  }))

  // Updates are refused rather than thrown when unavailable (dev build, other
  // step in flight) so the renderer can render the reason as text.
  r.register('app.update.check', () => appUpdaterRef?.check(true) ?? REFUSED)
  r.register('app.update.download', () => appUpdaterRef?.download() ?? REFUSED)
  r.register('app.update.install', () => appUpdaterRef?.install() ?? REFUSED)

  // Settings are the single writer's file; load once at boot so window
  // bounds and renderer reads share the same in-memory state.
  void settingsReady().then(() => accounts.startUp())

  r.register('settings.get', async () => {
    const store = getSettingsStore()
    await store.load()
    return store.current
  })

  r.register('speech.groq.status', () => groqKey.status())
  r.register('speech.groq.key', async ({ key }) => {
    await groqKey.set(key)
    return { saved: true }
  })
  r.register('aria.voice.status', () => voice.status())
  r.register('aria.voice.warm', () => {
    void voice.warm()
    return { warming: true }
  })
  r.register('aria.voice.stop', () => {
    voiceTurn.clear()
    voice.stop()
    return { stopped: true }
  })
  r.register('aria.voice.preview', async ({ voice: id }) => {
    voiceTurn.clear()
    await voice.preview(id)
    return { played: true }
  })
  r.register('aria.voice.arm', async ({ sessionId, text }) => {
    const model = await getSessionStore().loadExisting(sessionId)
    if (
      !isHelmSession(model?.session) ||
      model?.activeTurnId ||
      !getSettingsStore().current.experimental.ariaEnabled
    )
      return { armed: false }
    voiceTurn.arm(sessionId, text)
    return { armed: true }
  })
  r.register('aria.voice.read', async ({ sessionId, messageId }) => {
    const model = await getSessionStore().loadExisting(sessionId)
    if (!isHelmSession(model?.session) || !getSettingsStore().current.experimental.ariaEnabled)
      throw new Error('Read aloud is available for Aria while the experiment is enabled.')
    const message = model?.messages.find((m) => m.id === messageId && m.role === 'assistant')
    if (!message) throw new Error('This reply is no longer available.')
    let text = ''
    for (const part of message.parts) {
      if (part.type === 'text') text += part.text
      else if (part.type === 'tool-call' || part.type === 'tool-result') text = ''
    }
    await voice.speak(text, { readAll: true })
    return { speaking: true }
  })
  r.register('speech.status', () => speech.status())
  r.register('speech.models', () => speech.models())
  r.register('speech.engine.download', () => speech.install())
  r.register('speech.engine.check', () => speech.check())
  r.register('speech.engine.reinstall', () => speech.reinstall())
  r.register('speech.engine.cancel', () => speech.cancel('engine'))
  r.register('speech.download', ({ modelId }) => speech.download(modelId))
  r.register('speech.pause', ({ modelId }) => speech.pause(modelId))
  r.register('speech.cancel', ({ modelId }) => speech.cancel(modelId))
  r.register('speech.select', (choice) => speech.select(choice))
  r.register('speech.remove', ({ modelId }) => {
    if (voiceModel(modelId)) {
      voice.stop()
      voice.unload()
    }
    return speech.remove(modelId)
  })
  r.register('speech.discard', ({ modelId }) => speech.discard(modelId))
  r.register('speech.transcribe', ({ pcm, language, listening }) =>
    speech.transcribe(new Float32Array(pcm), language, listening),
  )
  r.register('speech.listen', (clip) => speech.listen(clip))

  r.register('settings.update', async (params) => {
    await settingsReady()
    const settings = await snapshots.updateSettings(getSettingsStore(), params)
    if (params.ariaVoice || params.experimental || params.speech) {
      voiceTurn.clear()
      voice.configure()
    }
    if (params.experimental?.ariaEnabled !== undefined)
      await (await controlReady).refreshAriaExperiment()
    if (params.ariCore !== undefined) {
      // Ari Core is always built in, but its driver must leave the registry
      // before a turn sent in the same instant can find it.
      if (settings.ariCore.enabled) {
        if (driverRegistry.get('ari-core') === null) driverRegistry.register(ariCoreDriver)
      } else {
        driverRegistry.unregister('ari-core')
      }
      void redetect(['ari-core']).catch((error: unknown) =>
        log.warn('Ari Core redetect failed', { error: String(error) }),
      )
    }
    if (params.providers !== undefined) {
      const kinds = cliKindSchema.array().parse(Object.keys(params.providers))
      // Off takes effect before this call returns: detection may be seconds
      // behind, and a turn sent in that time must not find the driver.
      for (const kind of kinds) {
        if (!settings.providers[kind].enabled) driverRegistry.unregister(kind)
      }
      hydrateDrivers(driverRegistry, kinds)
      void redetect(kinds)
        .then(() => catalogService.refresh())
        .catch((error: unknown) => log.warn('provider redetect failed', { error: String(error) }))
    }
    options.onSettingsChanged?.(settings)
    if (params.speech)
      rpcRegistry.publish('speech.progress', {
        id: 'configuration',
        phase: 'complete',
        received: 0,
        total: 0,
      })
    return settings
  })

  // Remote access (ADR §5): the gateway stays off until the user turns it on,
  // and the records it outlives the process with — paired devices and command
  // deduplication — live beside the rest of the desktop's state.
  //
  // Reachability is Tailscale's (P3): Serve exposes the loopback listener as
  // https://<machine>.<tailnet>.ts.net, and the gateway serves the PWA from
  // the same origin, so the phone's app talks to an API it is not cross-origin
  // with. The Serve state is process-wide for the same reason the gateway is:
  // the running listener reads its allowlist from this instance.
  const { origins, tailscale, link } = remoteServices()
  /**
   * Re-reads Tailscale and republishes, because a tailnet address appearing is
   * exactly what turns the panel's pairing notice into a QR code.
   */
  const refreshTailscale = async (): Promise<TailscaleState> => {
    const state = await origins.refresh()
    rpcRegistry.publish('remote.updates', remote.state())
    return state
  }

  // One reader for the usage pill and paired phones, so the two share a probe.
  const allowanceReader = (allowanceReaderRef ??= new ProviderAllowanceReader((kind, binaryPath) =>
    fetchAllowanceReading(kind, binaryPath, undefined),
  ))
  const readAllowance = async (kind: DriverKind): Promise<RpcResults['providers.allowance']> => {
    const updating = providerUpdatesRef?.unavailable(kind)
    if (updating) throw new Error(updating)
    return providerProbes.run(kind, async () => {
      const detections = await probeAllDetections()
      return allowanceReader.read(
        kind,
        detections.find((row) => row.kind === kind)?.binaryPath ?? null,
        30_000,
      )
    })
  }
  /**
   * Spends one banked reset of the account a provider runs as. One function
   * for the usage pill and for a paired phone, so a reset costs and answers
   * the same wherever it was asked for. Without `creditId` the grant to spend
   * is looked up here.
   */
  const redeemReset = async (
    kind: DriverKind,
    which: { creditId?: string | undefined; reset?: ResetChoice | undefined } = {},
  ): Promise<RpcResults['providers.consumeResetCredit']> => {
    const detections = await probeAllDetections()
    const row = detections.find((entry) => entry.kind === kind) as Detection | undefined
    const binaryPath = row?.binaryPath ?? null
    // Redeeming falls back to whatever `claude` is on PATH when handed no
    // binary, which is exactly what a provider turned off must not run.
    const unavailable = unavailableReason(kind, row)
    if (unavailable !== null) return { ok: false, error: unavailable }
    let creditId = which.creditId
    if (which.reset) {
      // What the phone shows came from the last reading, so that answers at
      // once; a reset can be minutes from expiring.
      creditId =
        resetCreditId(allowanceReader.last(kind, binaryPath)?.resetCredits, which.reset) ??
        resetCreditId((await allowanceReader.read(kind, binaryPath)).resetCredits, which.reset)
      if (!creditId) return { ok: false, error: 'That reset is no longer available.' }
    }
    const redeemed = await resetCreditService.consume({ kind, binaryPath, creditId })
    if (!redeemed.ok) return { ok: false, error: redeemed.error }
    const allowance = await allowanceReader.reread(kind, binaryPath, redeemed.value === 'reset')
    return { ok: true, outcome: redeemed.value, allowance }
  }

  let discovery: Promise<RpcResults['project.discover']> | null = null
  const discoverProjects = (): Promise<RpcResults['project.discover']> => {
    discovery ??= import('./project-discovery')
      .then(({ discoverAgentProjects }) =>
        discoverAgentProjects({
          claudeHome:
            providerEnvironment('claude')['CLAUDE_CONFIG_DIR'] ?? process.env['CLAUDE_CONFIG_DIR'],
          codexHome: providerEnvironment('codex')['CODEX_HOME'] ?? process.env['CODEX_HOME'],
          // Chats without a project leave agent history too, but are not projects.
          exclude: getChatFolders().existingRoots(),
        }),
      )
      .finally(() => {
        discovery = null
      })
    return discovery
  }
  // The renderer's counterpart to Aria's `project create`, with no progress stream.
  const projectPlaces = (): Parameters<typeof placeProject>[0] => ({
    projects: getProjectStore(),
    home: homedir(),
    userData: app.getPath('userData'),
  })
  const makeProject = async (
    input: Parameters<typeof createProject>[1],
  ): Promise<CreatedProject> => {
    const result = await createProject(projectPlaces(), input)
    projectAdded(getProjectStore().get(result.projectId))
    return result
  }
  const projectAdded = (project: Project | null): void => {
    if (project?.status === 'ok') void ensureProjectWatched(project)
    void refreshProjectContext()
    rpcRegistry.publish('projects.changed', {})
  }
  const openProject = async (path: string, name?: string): Promise<Project> => {
    const project = await getProjectStore().open(path, name)
    repositoryIdentities.forget(project.path)
    projectAdded(project)
    return project
  }
  const projectClones = new ProjectClones({
    place: projectPlaces,
    existing: async (repositoryKey) => {
      for (const project of await getProjectStore().load()) {
        if (project.status !== 'ok' || isHiddenProjectId(project.id)) continue
        const identity = await repositoryIdentities.read(project.path)
        if ((identity?.origin ?? identity)?.canonicalKey === repositoryKey) return project.path
      }
      return foundRepositories.find(repositoryKey)
    },
    register: openProject,
    env: async () => processEnvWithPath((await resolveDetectionEnvironment()).pathEnv),
  })
  shutdownTasks.push(() => projectClones.dispose())
  const foundRepositories = new FoundRepositoryList({
    discover: async () => (await discoverProjects()).projects,
    roots: async () => [
      defaultProjectsFolder(await getProjectStore().load(), homedir()),
      join(homedir(), 'Projects'),
      homedir(),
    ],
    known: () => getProjectStore().load(),
    open: openProject,
    identities: repositoryIdentities,
  })

  remotePushRef ??= new RemotePush({
    storage: filePushStorage(join(app.getPath('userData'), 'remote')),
    store: getSessionStore(),
    devices: () => remoteRef?.pushDevices() ?? [],
    ariaEnabled: () => getSettingsStore().current.experimental.ariaEnabled,
    botsOpen: () => botsRef !== null,
  })
  const remotePush = remotePushRef
  const remote =
    remoteRef ??
    new RemoteService(
      {
        engine,
        store: getSessionStore(),
        dir: join(app.getPath('userData'), 'remote'),
        workspaces,
        ariVersion: app.getVersion(),
        driverKinds: () => ALL_PROVIDER_KINDS.filter((kind) => driverRegistry.get(kind) !== null),
        defaultPermissionMode: () => getSettingsStore().current.sessions.defaultPermissionMode,
        defaultDriverKind: () => getSettingsStore().current.sessions.defaultDriverKind,
        hasProject: async (projectId) => {
          await getProjectStore().load()
          return getProjectStore().get(projectId) !== null
        },
        listProjects: async () => {
          await getProjectStore().load()
          return getProjectStore()
            .list()
            .map((project) => ({ id: project.id, name: project.name }))
        },
        listModels: async () => {
          void catalogService.refreshIfStale()
          const [detections, endpoints] = await Promise.all([
            probeAllDetections(),
            getEndpointStore().load(),
          ])
          return remoteCatalogProviders({
            detections,
            endpoints,
            registered: (kind) => driverRegistry.get(kind) !== null,
            models: modelsFor,
            defaultModel: agentDefaultModel,
            source: catalogSource,
            efforts: effortsFor,
            modes: modesFor,
          })
        },
        effortsForModel,
        allowance: readAllowance,
        // No grant id from a phone: the one it means is looked up here.
        redeemReset: (kind, reset) => redeemReset(kind, { reset }),
        accounts: {
          list: (kind) => accounts.list(kind),
          activate: (kind, accountId) => accounts.activate(kind, accountId),
        },
        // The thread is built further down; a phone can only ask once it exists.
        aria: {
          enabled: () => getSettingsStore().current.experimental.ariaEnabled,
          open: () => ariaThread().open(),
          newChat: () => ariaThread().newChat(),
        },
        bots: () => botsRef ?? null,
        chiefs: () => chiefsRef,
        projects: {
          clones: projectClones,
          found: foundRepositories,
          create: (name) => makeProject({ name }),
        },
        agents: new RemoteAgents({
          dir: join(app.getPath('userData'), 'remote', 'agent-code'),
          store: getSessionStore(),
          engine,
          workspaces,
          projectPath: projectFolder,
          destroy: async (sessionId) => {
            await destroySession(sessionId)
            sessionsDeletedElsewhere(sessionId)
          },
          note: async (sessionId, messageId, text) =>
            (await controlReady).service.noteFromRemoteParent(sessionId, messageId, text),
        }),
        push: remotePush,
        chats: getChatFolders(),
        mintSessionId: () =>
          `sess_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`,
        desktop: {
          projects: async () => {
            await getProjectStore().load()
            return getProjectStore().list()
          },
          createSession: (params, selection) => createSession(sessionDeps, params, selection),
          version: () => ({
            ariVersion: app.getVersion(),
            protocolVersion: 1,
            hostingMode: options.host === true ? 'headless' : 'desktop',
            update: {
              supported: false,
              reason: 'Remote update execution is unavailable.',
              availableVersion: null,
              stagedVersion: null,
              guidance: 'Update Ari on this machine.',
            },
          }),
          stopChildren: async (sessionId) => ({
            stopped:
              (await (await controlReady).supervisor.stopBelow(sessionId)) +
              claudeSessionPool.stopSubagents(sessionId) +
              qoderSessionPool.stopSubagents(sessionId),
          }),
          archive: {
            destroy: async (sessionId) => {
              await destroySession(sessionId)
              sessionsDeletedElsewhere(sessionId)
            },
            empty: async (sessionIds) => {
              const result = await emptyArchivedSessions(sessionIds)
              const [first] = result.deletedIds
              if (first !== undefined) sessionsDeletedElsewhere(first)
              return result
            },
          },
          resume: {
            get: async (sessionId) => {
              await resumeReady
              return { at: await resumeSchedule.get(sessionId) }
            },
            schedule: async (sessionId, at) => {
              await resumeReady
              return { at: (await resumeSchedule.schedule(sessionId, at)).at }
            },
            cancel: async (sessionId) => {
              await resumeReady
              return { cancelled: await resumeSchedule.cancel(sessionId) }
            },
          },
          scm: {
            summary: (sessionId) => sourceControl.summary({ sessionId }),
            status: (sessionId) => sourceControl.status({ sessionId }),
            review: (sessionId, comparison) => sourceControl.review({ sessionId, comparison }),
            diff: (sessionId, snapshotId, path, context) =>
              sourceControl.diff({ sessionId, snapshotId, path, context }),
          },
        },
        terminalFactory: ptyFactory,
        fork: async (deviceId, command) =>
          forkRemoteSession((await controlReady).service, deviceId, command),
        tasks: async (sessionId) => (await controlReady).service.tasks(sessionId),
        // No address is reachable from a phone until Serve (or a tunnel) is in
        // front of the loopback listener; until then the panel says so rather
        // than showing a QR code that would resolve to the phone itself.
        clientOrigin: () => origins.clientOrigin(),
        allowedOrigins: () =>
          options.host === true ? [SSH_ROUTE_AUDIENCE] : origins.allowedOrigins(),
        routeSigning: {
          secretBox: () => {
            if (options.host === true) return hostSecretBox(app.getPath('userData'))
            if (!safeStorage.isEncryptionAvailable()) return null
            if (
              process.platform === 'linux' &&
              safeStorage.getSelectedStorageBackend() === 'basic_text'
            )
              return null
            return safeStorageBox(safeStorage)
          },
          servedOrigins: () => {
            if (options.host === true) return [SSH_ROUTE_AUDIENCE]
            const state = origins.state()
            return state.serving && state.owned === true && state.origin ? [state.origin] : []
          },
        },
        link,
        webRoot: () =>
          mobileWebRoot({
            isPackaged: app.isPackaged,
            resourcesPath: process.resourcesPath,
            appPath: app.getAppPath(),
          }),
        onChange: (state) => {
          rpcRegistry.publish('remote.updates', state)
          remoteConnectRef?.syncDevices()
        },
      },
      { port: getSettingsStore().current.remote.port },
    )
  remoteRef = remote
  registerBotsRpc(r, bots, marketplace)
  registerChiefsRpc(r, chiefs)
  registerTeamsRpc(r, teams)
  registerMarketplaceRpc(r, marketplace)
  registerComputerRpc(r, computers)
  // Routines fire only once turns can run; the timer stops with the app.
  void controlReady
    .then(() => (stopping ? undefined : bots.start()))
    .catch((error: unknown) => log.warn('bot routines did not start', { error: String(error) }))
  r.register('machines.localSnapshot', (params) => remote.localSnapshot(params))
  const machines =
    machinesRef ??
    new MachinesService({
      dir: join(app.getPath('userData'), 'machines'),
      ariVersion: app.getVersion(),
      secretBox: () => {
        if (!safeStorage.isEncryptionAvailable()) return null
        if (
          process.platform === 'linux' &&
          safeStorage.getSelectedStorageBackend() === 'basic_text'
        )
          return null
        return safeStorageBox(safeStorage)
      },
      allowsAgents: (machineId) => machineAgentSettings.allows(machineId),
      onChange: (views) => {
        rpcRegistryRef?.publish('machines.updates', views)
        machineAgentsRef?.changed(views)
      },
    })
  machinesRef = machines
  machines.clearSubscriptions()
  registerMachinesRpc(r, machines, (machineId, allowed) =>
    machineAgentSettings.setAllowed(machineId, allowed),
  )
  shutdownTasks.push(() => {
    machines.dispose()
    machinesRef = null
  })
  const connect =
    remoteConnectRef ??
    new RemoteConnectService({
      dir: join(app.getPath('userData'), 'remote'),
      version: app.getVersion(),
      remote,
      secretBox: () => {
        if (!safeStorage.isEncryptionAvailable()) return null
        if (
          process.platform === 'linux' &&
          safeStorage.getSelectedStorageBackend() === 'basic_text'
        )
          return null
        return safeStorageBox(safeStorage)
      },
      openExternal: (url) => shell.openExternal(url),
      onChange: () => rpcRegistry.publish('remote.updates', remote.state()),
    })
  remoteConnectRef = connect
  r.register('remote.connect.status', () => connect.status())
  r.register('remote.connect.configure', (params) => connect.configure(params.origin))
  r.register('remote.connect.signIn', (params) => connect.signIn(params.computerName))
  r.register('remote.connect.signOut', () => connect.signOut())

  r.register('remote.status', () => remote.state())
  r.register('remote.enable', async (params) => {
    // The setting is written first: it is what makes the choice survive a
    // restart, and a gateway that failed to listen must not look enabled.
    const settings = await getSettingsStore().update({
      remote: { enabled: true, port: params.port },
    })
    options.onSettingsChanged?.(settings)
    const state = await remote.start(params.port)
    // Now there is a listener for Serve to point at, and a tailnet address is
    // what the pairing panel needs before it can show a QR code.
    if (remote.running) await tailscale.resume(gatewayPort())
    await refreshTailscale()
    await connect.status()
    const kind = getSettingsStore().current.remote.link ?? 'none'
    if (remote.running && kind !== 'none') void resumeLink(kind)
    return state
  })
  r.register('remote.disable', async () => {
    options.onSettingsChanged?.(await getSettingsStore().update({ remote: { enabled: false } }))
    // The kind of link stays chosen; its address stops leading here.
    await link.stop({ withdraw: true })
    await connect.stop()
    await remote.stop()
    // Leaving the mapping would send every phone to a listener that is gone,
    // so the mapping Ari made is removed with the gateway. A mapping the user
    // configured for something else is not Ari's to remove, and is not touched.
    await tailscale.disable()
    await refreshTailscale()
    return remote.state()
  })
  r.register('remote.invite', (params) => remote.invite(params?.method))
  r.register('remote.cancelInvite', () => remote.cancelInvite())
  r.register('remote.approve', (params) =>
    remote.approve(
      params.invitationId,
      params.confirmationCode,
      params.projectIds,
      params.allowTerminal,
    ),
  )
  r.register('remote.deny', (params) => remote.deny(params.invitationId))
  r.register('remote.revokeDevice', (params) => remote.revokeDevice(params.deviceId))
  r.register('remote.updateDeviceGrants', (params) =>
    remote.updateDeviceGrants(params.deviceId, params.projectIds, params.allowTerminal),
  )

  const resumeLink = (kind: Parameters<PhoneLink['resume']>[0]): Promise<void> =>
    link
      .resume(kind)
      .catch((error: unknown) => log.warn('phone link did not start', { error: String(error) }))
  /** One press turns phone access on and starts the link it needs. */
  const withPhoneAccess = async (
    task: () => Promise<void>,
  ): Promise<RpcResults['remote.status']> => {
    if (!remote.running) {
      options.onSettingsChanged?.(await getSettingsStore().update({ remote: { enabled: true } }))
      const started = await remote.start(getSettingsStore().current.remote.port)
      if (!remote.running) throw new Error(started.error ?? 'Phone access could not start.')
      void tailscale.resume(gatewayPort()).then(refreshTailscale)
      void connect.status()
    }
    await task()
    return remote.state()
  }
  r.register('remote.link.use', (params) => withPhoneAccess(() => link.use(params.kind)))
  r.register('remote.link.custom', (params) =>
    withPhoneAccess(() => link.setCustom(params.address, params.token)),
  )
  r.register('remote.link.check', async () => {
    await link.check()
    return remote.state()
  })
  r.register('remote.link.continue', async () => {
    await link.continue()
    return remote.state()
  })
  r.register('remote.link.cancel', async () => {
    await link.cancel()
    return remote.state()
  })
  r.register('remote.link.off', async () => {
    await link.off()
    // A code still on screen would lead to an address that is gone.
    return remote.cancelInvite()
  })

  r.register('remote.tailscale.status', () => refreshTailscale())
  r.register('remote.tailscale.enable', async (params) => {
    // Serve needs a listener to proxy to; the panel disables the button when
    // remote access is off, and this is the same answer for any other caller.
    if (!remote.running) return { remote: remote.state(), tailscale: await refreshTailscale() }
    const tailscaleState = await tailscale.enable(gatewayPort(), params)
    // Origins are re-read because a new mapping is what turns the pairing
    // notice into a QR code — but the enable answer itself is kept, since a
    // refusal would otherwise vanish into a healthy-looking re-read.
    await refreshTailscale()
    return { remote: remote.state(), tailscale: tailscaleState }
  })
  r.register('remote.tailscale.disable', async () => {
    const state = await tailscale.disable()
    await refreshTailscale()
    return state
  })

  // Coming back on the port the user chose, if they left remote access on.
  // Serve is deliberately not torn down on quit: the mapping is the address a
  // phone has saved, and a desktop that is switched off is the "computer
  // unreachable" state the design names, not a reason to redo the setup.
  let remoteStarting = false
  const remoteReady = getSettingsStore()
    .load()
    .then(async (settings) => {
      // A host starts its own listener, and never opens Tailscale or a link.
      if (stopping || options.host === true || !settings.remote.enabled) return
      remoteStarting = true
      await remote.start(settings.remote.port)
      if (stopping) {
        await remote.stop()
        return
      }
      // The internet link does not wait for Tailscale's answers.
      const kind = settings.remote.link ?? 'none'
      if (remote.running && kind !== 'none') void resumeLink(kind)
      if (remote.running) await tailscale.resume(gatewayPort())
      await refreshTailscale()
      if (stopping) return
      await connect.status()
    })
    .catch(() => log.error('remote access did not start on boot'))

  shutdownTasks.push(async () => {
    await Promise.allSettled([link.stop(), connect.stop(), remote.stop()])
    if (remoteStarting) await remoteReady
    await Promise.all([connect.stop(), remote.stop()])
  })

  // A bot's chat and threads never reach the shell's session list: every
  // surface built on it (sidebar, palette, search, archive) stays free of them.
  // The Bots space reads a bot's chat by the session id on its record.
  r.register('session.list', async () =>
    chiefs.mark((await getSessionStore().listSessions()).filter((row) => !isBotSession(row))),
  )

  r.register('session.create', async (params) => {
    const created = await createSession(sessionDeps, params)
    // The session exists either way; a setup shell that fails to open is only logged.
    const setupTerminal = await startWorktreeSetup(created.sessionId).catch((error: unknown) => {
      log.warn('worktree setup did not start', { error: String(error) })
      return null
    })
    return setupTerminal ? { ...created, setupTerminal } : created
  })

  const triageRoot = join(app.getPath('userData'), 'triage')
  void saveTriageBuild(
    typeof __ARI_BUILD_COMMIT__ === 'undefined' ? null : __ARI_BUILD_COMMIT__,
  ).catch(() => undefined)
  const triage = new TriageService({
    store: new TriageCaseStore(triageRoot),
    source: new TriageSource(triageRoot),
    github: new TriageGitHub(getHostingService().api),
    context: async () =>
      collectContext({
        appVersion: app.getVersion(),
        buildCommit: typeof __ARI_BUILD_COMMIT__ === 'undefined' ? null : __ARI_BUILD_COMMIT__,
        profile: app.isPackaged ? 'Ari' : 'Ari Dev',
        log: triageLog(),
        providers: (await rawDetections()).map((row) => ({
          kind: row.kind,
          version: row.version ?? null,
          status: row.binaryPath ? (row.authStatus ?? 'unknown') : 'not installed',
        })),
      }),
    project: async (path, name) => (await getProjectStore().open(path, name)).id,
    session: async (projectId, title, agent) =>
      (await createSession(sessionDeps, { ...agent, projectId, title, workspaceMode: 'shared' }))
        .sessionId,
    prompt: async (sessionId, text) => {
      const result = await engine.dispatch({ type: 'turn.start', sessionId, text, attachments: [] })
      if (!result.accepted)
        throw new Error(
          'The agent could not start. Its triage session was preserved; select a working agent or resume it in the conversation.',
        )
    },
    busy: (id) =>
      engine.hasLiveTurn(id) ||
      claudeSessionPool.hasBackgroundWork(id) ||
      acpSessionPool.hasBackgroundWork(id),
    exists: async (id) => (await getSessionStore().load(id)).session !== null,
    checks: runTriageChecks,
  })
  triage.register(r)
  r.register('triage.captureError', ({ area, message }) => {
    triageLog().record(area, message)
    return { recorded: true }
  })
  shutdownTasks.push(stopTriageChecks)

  const aria = new AriaThread({
    ...sessionDeps,
    listSessions: () => getSessionStore().listSessions(),
    loadSession: async (sessionId) => (await getSessionStore().load(sessionId)).session,
    destroySession,
    settings: async () => {
      await settingsReady()
      return getSettingsStore().current
    },
    defaults: async () => {
      const settings = getSettingsStore().current
      const detected = await probeAllDetections()
      const driverKind = driverKindSchema.parse(
        settings.sessions.defaultDriverKind ??
          detected.find((row) => row.binaryPath !== null && row.kind !== 'ari-core')?.kind ??
          'ari-core',
      )
      return {
        driverKind,
        modelId: agentDefaultModel(driverKind),
        permissionMode: settings.sessions.defaultPermissionMode,
        effort: null,
      }
    },
  })
  ariaRef = aria
  r.register('aria.open', (params) => aria.open(params))
  r.register('aria.newChat', () => aria.newChat())

  const slack = new SlackService({
    path: join(app.getPath('userData'), 'integrations', 'slack', 'state.json'),
    secrets: () => {
      if (!safeStorage.isEncryptionAvailable()) return null
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
        return null
      return safeStorageBox(safeStorage)
    },
    host: createExternalTaskHost({
      engine,
      store: getSessionStore(),
      sessionDeps,
      projects: async () => {
        await getProjectStore().load()
        return getProjectStore().list()
      },
      providers: async () => (await controlReady).service.host.providers(),
      efforts: launchEffortsForModel,
      tasks: async (sessionId) => (await controlReady).service.tasks(sessionId, true),
    }),
    onChanged: (snapshot) => rpcRegistry.publish('slack.updates', snapshot),
  })
  r.register('slack.get', () => slack.snapshot())
  r.register('slack.configure', (params) => slack.configure(params))
  r.register('slack.disconnect', () => slack.disconnect())
  r.register('slack.forget', () => slack.forget())
  void slack.startSaved().catch(() => log.warn('Slack connection did not start'))
  shutdownTasks.push(() => slack.close())

  const coworkFiles: CoworkFiles = new CoworkFiles({
    dir: join(app.getPath('userData'), 'cowork', 'files'),
    upload: (teamId, name, bytes) => cowork.uploadFile(teamId, name, bytes),
    download: (teamId, fileId) => cowork.downloadFile(teamId, fileId),
    stage: (files) => attachmentStore.stage(files),
  })
  void coworkFiles.prune().catch(() => undefined)

  // This person's agents, at work for their teams as ordinary sessions.
  const coworkAgents: CoworkAgents = new CoworkAgents({
    path: join(app.getPath('userData'), 'cowork', 'agents.json'),
    machine: hostname().replace(/\.local$/, '') || 'this computer',
    snapshot: (teamId) => cowork.current(teamId),
    op: (teamId, body) => cowork.op(teamId, body),
    store: getSessionStore(),
    dispatch: (command) => engine.dispatch(command),
    createSession: (params, selection) => createSession(sessionDeps, params, selection),
    workingChildren: async (sessionId) =>
      (await (await controlReady).service.tasks(sessionId, true)).filter(
        (task) => !['result_available', 'not_started'].includes(task.workState),
      ).length,
    workspace: (session) => engine.workspace(session),
    projects: async () => {
      await getProjectStore().load()
      return getProjectStore().list()
    },
    remote: originRemote,
    describe: ({ driverKind, modelId }) => ({
      name: driverLabelOf(driverKind),
      model:
        modelsFor(driverKind).find(
          (model) => model.id === modelId || model.aliases?.includes(modelId ?? ''),
        )?.label ?? null,
    }),
    defaults: async () => {
      await settingsReady()
      const settings = getSettingsStore().current
      const detected = await probeAllDetections()
      const driverKind = driverKindSchema.parse(
        settings.sessions.defaultDriverKind ??
          detected.find((row) => row.binaryPath !== null && row.kind !== 'ari-core')?.kind ??
          'ari-core',
      )
      return {
        driverKind,
        modelId: agentDefaultModel(driverKind),
        effort: null,
        permissionMode: settings.sessions.defaultPermissionMode,
      }
    },
    tree: async (path) => {
      const { GitService } = await import('@ari/engine/git')
      const tree = await new GitService().worktreeTree(path)
      return tree.ok ? tree.value : null
    },
    changed: async (path, from, to) => {
      const { RepositoryGit } = await import('@ari/engine/git')
      const stat = await new RepositoryGit(path).run(['diff', '--numstat', from, to, '--'])
      let additions = 0
      let deletions = 0
      for (const line of stat.ok ? stat.value.split('\n') : []) {
        const [added, removed] = line.split('\t')
        // Binary files count as "-".
        additions += Number(added) || 0
        deletions += Number(removed) || 0
      }
      return { additions, deletions }
    },
    onLinks: (links) => rpcRegistry.publish('cowork.updates', { kind: 'links', links }),
    files: coworkFiles,
  })

  // Teams this Ari has joined: one live connection to each team's server.
  const cowork = new CoworkService({
    path: join(app.getPath('userData'), 'cowork', 'teams.json'),
    secrets: () => {
      if (!safeStorage.isEncryptionAvailable()) return null
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
        return null
      return safeStorageBox(safeStorage)
    },
    onUpdate: (update) => rpcRegistry.publish('cowork.updates', update),
    onOnline: (teamId) => {
      void coworkProfiles.sync(teamId)
      void coworkAgents
        .online(teamId)
        .catch((error: unknown) => log.warn('team runs not recovered', { error: String(error) }))
    },
    onEvent: (teamId, event, snapshot, before) => {
      if (event.kind === 'run')
        void coworkAgents
          .runChanged(teamId, event.run)
          .catch((error: unknown) => log.warn('team run not stopped', { error: String(error) }))
      const notice = coworkNotice(event, snapshot) ?? assignedNotice(event, before, snapshot)
      if (!notice || !notifier.options.enabled() || notifier.options.focused()) return
      const key = `cowork:${teamId}:${notice.threadId ?? ''}`
      liveNotifications.get(key)?.close()
      const notification = new Notification({
        title: notice.title,
        body: notice.body,
        silent: true,
      })
      notification.on('click', () => {
        const window = contents.isDestroyed() ? null : BrowserWindow.fromWebContents(contents)
        if (!window) return
        if (window.isMinimized()) window.restore()
        window.show()
        window.focus()
        rpcRegistry.publish('app.navigate', {
          cowork: { teamId, threadId: notice.threadId },
        } satisfies NavigateFrame)
      })
      notification.on('close', () => {
        if (liveNotifications.get(key) === notification) liveNotifications.delete(key)
      })
      liveNotifications.set(key, notification)
      notification.show()
    },
  })
  registerCoworkRpc(
    r,
    cowork,
    coworkAgents,
    coworkFiles,
    (path, reveal) =>
      openLocalFileLink(
        path,
        () => Promise.resolve(null),
        {
          openPath: (target) => shell.openPath(target),
          showItemInFolder: (target) => shell.showItemInFolder(target),
        },
        { reveal },
      ),
    () => void activityRef?.bump('team'),
  )
  const profileDir = join(app.getPath('userData'), 'profile')
  const profile: ProfileStore = new ProfileStore({
    dir: profileDir,
    teams: () => cowork.list().length,
    changed: (view) => {
      rpcRegistry.publish('profile.updates', view)
      void coworkProfiles.sync()
    },
  })
  const activity = new ActivityLog({
    path: join(profileDir, 'activity.json'),
    sessionsStarted: async () =>
      (await getSessionStore().listSessions())
        .filter((row) => !row.createdBy || row.createdBy.kind === 'human')
        .flatMap((row) => (row.createdAt ? [row.createdAt] : [])),
  })
  activityRef = activity
  const coworkProfiles: CoworkProfiles = new CoworkProfiles({
    teams: () => cowork.list(),
    current: (teamId) => cowork.current(teamId),
    rename: (teamId, name) => cowork.op(teamId, { op: 'member.rename', name }),
    setPicture: (teamId, data) => cowork.setPicture(teamId, data),
    readPicture: (teamId, memberId) => cowork.readPicture(teamId, memberId),
    profile,
    dir: join(app.getPath('userData'), 'cowork', 'pictures'),
  })
  profileRef = profile
  r.register('profile.get', () => profile.get())
  r.register('profile.save', (params) => profile.setName(params.name))
  r.register('profile.picture.set', (params) =>
    profile.setPicture(Buffer.from(params.dataBase64, 'base64')),
  )
  r.register('profile.picture.clear', () => profile.clearPicture())
  r.register('profile.activity', () => activity.days())
  r.register('cowork.member.picture', (params) =>
    coworkProfiles.picture(params.teamId, params.memberId, params.sha256),
  )
  void coworkAgents.start().catch(() => log.warn('Team agents did not start'))
  void cowork.start().catch(() => log.warn('Team connections did not start'))
  // The team server this computer can host, started with Ari while hosting is on.
  const coworkHost = createCoworkHost({
    userData: app.getPath('userData'),
    secrets: () => {
      if (!safeStorage.isEncryptionAvailable()) return null
      if (process.platform === 'linux' && safeStorage.getSelectedStorageBackend() === 'basic_text')
        return null
      return safeStorageBox(safeStorage)
    },
    service: cowork,
    onChange: (host) => rpcRegistry.publish('cowork.updates', { kind: 'host', host }),
  })
  registerCoworkHostRpc(r, coworkHost)
  void coworkHost.start().catch(() => log.warn('Team server hosting did not start'))
  shutdownTasks.push(() => {
    coworkAgents.dispose()
    cowork.dispose()
    coworkHost.dispose()
  })

  // Metadata only, as the remote host answers: the transcript arrives on
  // session.events, and sending every message twice doubled each open.
  r.register('session.load', async (params) => {
    const { messages, ...model } = await getSessionStore().load(params.sessionId)
    return model.session
      ? {
          ...model,
          messages: [],
          context: {
            hasMessages: messages.length > 0,
            hasTurns: model.lastTurn != null || model.activeTurnId != null,
            hasProviderContext: model.providerSessionId !== null,
          },
        }
      : null
  })

  r.register('session.workspace', async ({ sessionId }) => {
    const viewedAt = Date.now()
    const { session } = await getSessionStore().load(sessionId)
    // The shell requests this when its selected session changes, including restored panes.
    if (session) projectSelection.record(session.projectId, viewedAt)
    return { path: session ? await engine.workspace(session) : null }
  })

  // No model turn: a listing reads the provider's control channel only.
  r.register('session.commands', ({ sessionId, refresh }) =>
    engine.slashCommands(sessionId, {
      ...(refresh ? { refresh } : {}),
      env: (kind) => ({ ...process.env, ...providerEnvironment(kind) }),
    }),
  )

  r.register('session.tasks', async ({ sessionId }) =>
    (await controlReady).service.tasks(sessionId),
  )
  const stopOrchestrationRefresh = registerOrchestrationRpc(r, controlReady, {
    onReady: () => chiefs.announce(),
    onChanged: (sessionId) => chiefs.activity(sessionId),
  })
  shutdownTasks.push(stopOrchestrationRefresh)
  contents.once('destroyed', stopOrchestrationRefresh)

  // Ari's own children, and the native subagents a parked Claude query still runs.
  r.register('session.stopChildren', async ({ sessionId }) => ({
    stopped:
      (await (await controlReady).supervisor.stopBelow(sessionId)) +
      claudeSessionPool.stopSubagents(sessionId) +
      qoderSessionPool.stopSubagents(sessionId),
  }))

  r.register('session.resume.schedule', async ({ sessionId, at }) => {
    await resumeReady
    return { at: (await resumeSchedule.schedule(sessionId, at)).at }
  })
  r.register('session.resume.cancel', async ({ sessionId }) => {
    await resumeReady
    return { cancelled: await resumeSchedule.cancel(sessionId) }
  })
  r.register('session.resume.get', async ({ sessionId }) => {
    await resumeReady
    return { at: await resumeSchedule.get(sessionId) }
  })

  async function interruptSessionForDeletion(id: string) {
    try {
      await engine.dispatch({ type: 'turn.interrupt', sessionId: id })
      await engine.quiesce(id)
    } catch (error) {
      log.warn('session interrupt before deletion failed', {
        sessionId: id,
        error: String(error),
      })
    }
  }

  async function destroySessionRecord(id: string): Promise<void> {
    const store = getSessionStore()
    const model = await store.load(id)
    // One on another machine ends when it is deleted there.
    if (!model.session?.machine && (model.activeTurnId || engine.hasLiveTurn(id)))
      await interruptSessionForDeletion(id)
    try {
      if (runtime) await runtime.revoke(id, 'destroy')
      else await releaseProviderConnections(id)
    } catch (error) {
      log.warn('session pre-delete cleanup failed', { sessionId: id, error: String(error) })
    }
    await store.destroy(id)
    await runtime?.release(id)
    if (model.session) await getChatFolders().removeEmpty(model.session.projectId)
  }

  let archiveCleanup = Promise.resolve()
  async function deleteArchivedSession(row: ArchiveRow) {
    const store = getSessionStore()
    if (engine.hasLiveTurn(row.id)) {
      const { session } = await store.load(row.id)
      if (!session?.archived) return false
      if (!session.machine) await interruptSessionForDeletion(row.id)
    }
    return destroyArchivedRecord(row, {
      queueRelease: async (id) => {
        const session = (await store.loadExisting(id))?.session
        if (onMachine(session)) await machineAgents.forget(session)
        else await workspaces.queueRelease(id)
      },
      destroy: async (id) => {
        const destroyed = await store.destroyArchived(id)
        if (destroyed && row.projectId) await getChatFolders().removeEmpty(row.projectId)
        return destroyed
      },
      releaseInBackground: (id, worktree) => {
        archiveCleanup = archiveCleanup
          .then(async () => {
            const activeRuntime = await controlReady
            if (!stopping) await activeRuntime.release(id, worktree)
          })
          .catch((error: unknown) =>
            log.warn('archived session cleanup deferred', { sessionId: id, error: String(error) }),
          )
      },
    })
  }

  async function recordChildDestroyed(sessionId: string, parentId: string) {
    // The parent's transcript still holds this child's task card. Without the
    // event the CLI's own destroy journals, the card went on reading "Done"
    // and opened a session that no longer exists.
    if (await getSessionStore().exists(parentId))
      await engine.record(parentId, {
        type: 'child.session.destroyed',
        childSessionId: sessionId,
      })
  }

  async function destroySession(sessionId: string) {
    const store = getSessionStore()
    const rows = await store.listSessions()
    const byId = new Map(rows.map((row) => [row.id, row]))
    const ids = [...descendantIds(rows, sessionId), sessionId]
    let parentId = byId.get(sessionId)?.parentSessionId
    if (parentId === undefined) parentId = (await store.load(sessionId)).session?.parentSessionId
    for (const id of ids) {
      const row = byId.get(id)
      if (row?.archived && (await deleteArchivedSession(row))) continue
      await destroySessionRecord(id)
    }
    if (parentId) await recordChildDestroyed(sessionId, parentId)
    return { destroyed: true }
  }
  r.register('session.destroy', ({ sessionId }) => destroySession(sessionId))
  /**
   * A phone deleted something. The window lists sessions again on an update to
   * any of them, and a deleted one has no journal left to send it from.
   */
  function sessionsDeletedElsewhere(sessionId: string): void {
    rpcRegistry.publish(
      'session.events',
      { sessionId, event: { type: 'session.updated', archived: true } },
      (params) => typeof params['sessionId'] !== 'string',
    )
  }

  async function emptyArchivedSessions(sessionIds: readonly string[]) {
    const rows = await getSessionStore().listSessions()
    const deletedIds = await emptyArchive(rows, sessionIds, deleteArchivedSession)
    const deleted = new Set(deletedIds)
    for (const { id, parentSessionId } of rows) {
      if (!parentSessionId || !deleted.has(id) || deleted.has(parentSessionId)) continue
      await recordChildDestroyed(id, parentSessionId).catch((error: unknown) =>
        log.warn('could not record archived child deletion', {
          sessionId: id,
          error: String(error),
        }),
      )
    }
    return { deletedIds }
  }
  r.register('session.emptyArchive', ({ sessionIds }) => emptyArchivedSessions(sessionIds))

  // Sessions the user already has in pi, replayed into Ari's own journal. Read
  // only: pi's file stays where it is and stays resumable in pi afterwards.
  const importDeps = (): SessionImportDeps => ({
    sessions: getSessionStore(),
    projects: getProjectStore(),
    publish: publishSessionEvent,
  })
  r.register('sessions.importable', async (params) => {
    if (params.projectId === undefined) return listImportableSessions(importDeps())
    const projects = getProjectStore()
    await projects.load()
    const project = projects.get(params.projectId)
    if (project === null || project.status === 'missing') return []
    return listImportableSessions(importDeps(), project.path)
  })
  r.register('sessions.import', async (params) => {
    await getProjectStore().load()
    return importPiSessionCandidate(params, importDeps())
  })

  // Usage dashboard feed: per-session rows + totals from the sidecar indexes.
  r.register('usage.summary', async () => getSessionStore().usageSummary())
  r.register('providers.allowance', async ({ kind }) => readAllowance(kind))
  r.register('providers.consumeResetCredit', ({ kind, creditId }) =>
    redeemReset(kind, { creditId }),
  )

  const ccusage = new CcusageReports({
    file: join(app.getPath('userData'), 'ccusage', 'daily.json'),
    tool: new CcusageTool({ dir: join(app.getPath('userData'), 'ccusage', 'tool') }),
  })
  r.register('usage.ccusage', async ({ subcommand = 'daily', saved }) => {
    if (saved) return (await ccusage.saved()) ?? { ok: false, output: '', error: null, at: null }
    return subcommand === 'daily' ? ccusage.daily() : ccusage.scan(subcommand)
  })

  // Focus music engine: resolver helper plus saved playlists. Every failure
  // arrives as data, so the ADE never depends on music being ready.
  registerMusicEngine(r, {
    isPackaged: app.isPackaged,
    resourcesPath: process.resourcesPath,
    appPath: app.getAppPath(),
    userDataPath: app.getPath('userData'),
  })

  r.register('command.dispatch', async (params) => {
    const command = sentByPerson(params.command)
    const result = await engine.dispatch(command)
    if (result.accepted && command.type === 'message.enqueue') void activityRef?.bump('prompts')
    if (result.accepted && command.type === 'session.create') void activityRef?.bump('sessions')
    if (result.accepted && command.type === 'session.update' && command.archived !== undefined) {
      await cascadeArchive(command.sessionId, command.archived)
    }
    return result
  })

  r.register('attachments.stage', async (params) => ({
    attachments: await attachmentStore.stage(params.files),
  }))

  r.register('attachments.read', async (params) => ({
    attachment: await attachmentStore.read(params.id),
  }))

  r.register('providers.detect', (params) =>
    params?.brief === true
      ? Promise.all(ALL_PROVIDER_KINDS.map(detectBriefly))
      : detectionsForClient(),
  )
  r.register('providers.rescan', async () => {
    const detections = await redetect()
    // An agent that was just installed or signed in can name its models now.
    void catalogService.refresh()
    return detections
  })

  r.register('providers.accounts', ({ kind, fresh, brief }) =>
    accounts.list(kind, fresh === true, brief === true),
  )
  r.register('providers.accounts.add', ({ kind, label }) => accounts.add(kind, label))
  r.register('providers.accounts.activate', ({ kind, id }) => accounts.activate(kind, id))
  r.register('providers.accounts.signIn', ({ kind, id }) =>
    openSignInTerminal(() => accounts.signIn(kind, id)),
  )
  r.register('providers.accounts.signOut', ({ kind, id }) => accounts.signOut(kind, id))
  r.register('providers.accounts.remove', ({ kind, id }) => accounts.remove(kind, id))

  r.register('providers.plan', async (params) => {
    const detections = await probeAllDetections()
    const binaryPath = detections.find((d) => d.kind === params.kind)?.binaryPath ?? null
    const plan = planFor(params.kind, binaryPath)
    if (plan === null) return null
    // Checked against the same PATH the install itself will run with.
    const { pathEnv } = await resolveDetectionEnvironment()
    const argv = binaryPath === null ? plan.installCommand : plan.upgradeCommand
    return {
      ...plan,
      prerequisite: missingPrerequisite(argv, (program) => programOnPath(program, pathEnv)),
    }
  })

  r.register('providers.install', (params) => {
    if (!providerUpdatesRef)
      return { started: false, reason: 'The update service is starting. Try again shortly.' }
    return providerUpdatesRef.start(params.kind, params.operation)
  })

  r.register(
    'providers.cancelInstall',
    async (params) => providerUpdatesRef?.cancel(params.kind) ?? { cancelled: false },
  )

  // Preflight: reuse whatever harness the user already has before offering to
  // change anything. Only a live refusal from the agent yields 'auth-required'.
  r.register('providers.authProbe', async (params) => {
    const updating = providerUpdatesRef?.unavailable(params.kind)
    if (updating) throw new Error(updating)
    const result = await providerProbes.run(params.kind, () =>
      probeProviderAuth(params.kind, authProbeDeps, providerAuth),
    )
    // Signed in, but it never got to name its models: ask without the wait reads get.
    if (result.status === 'ready' && catalogSource(params.kind) !== 'live')
      void catalogService.refresh()
    return result
  })

  // The agent's own login commands, so the UI can render real buttons. Clearing
  // the remembered wall means the next probe re-tests instead of replaying it.
  r.register('providers.login', async (params) => {
    const resolved = await resolveProviderLogins(params.kind, authProbeDeps, providerAuth)
    providerAuth.clear(params.kind)
    return resolved
  })

  // The agent's own config files, editable in Ari instead of a terminal. The
  // renderer only ever names a kind and a file id; paths resolve here.
  r.register('providers.configFiles', (params) => listProviderConfigFiles(params.kind))
  r.register('providers.readConfig', (params) => readProviderConfig(params.kind, params.fileId))
  r.register('providers.writeConfig', (params) =>
    writeProviderConfig(params.kind, params.fileId, params.content),
  )

  const resolveInventoryWorkspace = async (workspacePath: string | null): Promise<string> => {
    if (workspacePath === null) return homedir()
    return resolveInsideRoots(resolve(workspacePath), await collectFsRoots())
  }

  r.register('providers.extensionInventory', async (params) => {
    const workspace = await resolveInventoryWorkspace(params.workspacePath)
    if (params.kind === 'ari-core') {
      await ensureMcpStore()
      const trusted = await readTrustedSkillRoots(coreDir)
      const skills = await listAriCoreSkills(workspace, trusted, {
        homeDir: homedir(),
        builtInNames: BUILT_IN_TOOLS.map((tool) => tool.name),
      })
      return buildExtensionInventory({
        kind: 'ari-core',
        workspacePath: workspace,
        coreServers: mcpStore.list(),
        coreSkills: skills,
      })
    }
    return buildExtensionInventory({ kind: params.kind, workspacePath: workspace })
  })

  const inventoryFor = async (
    kind: DriverKind,
    workspacePath: string | null,
  ): Promise<RpcResults['providers.extensionInventory']> => {
    const workspace = await resolveInventoryWorkspace(workspacePath)
    if (kind !== 'ari-core') return buildExtensionInventory({ kind, workspacePath: workspace })
    await ensureMcpStore()
    return buildExtensionInventory({
      kind: 'ari-core',
      workspacePath: workspace,
      coreServers: mcpStore.list(),
      coreSkills: await listAriCoreSkills(workspace, await readTrustedSkillRoots(coreDir), {
        homeDir: homedir(),
        builtInNames: BUILT_IN_TOOLS.map((tool) => tool.name),
      }),
    })
  }

  r.register('providers.readExtensionFile', async (params) =>
    readInventoriedSkill(await inventoryFor(params.kind, params.workspacePath), params.path),
  )

  // "Open folder" on the Agents page. The jailed shell.revealPath only knows
  // project roots; agent homes like ~/.claude live outside them, so this
  // resolves against what Ari already lists for that agent instead.
  r.register('providers.revealPath', async (params) => {
    const target = providerRevealTarget(
      params.kind,
      params.path,
      params.path === null
        ? { records: [], truncated: false }
        : await inventoryFor(params.kind, params.workspacePath),
    )
    if (target === null) return { revealed: false }
    const exists = (path: string): Promise<boolean> =>
      stat(path).then(
        () => true,
        () => false,
      )
    if (target.folder) {
      if (!(await exists(target.path))) return { revealed: false }
      const failure = await shell.openPath(target.path)
      return { revealed: failure.length === 0 }
    }
    if (await exists(target.path)) shell.showItemInFolder(target.path)
    else if (await exists(dirname(target.path))) await shell.openPath(dirname(target.path))
    else return { revealed: false }
    return { revealed: true }
  })

  r.register('ariCore.mcp.list', async () => {
    await ensureMcpStore()
    return { servers: mcpStore.list().map(publicMcpServer) }
  })
  r.register('ariCore.mcp.upsert', async (params) => {
    await ensureMcpStore()
    const saved = await mcpStore.patch(params)
    return publicMcpServer(saved)
  })
  r.register('ariCore.mcp.remove', async (params) => {
    await ensureMcpStore()
    return { removed: await mcpStore.remove(params.id) }
  })
  r.register('ariCore.skills.trust', async (params) => {
    const workspace = await resolveInsideRoots(
      resolve(params.workspacePath),
      await collectFsRoots(),
    )
    const trusted = await setWorkspaceSkillTrust(coreDir, workspace, params.trusted)
    return { trusted }
  })

  // Merged model catalogs per kind: dynamic overlay → snapshot → static.
  r.register('providers.models', (params) => {
    void (params?.fresh === true ? catalogService.refresh(true) : catalogService.refreshIfStale())
    return ALL_PROVIDER_KINDS.map((kind) => ({
      kind,
      source: catalogSource(kind),
      models: modelsFor(kind),
      defaultModelId: agentDefaultModel(kind),
      efforts: catalogEfforts(effortsFor(kind)),
      // Only classifiable modes reach the renderer; the picker falls back to
      // Ari's own vocabulary when the list is empty.
      modes: catalogModes(modesFor(kind)),
    }))
  })

  // Model-aware effort lookup for the picker: a throwaway ACP session has
  // the selected model applied, then reports that model's own thought
  // levels. Empty on any failure (logged and not cached by the lookup) — the
  // caller keeps the catalog fallback.
  r.register('providers.efforts', async (params) => ({
    efforts: await effortsForModel(params.kind, params.modelId ?? null),
  }))

  registerWindowControls(contents, r)

  // Live theme change: repaint Windows overlay symbols and the OS light/dark hint.
  r.register('theme.apply', (params) => {
    const win = BrowserWindow.fromWebContents(contents)
    if (!win) return { applied: false }
    const custom =
      params.customTheme?.id === params.themeId
        ? params.customTheme
        : themeLibrary.list().themes.find((theme) => theme.id === params.themeId)
    applyThemeToWindow(win, custom ? resolveCustomTheme(custom) : themeOf(params.themeId))
    return { applied: true }
  })
  r.register('theme.list', () => themeLibrary.list())
  r.register('theme.install', ({ theme, preview, assetData }) =>
    themeLibrary.install(theme, preview, { assetData }),
  )
  r.register('theme.export', ({ id }) => themeLibrary.exportTheme(id))
  r.register('theme.remove', ({ id }) => themeLibrary.remove(id))
  r.register('widget.list', () => widgetLibrary.list())
  r.register('widget.setEnabled', ({ id, enabled }) => widgetLibrary.setEnabled(id, enabled))
  r.register('widget.remove', ({ id }) => widgetLibrary.remove(id))
  const { frontends } = options
  if (frontends) {
    r.register('frontend.list', () => frontends.list())
    r.register('frontend.ready', ({ problem }) => {
      frontends.ready(problem)
      return { ok: true as const }
    })
    r.register('frontend.select', async ({ id }) => {
      if (id === null) return frontends.restore()
      await frontends.use({ id })
      return frontends.list()
    })
    r.register('frontend.remove', ({ id }) => frontends.remove(id))
    r.register('frontend.openFolder', async ({ id }) => ({
      opened: (await shell.openPath(frontends.sourceFolder(id))) === '',
    }))
  }

  r.register('providers.setupTerminal', ({ kind, methodId }) =>
    openSignInTerminal(async () => {
      if (methodId === undefined && (kind === 'claude' || kind === 'codex'))
        return accounts.signIn(kind, accounts.activeId(kind))
      const { logins } = await resolveProviderLogins(kind, authProbeDeps, providerAuth)
      const login = logins.find((entry) => methodId === undefined || entry.methodId === methodId)
      if (login === undefined) return null
      providerAuth.clear(kind)
      return { title: login.name, command: login.command, args: login.args, env: login.env ?? {} }
    }),
  )

  /** Runs the project's setup command in a shell of a session's own new worktree. */
  async function startWorktreeSetup(
    sessionId: string,
  ): Promise<RpcResults['session.create']['setupTerminal'] | null> {
    const { session } = await getSessionStore().load(sessionId)
    if (session?.workspace?.kind !== 'managed-worktree') return null
    const command = getProjectStore().get(session.projectId)?.setupCommand
    if (!command) return null
    const mod = await loadPtyModule()
    if (!mod) throw new Error('terminal backend unavailable')
    ptyModule = mod
    const id = `term_setup_${sessionId}`
    const cwd = session.workspace.path
    if (terminals.create(id, cwd)) terminals.write(id, `${command}\r`)
    return { id, cwd, command }
  }

  const terminalCreations = new Map<string, Promise<RpcResults['terminal.create']>>()
  r.register('terminal.create', async ({ id, cwd }) => {
    const pending = terminalCreations.get(id)
    if (pending) {
      await pending
      return { created: false }
    }
    if (terminals.has(id)) return { created: false }

    const creation = (async () => {
      // A native load or directory lookup can still be pending when the pane closes.
      const mod = await loadPtyModule()
      if (!mod) throw new Error('terminal backend unavailable (native module failed to load)')
      ptyModule = mod
      // The desktop host chooses its own fallback. Explicit paths stay inside the jail.
      const directory = cwd === null ? homedir() : await jailPath(cwd)
      return { created: terminals.create(id, directory) }
    })()
    terminalCreations.set(id, creation)
    try {
      return await creation
    } finally {
      terminalCreations.delete(id)
    }
  })

  r.register('terminal.write', (params) => {
    terminals.write(params.id, params.data)
    return { written: true }
  })

  r.register('terminal.resize', (params) => {
    terminals.resize(params.id, params.cols, params.rows)
    return { resized: true }
  })

  r.register('terminal.kill', async ({ id }) => {
    await terminalCreations.get(id)?.catch(() => undefined)
    await terminals.kill(id)
    return { killed: true }
  })

  r.register('browser.open', async (params) => browsers.open(params.id, params.url))
  r.register('browser.navigate', async (params) => browsers.navigate(params.id, params.url))
  r.register('browser.go', (params) => browsers.go(params.id, params.action))
  r.register('browser.close', (params) => ({
    closed: params.ifBlank === true ? browsers.closeIfBlank(params.id) : browsers.close(params.id),
  }))
  r.register('browser.layout', (params) => ({
    applied: browsers.layout(
      params.id,
      { x: params.x, y: params.y, width: params.width, height: params.height },
      params.visible,
    ),
  }))
  r.register('browser.pick', async (params) => browsers.pick(params.id))
  r.register('browser.cancelPick', async (params) => ({
    cancelled: await browsers.cancelPick(params.id),
  }))
  r.register('browser.capture', async (params) => ({ dataUrl: await browsers.still(params.id) }))

  r.register('project.list', async () => getProjectStore().load())

  r.register('project.discover', discoverProjects)

  r.register('project.add', async (params) => {
    const project = await getProjectStore().add(params.path, params.name)
    // Warm the watcher + mentions file index in the background; the index
    // walk is awaited lazily on the first `files.index` call instead.
    if (project.status === 'ok') void ensureProjectWatched(project)
    void refreshProjectContext()
    return project
  })

  // Opening is add + mark-open: the store canonicalizes the path so the same
  // folder never yields two sidebar groups.
  r.register('project.place', (input) => placeProject(projectPlaces(), input))
  r.register('project.rename', async ({ id, name }) => {
    const project = await getProjectStore().rename(id, name)
    void refreshProjectContext()
    rpcRegistry.publish('projects.changed', {})
    return project
  })
  r.register('project.create', makeProject)
  r.register('project.clone', (input) => {
    const started = projectClones.start(LOCAL_CLONES, input)
    if (!started.ok) throw new Error(started.reason)
    return started.clone
  })
  r.register('project.clone.get', ({ cloneId }) => projectClones.get(LOCAL_CLONES, cloneId))
  r.register('project.clone.cancel', ({ cloneId }) => ({
    cancelled: projectClones.cancel(LOCAL_CLONES, cloneId),
  }))
  r.register('project.cloneSource', async ({ id }) => {
    await getProjectStore().load()
    const project = getProjectStore().get(id)
    return project?.status === 'ok' ? readCloneSource(project.path) : { url: null, unpushed: false }
  })

  r.register('project.open', async (params) => {
    const project = await getProjectStore().open(params.path, params.name)
    if (project.status === 'ok') void ensureProjectWatched(project)
    void refreshProjectContext()
    return project
  })

  // Non-destructive: the project and its sessions survive, it just leaves the
  // sidebar. `project.remove` is the sharper counterpart — the folder stops
  // being a trusted root and its sessions lose their workspace until the folder
  // is added back, which the store's tombstone lets them recover from.
  r.register('project.close', async (params) => getProjectStore().close(params.id))
  r.register('project.setDefaultAgent', async (params) =>
    getProjectStore().setDefaultAgent(params.id, params.value),
  )

  r.register('project.setSetupCommand', async (params) =>
    getProjectStore().setSetupCommand(params.id, params.command),
  )

  r.register('project.remove', async (params) => {
    const project = getProjectStore().get(params.id)
    const removed = await getProjectStore().remove(params.id)
    // Stop indexing/watching the folder; a removed project must not keep
    // consuming fs events for the rest of the process.
    if (removed && project) void stopWatchingProject(project.path, project.id)
    return { removed }
  })

  // The registry's array order is the sidebar order; move slots a project
  // ahead of `beforeId` (or last) so a drag-reorder survives restarts.
  r.register('project.move', async (params) => getProjectStore().move(params.id, params.beforeId))

  r.register('dialog.pickFolder', async (params) => {
    const options: Electron.OpenDialogOptions = { properties: ['openDirectory'] }
    if (params?.defaultPath) options.defaultPath = params.defaultPath
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    // Cancel must be a clean no-op, not an error the renderer has to catch.
    if (result.canceled) return { path: null }
    return { path: result.filePaths[0] ?? null }
  })

  r.register('dialog.pickFile', async (params) => {
    const options: Electron.OpenDialogOptions = { properties: ['openFile'] }
    if (params?.defaultPath) options.defaultPath = params.defaultPath
    const parent = BrowserWindow.getFocusedWindow() ?? BrowserWindow.getAllWindows()[0] ?? null
    const result = parent
      ? await dialog.showOpenDialog(parent, options)
      : await dialog.showOpenDialog(options)
    if (result.canceled) return { path: null }
    return { path: result.filePaths[0] ?? null }
  })

  r.register('shell.revealPath', async (params) => {
    shell.showItemInFolder(await jailPath(params.path))
    return { revealed: true }
  })

  r.register('editors.list', async () => {
    const { pathEnv } = await resolveDetectionEnvironment()
    return { editors: await installedEditors(pathEnv) }
  })
  r.register('editors.open', async (params) => {
    const [folder, { pathEnv }] = await Promise.all([
      resolveScopeRoot(params),
      resolveDetectionEnvironment(),
    ])
    return openInEditor(params.editor, folder, processEnvWithPath(pathEnv), pathEnv)
  })

  // Renderer-side link clicks land here: the sandbox cannot call shell
  // directly. Only http/https/mailto reach the OS browser; anything else
  // (file:, javascript:, custom schemes from agent output) is refused.
  r.register('shell.openUrl', (params) => {
    let protocol: string
    try {
      protocol = new URL(params.url).protocol
    } catch {
      throw new Error('refused to open URL with unknown scheme')
    }
    if (protocol !== 'http:' && protocol !== 'https:' && protocol !== 'mailto:') {
      throw new Error(`refused to open URL with scheme ${protocol}`)
    }
    void shell.openExternal(params.url).catch((error: unknown) => {
      log.warn('shell.openUrl failed', { error: String(error) })
    })
    return { opened: true }
  })

  const chatSession = async (sessionId: string | undefined) => {
    if (!sessionId) return null
    const loaded = await getSessionStore()
      .load(sessionId)
      .catch(() => null)
    return loaded?.session ?? null
  }
  const chatWorkspace = (sessionId: string | undefined) => async () => {
    const session = await chatSession(sessionId)
    return session ? engine.workspace(session) : null
  }
  const chatMachine = (sessionId: string | undefined) => async () =>
    (await chatSession(sessionId))?.machine?.name ?? null

  r.register('shell.openLocalFile', (params) =>
    openLocalFileLink(
      params.path,
      chatWorkspace(params.sessionId),
      {
        openPath: (path) => shell.openPath(path),
        showItemInFolder: (path) => shell.showItemInFolder(path),
      },
      { reveal: params.reveal, machine: chatMachine(params.sessionId) },
    ),
  )

  r.register('sharedFile.resolve', async (params) => {
    const found = await resolveLocalFileTarget(
      params.path,
      chatWorkspace(params.sessionId),
      chatMachine(params.sessionId),
    )
    if ('reason' in found) return { found: false as const, reason: found.reason }
    if (!found.info.isFile())
      return { found: false as const, reason: 'This path is a folder, not a file.' }
    return {
      found: true as const,
      url: sharedFileUrl(found.path),
      name: basename(found.path),
      path: found.path,
      size: found.info.size,
      modifiedAt: found.info.mtimeMs,
    }
  })

  const walkCache = new WalkCache()
  r.register('files.index', async (params) => {
    if (params.sessionId) {
      const { session } = await getSessionStore().load(params.sessionId)
      const workspace = session ? await engine.workspace(session) : null
      if (!session || !workspace) return { paths: [] }
      // A session in its project's folder reads the watcher-fed project index
      // when one is running; anything else reuses a recent walk. Switching
      // sessions must not start a watcher per project.
      await getProjectStore().load()
      const project = getProjectStore().get(session.projectId)
      const watched =
        project && sameRoot(project.path, workspace) ? await watchedFiles(project.id) : null
      return { paths: watched ?? (await walkCache.paths(workspace)) }
    }
    if (!params.projectId) throw new Error('Project or session is required')
    await getProjectStore().load()
    const project = getProjectStore().get(params.projectId)
    if (!project) throw new Error(`unknown project: ${params.projectId}`)
    // Lazily (re)build after restarts: watchers only exist for projects
    // added during this app run.
    await ensureProjectWatched(project)
    return { paths: getIndexedFiles(params.projectId) ?? [] }
  })

  // Project-wide content search (M18.4): the scope resolves server-side to
  // its folder, then delegates to the jailed, capped, time-boxed searcher
  // in ./content-search. No working directory crosses IPC.
  r.register('search.content', async (params) => {
    const root = await resolveScopeRoot(params)
    return searchProjectContent(root, params.query, { maxResults: params.maxResults })
  })

  r.register('endpoints.list', async () => {
    const store = getEndpointStore()
    await store.load()
    return store.list()
  })

  r.register('endpoints.upsert', async (params) => {
    const store = getEndpointStore()
    await store.load()
    const saved = await store.upsert({
      id: params.id,
      name: params.name,
      baseUrl: params.baseUrl,
      flavor: params.flavor,
      model: params.model,
      // undefined keeps the stored list; a provided list replaces it.
      ...(params.models !== undefined ? { models: params.models } : {}),
      headers: params.headers,
      // undefined keeps the stored key; null clears it (store semantics).
      apiKey: params.apiKey === undefined ? undefined : params.apiKey || null,
    })
    return { id: saved.id, name: saved.name }
  })

  r.register('endpoints.remove', async (params) => {
    const store = getEndpointStore()
    await store.load()
    return { removed: await store.remove(params.id) }
  })

  // Discovery runs in the main process for the same reason `endpoints.test`
  // does: the sandboxed renderer cannot reach arbitrary origins. An `id` names
  // a saved endpoint, so its stored key is reused when the caller did not send
  // one; `persist` decides whether the merged list is written back.
  r.register('endpoints.discoverModels', async (params) => {
    const { discoverModels } = await import('@ari/ari-core/model-discovery')
    const store = getEndpointStore()
    await store.load()
    const storedKey = params.id !== undefined ? store.apiKeyFor(params.id) : null
    const result = await discoverModels({
      baseUrl: params.baseUrl,
      flavor: params.flavor,
      apiKey: params.apiKey ?? storedKey,
    })
    if (params.id === undefined || !params.persist || result.models.length === 0) {
      return { models: result.models, error: result.error, saved: false }
    }
    const updated = await store.setModels(
      params.id,
      result.models.map((model) => ({
        id: model.id,
        label: model.label,
        contextWindow: model.contextWindow,
        source: 'discovered' as const,
      })),
    )
    return { models: result.models, error: result.error, saved: updated !== null }
  })

  r.register('endpoints.setModels', async (params) => {
    const store = getEndpointStore()
    await store.load()
    const updated = await store.setModels(params.id, params.models)
    if (updated === null) return null
    // A requested default only takes effect when the endpoint actually serves
    // it; otherwise setModels' own choice stands.
    if (
      params.defaultModel !== undefined &&
      params.defaultModel !== updated.model &&
      updated.models.some((m) => m.id === params.defaultModel)
    ) {
      const repointed = await store.upsert({
        id: updated.id,
        name: updated.name,
        baseUrl: updated.baseUrl,
        flavor: updated.flavor,
        model: params.defaultModel,
        models: updated.models,
        headers: updated.headers,
      })
      return { models: repointed.models, defaultModel: repointed.model }
    }
    return { models: updated.models, defaultModel: updated.model }
  })

  // Connection probe runs in the main process: the renderer is blocked from
  // cross-origin fetches by CORS, which would report every endpoint broken.
  // It hits the same listing path discovery uses, so a reachable endpoint here
  // means a fetchable model list there.
  r.register('endpoints.test', async (params) => {
    const { modelsPathFor } = await import('@ari/ari-core/model-discovery')
    const store = getEndpointStore()
    await store.load()
    // A saved endpoint's key lives encrypted in the store; a key typed into the
    // settings form arrives on the call. Without either, a keyed provider would
    // report itself broken.
    const apiKey = params.apiKey ?? (params.id !== undefined ? store.apiKeyFor(params.id) : null)
    const base = params.baseUrl.replace(/\/+$/, '')
    const url = `${base}${modelsPathFor(params.flavor, base, apiKey)}`
    const headers: Record<string, string> =
      params.flavor === 'anthropic-messages'
        ? { 'x-api-key': apiKey ?? '', 'anthropic-version': '2023-06-01' }
        : apiKey
          ? { Authorization: `Bearer ${apiKey}` }
          : {}
    const startedAt = Date.now()
    try {
      const response = await fetch(url, { headers, signal: AbortSignal.timeout(6000) })
      const latencyMs = Date.now() - startedAt
      // Any HTTP answer proves the endpoint is reachable; auth/model problems
      // surface with their real status so the user can fix them precisely.
      return {
        ok: true,
        latencyMs,
        message:
          response.status === 200
            ? 'connected'
            : `reachable (HTTP ${response.status} ${response.statusText})`,
      }
    } catch (error) {
      const latencyMs = Date.now() - startedAt
      const message =
        error instanceof Error && error.name === 'TimeoutError' ? 'timed out' : 'unreachable'
      return { ok: false, latencyMs, message }
    }
  })

  const sourceControl = new SourceControlHost(r, {
    hosting: getHostingService(),
    root: resolveScopeRoot,
    session: (id) => getSessionStore().load(id),
    requestRoot: join(app.getPath('userData'), 'request-worktrees'),
  })
  sourceControl.register()
  r.register('scm.commitMessage', (params) =>
    sourceControl.withReview(params, (review) =>
      writeCommitMessage(review, params.paths, askHaiku),
    ),
  )
  const sourceControlLive = new SourceControlLive(r, sourceControl, {
    draftPullRequests: () => getSettingsStore().current.sourceControl.draftPullRequests,
    busy: async (root) => {
      for (const row of await getSessionStore().listSessions()) {
        if (!engine.hasLiveTurn(row.id)) continue
        const { session } = await getSessionStore().load(row.id)
        if (session?.machine) continue
        const workspace = session ? await engine.workspace(session) : null
        if (!workspace) return true
        const actual = await realpath(workspace)
        const a = process.platform === 'win32' ? actual.toLowerCase() : actual
        const b = process.platform === 'win32' ? root.toLowerCase() : root
        if (a === b || a.startsWith(b + sep) || b.startsWith(a + sep)) return true
      }
      return false
    },
  })
  sourceControlLive.register()
  const offSourceControl = getSessionStore().subscribe((event) => {
    if (event.type.startsWith('checkpoint.') || event.type === 'turn.settled')
      void sourceControlLive.turnEnded({ sessionId: event.sessionId })
  })
  const closeSourceControl = (): void => {
    offSourceControl()
    sourceControlLive.close()
    sourceControl.close()
  }
  contents.once('destroyed', closeSourceControl)
  shutdownTasks.push(closeSourceControl)

  r.register('git.status', async (params) => {
    const { GitService } = await import('@ari/engine/git')
    const result = await new GitService().status(await resolveScopeRoot(params))
    if (!result.ok) return { isRepo: false, branch: null, files: [], error: result.error.message }
    return {
      isRepo: true,
      branch: result.value.branch,
      files: result.value.files,
    }
  })

  r.register('git.diffWorktree', async (params) => {
    const { GitService } = await import('@ari/engine/git')
    const result = await new GitService().diffWorktree(await resolveScopeRoot(params))
    if (!result.ok) return { diffText: '', error: result.error.message }
    return { diffText: result.value }
  })

  // Older clients receive an explicit response rather than starting Git snapshots.
  r.register('git.turnDiff', () =>
    Promise.resolve({
      diffText: null,
      error: 'Per-turn checkpoint history has been removed.',
    }),
  )
  r.register('git.turnDiffFile', () =>
    Promise.resolve({
      diffText: null,
      error: 'Per-turn checkpoint history has been removed.',
    }),
  )

  // Mutating git actions (M19.5): performGitAction jails `cwd` to an existing
  // directory and maps every failure into a `{ ok: false, error }` result so
  // nothing throws across IPC. The scope check first pins that directory to
  // one trusted root.
  const gitAction: typeof performGitAction = (cwd, act) =>
    performGitAction(cwd, act).finally(() => sourceControl.endSharing())
  r.register('git.add', async (params) => {
    const cwd = await resolveScopeRoot(params)
    return gitAction(cwd, () => gitStage(cwd, params.paths))
  })

  r.register('git.commit', async (params) => {
    const cwd = await resolveScopeRoot(params)
    return gitAction(cwd, () => gitCommit(cwd, params.message))
  })

  r.register('git.push', async (params) => {
    const cwd = await resolveScopeRoot(params)
    return gitAction(cwd, () => gitPush(cwd, params.remote))
  })

  // Ship flow (M21.4): open a PR through the GitHub CLI.
  r.register('git.createPr', async (params) => {
    const cwd = await resolveScopeRoot(params)
    const info = await stat(cwd).catch(() => null)
    if (info === null || !info.isDirectory()) {
      return { ok: false, url: null, error: 'path must be an existing project directory' }
    }
    const result = await createPullRequest(cwd, {
      title: params.title,
      ...(params.body !== undefined ? { body: params.body } : {}),
      ...(params.base !== undefined ? { base: params.base } : {}),
    })
    return result.ok
      ? { ok: true, url: result.value.length > 0 ? result.value : null }
      : { ok: false, url: null, error: result.error.message }
  })

  r.register('github.list', async (params) => {
    const cwd = await resolveScopeRoot(params)
    const result = await listHubItems(cwd, {
      kind: params.kind,
      state: params.state,
      limit: params.limit,
    })
    return result.ok
      ? { ok: true, items: result.value }
      : { ok: false, items: [], error: result.error.message }
  })

  r.register('github.view', async (params) => {
    const cwd = await resolveScopeRoot(params)
    const result = await viewHubItem(cwd, { kind: params.kind, number: params.number })
    return result.ok
      ? { ok: true, item: result.value }
      : { ok: false, item: null, error: result.error.message }
  })

  r.register('fs.list', async (params) => {
    // Capability-scoped: the renderer sends a scope plus a relative path;
    // the root comes from the main process's own stores, never the caller.
    // Only regular files/dirs directly inside are returned (symlinks and
    // special entries are skipped so listings cannot escape the tree).
    const root = await resolveFsScope(params)
    const info = await stat(root).catch(() => null)
    if (info === null) throw new Error('path does not exist')
    if (!info.isDirectory()) throw new Error('not a directory')
    const dirents = await readdir(root, { withFileTypes: true })
    const listed: RpcResults['fs.list'] = []
    for (const dirent of dirents) {
      if (dirent.isDirectory()) {
        listed.push({ name: dirent.name, type: 'dir', size: 0 })
      } else if (dirent.isFile()) {
        const size = await stat(join(root, dirent.name)).then(
          (s) => s.size,
          () => 0,
        )
        listed.push({ name: dirent.name, type: 'file', size })
      }
    }
    return listed.sort((a, b) =>
      a.type === b.type ? a.name.localeCompare(b.name) : a.type === 'dir' ? -1 : 1,
    )
  })

  r.register('fs.readTextFile', async (params) => {
    const cap = Math.min(params.maxBytes ?? FS_READ_MAX_BYTES, FS_READ_MAX_BYTES)
    // Reads are scoped exactly like writes: a scope plus a relative path,
    // resolved against the main process's own stores before it is opened.
    const handle = await open(await resolveFsScope(params), 'r')
    try {
      const { size } = await handle.stat()
      if (size === 0) return { content: '', truncated: false }
      const length = Math.min(size, cap)
      const buffer = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buffer, 0, length, 0)
      if (buffer.subarray(0, Math.min(bytesRead, FS_BINARY_SNIFF_BYTES)).includes(0)) {
        throw new Error('binary file')
      }
      return {
        content: buffer.subarray(0, bytesRead).toString('utf8'),
        truncated: size > bytesRead,
      }
    } finally {
      await handle.close()
    }
  })

  r.register('fs.writeTextFile', async (params) => {
    // Writes carry the same capability scope as reads: the target resolves
    // inside one trusted scope root first, then the write jail below
    // re-verifies it against the registered folders as defense in depth.
    // Parents (`.ari/pastes/`) are created only after that scope's nearest
    // existing ancestor is inside the root — the jail rejects a missing one.
    const root = await resolveScopeRoot(params)
    if (isAbsolute(params.path)) throw new Error('path must be workspace-relative')
    await ensureParentDir(resolve(root, params.path), [root])
    const target = await resolveFsScope(params)
    const bytesWritten = await writeTextFile(
      { path: target, content: params.content },
      await collectFsRoots(),
    )
    return { bytesWritten }
  })

  // Structured plan surface (research wave M20): reads the per-session
  // `.ari-todo-<sessionId>.json` that Ari Core's todo_write tool maintains
  // in the session workspace. The workspace resolves server-side from the
  // session id — no working directory crosses IPC — and a missing file or
  // workspace answers null rather than throwing.
  r.register('plan.get', async (params) => {
    try {
      const { session } = await getSessionStore().load(params.sessionId)
      if (!session) throw new Error(`unknown session: ${params.sessionId}`)
      const workspace = await engine.workspace(session)
      if (!workspace) return { items: null }
      const raw = await readFile(join(workspace, todoFilenameFor(params.sessionId)), 'utf8')
      const parsed: unknown = JSON.parse(raw)
      if (!Array.isArray(parsed)) return { items: null }
      const items: { text: string; status: 'pending' | 'in_progress' | 'done' }[] = []
      for (const entry of parsed) {
        const record = entry as { text?: unknown; status?: unknown }
        if (
          typeof record?.text === 'string' &&
          record.text.length > 0 &&
          (record.status === 'pending' ||
            record.status === 'in_progress' ||
            record.status === 'done')
        ) {
          items.push({ text: record.text, status: record.status })
        }
      }
      return { items }
    } catch {
      return { items: null }
    }
  })

  // Run scripts (M21.3): npm-style `scripts` from the scope's package.json.
  r.register('scripts.list', async (params) => listScripts(await resolveScopeRoot(params)))

  r.register('stream.subscribe', (params) => {
    // Machine streams have their own validated host/session scope and never
    // enter local journal replay, filesystem resolution, or command dispatch.
    if (params.name === 'machines.events' || params.name === 'machines.updates') {
      subscribeMachineStream(rpcRegistry, machines, params)
      return { subscribed: true }
    }
    machines.unsubscribe(params.id)
    rpcRegistry.subscribe({
      id: params.id,
      name: params.name,
      params: params.params,
    })
    if (params.name === 'speech.progress') {
      for (const frame of speech.snapshot()) rpcRegistry.sendTo(params.id, frame)
    }
    // Replay the journal so late subscribers get full history first. Frames
    // are tagged `replay` and terminated by a `replayDone` sentinel so the
    // renderer can order the burst against live events that arrive while the
    // journal is being read — otherwise a mid-turn resubscribe (e.g. returning
    // from Settings) delivers the same seq twice and the transcript doubles.
    if (params.name === 'session.events') {
      const sessionId = params.params['sessionId']
      if (typeof sessionId === 'string') {
        // History streams out as bounded replay frames, each laid on the wire
        // alone: a whole-session frame both blocks the main process while it
        // serializes and hands the renderer a jank-sized clone in one go.
        // Frame order plus the final sentinel preserve the burst contract the
        // renderer already relies on (seq-ordered, terminated by replayDone).
        // Without a parked agent process nothing can still be running the
        // background work the journal shows open (Ari restarted, say).
        const settled =
          acpSessionPool.has(sessionId) ||
          claudeSessionPool.has(sessionId) ||
          qoderSessionPool.has(sessionId)
            ? Promise.resolve()
            : engine
                .releaseBackgroundTasks(sessionId, 'The agent process ended')
                .catch((error: unknown) =>
                  log.warn('background tasks could not be closed', {
                    sessionId,
                    error: String(error),
                  }),
                )
        const send = (frame: SessionEventFrame): void => rpcRegistry.sendTo(params.id, frame)
        void machineAgents
          .opened(sessionId)
          .catch((error: unknown) =>
            log.warn('chat on another machine was not brought up to date', {
              sessionId,
              error: String(error),
            }),
          )
        void streamSessionReplay(
          sessionId,
          async (sendChunk, sendSnapshot) => {
            await settled
            await engine.openSession(sessionId, sendChunk, sendSnapshot)
          },
          params.params['newestFirst'] === true ? newestFirst(send) : send,
          (error) => log.warn('journal replay failed', { sessionId, error: String(error) }),
          () => engine.liveTurnId(sessionId),
          () => engine.worksBetweenTurns(sessionId),
        )
      }
    }
    if (params.name === 'scm.changed') sourceControlLive.watch(params.id, params.params)
    if (params.name === 'orchestration.changed' && typeof params.params['sessionId'] === 'string') {
      rpcRegistry.sendTo(params.id, {
        sessionId: params.params['sessionId'],
        changedSessionIds: [],
        at: Date.now(),
      })
    }
    if (params.name === 'terminal.data') {
      const terminalId = params.params['id']
      if (typeof terminalId === 'string') {
        const frame = terminals.attachOutput(terminalId)
        if (frame && (frame.data.length > 0 || frame.exited)) rpcRegistry.sendTo(params.id, frame)
      }
    }
    if (params.name === 'providers.updates') {
      for (const frame of providerUpdatesRef?.snapshot() ?? [])
        rpcRegistry.publish('providers.updates', frame)
      // Late subscribers immediately get the current state of both feeds.
      if (updateCache !== null) {
        rpcRegistry.publish('providers.updates', {
          type: 'detections',
          detections: updateCache.value,
        } satisfies ProvidersUpdateFrame)
      }
      rpcRegistry.publish('providers.updates', {
        type: 'catalog',
        at: catalogService.lastRefreshAt,
      } satisfies ProvidersUpdateFrame)
    }
    if (params.name === 'app.updates') {
      // A window that opens after a check finished still needs to know what
      // was found, so replay the standing state instead of staying silent.
      for (const frame of appUpdaterRef?.snapshot() ?? []) {
        rpcRegistry.publish('app.updates', frame satisfies AppUpdateFrame)
      }
    }
    if (params.name === 'cowork.updates')
      return cowork.start().then(() => {
        rpcRegistry.publish('cowork.updates', { kind: 'connections', connections: cowork.list() })
        rpcRegistry.publish('cowork.updates', { kind: 'links', links: coworkAgents.links() })
        return { subscribed: true }
      })
    if (params.name === 'profile.updates')
      return (profileRef?.get() ?? Promise.resolve(null)).then((view) => {
        if (view) rpcRegistry.publish('profile.updates', view)
        return { subscribed: true }
      })
    if (params.name === 'slack.updates')
      return slack.snapshot().then((snapshot) => {
        rpcRegistry.publish('slack.updates', snapshot)
        return { subscribed: true }
      })
    return { subscribed: true }
  })

  r.register('stream.unsubscribe', async (params) => {
    machines.unsubscribe(params.id)
    await sourceControlLive.unwatch(params.id)
    rpcRegistry.unsubscribe(params.id)
    return { unsubscribed: true }
  })

  for (const method of IPC_METHODS) {
    ipcMain.removeHandler(`ari:${method}`)
    ipcMain.handle(`ari:${method}`, (event, payload) => {
      if (stopping) throw new Error('Ari is shutting down')
      if (
        !isTrustedIpcSender(event.sender, contents) ||
        ((method === 'shell.openLocalFile' || method === 'sharedFile.resolve') &&
          event.senderFrame !== contents.mainFrame)
      ) {
        throw new Error(`rejected IPC sender for ${method}`)
      }
      return rpcRegistry.invoke(method, payload).catch((error: unknown) => {
        throw error instanceof Error ? error : new Error(String(error))
      })
    })
  }

  return {
    engine,
    registry: driverRegistry,
    remote,
    shutdown,
    publishFrontends: (event) => rpcRegistry.publish('frontends.changed', event),
    invoke: async (method, params) => {
      // Merge-time speech fallbacks; the speech worker owns the real RPC handlers.
      if (!(IPC_METHODS as readonly string[]).includes(method)) {
        if (method === 'speech.status') return { ready: false }
        if (method === 'speech.transcribe') return { text: '' }
      }
      return rpcRegistry.invoke(method, params)
    },
  }
}
