import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import { useVoicePlayback } from './features/aria/use-voice-playback'
import { ThemeProvider } from '@ari/ui/theme-provider'
import { MotionProvider } from '@ari/ui/motion-provider'
import { AnimatePresence, motion, useReducedMotionConfig } from 'motion/react'
import { transitions } from '@ari/ui/motion'
import { useOverlayRef } from '@ari/ui/overlay-registry'
import { useEngineSettings } from './features/settings/useEngineSettings'
import { applyAppearance, cacheAppearance } from './lib/appearance'
import { ToastProvider, useToast } from '@ari/ui/toast'
import { DictationRecoveryProvider } from './features/speech/DictationRecovery'
import { SessionImportDialog } from './features/providers'
import { useUpdateToasts } from './features/providers/use-update-toasts'
import { useFrontendNotices } from './features/frontends'
import { focusComposerWhenReady } from './features/onboarding/landing-focus'
import { useAppUpdateToast } from './features/updates'
import type {
  BrowserTabState,
  AppOpenTarget,
  RpcResults,
  SessionEventFrame,
  SessionSummary,
} from '@ari/contracts/rpc'
import { navigateFrameSchema } from '@ari/contracts/rpc'
import { useAppNavigation } from './use-app-navigation'
import type { DriverKind, PermissionMode } from '@ari/contracts/common'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import { createLogger } from '@ari/shared/logger'
import { rpc } from './lib/rpc'
import { themePersistence } from './lib/theme-persistence'
import { SidebarFooter } from './shell/SidebarFooter'
import { WidgetSlot } from './features/widgets'
import { PanelTabs, type PanelTab } from './shell/PanelTabs'
import { SharedFilePreview } from './features/shared-files/SharedFilePreview'
import { ImageLightbox } from './features/media-viewer/ImageLightbox'
import { SiteStage } from './features/media-viewer/SiteStage'
import { closeSharedFile, useOpenedSharedFile } from './features/shared-files/shared-file-store'
import { outlineButton } from './lib/recipes'
import { ScopedTitlebar } from './shell/ScopedTitlebar'
import { GalleryView } from './views'
import { SessionView } from './features/session/SessionView'
import {
  createSessionClient,
  parseSessionViewKey,
  sessionViewKey,
  SessionClientProvider,
  type SessionScope,
} from './features/session/session-client'
import { useMachineProjects } from './features/machines/use-machine-projects'
import { ProjectDraftPane } from './features/machines/ProjectDraftPane'
import { DraftHandoff } from './features/machines/DraftHandoff'
import {
  readProjectDrafts,
  writeProjectDrafts,
  type ProjectDraftEntry,
} from './features/machines/project-draft-registry'
import type { ComposerSeed } from './features/composer/Composer'
import { useSnapshots } from './features/snapshots/useSnapshots'
import type { RepositoryGroup } from './features/machines/repository-groups'
import { SessionKeepAlive } from './features/session/SessionKeepAlive'
import { loadLastPick, saveLastPick } from './features/composer/last-pick'
import type { LastPick } from './features/composer/last-pick'
import { readProjectModels } from './features/composer/project-models'
import { keepAliveActions } from './features/session/session-keep-alive'
import {
  UNFILED_GROUP_ID,
  moveProjectInList,
  projectMoveForDelta,
  sessionsViewOrder,
  shellRootFor,
  sidebarOrder,
} from './features/session/session-nav'
import { descendantIds, parentOf } from './features/session/session-tree'
import { treePhaseOf } from './features/session/session-nav'
import {
  LINK_FAILED_EVENT,
  OPEN_WORKSPACE_FILE_EVENT,
  type OpenWorkspaceFile,
} from './lib/external-links'
import { BrowserPanel, browserTabFor } from './features/browser/BrowserPanel'
import {
  deleteSessionDraftIntent,
  readSessionDraftIntent,
} from './features/composer/draft-recovery-store'
import { deleteSessionDraftText, readSessionDraftText } from './features/composer/use-drafts'
import { writeReviewDrafts } from './features/changes/review-drafts'
import { TerminalDock, TerminalPane } from './features/terminal'
import {
  LOCAL_TERMINAL_SCOPE,
  terminalScopeOf,
  useTerminalPaneActions,
} from './features/terminal/use-terminal-pane-actions'
import {
  openTerminalTab,
  subscribeTerminalDock,
  terminalDockState,
} from './features/terminal/terminal-dock'
import { SettingsDialog, type SettingsSectionId } from './features/settings'
import { HubWorkspace } from './features/github'
import { KeyboardCheatSheet } from './features/settings/KeyboardCheatSheet'
import { ChangesView } from './features/changes'
import { openCheckedOutWorktree } from './features/changes/open-request-worktree'
import { rememberReviewRange } from './features/changes/review-drafts'
import { openProjectViaPicker } from './features/projects/open-project'
import { UsageDialog } from './features/usage'
import { ProviderUsagePill } from './features/usage/ProviderUsagePill'
import { FileExplorer } from './features/files/FileExplorer'
import { CommandPalette } from './features/palette/CommandPalette'
import type { ChiefsChangedFrame, ChiefView } from '@ari/contracts/chiefs'
import { ChiefForm, type ChiefProject } from './features/chiefs/ChiefForm'
import { CHIEF_PANEL_CLASS, ChiefPanel, ChiefPanelHeader } from './features/chiefs/ChiefPanel'
import { chiefOf } from '@ari/ui/chief-status'
import {
  closeChiefsPage,
  openChiefsPage,
  setChiefBoardOpen,
  upsertChief,
  useChiefChats,
  useChiefs,
  type UnreadChief,
} from './features/chiefs/chiefs-store'
import { TriageStart } from './features/triage/TriageStart'
import { TRIAGE_GROUP_ID } from './features/triage/triage-group'
import { projectAgentSchema, type ProjectAgent } from '@ari/contracts/project'
import { TRIAGE_EVENT, requestTriage } from './features/triage/events'
import { useCommands } from './features/palette/useCommands'
import { requestFind } from './features/find/find-requests'
import { requestTurnStep, toggleEveryStep } from './features/transcript/transcript-requests'
import { useEditors } from './features/projects/use-editors'
import { NewProjectPopup } from './features/projects/NewProjectPopup'
import { RenameProjectPopup, type RenamedProject } from './features/projects/RenameProjectPopup'
import { LOOSE_GROUP_NAME } from '@ari/contracts/loose'
import { isLooseGroup, LOOSE_GROUP_ID } from './features/machines/loose-group'
import { WorktreeSetupDialog } from './features/projects/WorktreeSetupDialog'
import { ContentSearchOverlay } from './features/search'
import { endLaunch, launchDrawn, LAUNCH_MAX_MS } from './features/moment'
import { useSessionActivity } from './features/session/use-session-activity'
import { formatPaneTitle } from './features/split/pane-title'
import { SplitView } from './features/split/SplitView'
import {
  splitLayoutActions,
  splitLayoutSnapshot,
  useSplitLayout,
} from './features/split/use-split-layout'
import {
  MAX_SPACES,
  SpaceTabs,
  recentSpaces,
  spaceActions,
  spaceStoreSnapshot,
  spaceStatus,
  terminalContextSessionOf,
  useSpaces,
  useSpaceSwipe,
} from './features/spaces'
import { focusNeighbour } from './features/split/split-geometry'
import {
  activePaneOf,
  assignSession,
  assignTerminal,
  activeSessionOf,
  findLeaf,
  isBlankLeaf,
  leaves,
  paneCount,
  sessionsOnScreen,
  terminalIdsInPanes,
  type PaneEdge,
} from './features/split/split-layout'
import { SidebarHeader, SessionsUnderProjects, type SidebarNavId } from './shell/Sidebar'
import { visibleProjects } from './features/aria/visibility'
import { isHelmSession } from '@ari/contracts/helm'
import { AriaRow } from './features/aria/AriaRow'
import { AriaDesk, ariaDeskItems, AriaOverview } from './features/aria/AriaOverview'
import {
  ariaActivity,
  ariaHeadline,
  ariaSummary,
  startedByAria,
} from './features/aria/aria-activity'
import { isEditableTarget } from './shell/editable-target'
import { anchorBelow, type MenuAnchor } from './shell/ContextMenu'
import { NewSessionLauncher } from './shell/NewSessionLauncher'
import { useSessionStart } from './shell/use-session-start'
import { captureSessionStartIntent, type SessionStartIntent } from './shell/session-start-focus'
import { ErrorBoundary } from './shell/ErrorBoundary'
import { MachinesProvider, useMachines } from './features/machines/use-machines'
import {
  applyPatches,
  dropSettled,
  type PendingPatch,
  type SessionPatch,
} from './shell/session-patches'
import { useSessionCollapse } from './shell/use-session-collapse'
import { useFullLists } from './shell/use-list-fold'
import { useToday } from './shell/use-clock'
import { leaveBotsView, openPlace, setSidebarView, useSidebarView } from './shell/use-sidebar-view'
import { BotsSpace, botsCrumbs } from './features/bots/BotsSpace'
import { CoworkSpace, coworkCrumbs } from './features/cowork/CoworkSpace'
import { CoworkTabs } from './features/cowork/CoworkTabs'
import {
  leaveCoworkStage,
  onOpenCoworkSession,
  openCoworkThread,
  setActiveTeam,
  toggleCoworkPanel,
  useCowork,
  useSessionThread,
} from './features/cowork/cowork-store'
import { setBotsRoute, toggleBotsPanel, useBotsState } from './features/bots/bots-store'
import {
  DOCK_WIDTH_BOUNDS,
  SIDEBAR_WIDTH_BOUNDS,
  useDockWidth,
  useSidebarWidth,
} from './shell/use-pane-width'
import { useSidebarOpen } from './shell/use-sidebar-open'
import { WelcomePanel } from './features/welcome'
import { OnboardingGate, type OnboardingWorkspaceProps } from './features/onboarding/OnboardingGate'
import './features/transcript/transcript.css'

type InspectorId =
  | Exclude<SidebarNavId, 'session' | 'settings' | 'usage' | 'github' | 'source-control'>
  | 'overview'
  | 'chief'
  | 'preview'

/** Rail headings, and the accessible name of the rail itself. */
const INSPECTOR_TITLES: Record<InspectorId, string> = {
  terminal: 'Terminal',
  browser: 'Browser',
  changes: 'Changes',
  files: 'Files',
  overview: 'Overview',
  chief: 'Board',
  preview: 'Preview',
}

/** Aria's own tab: the sessions she is leading. Offered only beside her chat. */
const OVERVIEW_TAB: PanelTab<InspectorId> = { id: 'overview', label: 'Overview' }

/** A Chief's own tab: the work it handed out. Offered only beside its chat. */
const CHIEF_TAB: PanelTab<InspectorId> = { id: 'chief', label: 'Board' }

/** A file an agent shared in chat; offered while one is open. */
const PREVIEW_TAB: PanelTab<InspectorId> = { id: 'preview', label: 'Preview' }

/** The overview is a list, not a terminal: it never needs the dock's full width. */
const OVERVIEW_MAX_WIDTH = 400
const CHIEF_MAX_WIDTH = 364

/** Frames setup waits for the start page before it goes away on its own. */
const LANDING_FRAMES = 180

/** What a docked panel can show, in tab order. */
const PANEL_TABS: readonly PanelTab<InspectorId>[] = [
  { id: 'changes', label: 'Changes' },
  { id: 'files', label: 'Files' },
  { id: 'terminal', label: 'Terminal' },
  { id: 'browser', label: 'Browser' },
]

/** Where `Mod+Shift+<arrow>` sends focus, keyed by `KeyboardEvent.key`. */
const ARROW_EDGES: Record<string, PaneEdge> = {
  ArrowLeft: 'left',
  ArrowRight: 'right',
  ArrowUp: 'above',
  ArrowDown: 'below',
}

/** Full project registry rows; ids feed lookups, paths feed git/fs panes. */
type ProjectRow = RpcResults['project.list'][number]

export interface SessionDefaults {
  driverKind: DriverKind
  modelId: string | null
  permissionMode: PermissionMode
  effort: string | null
  /** A faster speed the model offers; absent or null is standard. */
  speed?: string | null | undefined
  /** Creates the session as a lead; ordinary sessions leave this off. */
  lead?: boolean
  workspaceMode?: 'auto' | 'isolated' | 'shared'
}

/** Opening the terminal of the chat on screen is using its machine, so one that sleeps wakes up. */
function connectForTerminal(): void {
  const key = activeSessionOf(splitLayoutSnapshot())
  const scope = key === null ? null : parseSessionViewKey(key)
  if (scope?.kind !== 'remote') return
  const client = createSessionClient(scope)
  // The terminal itself says what came of it.
  if (client.availability === 'offline') void client.reconnect().catch(() => undefined)
}

function Shell({
  onOpenSetup,
  setupCovered,
  onboardingOutcome,
  onLanded,
}: OnboardingWorkspaceProps) {
  const { machines, local, localModels, inventoryReady, refreshInventory } = useMachines()
  const reducedMotion = useReducedMotionConfig()
  const engineSettings = useEngineSettings()
  const ariaEnabled = engineSettings.settings?.experimental.ariaEnabled === true
  /** Undefined until the settings are read: nothing about Chiefs is drawn before that. */
  const chiefsOn = engineSettings.settings?.chiefs?.enabled
  const ariaEnabledRef = useRef(ariaEnabled)
  ariaEnabledRef.current = ariaEnabled
  const [inspector, setInspector] = useState<InspectorId | null>(null)
  const sharedFile = useOpenedSharedFile()
  // A file clicked in chat brings the panel to its Preview tab.
  useEffect(() => {
    if (sharedFile) setInspector('preview')
  }, [sharedFile])
  // A source path clicked in a reply opens beside the chat.
  const [fileRequest, setFileRequest] = useState<OpenWorkspaceFile | null>(null)
  useEffect(() => {
    const open = (event: Event): void => {
      setFileRequest((event as CustomEvent<OpenWorkspaceFile>).detail)
      setFullPage(null)
      setInspector('files')
    }
    window.addEventListener(OPEN_WORKSPACE_FILE_EVENT, open)
    return () => window.removeEventListener(OPEN_WORKSPACE_FILE_EVENT, open)
  }, [])
  const [terminalDockOverride, setTerminalDockOverride] = useState<{
    sessionKey: string | null
    scope: SessionScope
    keepWhileClosed?: boolean
  } | null>(null)
  const [fullPage, setFullPage] = useState<'changes' | 'source-control' | null>(null)
  const [workspaceDialog, setWorkspaceDialog] = useState<'settings' | 'usage' | null>(null)
  const settingsOpen = workspaceDialog === 'settings'
  const usageOpen = workspaceDialog === 'usage'
  const [sourceControlTab, setSourceControlTab] = useState<'changes' | 'requests'>('changes')
  const [changesContext, setChangesContext] = useState<Extract<
    AppOpenTarget,
    { view: 'changes' }
  > | null>(null)
  const [hubOpen, setHubOpen] = useState(false)
  const [settingsSection, setSettingsSection] = useState<SettingsSectionId>('appearance')
  const [listedSessions, setSessions] = useState<SessionSummary[]>([])
  // Sidebar changes show the moment they are clicked; the list catches up.
  const [patches, setPatches] = useState<readonly PendingPatch[]>([])
  const patchTokenRef = useRef(0)
  /** A hidden Chief's chat the user opened to answer it. It goes again once they leave it. */
  const [askedChat, setAskedChat] = useState<string | null>(null)
  const sessions = useMemo(
    () =>
      applyPatches(listedSessions, patches).filter(
        (session) =>
          (ariaEnabled || !isHelmSession(session)) &&
          (chiefsOn !== false || !session.chief || session.id === askedChat),
      ),
    [listedSessions, patches, ariaEnabled, chiefsOn, askedChat],
  )
  const [projects, setProjects] = useState<ProjectRow[]>([])
  const [projectsLoaded, setProjectsLoaded] = useState(false)
  const navigation = useMachineProjects(projects, sessions)
  const { chiefs, page: chiefsPage, boardOpen: chiefBoardOpen } = useChiefs(chiefsOn === true)
  const chiefChats = useChiefChats(sessions, chiefs)
  /** What the sidebar lists. A Chief's chat is its tile, so only its agents are rows. */
  const listedBesideChiefs = useMemo(() => {
    return chiefChats.size === 0
      ? navigation.sessions
      : navigation.sessions.filter(({ id }) => !chiefChats.has(id))
  }, [navigation.sessions, chiefChats])
  const [pendingDeletions, setPendingDeletions] = useState<readonly ReadonlySet<string>[]>([])
  const sidebarSessions = useMemo(() => {
    if (pendingDeletions.length === 0) return listedBesideChiefs
    const pending = new Set(pendingDeletions.flatMap((ids) => [...ids]))
    return listedBesideChiefs.filter(({ id }) => !pending.has(id))
  }, [listedBesideChiefs, pendingDeletions])
  const [draftRegistry] = useState(() => {
    try {
      return { entries: readProjectDrafts(), error: null }
    } catch {
      return {
        entries: [],
        error: 'Project drafts could not be read. Inspect saved drafts before starting another.',
      }
    }
  })
  const [projectDrafts, setProjectDrafts] = useState<ProjectDraftEntry[]>(draftRegistry.entries)
  const projectDraftsRef = useRef(projectDrafts)
  projectDraftsRef.current = projectDrafts
  /** A project just made, opened or chosen in setup: its start page opens once Ari knows it. */
  const [projectToOpen, setProjectToOpen] = useState<{
    projectId: string
    /** The machine it is on; `local` for this PC. */
    hostId: string
    /** The catalog has been read since the project was added, so there is no more to wait for. */
    read?: boolean
    generation: number
    spaceId: string
    paneId: string
    sessionId: string | null
  } | null>(null)
  const [draftHandoff, setDraftHandoff] = useState<{
    entry: ProjectDraftEntry
    scope: SessionScope
    seed: ComposerSeed
  } | null>(null)
  const [createdSessionKeys, setCreatedSessionKeys] = useState<ReadonlySet<string>>(new Set())
  // Which session is active is now a property of the panes: it is whatever the
  // focused pane is showing, so every single-session view in the shell — the
  // workspace lookup below, Changes, the sidebar's highlighted row — follows
  // the pane the user is actually in rather than the last row they clicked.
  const layout = useSplitLayout()
  const [triageRequest, setTriageRequest] = useState<{
    description: string
    agent?: ProjectAgent
    nonce: number
  } | null>(null)
  const triageRequestNonce = useRef(0)
  useEffect(() => {
    const open = (event: Event) => {
      const detail = (event as CustomEvent<{ description?: string; agent?: unknown }>).detail
      const pick = projectAgentSchema.safeParse(detail?.agent)
      setTriageRequest({
        description: typeof detail?.description === 'string' ? detail.description : '',
        ...(pick.success ? { agent: pick.data } : {}),
        nonce: ++triageRequestNonce.current,
      })
      leaveBotsView()
      leaveCoworkStage()
      closeChiefsPage()
      setFullPage(null)
      setWorkspaceDialog(null)
      setHubOpen(false)
      setPaletteOpen(false)
    }
    window.addEventListener(TRIAGE_EVENT, open)
    return () => window.removeEventListener(TRIAGE_EVENT, open)
  }, [])
  useEffect(() => {
    if (chiefsPage === null) return
    leaveBotsView()
    leaveCoworkStage()
    setTriageRequest(null)
    setFullPage(null)
    setWorkspaceDialog(null)
    setHubOpen(false)
    setPaletteOpen(false)
  }, [chiefsPage])
  const spaceStore = useSpaces()
  const activeSessionId = activeSessionOf(layout)
  const activeSessionScope = activeSessionId ? parseSessionViewKey(activeSessionId) : null
  const remoteActive = activeSessionScope?.kind === 'remote'
  const terminalDockScope =
    terminalDockOverride?.sessionKey === activeSessionId
      ? terminalDockOverride.scope
      : (activeSessionScope ?? LOCAL_TERMINAL_SCOPE)
  useEffect(() => {
    if (
      terminalDockOverride &&
      (terminalDockOverride.sessionKey !== activeSessionId ||
        (inspector !== 'terminal' && !terminalDockOverride.keepWhileClosed))
    )
      setTerminalDockOverride(null)
  }, [inspector, activeSessionId, terminalDockOverride])
  // The session whose browser page the panel shows; read when an agent navigates.
  const revealSessionRef = useRef<string | undefined>(undefined)
  revealSessionRef.current = remoteActive ? undefined : (activeSessionId ?? undefined)
  const visibleSessionIds = useMemo(() => sessionsOnScreen(layout), [layout])
  const { activityOf, attentionCountOf, acknowledge, forget } = useSessionActivity(
    visibleSessionIds,
    navigation.sessions.map((session) => session.id),
  )
  // Every list refresh is a new array; the lookup changes identity only when
  // a title does, or each refresh would re-render every memoized transcript row.
  const sessionsRef = useRef(sessions)
  sessionsRef.current = sessions
  const titlesKey = navigation.sessions
    .map((session) => `${session.id}:${session.title}`)
    .join('\n')
  const sessionTitle = useCallback(
    (id: string) => navigation.sessions.find((session) => session.id === id)?.title,
    [titlesKey, navigation.sessions],
  )
  const attachReviewRange = useCallback(
    (
      path: string,
      comparisonId: string,
      range: { side: 'old' | 'new'; startLine: number; endLine: number; context: string },
    ) => {
      if (activeSessionId === null) return
      rememberReviewRange(activeSessionId, { path, comparisonId, ...range })
    },
    [activeSessionId],
  )
  const [importProjectId, setImportProjectId] = useState<string | null>(null)
  const [setupProjectId, setSetupProjectId] = useState<string | null>(null)
  const { editors, openEditor } = useEditors()
  const [paletteOpen, setPaletteOpen] = useState(false)
  const [searchOpen, setSearchOpen] = useState(false)
  /**
   * The pending "start a session" request. (Entry points still pass an
   * anchor — the launcher now opens centered, so it is carried but unused.)
   */
  const [newSessionRequest, setNewSessionRequest] = useState<{
    anchor: MenuAnchor
    preferredHostId?: string
  } | null>(null)
  /** The New project popup, with the name typed so far. */
  const [newProject, setNewProject] = useState<{ name?: string } | null>(null)
  /** Projects made here since Ari opened: still empty, so their first prompts make something. */
  const [madeProjects, setMadeProjects] = useState<ReadonlySet<string>>(new Set())
  const [renaming, setRenaming] = useState<RenamedProject | null>(null)
  const [galleryOpen, setGalleryOpen] = useState(false)
  // Offer pane commands while the panes are the active surface.
  const panesVisible =
    !setupCovered && workspaceDialog === null && !hubOpen && !galleryOpen && fullPage === null
  const tabsVisible = !setupCovered && workspaceDialog === null && !hubOpen && !galleryOpen
  const [composerFocusRequest, setComposerFocusRequest] = useState<{
    sessionId: string
    intent: SessionStartIntent
  } | null>(null)
  const startIntentsRef = useRef(new Set<SessionStartIntent>())
  const panesVisibleRef = useRef(panesVisible)
  panesVisibleRef.current = panesVisible
  const captureStartIntent = useCallback((): SessionStartIntent => {
    for (const previous of startIntentsRef.current) previous.cancel()
    const intent: SessionStartIntent = captureSessionStartIntent(
      () => {
        const current = splitLayoutSnapshot()
        return {
          spaceId: spaceStoreSnapshot().activeSpaceId,
          paneId: activePaneOf(current),
          sessionId: activeSessionOf(current),
        }
      },
      () => panesVisibleRef.current,
      () => {
        startIntentsRef.current.delete(intent)
        setComposerFocusRequest((previous) => (previous?.intent === intent ? null : previous))
      },
    )
    startIntentsRef.current.add(intent)
    return intent
  }, [])
  useEffect(() => {
    for (const intent of startIntentsRef.current) intent.validate()
  }, [layout, spaceStore.activeSpaceId, panesVisible])
  useEffect(() => {
    const intents = startIntentsRef.current
    return () => {
      for (const intent of intents) intent.cancel()
    }
  }, [])
  const [recentSpaceIds, setRecentSpaceIds] = useState<readonly string[]>([])
  const nextRecentSpaceIds = recentSpaces(
    recentSpaceIds,
    spaceStore.activeSpaceId,
    spaceStore.spaces.map((space) => space.id),
  )
  if (nextRecentSpaceIds !== recentSpaceIds) setRecentSpaceIds(nextRecentSpaceIds)
  // Sorted by id, not visit order: a keyed node React moves loses its scroll.
  const mountedSpaces = spaceStore.spaces
    .filter((space) => nextRecentSpaceIds.includes(space.id))
    .sort((a, b) => (a.id < b.id ? -1 : 1))
  // Settings is a dialog over the workspace; only the hub takes its place.
  const workspaceToolOpen = hubOpen
  // Where the keyboard was in the workspace, so leaving Settings or the hub
  // hands it back instead of dropping it on the page.
  const lastWorkspaceFocusRef = useRef<HTMLElement | null>(null)
  useEffect(() => {
    if (workspaceToolOpen) return
    const last = lastWorkspaceFocusRef.current
    const lost = document.activeElement === null || document.activeElement === document.body
    if (lost && last?.isConnected === true) last.focus({ preventScroll: true })
  }, [workspaceToolOpen])
  const [sessionWorkspace, setSessionWorkspace] = useState<{
    id: string
    path: string | null
  } | null>(null)
  useEffect(() => {
    let cancelled = false
    if (activeSessionId && parseSessionViewKey(activeSessionId)?.kind === 'local') {
      void rpc
        .invoke('session.workspace', { sessionId: activeSessionId })
        .then(({ path }) => {
          if (!cancelled) setSessionWorkspace({ id: activeSessionId, path })
        })
        .catch((error: unknown) => log.warn('workspace resolution failed', error))
    } else setSessionWorkspace(null)
    return () => {
      cancelled = true
    }
  }, [activeSessionId])
  // The onboarding pick seeds the shell until a project or session supplies
  // its own model. Null means nobody has chosen, and `defaults` only holds a
  // place that detection fills; a draft must not read that as a choice.
  const [remembered, setRemembered] = useState(loadLastPick)
  const [providersReady, setProvidersReady] = useState(false)
  const [defaults, setDefaults] = useState<SessionDefaults>(() => ({
    driverKind: remembered?.driverKind ?? 'ari-core',
    modelId: remembered?.modelId ?? null,
    permissionMode: DEFAULT_PERMISSION_MODE,
    effort: remembered?.effort ?? null,
  }))

  /** Keep the provider chosen in onboarding as the shell's starting point. */
  const rememberPick = useCallback((pick: LastPick): void => {
    saveLastPick(pick)
    setRemembered(pick)
    setDefaults((prev) => ({ ...prev, ...pick }))
  }, [])

  /**
   * Composer seeds per session. `defaults` stays the seed for sessions that
   * have not loaded yet; with several panes mounted, one shared value would
   * leave every pane's model and permission chips showing whichever session
   * happened to load last.
   */
  const [defaultsBySession, setDefaultsBySession] = useState<Record<string, SessionDefaults>>({})
  // Until a session's own load lands, its listed summary already names its
  // agent, model and level. Falling back to the app-wide pick instead showed
  // another agent's model in the composer for the first second.
  const listedCache = useRef(new Map<string, SessionDefaults>())
  const listedDefaults = useMemo(() => {
    const byId = new Map<string, SessionDefaults>()
    for (const session of navigation.sessions) {
      if (!session.driverKind) continue
      const next: SessionDefaults = {
        driverKind: session.driverKind,
        modelId: session.modelId ?? null,
        permissionMode: session.permissionMode ?? defaults.permissionMode,
        effort: session.effort ?? null,
        speed: session.speed ?? null,
      }
      // The list refreshes often; an unchanged session keeps the same object.
      const previous = listedCache.current.get(session.id)
      byId.set(
        session.id,
        previous &&
          previous.driverKind === next.driverKind &&
          previous.modelId === next.modelId &&
          previous.permissionMode === next.permissionMode &&
          previous.effort === next.effort &&
          previous.speed === next.speed
          ? previous
          : next,
      )
    }
    listedCache.current = byId
    return byId
  }, [navigation.sessions, defaults.permissionMode])
  const defaultsFor = useCallback(
    (sessionId: string): SessionDefaults =>
      defaultsBySession[sessionId] ?? listedDefaults.get(sessionId) ?? defaults,
    [defaultsBySession, listedDefaults, defaults],
  )
  const writeDefaults = useCallback((sessionId: string, next: SessionDefaults): void => {
    setDefaultsBySession((prev) =>
      prev[sessionId] === next ? prev : { ...prev, [sessionId]: next },
    )
  }, [])

  const { sidebarOpen, toggleSidebar, tuckSidebar } = useSidebarOpen()
  const sidebarScrimRef = useOverlayRef()
  const sidebar = useSidebarWidth()
  const sidebarSearchRef = useRef<HTMLInputElement>(null)
  const [sidebarQuery, setSidebarQuery] = useState('')
  const dock = useDockWidth()
  // Workspace navigation dismisses the dialogs and the GitHub hub.
  const leaveWorkspaceTool = useCallback(() => {
    setWorkspaceDialog(null)
    setHubOpen(false)
  }, [])

  const toggleTerminal = useCallback(() => {
    leaveWorkspaceTool()
    setFullPage(null)
    if (inspector !== 'terminal') connectForTerminal()
    setInspector((prev) => (prev === 'terminal' ? null : 'terminal'))
  }, [leaveWorkspaceTool, inspector])

  // Closing the browser is a visibility preference, not a pause in agent work.
  // Only an explicit user open enables navigation-driven reveals again.
  const browserAutoRevealRef = useRef(localStorage.getItem('ari.browser.autoReveal') !== '0')
  const setBrowserAutoReveal = useCallback((enabled: boolean) => {
    browserAutoRevealRef.current = enabled
    try {
      localStorage.setItem('ari.browser.autoReveal', enabled ? '1' : '0')
    } catch {
      // Keep respecting the choice for this window if storage is unavailable.
    }
  }, [])

  useEffect(() => {
    return rpc.subscribe('browser.updated', {}, (payload) => {
      const next = payload as BrowserTabState
      if (next.reveal !== true || !browserAutoRevealRef.current) return
      // An agent browsing in a session that is not on screen stays out of the
      // way; its page is there when the user opens that session's browser.
      if (next.id !== browserTabFor(revealSessionRef.current)) return
      // Usage can stay open while the browser docks behind its scrim.
      setWorkspaceDialog((current) => (current === 'settings' ? null : current))
      setHubOpen(false)
      setFullPage(null)
      setInspector('browser')
    })
  }, [])

  // The titlebar has one toggle for the docked panel. It reopens on the tab
  // last used, so closing the panel and opening it again loses nothing.
  const lastPanelRef = useRef<InspectorId>('changes')
  if (inspector !== null) lastPanelRef.current = inspector

  // Switching chats must not kill a running shell; every other rail still
  // yields to the session view the way it always has.
  const clearTransientInspector = useCallback(() => {
    // A Chief's board stays for its own chat, and leaves by itself with it.
    setInspector((prev) =>
      prev === 'terminal' || prev === 'browser' || prev === 'chief' ? prev : null,
    )
  }, [])

  // Visiting a session lands on it and clears its settled badge — done/error
  // sticks until the user has seen what the agent did.
  const navigationGeneration = useRef(0)
  const selectSession = useCallback(
    (id: string) => {
      if (
        !ariaEnabled &&
        listedSessions.some((session) => session.id === id && isHelmSession(session))
      )
        return
      navigationGeneration.current++
      if (chiefsOn === false && listedSessions.some(({ id: key, chief }) => key === id && chief))
        setAskedChat(id)
      // A session already open is shown where it is, in whichever space holds
      // it; anything else replaces what the focused pane was showing, which is
      // the tmux reading of a click in the session list.
      if (!splitLayoutActions.reveal(id)) splitLayoutActions.assign(layout.focusedPaneId, id)
      // A session is not in the Bots space: opening one puts the session list back.
      leaveBotsView()
      leaveCoworkStage()
      setTriageRequest(null)
      closeChiefsPage()
      clearTransientInspector()
      leaveWorkspaceTool()
      setFullPage(null)
      setChangesContext(null)
    },
    [layout, clearTransientInspector, leaveWorkspaceTool, ariaEnabled, chiefsOn, listedSessions],
  )

  // Clicking an OS notification asks to see the session it was about.
  const selectSessionRef = useRef(selectSession)
  selectSessionRef.current = selectSession
  useEffect(() => onOpenCoworkSession((sessionId) => selectSessionRef.current(sessionId)), [])
  useEffect(
    () =>
      rpc.subscribe('app.navigate', {}, (payload) => {
        const parsed = navigateFrameSchema.safeParse(payload)
        if (!parsed.success) return
        const frame = parsed.data
        if ('settingsSection' in frame && frame.settingsSection === 'speech') {
          navigationGeneration.current += 1
          setHubOpen(false)
          setSettingsSection('speech')
          setWorkspaceDialog('settings')
        } else if (!('kind' in frame) && 'cowork' in frame) {
          navigationGeneration.current += 1
          setWorkspaceDialog(null)
          setHubOpen(false)
          setFullPage(null)
          const { teamId, threadId } = frame.cowork
          if (threadId) openCoworkThread(teamId, threadId)
          else setActiveTeam(teamId)
          setSidebarView('team')
        } else if (!('kind' in frame) && ('botId' in frame || 'teamId' in frame)) {
          // Bot and team notifications open their conversations in the Bots space.
          navigationGeneration.current += 1
          setWorkspaceDialog(null)
          setHubOpen(false)
          setFullPage(null)
          setBotsRoute(
            'teamId' in frame
              ? { kind: 'team', teamId: frame.teamId }
              : { kind: 'chat', botId: frame.botId },
          )
          setSidebarView('bots')
        } else if (!('kind' in frame) && 'sessionId' in frame) {
          selectSessionRef.current(frame.sessionId)
        }
      }),
    [],
  )

  const { toast } = useToast()
  // A link in the chat that could not be opened says why, where the click was.
  useEffect(() => {
    const onFailed = (event: Event): void => {
      const reason =
        event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : ''
      toast({ tone: 'danger', title: 'Couldn’t open that file', description: reason })
    }
    window.addEventListener(LINK_FAILED_EVENT, onFailed)
    return () => window.removeEventListener(LINK_FAILED_EVENT, onFailed)
  }, [toast])

  const revealTerminalDock = useCallback((scope: SessionScope) => {
    setTerminalDockOverride({
      sessionKey: activeSessionOf(splitLayoutSnapshot()),
      scope,
      keepWhileClosed: true,
    })
    setBrowserAutoReveal(false)
    setInspector('terminal')
  }, [])
  const { splitWorkspacePane, terminalActionsFor } = useTerminalPaneActions(revealTerminalDock)
  const splitActivePane = useCallback(
    (edge: PaneEdge) => splitWorkspacePane(activePaneOf(splitLayoutSnapshot()), edge),
    [splitWorkspacePane],
  )

  /**
   * Opens a blank space and switches to it. The model refuses at the ceiling
   * silently, which a chord cannot afford, so the refusal is announced here —
   * the same treatment the pane ceiling gets above.
   */
  const createSpace = useCallback(() => {
    if (spaceStore.spaces.length >= MAX_SPACES) {
      toast({ tone: 'warning', title: `Ari holds at most ${String(MAX_SPACES)} spaces` })
      return
    }
    spaceActions.create()
  }, [spaceStore.spaces.length, toast])

  // A two-finger trackpad swipe switches tabs. Disabled with a single space,
  // where there is nowhere to go, and while a whole-window tool is up.
  useSpaceSwipe({
    enabled: tabsVisible && spaceStore.spaces.length > 1,
    onSwipe: (direction) => spaceActions.cycle(direction),
  })

  // A session that has just come on screen has been seen: it is the arrival in
  // a pane, not every later focus change, that clears the settled badge — and
  // only for the panes that had not been showing it already.
  const visibleRef = useRef<ReadonlySet<string>>(new Set())
  useEffect(() => {
    const now = sessionsOnScreen(layout)
    for (const id of now) {
      if (!visibleRef.current.has(id)) acknowledge(id)
    }
    visibleRef.current = new Set(now)
  }, [layout, acknowledge])
  useEffect(() => {
    if (setupCovered) return
    const onKey = (e: KeyboardEvent): void => {
      if (e.ctrlKey && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'b') {
        e.preventDefault()
        toggleSidebar()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [toggleSidebar, setupCovered])

  // Set on the first successful list, so the restored panes are never pruned
  // against the empty session state the shell starts from.
  const sessionsLoadedRef = useRef(false)
  /** Monotonic start counter for overlapping `session.list` calls. */
  const listsRef = useRef(0)
  /** Generation of the last list actually committed to the shell. */
  const appliedListRef = useRef(0)

  const reloadSessions = useCallback(async (): Promise<SessionSummary[]> => {
    const generation = ++listsRef.current
    const next = await rpc.invoke('session.list')
    // An older success may land only if no newer success has already committed.
    if (generation < appliedListRef.current) return sessionsRef.current
    appliedListRef.current = generation
    sessionsLoadedRef.current = true
    setSessions(next)
    setPatches((prev) => dropSettled(prev, generation))
    return next
  }, [])
  /** The first list has been read, or has failed: nothing should wait for it any longer. */
  const [sessionsSettled, setSessionsSettled] = useState(false)
  const refreshSessions = useCallback((): void => {
    void reloadSessions()
      .catch((error: unknown) => log.warn('rpc call failed', error))
      .finally(() => setSessionsSettled(true))
  }, [reloadSessions])

  /**
   * Sends one sidebar change to the engine. The caller has already shown it;
   * a refusal takes it back and says why, an acceptance lets the next list
   * take over from it.
   */
  const confirmPatch = useCallback(
    (token: number, sessionId: string, patch: SessionPatch): Promise<void> => {
      const scope = parseSessionViewKey(sessionId)
      if (!scope) return Promise.reject(new Error('Unknown session scope.'))
      return createSessionClient(scope)
        .invoke('command.dispatch', {
          command: { type: 'session.update', sessionId: scope.sessionId, ...patch },
        })
        .then((result) => {
          if (!result.accepted) throw new Error(result.reason ?? 'The change was refused.')
          refreshSessions()
          void refreshInventory()
          const generation = listsRef.current
          setPatches((prev) =>
            prev.map((p) => (p.token === token ? { ...p, settledAt: generation } : p)),
          )
        })
        .catch((error: unknown) => {
          log.warn('session update failed', error)
          setPatches((prev) => prev.filter((p) => p.token !== token))
          toast({
            tone: 'danger',
            title: 'Couldn’t update the session',
            description: error instanceof Error ? error.message : String(error),
          })
        })
    },
    [refreshSessions, refreshInventory, toast],
  )
  const destroyScopedSession = useCallback(
    async (key: string) => {
      const scope = parseSessionViewKey(key)
      if (!scope) throw new Error('Unknown session scope.')
      await createSessionClient(scope).invoke('session.destroy', { sessionId: scope.sessionId })
      void refreshInventory()
    },
    [refreshInventory],
  )
  const archiveDeletion = useRef(false)
  const [emptyingArchive, setEmptyingArchive] = useState(false)

  function hidePendingDeletion(ids: ReadonlySet<string>): () => void {
    setPendingDeletions((current) => [...current, ids])
    return () => setPendingDeletions((current) => current.filter((pending) => pending !== ids))
  }

  function confirmDeletedSessions(deleted: ReadonlySet<string>): void {
    if (deleted.size === 0) return
    // A list started before deletion was confirmed may still include these rows.
    appliedListRef.current = ++listsRef.current
    setSessions((current) => current.filter(({ id }) => !deleted.has(id)))
    setCreatedSessionKeys((current) => new Set([...current].filter((id) => !deleted.has(id))))
    for (const id of deleted) {
      forget(id)
      deleteSessionDraftIntent(id)
      deleteSessionDraftText(id)
      writeReviewDrafts(id, [])
    }
  }

  /** Shows `patch` on each session at once and confirms them one by one. */
  const patchSessions = useCallback(
    (ids: readonly string[], patch: SessionPatch): void => {
      const pending = ids.map((sessionId) => ({ token: ++patchTokenRef.current, sessionId, patch }))
      setPatches((prev) => [...prev, ...pending])
      void (async () => {
        for (const p of pending) await confirmPatch(p.token, p.sessionId, p.patch)
      })()
    },
    [confirmPatch],
  )

  // A pane remembers what it was showing across launches. A session that is
  // gone by the time the list arrives blanks its pane rather than leaving the
  // shell pointed at something that no longer exists.
  useEffect(() => {
    if (!sessionsLoadedRef.current) return
    const known = new Set(navigation.sessions.map((session) => session.id))
    for (const key of createdSessionKeys) {
      const scope = parseSessionViewKey(key)
      if (
        scope?.kind === 'local' ||
        (scope?.kind === 'remote' &&
          machines.some(
            (machine) => machine.id === scope.machineId && machine.status !== 'revoked',
          ))
      )
        known.add(key)
    }
    // One that was just started here is hidden too once it is a Chief's and Chiefs are off.
    if (chiefsOn === false)
      for (const { id, chief } of listedSessions) if (chief && id !== askedChat) known.delete(id)
    // Offline hosts keep their scoped pane refs until explicit removal/revocation.
    for (const space of spaceStore.spaces)
      for (const id of sessionsOnScreen(space.layout)) {
        const scope = parseSessionViewKey(id)
        if (
          scope?.kind === 'remote' &&
          machines.some(
            (machine) =>
              machine.id === scope.machineId &&
              machine.status !== 'revoked' &&
              machine.status !== 'unpaired',
          )
        )
          known.add(id)
      }
    splitLayoutActions.prune(known)
    keepAliveActions.keepOnly(known)
  }, [
    navigation.sessions,
    listedSessions,
    machines,
    spaceStore.spaces,
    createdSessionKeys,
    chiefsOn,
    askedChat,
  ])

  // Late-bound so the global key handler (registered before the session
  // starters exist) can still open the new-session rail.
  const newSessionRef = useRef<(() => void) | null>(null)
  const togglePanelRef = useRef<(() => void) | undefined>(undefined)
  /** Opens a composer that belongs to no project; the same indirection. */
  const startChatRef = useRef<() => void>(() => undefined)

  useEffect(refreshSessions, [])

  // Live sidebar: the engine names a session on its first prompt and bumps
  // message counts as turns run. Without this feed the list only refreshed
  // on explicit actions, so rows kept stale titles and pristine-session
  // reuse kept matching a session that had already started chatting.
  useEffect(() => {
    let pending: ReturnType<typeof setTimeout> | null = null
    const unsubscribe = rpc.subscribe('session.events', {}, (payload) => {
      // The contract types frames loosely (`event?: unknown`); only the
      // journal event's discriminant is needed here.
      const event = (payload as Partial<SessionEventFrame> | null)?.event as
        { type?: string } | undefined
      if (
        !event ||
        (event.type !== 'user.message.added' &&
          event.type !== 'session.updated' &&
          event.type !== 'session.provider.switched' &&
          event.type !== 'turn.settled' &&
          event.type !== 'session.created' &&
          // The list says which hidden Chief still waits for an answer.
          event.type !== 'approval.responded' &&
          event.type !== 'input.responded' &&
          !event.type?.startsWith('child.session.'))
      ) {
        // Streaming deltas and per-turn noise must not refetch the list.
        return
      }
      if (pending !== null) return // coalescing; the scheduled fetch sees this too
      pending = setTimeout(() => {
        pending = null
        refreshSessions()
      }, 250)
    })
    return () => {
      if (pending !== null) clearTimeout(pending)
      unsubscribe()
    }
  }, [refreshSessions])

  // A Chief that was made, renamed or removed marks the list differently.
  useEffect(
    () =>
      rpc.subscribe('chiefs.changed', {}, (payload) => {
        if ((payload as ChiefsChangedFrame).reason !== 'activity') refreshSessions()
      }),
    [refreshSessions],
  )

  useEffect(() => {
    void rpc
      .invoke('project.list')
      .then((list) => setProjects(visibleProjects(list)))
      .catch((error: unknown) => log.warn('rpc call failed', error))
      .finally(() => setProjectsLoaded(true))
  }, [])

  // New sessions start in the mode Settings → Permissions names; without this
  // the seed above never left `ask`, whatever the setting said.
  const openSourceControl = useCallback(
    (
      tab: 'changes' | 'requests' = 'changes',
      context: Extract<AppOpenTarget, { view: 'changes' }> | null = null,
    ): void => {
      navigationGeneration.current += 1
      setChangesContext(context)
      setSourceControlTab(tab)
      setHubOpen(false)
      setWorkspaceDialog(null)
      if (engineSettings.settings?.sourceControl.diffOpenMode === 'sidebar') {
        setFullPage(null)
        setInspector('changes')
      } else {
        setInspector(null)
        setFullPage('changes')
      }
    },
    [engineSettings.settings?.sourceControl.diffOpenMode],
  )
  const defaultPermissionMode = engineSettings.settings?.sessions.defaultPermissionMode
  const ariaStatus = useMemo(
    () => ariaActivity(sessions, activityOf, attentionCountOf),
    [sessions, activityOf, attentionCountOf],
  )
  const ariaStartedIds = useMemo(
    () => new Set(ariaEnabled ? sessions.filter(startedByAria).map((session) => session.id) : []),
    [sessions, ariaEnabled],
  )
  // The sidebar's memo compares these by identity; inline arrows would undo it.
  const wasStartedByAria = useCallback((id: string) => ariaStartedIds.has(id), [ariaStartedIds])
  const hostOf = useCallback((id: string) => navigation.hosts.get(id), [navigation.hosts])
  const openAria = useCallback(
    (newChat = false): void => {
      if (!ariaEnabled) return
      // The pinned row is navigation, just like any other known session.
      // Discovery scans every saved journal and must not hold up switching
      // back to the Aria chat the shell has already listed.
      const current = sessions
        .filter((session) => isHelmSession(session) && !session.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (!newChat && current) {
        selectSessionRef.current(current.id)
        return
      }
      const generation = ++navigationGeneration.current
      const origin = spaceStoreSnapshot().activeSpaceId
      const originLayout = splitLayoutSnapshot()
      const originPlace = openPlace()
      const request = newChat ? rpc.invoke('aria.newChat') : rpc.invoke('aria.open', defaults)
      void request
        .then(async ({ sessionId }) => {
          if (!ariaEnabledRef.current) return
          if (newChat)
            for (const session of sessions)
              if (isHelmSession(session) && !session.archived) forget(session.id)
          await reloadSessions()
          const layout = splitLayoutSnapshot()
          if (
            generation !== navigationGeneration.current ||
            origin !== spaceStoreSnapshot().activeSpaceId ||
            originLayout !== layout ||
            // Going to Bots or Team while she loads is a choice too.
            (openPlace() !== null && openPlace() !== originPlace)
          )
            return
          selectSessionRef.current(sessionId)
        })
        .catch((error: unknown) => {
          if (!ariaEnabledRef.current) return
          log.warn('Aria could not open', error)
          toast({
            tone: 'danger',
            title: 'Could not open Aria',
            description: error instanceof Error ? error.message : String(error),
          })
        })
    },
    [defaults, reloadSessions, toast, sessions, forget, ariaEnabled],
  )
  const openAriaRef = useRef(openAria)
  openAriaRef.current = openAria
  const landed = useRef(false)
  useEffect(() => {
    if (
      landed.current ||
      setupCovered ||
      !sessionsLoadedRef.current ||
      !providersReady ||
      engineSettings.settings === null
    )
      return
    if (onboardingOutcome?.sessionId != null || onboardingOutcome?.projectId != null) {
      landed.current = true
      return
    }
    if (activeSessionId !== null && !sessions.some((session) => session.id === activeSessionId))
      return
    landed.current = true
    // Ari reopened on Bots or Team: that is where the user left off.
    if (openPlace() !== null) return
    // Agents can take a while to answer; someone already writing stays where they are.
    const writing = projectDraftsRef.current.some(
      (draft) =>
        draft.spaceId === spaceStoreSnapshot().activeSpaceId &&
        draft.paneId === activePaneOf(layout) &&
        readSessionDraftText(`project-draft:${draft.id}`).trim() !== '',
    )
    if (writing) return
    if (activeSessionId === null && leaves(layout.root).every(isBlankLeaf)) openAriaRef.current()
  }, [
    sessions,
    setupCovered,
    activeSessionId,
    layout,
    providersReady,
    engineSettings.settings,
    onboardingOutcome?.sessionId,
    onboardingOutcome?.projectId,
  ])
  useEffect(() => {
    if (defaultPermissionMode === undefined) return
    setDefaults((prev) =>
      prev.permissionMode === defaultPermissionMode
        ? prev
        : { ...prev, permissionMode: defaultPermissionMode },
    )
  }, [defaultPermissionMode])

  // First available CLI becomes the default driver at boot; when none is
  // installed, sessions fall back to Ari Core (endpoint-powered). Open drafts
  // do not follow: this lands seconds after launch, over a message in progress.
  useEffect(() => {
    void rpc
      .invoke('providers.detect')
      .then((detections) => {
        const installed = detections.find((d) => d.binaryPath !== null && d.kind !== 'ari-core')
        if (installed) {
          setDefaults((prev) => {
            // A remembered agent that is still installed stays; one that was
            // uninstalled since, or the bare Ari Core seed, gives way.
            const usable =
              prev.driverKind === 'ari-core'
                ? remembered?.driverKind === 'ari-core'
                : detections.some((d) => d.kind === prev.driverKind && d.binaryPath !== null)
            return usable
              ? prev
              : { ...prev, driverKind: installed.kind as DriverKind, modelId: null, effort: null }
          })
        }
      })
      .catch((error: unknown) => log.warn('rpc call failed', error))
      .finally(() => setProvidersReady(true))
  }, [])

  const openUsage = useCallback((): void => {
    if (remoteActive) {
      toast({ tone: 'info', title: 'This tool is unavailable for the selected machine.' })
      return
    }
    setWorkspaceDialog('usage')
  }, [remoteActive, toast])

  const paletteSessions = useMemo(() => {
    const aria = navigation.sessions
      .filter((session) => isHelmSession(session) && !session.archived)
      .reduce((latest, session) => Math.max(latest, session.updatedAt), 0)
    return navigation.sessions
      .filter((session) => !session.archived && session.id !== activeSessionId)
      .sort((a, b) => b.updatedAt - a.updatedAt)
      .map((session) => ({
        id: session.id,
        // Every Aria chat has one name, so an older one says when it was last used.
        title:
          isHelmSession(session) && session.updatedAt < aria
            ? `${session.title}, ${new Date(session.updatedAt).toLocaleDateString(undefined, { dateStyle: 'medium' })}`
            : session.title,
        project:
          navigation.sidebarProjects.find((project) => project.id === session.projectId)?.name ??
          null,
        open: () => selectSessionRef.current(session.id),
      }))
  }, [navigation.sessions, navigation.sidebarProjects, activeSessionId])

  const commands = useCommands({
    sessions: paletteSessions,
    editors:
      remoteActive || activeSessionId === null
        ? undefined
        : editors.map((editor) => ({
            ...editor,
            open: () => {
              openEditor({ sessionId: activeSessionId }, editor)
              setPaletteOpen(false)
            },
          })),
    onNewSession: () => newSessionRef.current?.(),
    onNewChat: () => startChatRef.current(),
    onNewProject: () => setNewProject({}),
    onOpenTriage: () => requestTriage(),
    onOpenAria: ariaEnabled
      ? () => {
          openAria()
          setPaletteOpen(false)
        }
      : undefined,
    onNavigate: (view) => {
      if (view === 'settings') {
        setHubOpen(false)
        setWorkspaceDialog('settings')
      } else if (view === 'usage') {
        openUsage()
      } else if (view === 'github') {
        setWorkspaceDialog(null)
        setHubOpen(true)
      } else if (view === 'sessions') {
        setHubOpen(false)
        clearTransientInspector()
      } else if (view === 'terminal') {
        setHubOpen(false)
        setWorkspaceDialog(null)
        setFullPage(null)
        connectForTerminal()
        setInspector('terminal')
      } else if (view === 'browser') {
        setHubOpen(false)
        setWorkspaceDialog(null)
        setFullPage(null)
        setBrowserAutoReveal(true)
        setInspector('browser')
      } else if (view === 'changes' || view === 'source-control') {
        openSourceControl()
      } else {
        setHubOpen(false)
        setWorkspaceDialog(null)
        setInspector(view)
      }
      setPaletteOpen(false)
    },
    onOpenGallery: () => {
      leaveWorkspaceTool()
      setGalleryOpen(true)
      setPaletteOpen(false)
    },
    onOpenSearch: () => {
      if (remoteActive) {
        toast({ tone: 'info', title: 'Content search is unavailable on this host.' })
        return
      }
      leaveWorkspaceTool()
      setSearchOpen(true)
      setPaletteOpen(false)
    },
    panes: panesVisible
      ? {
          split: splitActivePane,
          close: () => splitLayoutActions.close(activePaneOf(layout)),
          toggleZoom: () => splitLayoutActions.toggleZoom(activePaneOf(layout)),
          single: paneCount(layout) === 1,
        }
      : undefined,
    spaces: {
      spaces: spaceStore.spaces.map((space) => ({ id: space.id, name: space.name })),
      atCeiling: spaceStore.spaces.length >= MAX_SPACES,
      single: spaceStore.spaces.length <= 1,
      create: createSpace,
      close: () => spaceActions.close(spaceStore.activeSpaceId),
      next: () => spaceActions.cycle(1),
      previous: () => spaceActions.cycle(-1),
      select: spaceActions.select,
    },
  })

  // Sidebar-visible order — the same sequence Mod+1..9 and Ctrl+Tab traverse.
  // Grouped by the open projects in the Projects view; root cards, pinned
  // then newest, in the Sessions view. Either way keyboard order matches
  // what is rendered, and child agents are not their own stops.
  const openProjects = useMemo(() => projects.filter((p) => p.open), [projects])
  const { collapsed: collapsedChildren } = useSessionCollapse()
  const { view: sidebarView } = useSidebarView()
  // The Bots view owns the stage, unless a full page is over it.
  const botsShown = sidebarView === 'bots' && fullPage === null
  const botsChrome = useBotsState()
  // So does Team, and a team thread's tab while the sidebar keeps listing sessions.
  const coworkChrome = useCowork()
  const teamShown =
    (sidebarView === 'team' || (coworkChrome.onStage && sidebarView !== 'bots')) &&
    fullPage === null
  const activeSessionThread = useSessionThread(activeSessionId ?? '')
  /** A place (Bots, Team or a new triage) has the stage instead of the session spaces. */
  const triageShown = triageRequest !== null && !botsShown && !teamShown && fullPage === null
  const chiefShown =
    chiefsOn === true &&
    chiefsPage !== null &&
    !botsShown &&
    !teamShown &&
    !triageShown &&
    fullPage === null
  const placeShown = botsShown || teamShown || triageShown || chiefShown
  // Where the sidebar covers the stage, it steps aside for what was just opened there.
  useEffect(tuckSidebar, [
    activeSessionId,
    botsShown,
    teamShown,
    triageShown,
    chiefShown,
    fullPage,
    projectDrafts.length,
    tuckSidebar,
  ])
  // Going to Bots or Team leaves the triage or Chief page; coming back is a fresh ask.
  useEffect(() => {
    if (!botsShown && !teamShown) return
    setTriageRequest(null)
    closeChiefsPage()
  }, [botsShown, teamShown])
  const fullLists = useFullLists()
  const today = useToday()
  const sidebarLook = useMemo(
    () => ({
      phaseOf: treePhaseOf(navigation.sessions, activityOf),
      activeSessionId,
      full: fullLists,
      today,
    }),
    [navigation.sessions, activityOf, activeSessionId, fullLists, today],
  )
  const navOrder = useMemo(
    () =>
      sidebarView === 'sessions'
        ? sessionsViewOrder(listedBesideChiefs, sidebarLook)
        : sidebarOrder(listedBesideChiefs, navigation.sidebarProjects, sidebarLook),
    [listedBesideChiefs, navigation.sidebarProjects, sidebarView, collapsedChildren, sidebarLook],
  )

  const refreshProjects = useCallback((): void => {
    void rpc
      .invoke('project.list')
      .then((list) => setProjects(visibleProjects(list)))
      .catch((error: unknown) => log.warn('rpc call failed', error))
  }, [])

  useEffect(() => rpc.subscribe('projects.changed', {}, refreshProjects), [refreshProjects])

  /**
   * Opens a session that something other than a draft just started. The list has
   * to know it first: a pane showing an unlisted session is blanked as deleted.
   */
  const openStartedSession = useCallback(
    (id: string): void => {
      refreshProjects()
      void reloadSessions()
        .catch((error: unknown) => log.warn('rpc call failed', error))
        .then(() => selectSessionRef.current(id))
    },
    [refreshProjects, reloadSessions],
  )

  /** Opens a project's start page here as soon as the catalog has it, unless the user moves on. */
  const openWhenKnown = useCallback((projectId: string, hostId = 'local'): void => {
    const owner = splitLayoutSnapshot()
    setProjectToOpen({
      projectId,
      hostId,
      generation: navigationGeneration.current,
      spaceId: spaceStoreSnapshot().activeSpaceId,
      paneId: activePaneOf(owner),
      sessionId: activeSessionOf(owner),
    })
  }, [])

  useEffect(() => {
    if (onboardingOutcome === null) return
    let cancelled = false
    let stopWaiting = (): void => undefined
    if (onboardingOutcome.driverKind !== null)
      rememberPick({ driverKind: onboardingOutcome.driverKind, modelId: null, effort: null })
    if (onboardingOutcome.projectId !== null) {
      openWhenKnown(onboardingOutcome.projectId)
    } else {
      setProjectToOpen(null)
      // Home opens a composer by itself: the caret waits there, as with a project.
      if (settingsOpen) onLanded()
      else stopWaiting = focusComposerWhenReady(onLanded, LANDING_FRAMES)
    }
    refreshProjects()
    void refreshInventory()
    void reloadSessions()
      .then(() => {
        if (!cancelled && onboardingOutcome.sessionId !== null)
          selectSessionRef.current(onboardingOutcome.sessionId)
      })
      .catch((error: unknown) => {
        log.warn('workspace refresh after setup failed', error)
        toast({
          tone: 'warning',
          title: 'Setup is saved',
          description: 'Reopen Ari if your new projects or session have not appeared yet.',
        })
      })
    return () => {
      cancelled = true
      stopWaiting()
    }
  }, [
    onboardingOutcome,
    reloadSessions,
    refreshProjects,
    refreshInventory,
    rememberPick,
    toast,
    onLanded,
  ])

  // Sidebar order is the stored registry order: slot the project before
  // `beforeId` (null = last). Applied optimistically so the spring tracks the
  // drop, then persisted; a failed persist resyncs from disk.
  const moveProject = useCallback(
    (id: string, beforeId: string | null): void => {
      setProjects((prev) => moveProjectInList(prev, id, beforeId))
      void rpc.invoke('project.move', { id, beforeId }).catch((error: unknown) => {
        log.warn('rpc call failed', error)
        refreshProjects()
      })
    },
    [refreshProjects],
  )

  // Finds a project whose folder moved. The picker starts where it used to be;
  // a cancelled picker resolves to null (silent no-op).
  const locateProject = useCallback(
    (projectId: string): void => {
      const folder = projects.find((p) => p.id === projectId)?.path.replace(/[/\\][^/\\]+$/, '')
      void openProjectViaPicker(folder)
        .then((project) => {
          if (project !== null) refreshProjects()
        })
        .catch((error: unknown) => log.warn('rpc call failed', error))
    },
    [refreshProjects, projects],
  )

  useEffect(() => {
    if (setupCovered || usageOpen) return
    const onKey = (e: KeyboardEvent): void => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault()
        setPaletteOpen((o) => !o)
      }
      if (ariaEnabled && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key === '0') {
        e.preventDefault()
        openAriaRef.current()
        return
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'f') {
        e.preventDefault()
        setSearchOpen((o) => !o)
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'f') {
        if (!paletteOpen && !searchOpen && !settingsOpen && requestFind(activeSessionId))
          e.preventDefault()
      }
      // A terminal keeps both: Ctrl+O saves in nano.
      const inTerminal = e.target instanceof Element && e.target.closest('.xterm') !== null
      if (
        (e.ctrlKey || e.metaKey) &&
        !e.shiftKey &&
        !e.altKey &&
        !paletteOpen &&
        !settingsOpen &&
        !inTerminal
      ) {
        if (e.key.toLowerCase() === 'o') {
          e.preventDefault()
          toggleEveryStep()
        }
        // A draft keeps these keys for its own caret.
        const step = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : null
        const drafting =
          isEditableTarget(e.target) && (e.target as HTMLTextAreaElement).value !== ''
        if (step !== null && !drafting && requestTurnStep(activeSessionId, step)) e.preventDefault()
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 'n') {
        e.preventDefault()
        newSessionRef.current?.()
      }
      if (e.ctrlKey && !e.metaKey && !e.altKey && e.key === '`') {
        e.preventDefault()
        toggleTerminal()
      }
      // Spaces: Ctrl+PageUp/PageDown cycle tabs, Ctrl+Alt+T/W create and close,
      // and Ctrl+Alt+1..9 jump straight to a tab. These are checked before the
      // session jumps below, which share the number row across the whole app.
      if (e.ctrlKey && !e.metaKey && !e.altKey && (e.key === 'PageDown' || e.key === 'PageUp')) {
        if (tabsVisible && !paletteOpen && !searchOpen) {
          e.preventDefault()
          spaceActions.cycle(e.key === 'PageDown' ? 1 : -1)
        }
      }
      // Matched on the physical key as well as the character: on macOS, Option
      // rewrites `key` (Option+T is "†"), so `key` alone never matches there.
      const altDigit = /^Digit([1-9])$/.exec(e.code)?.[1] ?? (/^[1-9]$/.test(e.key) ? e.key : null)
      if ((e.ctrlKey || e.metaKey) && e.altKey && altDigit !== null) {
        if (tabsVisible && !paletteOpen && !searchOpen) {
          e.preventDefault()
          spaceActions.selectAt(Number(altDigit) - 1)
        }
      }
      const altLetter = (letter: string): boolean =>
        e.code === `Key${letter.toUpperCase()}` || e.key.toLowerCase() === letter
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && altLetter('t')) {
        if (tabsVisible && !paletteOpen && !searchOpen) {
          e.preventDefault()
          createSpace()
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && altLetter('b')) {
        if (togglePanelRef.current && !paletteOpen && !searchOpen && !settingsOpen) {
          e.preventDefault()
          togglePanelRef.current()
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.altKey && !e.shiftKey && altLetter('w')) {
        // The last space cannot be closed anywhere else in the UI; here it
        // would silently reset the whole pane layout.
        if (tabsVisible && !paletteOpen && !searchOpen && spaceStore.spaces.length > 1) {
          e.preventDefault()
          spaceActions.close(spaceStore.activeSpaceId)
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && /^[1-9]$/.test(e.key)) {
        // Mod+1..9 jumps to the nth sidebar row (T3/comet session jumping).
        const target = navOrder[Number(e.key) - 1]
        if (target && !paletteOpen && !searchOpen) {
          e.preventDefault()
          selectSession(target.id)
        }
      }
      if (e.ctrlKey && e.key === 'Tab') {
        // Ctrl+Tab / Ctrl+Shift+Tab cycle sessions (cross-platform literal).
        if (navOrder.length > 1 && !paletteOpen && !searchOpen) {
          e.preventDefault()
          const index = navOrder.findIndex((s) => s.id === activeSessionId)
          const delta = e.shiftKey ? -1 : 1
          const next =
            index === -1
              ? // No active session: forward opens the newest, backward the oldest.
                delta === 1
                ? navOrder[0]
                : navOrder[navOrder.length - 1]
              : navOrder[(index + delta + navOrder.length) % navOrder.length]
          if (next) {
            selectSession(next.id)
          }
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.altKey && (e.key === '\\' || e.key === '|')) {
        // Shift turns the key itself into `|` on most layouts, so the chord is
        // read from either — and `shiftKey` says which of the two it is.
        // A pane chord never fires over a text field, an open overlay, or a view
        // that has taken the pane area's place: the composer's own keys, the
        // palette's, and the settings screen's all come first.
        if (!paletteOpen && !searchOpen && panesVisible && !isEditableTarget(e.target)) {
          e.preventDefault()
          splitActivePane(e.shiftKey ? 'below' : 'right')
        }
      }
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && !e.altKey) {
        const edge = ARROW_EDGES[e.key]
        if (
          edge !== undefined &&
          !paletteOpen &&
          !searchOpen &&
          panesVisible &&
          !isEditableTarget(e.target)
        ) {
          // Focus moves between panes the way the arrow points; the edge of the
          // layout is the end of the road, so nothing happens there.
          const neighbour = focusNeighbour(layout, activePaneOf(layout), edge)
          if (neighbour !== null) {
            e.preventDefault()
            splitLayoutActions.focus(neighbour)
          }
        }
      }
      if (e.key === 'Escape') {
        if (paletteOpen) {
          setPaletteOpen(false)
          return
        }
        if (hubOpen) setHubOpen(false)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [
    setupCovered,
    usageOpen,
    ariaEnabled,
    paletteOpen,
    settingsOpen,
    hubOpen,
    panesVisible,
    tabsVisible,
    navOrder,
    activeSessionId,
    spaceStore.activeSpaceId,
    toggleTerminal,
    selectSession,
    splitActivePane,
    createSpace,
    layout,
  ])

  const sessionStart = useSessionStart({
    defaults,
    sessions,
    captureIntent: captureStartIntent,
    refreshProjects,
    refreshSessions,
    checkSessions: async () => {
      await reloadSessions()
    },
    onStarted: (sessionId, effective, intent) => {
      if (effective !== null) writeDefaults(sessionId, effective)
      if (!intent.select(sessionId)) {
        intent.dispose()
        return
      }
      splitLayoutActions.assign(intent.scope.paneId, sessionId)
      if (intent.wantsFocus) {
        clearTransientInspector()
        setComposerFocusRequest({ sessionId, intent })
      } else intent.dispose()
    },
  })
  const openProjectDraft = useCallback(
    (
      group: RepositoryGroup,
      lead = false,
      initialHostId?: string,
      snapshotDraftId?: string,
      reveal = true,
    ) => {
      if (draftRegistry.error) {
        toast({ tone: 'warning', title: draftRegistry.error })
        return
      }
      const currentSpace = spaceStoreSnapshot().activeSpaceId
      const paneId = activePaneOf(splitLayoutSnapshot())
      // Keep unsent text and attachments when reopening a project draft. A
      // submitted draft keeps its receipt under its original id; choosing a
      // new session must not reopen that submission.
      const holdsWork = (entry: ProjectDraftEntry): boolean =>
        localStorage.getItem(`ari.machines.projectDraft.attempt.v1:${entry.id}`) === null &&
        (readSessionDraftText(`project-draft:${entry.id}`).trim() !== '' ||
          readSessionDraftIntent(`project-draft:${entry.id}`).images.length > 0)
      const existing =
        projectDrafts.find((entry) => entry.id === snapshotDraftId) ??
        [...projectDrafts]
          .reverse()
          .find(
            (entry) =>
              entry.groupId === group.id &&
              entry.spaceId === currentSpace &&
              Boolean(entry.lead) === lead &&
              holdsWork(entry),
          )
      const entry: ProjectDraftEntry = existing
        ? { ...existing, paneId }
        : {
            id: crypto.randomUUID(),
            groupId: group.id,
            group,
            spaceId: currentSpace,
            paneId,
            initialHostId,
            lead,
          }
      // One draft per pane: earlier drafts here are parked.
      // A second owner made the send refuse the pane and fall back to a stale draft.
      // Parked drafts with nothing in them are dropped, so blank ones never pile up.
      const next = [
        ...projectDrafts
          .filter(
            (draft) =>
              draft.id !== entry.id &&
              (!draft.paneId.startsWith('parked:') ||
                holdsWork(draft) ||
                localStorage.getItem(`ari.machines.projectDraft.attempt.v1:${draft.id}`) !== null),
          )
          .map((draft) =>
            draft.spaceId === currentSpace && draft.paneId === paneId
              ? { ...draft, paneId: `parked:${draft.id}` }
              : draft,
          ),
        entry,
      ]
      try {
        writeProjectDrafts(next)
      } catch {
        toast({
          tone: 'warning',
          title: 'Save project drafts before starting. Free browser storage and try again.',
        })
        return
      }
      setProjectDrafts(next)
      if (reveal) {
        landed.current = true // Asked for, so nothing opens over it.
        leaveBotsView()
        leaveCoworkStage()
        setTriageRequest(null)
        closeChiefsPage()
        splitLayoutActions.clear(paneId)
        setNewSessionRequest(null)
        leaveWorkspaceTool()
        setFullPage(null)
        setInspector(null)
      }
      return entry.id
    },
    [projectDrafts, draftRegistry.error, toast, leaveWorkspaceTool],
  )
  /** Moves a draft to another project in place, so what is typed stays where it is. */
  const switchDraftProject = (draftId: string, groupId: string) => {
    const group = isLooseGroup(groupId)
      ? navigation.loose
      : navigation.groups.find((item) => item.id === groupId)
    if (!group) return
    const next = projectDrafts.map((draft) =>
      draft.id === draftId ? { ...draft, group, groupId, initialHostId: undefined } : draft,
    )
    try {
      writeProjectDrafts(next)
    } catch {
      toast({
        tone: 'warning',
        title: 'Could not switch project. Free browser storage and try again.',
      })
      return
    }
    setProjectDrafts(next)
  }
  const resolveSnapshotTarget = useCallback(
    (pinned?: string): string | null => {
      if (setupCovered) return null
      const paneId = activePaneOf(splitLayoutSnapshot())
      const spaceId = spaceStoreSnapshot().activeSpaceId
      if (pinned?.startsWith('project-draft:')) {
        const entry = projectDraftsRef.current.find(
          (draft) => `project-draft:${draft.id}` === pinned,
        )
        if (!entry) return null
        return pinned
      }
      if (pinned) {
        if (
          !(pinned === 'aria' && ariaEnabled) &&
          !navigation.sessions.some((session) => session.id === pinned && !session.archived)
        )
          return null
        return pinned
      }
      if (
        activeSessionId &&
        ((activeSessionId === 'aria' && ariaEnabled) ||
          navigation.sessions.some(
            (session) => session.id === activeSessionId && !session.archived,
          ))
      )
        return activeSessionId
      const draft = projectDraftsRef.current.find(
        (entry) => entry.spaceId === spaceId && entry.paneId === paneId,
      )
      if (draft) return `project-draft:${draft.id}`
      const recent = [...navigation.sessions]
        .filter((session) => !session.archived)
        .sort((a, b) => b.updatedAt - a.updatedAt)[0]
      if (recent) return recent.id
      const group =
        navigation.workGroups.find((entry) => entry.checkouts.some((checkout) => checkout.local)) ??
        navigation.workGroups[0] ??
        navigation.loose
      const id = openProjectDraft(group, false, local?.identity.machineId, undefined, false)
      return id ? `project-draft:${id}` : null
    },
    [
      setupCovered,
      openProjectDraft,
      navigation.sessions,
      navigation.workGroups,
      navigation.loose,
      activeSessionId,
      ariaEnabled,
      local?.identity.machineId,
    ],
  )
  useSnapshots(resolveSnapshotTarget, (message) =>
    toast({ tone: 'warning', title: 'SnapShots', description: message }),
  )
  useEffect(() => {
    if (projectToOpen === null) return
    if (
      projectToOpen.generation !== navigationGeneration.current ||
      projectToOpen.spaceId !== spaceStore.activeSpaceId ||
      projectToOpen.paneId !== activePaneOf(layout) ||
      projectToOpen.sessionId !== activeSessionOf(layout)
    ) {
      setProjectToOpen(null)
      return
    }
    // project.list can win the parallel refresh before repository identity.
    // Freeze the draft group only after the selected local checkout is catalogued.
    if (
      projectToOpen.hostId === 'local' &&
      projectToOpen.read !== true &&
      (!inventoryReady ||
        !local?.catalog.projects.some((project) => project.id === projectToOpen.projectId))
    )
      return
    const group = navigation.groups.find((entry) =>
      entry.checkouts.some(
        (checkout) =>
          checkout.hostId === projectToOpen.hostId &&
          checkout.projectId === projectToOpen.projectId,
      ),
    )
    if (!group) return
    setProjectToOpen(null)
    openProjectDraft(group, false, projectToOpen.hostId)
    // Setup promised a ready composer: the caret waits in the new session,
    // and the finished stage zooms away only once it is there.
    focusComposerWhenReady(onLanded)
  }, [
    projectToOpen,
    navigation.groups,
    openProjectDraft,
    spaceStore.activeSpaceId,
    layout,
    inventoryReady,
    local,
    onLanded,
  ])
  /**
   * Home is a composer. With nothing open, the blank space opens a draft in the
   * project used last, or in none, ready to type into, instead of a page that
   * only links to one.
   */
  const homePane =
    !setupCovered &&
    projectToOpen === null &&
    draftRegistry.error === null &&
    paneCount(layout) === 1 &&
    leaves(layout.root).every(isBlankLeaf) &&
    !projectDrafts.some(
      (draft) =>
        draft.spaceId === spaceStore.activeSpaceId && draft.paneId === activePaneOf(layout),
    )
      ? activePaneOf(layout)
      : null
  const homeOpenedRef = useRef<string | null>(null)
  // Turning Chiefs off closes their page, and a pane that held a chat of theirs starts afresh.
  useEffect(() => {
    if (chiefsOn !== false) return
    setAskedChat(null)
    closeChiefsPage()
    homeOpenedRef.current = null
  }, [chiefsOn])
  useEffect(() => {
    if (askedChat === null || activeSessionId === askedChat) return
    setAskedChat(null)
    homeOpenedRef.current = null
  }, [askedChat, activeSessionId])
  useEffect(() => {
    if (homePane === null || homeOpenedRef.current === homePane) return
    // Until both lists are read, "no projects" and "not read yet" look the same.
    if (!projectsLoaded || !sessionsSettled) return
    const latest = [...navigation.sessions]
      .filter((session) => session.projectId !== TRIAGE_GROUP_ID)
      .sort((a, b) => b.updatedAt - a.updatedAt)[0]
    const recentProject = [...projects].sort((a, b) => b.lastOpenedAt - a.lastOpenedAt)[0]
    const groupOf = (projectId: string | undefined) =>
      navigation.workGroups.find(
        (group) =>
          group.id === projectId ||
          group.checkouts.some((checkout) => checkout.local && checkout.projectId === projectId),
      )
    const group =
      (isLooseGroup(latest?.projectId) ? navigation.loose : groupOf(latest?.projectId)) ??
      groupOf(recentProject?.id) ??
      navigation.workGroups[0] ??
      navigation.loose
    // A group's id settles once its local checkout is catalogued. Remote
    // inventories come and go with every poll, so they are not waited for.
    const settled = group.checkouts.every(
      (checkout) =>
        !checkout.local ||
        isLooseGroup(checkout.projectId) ||
        local?.catalog.projects.some((project) => project.id === checkout.projectId) === true,
    )
    // Read and still not there: open anyway rather than hold the pane empty.
    if (!settled && !inventoryReady) return
    // Once per pane: a refused draft must not retry on every render.
    homeOpenedRef.current = homePane
    openProjectDraft(group, false, undefined, undefined, false)
  }, [
    homePane,
    navigation.sessions,
    navigation.workGroups,
    navigation.loose,
    projects,
    projectsLoaded,
    sessionsSettled,
    local,
    inventoryReady,
    openProjectDraft,
  ])

  const createSession = useCallback(
    (projectId: string, overrides?: Partial<SessionDefaults>) => {
      if (projectId === TRIAGE_GROUP_ID) {
        requestTriage()
        return
      }
      const group = isLooseGroup(projectId)
        ? navigation.loose
        : navigation.groups.find(
            (entry) =>
              entry.id === projectId ||
              entry.checkouts.some(
                (checkout) => checkout.local && checkout.projectId === projectId,
              ),
          )
      if (group) openProjectDraft(group, overrides?.lead, newSessionRequest?.preferredHostId)
      else toast({ tone: 'warning', title: 'Refresh projects before opening this draft.' })
    },
    [
      navigation.groups,
      navigation.loose,
      openProjectDraft,
      newSessionRequest?.preferredHostId,
      toast,
    ],
  )
  startChatRef.current = () => {
    createSession(LOOSE_GROUP_ID)
    focusComposerWhenReady()
  }

  /**
   * Single door for every "new session" affordance. With projects, the popup
   * asks which one to run in, or none. With none there is nothing to ask: a
   * composer opens, ready to type into.
   */
  const beginNewSession = useCallback(
    (anchor: MenuAnchor): void => {
      if (!sessionStart.canStart()) return
      if (navigation.workGroups.length === 0) startChatRef.current()
      else setNewSessionRequest({ anchor })
    },
    [sessionStart.canStart, navigation.workGroups],
  )

  /**
   * Keyboard-invoked new sessions anchor to the sidebar's own button so the
   * rail appears under the control the shortcut stands in for; a collapsed
   * sidebar (no button rendered) falls back to the top of the content area.
   */
  const beginNewSessionFromKeyboard = useCallback((): void => {
    const trigger = document.querySelector<HTMLElement>('[data-new-session-trigger]')
    beginNewSession(trigger ? anchorBelow(trigger) : { x: 24, y: 88 })
  }, [beginNewSession])

  const closeNewSessionMenu = useCallback(() => setNewSessionRequest(null), [])
  newSessionRef.current = beginNewSessionFromKeyboard

  /** Lands on the start page of a project the popup made or opened. */
  const startInNewProject = useCallback(
    (projectId: string, hostId?: string): void => {
      setNewSessionRequest(null)
      openWhenKnown(projectId, hostId)
      refreshProjects()
      void refreshInventory().finally(() =>
        setProjectToOpen((waiting) =>
          waiting?.projectId === projectId ? { ...waiting, read: true } : waiting,
        ),
      )
    },
    [openWhenKnown, refreshProjects, refreshInventory],
  )

  const selectWorkspaceTool = useCallback(
    (id: SidebarNavId | 'overview'): void => {
      if (id === 'usage') {
        openUsage()
        return
      }
      if (remoteActive && (id === 'browser' || id === 'github')) {
        toast({ tone: 'info', title: 'This tool is unavailable for the selected machine.' })
        return
      }
      if (id === 'settings') {
        setWorkspaceDialog('settings')
        setHubOpen(false)
        setFullPage(null)
        setInspector(null)
        return
      }
      if (id === 'github') {
        setHubOpen(true)
        setWorkspaceDialog(null)
        setFullPage(null)
        setInspector(null)
        return
      }
      setWorkspaceDialog(null)
      setHubOpen(false)
      if (id === 'session') {
        setInspector(null)
        setFullPage(null)
        return
      }
      if (id === 'changes' || id === 'source-control') {
        openSourceControl()
        return
      }
      setFullPage(null)
      if (id === 'browser') setBrowserAutoReveal(inspector !== 'browser')
      if (id === 'terminal' && inspector !== 'terminal') connectForTerminal()
      setInspector((prev) => (prev === id ? null : id))
    },
    [openSourceControl, openUsage, remoteActive, toast, inspector, setBrowserAutoReveal],
  )

  const activeSession = sessions.find((s) => s.id === activeSessionId)
  const ariaActive = activeSession !== undefined && isHelmSession(activeSession)
  // Aria's overview belongs to her page and leaves with her. It opens only when
  // asked for: her empty page lists the same work, and the title bar counts it.
  useEffect(() => {
    if (!ariaActive) setInspector((current) => (current === 'overview' ? null : current))
  }, [ariaActive])
  const ariaNote = ariaActive ? ariaSummary(ariaStatus) : null
  /** Whose chat has the stage, when it is a Chief's. Known as soon as the chats are listed. */
  const activeChief =
    (chiefsOn === true && activeSessionId !== null && chiefChats.get(activeSessionId)) || null
  const activeChiefId = activeChief?.id ?? null
  /** How that Chief is doing; null until the Chiefs are read. */
  const activeChiefView = chiefs?.find(({ chief }) => chief.id === activeChiefId) ?? null
  const activeChiefProject =
    activeChiefView?.projectName ??
    projects.find((project) => project.id === activeSession?.projectId)?.name ??
    null
  // A Chief's board comes and goes with its chat, unless the user put it away.
  useEffect(() => {
    if (activeChiefId === null) setInspector((current) => (current === 'chief' ? null : current))
    else if (chiefBoardOpen) setInspector((current) => current ?? 'chief')
  }, [activeChiefId, chiefBoardOpen])
  const openChief = (view: ChiefView | UnreadChief): void => {
    const { id, name, sessionId } = view.chief
    if (sessionId && sessions.some((session) => session.id === sessionId && !session.archived)) {
      selectSession(sessionId)
      return
    }
    if ('projectAvailable' in view && !view.projectAvailable) {
      toast({
        tone: 'warning',
        title: `${name}’s project folder is missing`,
        description: 'Its chat can open again once the folder is back.',
      })
      openChiefsPage({ kind: 'edit', chiefId: id })
      return
    }
    // The chat was archived or deleted; asking for the Chief opens it again.
    void rpc
      .invoke('chiefs.get', { chiefId: id })
      .then((next) => {
        upsertChief(next)
        if (next.chief.sessionId) openStartedSession(next.chief.sessionId)
      })
      .catch((error: unknown) => {
        log.warn('chief chat could not be opened', error)
        toast({ tone: 'danger', title: `Couldn’t open ${name}’s chat` })
      })
  }
  /** Chiefs turned off that wait for the user: the one thing that still shows of them. */
  const hiddenAsking = useMemo(
    () =>
      chiefsOn === false
        ? listedSessions.flatMap(({ id, chief, archived }) => {
            const phase = activityOf(id)?.phase
            const asking = phase === undefined ? chief?.waiting === true : phase === 'paused'
            return chief && !archived && asking ? [{ id, name: chief.name }] : []
          })
        : [],
    [chiefsOn, listedSessions, activityOf],
  )
  /** The projects a Chief can be put on, each with what the user already chose for it. */
  const chiefProjects = useMemo<ChiefProject[]>(() => {
    if (chiefsPage === null) return []
    return openProjects
      .filter((project) => project.status === 'ok')
      .map((project) => {
        const group = navigation.groups.find((entry) =>
          entry.checkouts.some((checkout) => checkout.local && checkout.projectId === project.id),
        )
        const used = group ? readProjectModels(group.id) : null
        const last = used?.models[used.driverKind]
        const saved =
          used && last
            ? { driverKind: used.driverKind, modelId: last.modelId, effort: last.effort }
            : (project.defaultAgent ?? remembered)
        return {
          id: project.id,
          name: project.name,
          saved: saved && {
            driverKind: saved.driverKind,
            modelId: saved.modelId,
            effort: saved.effort,
          },
          leads: sessions
            .filter(
              (session) =>
                session.projectId === project.id &&
                session.lead === true &&
                !session.parentSessionId &&
                !session.archived,
            )
            .flatMap(({ id, title, driverKind, modelId, effort }) =>
              driverKind
                ? [
                    {
                      id,
                      title,
                      brain: { driverKind, modelId: modelId ?? null, effort: effort ?? null },
                    },
                  ]
                : [],
            ),
        }
      })
  }, [chiefsPage, openProjects, navigation.groups, sessions, remembered])
  const chiefProjectId = ((): string | null => {
    const near =
      (chiefsPage?.kind === 'new' ? chiefsPage.projectId : undefined) ?? activeSession?.projectId
    if (chiefProjects.some((project) => project.id === near)) return near ?? null
    return chiefProjects.length === 1 ? chiefProjects[0]!.id : null
  })()
  const editedChief =
    chiefsPage?.kind === 'edit'
      ? (chiefs?.find(({ chief }) => chief.id === chiefsPage.chiefId) ?? null)
      : null
  const ariaDesk = useMemo(() => {
    const items = ariaDeskItems(sessions, activityOf, attentionCountOf)
    const finished = items.filter((item) => item.state === 'done').length
    return {
      heading: ariaHeadline(ariaStatus, finished),
      list:
        items.length > 0 ? (
          <AriaDesk
            items={items}
            projectNameOf={(projectId) =>
              isLooseGroup(projectId)
                ? LOOSE_GROUP_NAME
                : (projects.find((project) => project.id === projectId)?.name ?? null)
            }
            onOpen={selectSession}
            onShowAll={() => setInspector('overview')}
          />
        ) : undefined,
    }
  }, [sessions, activityOf, attentionCountOf, ariaStatus, projects, selectSession])
  // The usage chip names the driver of whichever session is active, which in a
  // split is the focused pane's — not the shell's seed for new sessions.
  const activeDriverKind =
    activeSessionId === null ? defaults.driverKind : defaultsFor(activeSessionId).driverKind
  // A draft in the active pane names its project where a session's would be.
  const activeDraftGroup = [...projectDrafts]
    .reverse()
    .find(
      (draft) =>
        draft.spaceId === spaceStore.activeSpaceId && draft.paneId === activePaneOf(layout),
    )?.group
  /** What the tools beside an empty composer act on. A draft with no project has nothing to show. */
  const homeProject =
    activeDraftGroup === undefined
      ? projects[0]
      : projects.find((project) =>
          activeDraftGroup.checkouts.some(
            (checkout) => checkout.local && checkout.projectId === project.id,
          ),
        )
  // The explorer roots at the active session's project, or the draft's, falling
  // back to the first registered project so the pane is never dead on arrival.
  const activeProjectPath = remoteActive
    ? '.'
    : activeSessionId !== null
      ? sessionWorkspace?.id === activeSessionId
        ? sessionWorkspace.path
        : null
      : (homeProject?.path ?? null)
  // Capability scope matching activeProjectPath above: a session workspace
  // resolves by session id, a project folder by project id. The explorer
  // sends this scope plus relative paths only — absolute paths never cross
  // IPC for fs.* calls.
  // Memoized on its ids: the explorer and content search reload whenever the
  // scope changes identity, so a fresh object per render would reset them on
  // every shell update (the file tree kept re-listing and closed open files).
  const activeScopeProjectId = activeSession?.projectId ?? homeProject?.id
  const activeWorkspaceReady = activeSessionId !== null && sessionWorkspace?.id === activeSessionId
  // Keyed on ids, so the file explorer does not reload on every render.
  const remoteSessionId = remoteActive ? activeSessionScope?.sessionId : undefined
  const activeScope = useMemo(
    () =>
      remoteSessionId !== undefined
        ? { sessionId: remoteSessionId }
        : activeSessionId !== null
          ? activeWorkspaceReady
            ? { sessionId: activeSessionId }
            : null
          : activeScopeProjectId !== undefined
            ? { projectId: activeScopeProjectId }
            : null,
    [remoteSessionId, activeSessionId, activeWorkspaceReady, activeScopeProjectId],
  )
  const changesSessionId = changesContext ? (changesContext.sessionId ?? null) : activeSessionId
  const changesClientScope = changesContext
    ? changesContext.sessionId
      ? parseSessionViewKey(changesContext.sessionId)
      : null
    : activeSessionScope
  const changesWireSessionId = changesClientScope?.sessionId ?? changesSessionId
  const changesProjectId =
    changesContext?.projectId ??
    activeSession?.projectId ??
    (activeDraftGroup ? homeProject?.id : null) ??
    null
  const changesScope = changesContext
    ? changesContext.sessionId
      ? changesClientScope
        ? { sessionId: changesClientScope.sessionId }
        : null
      : { projectId: changesContext.projectId }
    : activeScope
  const sourceControlScope =
    inspector === 'changes' || fullPage === 'changes' || fullPage === 'source-control'
      ? changesScope
      : activeScope
  useAppNavigation({
    userIntent: () => {
      navigationGeneration.current++
    },
    intent: () =>
      JSON.stringify([
        layout,
        spaceStore.activeSpaceId,
        workspaceDialog,
        hubOpen,
        galleryOpen,
        fullPage,
        inspector,
        setupCovered,
        navigationGeneration.current,
      ]),
    prepare: async (target) => {
      if (setupCovered) return false
      if (target.view === 'settings') return true
      const next = await reloadSessions()
      if (target.view === 'session' || target.view === 'aria' || target.sessionId !== undefined) {
        const session = next.find((session) => session.id === target.sessionId && !session.archived)
        if (
          !session ||
          (!ariaEnabled && isHelmSession(session)) ||
          (chiefsOn === false && session.chief !== undefined) ||
          (target.view === 'aria' && !isHelmSession(session)) ||
          (target.view === 'changes' && session.projectId !== target.projectId)
        )
          return false
      }
      if (target.view === 'changes') {
        const list = await rpc.invoke('project.list')
        const project = list.find((project) => project.id === target.projectId)
        return project !== undefined && project.status === 'ok'
      }
      return true
    },
    apply: (target) => {
      navigationGeneration.current += 1
      setGalleryOpen(false)
      if (target.view === 'session' || target.view === 'aria')
        selectSessionRef.current(target.sessionId)
      else if (target.view === 'settings') {
        setHubOpen(false)
        setWorkspaceDialog('settings')
      } else openSourceControl('changes', target)
    },
    observe: (target) => {
      if (setupCovered || galleryOpen || hubOpen) return undefined
      if (target.view === 'session' || target.view === 'aria')
        return workspaceDialog === null &&
          fullPage === null &&
          activeSessionId === target.sessionId &&
          sessions.some((session) => session.id === target.sessionId && !session.archived)
          ? { target, mode: 'chat' }
          : undefined
      if (target.view === 'settings') return settingsOpen ? { target, mode: 'settings' } : undefined
      if (workspaceDialog !== null || JSON.stringify(changesContext) !== JSON.stringify(target))
        return undefined
      return fullPage === 'changes'
        ? { target, mode: 'page' }
        : inspector === 'changes'
          ? { target, mode: 'sidebar' }
          : undefined
    },
  })
  const terminalProject = activeDraftGroup
    ? homeProject
    : (openProjects.find((project) => project.status === 'ok') ??
      projects.find((project) => project.status === 'ok'))
  // Wait for the project list before falling back to the local home directory.
  const defaultTerminalRoot = projectsLoaded ? (terminalProject?.path ?? null) : undefined
  const shellRoot =
    remoteActive || activeSessionId === null
      ? defaultTerminalRoot
      : shellRootFor(activeSession, activeProjectPath, projects)
  const localProjectIdFor = (groupId: string): string | null => {
    const group = navigation.groups.find((entry) => entry.id === groupId)
    if (!group) return projects.some((project) => project.id === groupId) ? groupId : null
    const local = group.checkouts.filter((checkout) => checkout.local)
    return local.length === 1 ? local[0]!.projectId : null
  }
  const terminalDock = useSyncExternalStore(subscribeTerminalDock, terminalDockState)
  const finishProjectDraft = (entry: ProjectDraftEntry, scope: SessionScope) => {
    const key = sessionViewKey(scope)
    setCreatedSessionKeys((old) => new Set(old).add(key))
    const owner = projectDraftsRef.current.find((draft) => draft.id === entry.id)
    const stillOwnsPane =
      owner?.paneId === entry.paneId &&
      owner.spaceId === entry.spaceId &&
      !projectDraftsRef.current.some(
        (draft) =>
          draft.id !== entry.id && draft.spaceId === entry.spaceId && draft.paneId === entry.paneId,
      )
    spaceActions.update((store) => ({
      ...store,
      spaces: store.spaces.map((space) =>
        stillOwnsPane &&
        space.id === entry.spaceId &&
        leaves(space.layout.root).find((pane) => pane.paneId === entry.paneId)?.sessionId === null
          ? { ...space, layout: assignSession(space.layout, entry.paneId, key) }
          : space,
      ),
    }))
    const next = projectDraftsRef.current.filter((draft) => draft.id !== entry.id)
    try {
      writeProjectDrafts(next)
      setProjectDrafts(next)
    } catch {
      /* Retain the original draft metadata if storage refused. */
    }
    deleteSessionDraftText(`project-draft:${entry.id}`)
    deleteSessionDraftIntent(`project-draft:${entry.id}`)
    refreshSessions()
    void refreshInventory()
  }
  const renderProjectDraft = (spaceId: string, paneId: string) => {
    const entry = [...projectDrafts]
      .reverse()
      .find((draft) => draft.spaceId === spaceId && draft.paneId === paneId)
    if (!entry) return undefined
    return (
      <ProjectDraftPane
        // Moving to another project starts its choices over; the text is kept by draft id.
        key={`${entry.id}:${entry.groupId}`}
        entry={entry}
        projectChoices={[navigation.loose, ...navigation.workGroups]}
        onNewProject={() => setNewProject({})}
        onSetUpAgent={onOpenSetup}
        empty={entry.group.checkouts.some((checkout) => madeProjects.has(checkout.projectId))}
        onSwitchProject={(groupId) => switchDraftProject(entry.id, groupId)}
        recents={listedBesideChiefs
          .filter((session) => session.projectId === entry.groupId && !session.archived)
          .filter((session) => !session.parentSessionId)
          .sort((a, b) => b.updatedAt - a.updatedAt)
          .slice(0, 3)}
        onOpenRecent={selectSession}
        remembered={remembered}
        setup={onboardingOutcome}
        projects={projects}
        defaults={defaults}
        createLocal={sessionStart.createDraft}
        onCreated={(scope, seed, pick) => {
          if (pick) writeDefaults(sessionViewKey(scope), pick)
          if (seed) setDraftHandoff({ entry, scope, seed })
          else finishProjectDraft(entry, scope)
        }}
      />
    )
  }
  // Every space's panes, not only the one on screen: a terminal hosted in
  // another space must not also appear as a rail tab that can close it.
  const paneTerminalIds = useMemo(
    () => new Set(spaceStore.spaces.flatMap((space) => terminalIdsInPanes(space.layout))),
    [spaceStore.spaces],
  )
  const canOpenTerminalInPane = (paneId: string): boolean => {
    const key = terminalContextSessionOf(spaceStore, paneId)
    if (key === null) return defaultTerminalRoot !== undefined
    const scope = parseSessionViewKey(key)
    return (
      scope !== null &&
      (scope.kind === 'local' ||
        machines.find((machine) => machine.id === scope.machineId)?.allowTerminal === true ||
        // Only a connected machine says whether it allows one.
        machines.find((machine) => machine.id === scope.machineId)?.status === 'offline') &&
      createSessionClient(scope).capabilityReason('terminal.create', true) === null
    )
  }
  const openTerminalInPane = useCallback(
    (paneId: string) => {
      const store = spaceStoreSnapshot()
      const origin = store.spaces.find((space) =>
        leaves(space.layout.root).some((pane) => pane.paneId === paneId && isBlankLeaf(pane)),
      )
      if (origin === undefined) return
      const key = terminalContextSessionOf(store, paneId)
      const scope = key === null ? null : parseSessionViewKey(key)
      if (key !== null && scope === null) return
      const client = scope === null ? null : createSessionClient(scope)
      const reason = client?.capabilityReason('terminal.create', true)
      if (reason) {
        toast({ tone: 'info', title: reason })
        return
      }
      void (async () => {
        try {
          await client?.reconnect()
          let cwd = defaultTerminalRoot
          if (scope?.kind === 'remote') cwd = '.'
          if (scope?.kind === 'local') {
            const session = sessions.find((entry) => entry.id === scope.sessionId)
            cwd =
              session?.projectId === UNFILED_GROUP_ID
                ? null
                : (await rpc.invoke('session.workspace', { sessionId: scope.sessionId })).path
          }
          if (cwd === undefined || client?.capabilityReason('terminal.create')) return
          // A late workspace result cannot replace a different pane or follow focus to another host.
          const current = spaceStoreSnapshot()
          const space = current.spaces.find((space) => space.id === origin.id)
          const pane = space ? findLeaf(space.layout.root, paneId) : null
          if (
            pane === null ||
            !isBlankLeaf(pane) ||
            terminalContextSessionOf(current, paneId) !== key
          )
            return
          const id = openTerminalTab({
            title: 'Ari Terminal',
            cwd,
            ...(scope?.kind === 'remote' ? { owner: scope } : {}),
          })
          spaceActions.update((store) => ({
            ...store,
            spaces: store.spaces.map((space) =>
              space.id === origin.id
                ? { ...space, layout: assignTerminal(space.layout, paneId, id) }
                : space,
            ),
          }))
        } catch (error) {
          toast({
            tone: 'danger',
            title: 'Could not open the terminal',
            description: error instanceof Error ? error.message : String(error),
          })
        }
      })()
    },
    [defaultTerminalRoot, sessions, toast],
  )

  if (galleryOpen) {
    return (
      <div className="ari-wallpaper-pane flex h-full flex-col bg-surface-0">
        <header
          className="flex h-[var(--ari-titlebar-height)] shrink-0 items-center gap-2 pl-4 text-sm"
          style={{ WebkitAppRegion: 'drag' } as React.CSSProperties}
        >
          <span className="text-fg-subtle">Ari</span>
          <span className="text-fg-subtle opacity-50">/</span>
          <span className="font-medium text-fg">Component gallery</span>
          <div className="flex-1" />
          <button
            type="button"
            onClick={() => setGalleryOpen(false)}
            className={`${outlineButton} mr-[150px]`}
            style={{ WebkitAppRegion: 'no-drag' } as React.CSSProperties}
          >
            Back to workspace
          </button>
        </header>
        <div className="ari-stage mx-[var(--ari-frame-gap)] mb-[var(--ari-frame-gap)] min-h-0 flex-1">
          <GalleryView />
        </div>
      </div>
    )
  }

  const activeTool = workspaceDialog ?? (hubOpen ? 'github' : (fullPage ?? inspector))
  const activeDraftLabel =
    activeDraftGroup && !isLooseGroup(activeDraftGroup.id)
      ? `${activeDraftGroup.name}${activeDraftGroup.label ? ` · ${activeDraftGroup.label}` : ''}`
      : undefined

  // Bots and Team take the whole stage; the spaces wait behind them.
  const spaceStripShown =
    coworkChrome.tabs.length > 0 || (!placeShown && spaceStore.spaces.length > 1)
  /** Whether the stage has a side panel at all: a page without one shows no toggle. */
  const panelAvailable = workspaceToolOpen
    ? false
    : teamShown
      ? coworkChrome.route.kind === 'thread'
      : botsShown
        ? botsChrome.route.kind === 'chat' || botsChrome.route.kind === 'team'
        : !triageShown && !chiefShown
  const togglePanel = !panelAvailable
    ? undefined
    : () => {
        // In a team thread the toggle is for the thread's own panel.
        if (teamShown) {
          toggleCoworkPanel()
          return
        }
        // In a bot's or a team's chat the toggle is for that chat's own panel.
        if (botsShown) {
          toggleBotsPanel()
          return
        }
        if (inspector !== null) {
          if (inspector === 'browser') setBrowserAutoReveal(false)
          if (inspector === 'chief') setChiefBoardOpen(false)
          setInspector(null)
          return
        }
        const last = lastPanelRef.current
        const next: InspectorId = activeChief
          ? 'chief'
          : last === 'overview'
            ? ariaActive
              ? 'overview'
              : 'changes'
            : last === 'chief' ||
                (last === 'browser' && remoteActive) ||
                (last === 'preview' && !sharedFile)
              ? 'changes'
              : last
        if (next === 'chief') setChiefBoardOpen(true)
        leaveWorkspaceTool()
        setFullPage(null)
        if (next === 'changes') setSourceControlTab('changes')
        if (next === 'browser') setBrowserAutoReveal(true)
        if (next === 'terminal') connectForTerminal()
        setInspector(next)
      }
  togglePanelRef.current = togglePanel
  /** An unnamed space is called after what it holds: its session, or its draft's project. */
  const spaceTitle = (space: (typeof spaceStore.spaces)[number]): string => {
    if (!/^Space \d+$/.test(space.name)) return space.name
    const session = navigation.sessions.find((row) => row.id === activeSessionOf(space.layout))
    if (session) return isHelmSession(session) ? 'Aria' : session.title
    const draft = projectDrafts.find(
      (entry) => entry.spaceId === space.id && entry.paneId === activePaneOf(space.layout),
    )
    if (!draft) return space.name
    return isLooseGroup(draft.groupId) ? 'New chat' : `New in ${draft.group.name}`
  }

  return (
    <div className="ari-wallpaper-pane flex h-full flex-col bg-surface-0">
      <ScopedTitlebar
        onNewSpace={spaceStripShown || workspaceToolOpen || placeShown ? undefined : createSpace}
        sessionLabel={
          // The space strip under the titlebar already names it.
          spaceStripShown ||
          ariaActive ||
          activeChief !== null ||
          workspaceToolOpen ||
          placeShown ||
          activeSessionId === null ||
          (chiefsOn === undefined && chiefChats.has(activeSessionId))
            ? undefined
            : navigation.sessions.find((session) => session.id === activeSessionId)?.title
        }
        scope={
          inspector === 'changes' || fullPage === 'changes' || fullPage === 'source-control'
            ? changesClientScope
            : activeSessionScope
        }
        // With nothing open the tools fall back to a project; the header must not offer to commit it.
        gitScope={activeSessionId === null && !activeDraftGroup ? null : sourceControlScope}
        hideGit={workspaceToolOpen || placeShown}
        onReview={() => openSourceControl('changes')}
        onRequests={() => openSourceControl('requests')}
        place={
          workspaceToolOpen
            ? undefined
            : botsShown
              ? botsCrumbs(botsChrome)
              : teamShown
                ? coworkCrumbs(coworkChrome)
                : triageShown
                  ? ['Ari Triage']
                  : chiefShown
                    ? [editedChief ? `Edit ${editedChief.chief.name}` : 'New Chief']
                    : ariaActive
                      ? ['Aria']
                      : activeChief
                        ? [activeChief.name]
                        : undefined
        }
        placeNote={
          ariaNote !== null && !workspaceToolOpen && !placeShown
            ? {
                text: ariaNote,
                attention: ariaStatus.attention > 0,
                onOpen: () => setInspector('overview'),
              }
            : activeChief !== null && !workspaceToolOpen && !placeShown
              ? {
                  text: chiefOf(activeChiefProject),
                  attention: false,
                  onOpen: () => {
                    setChiefBoardOpen(true)
                    setInspector('chief')
                  },
                }
              : undefined
        }
        panelOpen={
          botsShown ? botsChrome.panelOpen : teamShown ? coworkChrome.panelOpen : inspector !== null
        }
        openPanelHint={botsShown || teamShown ? 'Open panel' : undefined}
        onTogglePanel={togglePanel}
        leading={
          // The hub brings a list of its own where the sidebar was.
          workspaceToolOpen ? (
            <SidebarHeader />
          ) : sidebarOpen ? (
            <SidebarHeader
              onSearch={() => sidebarSearchRef.current?.focus()}
              onCollapse={toggleSidebar}
            />
          ) : undefined
        }
        leadingWidth={sidebar.width}
        usage={
          // Ari Core talks to an endpoint of yours: there is no plan to run out of.
          remoteActive || activeDriverKind === 'ari-core' ? undefined : (
            <ProviderUsagePill sessionId={activeSessionId} kind={activeDriverKind} />
          )
        }
        onExpandSidebar={sidebarOpen || workspaceToolOpen ? undefined : toggleSidebar}
        teamThread={
          activeSessionThread && !placeShown && !workspaceToolOpen
            ? {
                title:
                  coworkChrome.snapshots[activeSessionThread.teamId]?.threads.find(
                    (thread) => thread.id === activeSessionThread.threadId,
                  )?.title ?? 'Team thread',
                onOpen: () =>
                  openCoworkThread(activeSessionThread.teamId, activeSessionThread.threadId, true),
              }
            : undefined
        }
        projectLabel={
          // Aria's page names her itself, and so does a Chief's; a workspace tool fills the window.
          ariaActive || activeChief !== null || workspaceToolOpen || placeShown
            ? undefined
            : (navigation.sidebarProjects.find(
                (group) =>
                  group.id ===
                  navigation.sessions.find((session) => session.id === activeSessionId)?.projectId,
              )?.name ?? activeDraftLabel)
        }
      />
      {/* The workspace stays visible and mounted beneath these dialogs. */}
      <SettingsDialog
        // Setup covers the whole window; settings waits underneath until it is done.
        open={settingsOpen && !setupCovered}
        onOpenChange={(open) => setWorkspaceDialog(open ? 'settings' : null)}
        section={settingsSection}
        onSectionChange={setSettingsSection}
        onOpenMachine={(machineId) => {
          setWorkspaceDialog(null)
          setHubOpen(false)
          setNewSessionRequest({ anchor: { x: 24, y: 88 }, preferredHostId: machineId })
        }}
        onOpenSetup={onOpenSetup}
        workspacePath={sessionWorkspace?.path ?? null}
        onOpenTerminal={() => {
          setTerminalDockOverride({ sessionKey: activeSessionId, scope: LOCAL_TERMINAL_SCOPE })
          setWorkspaceDialog(null)
          setFullPage(null)
          setInspector('terminal')
        }}
      />
      <UsageDialog
        open={usageOpen && !setupCovered}
        onOpenChange={(open) => setWorkspaceDialog(open ? 'usage' : null)}
      />
      {/* The hub covers the workspace rather than replacing it: the sidebar,
          sessions and terminals stay mounted underneath. */}
      {hubOpen ? (
        <HubWorkspace
          projects={projects}
          initialProjectId={activeSession?.projectId ?? projects[0]?.id ?? null}
          onBack={() => setHubOpen(false)}
          sidebarWidth={sidebar.width}
        />
      ) : null}
      <div
        className={`${workspaceToolOpen ? 'hidden' : 'flex'} relative min-h-0 flex-1`}
        hidden={workspaceToolOpen}
        inert={workspaceToolOpen}
        onFocusCapture={(event) => {
          lastWorkspaceFocusRef.current = event.target
        }}
      >
        <AnimatePresence initial={false}>
          {sidebarOpen ? (
            <motion.aside
              data-ari-part="sidebar"
              key="sidebar"
              initial={{ width: 0, opacity: 0 }}
              animate={{ width: sidebar.width, opacity: 1 }}
              exit={{ width: 0, opacity: 0 }}
              transition={sidebar.dragging || reducedMotion ? { duration: 0 } : transitions.sidebar}
              className="ari-sidebar-motion ari-workspace-sidebar flex shrink-0 flex-col overflow-hidden pt-1"
              style={{ '--ari-sidebar-motion-width': `${sidebar.width}px` } as React.CSSProperties}
            >
              {ariaEnabled && (
                <AriaRow
                  selected={ariaActive && !placeShown}
                  activity={ariaStatus}
                  onOpen={() => openAria()}
                  onNewChat={() => openAria(true)}
                />
              )}
              <WidgetSlot slot="sidebar-top" className="shrink-0" />
              <SessionsUnderProjects
                sessions={sidebarSessions}
                projects={navigation.sidebarProjects}
                knownProjectNames={navigation.sidebarProjects}
                searchInputRef={sidebarSearchRef}
                searchQuery={sidebarQuery}
                onSearchQueryChange={setSidebarQuery}
                onNewSession={beginNewSession}
                onOpenProject={() => setNewProject({})}
                onNewSessionInProject={(projectId) => createSession(projectId)}
                onRenameProject={(groupId) => {
                  const id = localProjectIdFor(groupId)
                  const project = projects.find((entry) => entry.id === id)
                  if (project) setRenaming({ id: project.id, name: project.name })
                }}
                onImportSessions={(groupId) => {
                  const id = localProjectIdFor(groupId)
                  if (id) setImportProjectId(id)
                }}
                editorLabel={editors[0]?.label}
                onOpenInEditor={(groupId) => {
                  const projectId = localProjectIdFor(groupId)
                  if (projectId && editors[0]) openEditor({ projectId }, editors[0])
                }}
                onWorktreeSetup={(groupId) => setSetupProjectId(localProjectIdFor(groupId))}
                onRevealProject={(groupId) => {
                  const projectId = localProjectIdFor(groupId)
                  if (!projectId) return
                  const path = projects.find((p) => p.id === projectId)?.path
                  if (path === undefined) return
                  void rpc
                    .invoke('shell.revealPath', { path })
                    .catch((error: unknown) => log.warn('rpc call failed', error))
                }}
                onCloseProject={(groupId) => {
                  const projectId = localProjectIdFor(groupId)
                  if (!projectId) return
                  void rpc
                    .invoke('project.close', { id: projectId })
                    .then(refreshProjects)
                    .catch((error: unknown) => log.warn('rpc call failed', error))
                }}
                onRemoveProject={(groupId) => {
                  const projectId = localProjectIdFor(groupId)
                  if (!projectId) return
                  void rpc
                    .invoke('project.remove', { id: projectId })
                    .then(refreshProjects)
                    .catch((error: unknown) => log.warn('rpc call failed', error))
                }}
                onReorderProject={(groupId, beforeGroupId) => {
                  const id = localProjectIdFor(groupId)
                  const before = beforeGroupId ? localProjectIdFor(beforeGroupId) : null
                  if (id) moveProject(id, before)
                }}
                onMoveProject={(groupId, delta) => {
                  const projectId = localProjectIdFor(groupId)
                  if (!projectId) return
                  const move = projectMoveForDelta(
                    openProjects.map((p) => p.id),
                    projectId,
                    delta,
                  )
                  if (move) moveProject(move.id, move.beforeId)
                }}
                onLocateProject={(groupId) => {
                  const id = localProjectIdFor(groupId)
                  if (id) locateProject(id)
                }}
                chiefChats={chiefChats}
                hiddenAsking={hiddenAsking}
                onOpenChief={
                  chiefsOn
                    ? (view) => {
                        openChief(view)
                        tuckSidebar()
                      }
                    : undefined
                }
                activeSessionId={teamShown || triageShown || chiefShown ? null : activeSessionId}
                startedByAria={wasStartedByAria}
                activityOf={activityOf}
                hostOf={hostOf}
                onSelect={(id) => {
                  selectSession(id)
                  tuckSidebar()
                }}
                onOpenInSplit={splitLayoutActions.openInSplit}
                onRename={(id, title) => patchSessions([id], { title })}
                onDelete={(id) => {
                  const dropped = new Set([id, ...descendantIds(navigation.sessions, id)])
                  const archived = navigation.sessions.some(
                    (session) => session.id === id && session.archived,
                  )
                  const showRemaining = archived ? hidePendingDeletion(dropped) : undefined
                  void destroyScopedSession(id)
                    .then(() => confirmDeletedSessions(dropped))
                    .catch((error: unknown) => {
                      log.warn('session deletion failed', error)
                      toast({ tone: 'danger', title: 'Couldn’t delete the session' })
                    })
                    .finally(() => {
                      showRemaining?.()
                      refreshSessions()
                    })
                }}
                onTogglePin={(id, pinned) => patchSessions([id], { pinned })}
                onToggleArchive={(id, archived) => patchSessions([id], { archived })}
                onArchiveMany={(ids) => patchSessions(ids, { archived: true })}
                emptyingArchive={emptyingArchive}
                onEmptyArchive={(ids) => {
                  if (archiveDeletion.current) return
                  const sessionIds = ids.filter((id) => navigation.scopes.get(id)?.kind === 'local')
                  if (sessionIds.length === 0) return
                  archiveDeletion.current = true
                  setEmptyingArchive(true)
                  const showRemaining = hidePendingDeletion(new Set(sessionIds))
                  void (async () => {
                    try {
                      const { deletedIds } = await rpc.invoke('session.emptyArchive', {
                        sessionIds,
                      })
                      const deleted = new Set(deletedIds)
                      confirmDeletedSessions(deleted)
                      const kept = sessionIds.length - deleted.size
                      if (kept > 0)
                        toast({
                          tone: 'warning',
                          title: `${kept} archived session${kept === 1 ? '' : 's'} kept`,
                          description:
                            'Some sessions could not be deleted or still have children outside the archive.',
                        })
                    } catch (error) {
                      log.warn('empty archive failed', error)
                      toast({ tone: 'danger', title: 'Couldn’t empty the archive' })
                    } finally {
                      showRemaining()
                      archiveDeletion.current = false
                      setEmptyingArchive(false)
                      refreshSessions()
                      void refreshInventory()
                    }
                  })()
                }}
                onDeleteMany={(ids) => {
                  void (async () => {
                    for (const id of ids) {
                      try {
                        await destroyScopedSession(id)
                        confirmDeletedSessions(
                          new Set([id, ...descendantIds(navigation.sessions, id)]),
                        )
                      } catch (error: unknown) {
                        log.warn('rpc call failed', error)
                      }
                    }
                    refreshSessions()
                  })()
                }}
              />
              <WidgetSlot slot="sidebar-bottom" className="max-h-[45%] shrink-0 overflow-y-auto" />
              <SidebarFooter activeTool={activeTool} onSelectTool={selectWorkspaceTool} />
            </motion.aside>
          ) : null}
        </AnimatePresence>

        {sidebarOpen ? (
          <div
            ref={sidebarScrimRef}
            aria-hidden
            className="ari-sidebar-scrim"
            onClick={toggleSidebar}
          />
        ) : null}
        {sidebarOpen ? (
          <div
            role="separator"
            aria-label="Resize sidebar"
            aria-orientation="vertical"
            aria-valuenow={sidebar.width}
            aria-valuemin={SIDEBAR_WIDTH_BOUNDS.min}
            aria-valuemax={SIDEBAR_WIDTH_BOUNDS.max}
            tabIndex={0}
            title="Drag to resize · double-click to reset"
            {...sidebar.handleProps}
            data-dragging={sidebar.dragging ? '' : undefined}
            className="ari-sidebar-resize ari-sidebar-edge -mx-1 w-2 shrink-0 cursor-col-resize focus-visible:outline-none"
          />
        ) : null}

        <main
          className={`flex min-w-0 flex-1 flex-col bg-bg ${sidebarOpen ? 'ari-stage-edge' : ''}`}
        >
          {/* Spaces hold sessions; team threads kept as tabs follow them. A lone
              space has nothing to be told apart from, so it takes no row. */}
          {!spaceStripShown ? null : (
            <SpaceTabs
              titleOf={spaceTitle}
              spaces={spaceStore.spaces}
              activeSpaceId={teamShown ? '' : spaceStore.activeSpaceId}
              extra={<CoworkTabs shown={teamShown} />}
              hasExtra={coworkChrome.tabs.length > 0}
              statusOf={(space) => spaceStatus(space, (id) => activityOf(id)?.phase)}
              onSelect={(id) => {
                if (teamShown) leaveBotsView()
                leaveCoworkStage()
                spaceActions.select(id)
              }}
              onCreate={() => {
                if (teamShown) leaveBotsView()
                leaveCoworkStage()
                createSpace()
              }}
              onClose={spaceActions.close}
              onRename={spaceActions.rename}
              onReorder={spaceActions.move}
              canCreate={spaceStore.spaces.length < MAX_SPACES}
            />
          )}
          {fullPage !== null ? (
            <div
              key={fullPage}
              id="space-panel"
              role="tabpanel"
              aria-labelledby={`space-tab-${spaceStore.activeSpaceId}`}
              className="ari-stage ari-enter-rise min-h-0 flex-1"
            >
              {fullPage === 'changes' || fullPage === 'source-control' ? (
                <ErrorBoundary label="Changes">
                  <SessionClientProvider
                    scope={changesClientScope ?? { kind: 'local', sessionId: '' }}
                  >
                    <ChangesView
                      initialTab={sourceControlTab}
                      onTabChange={setSourceControlTab}
                      onDock={() => {
                        setFullPage(null)
                        setInspector('changes')
                      }}
                      onClose={() => setFullPage(null)}
                      sessionId={changesWireSessionId}
                      projectId={changesClientScope?.kind === 'remote' ? null : changesProjectId}
                      onRange={
                        activeSessionId && changesSessionId === activeSessionId
                          ? attachReviewRange
                          : undefined
                      }
                      onCheckedOut={(path) =>
                        openCheckedOutWorktree(path, {
                          open: (folder) => rpc.invoke('project.open', { path: folder }),
                          refreshProjects,
                          startSession: (projectId) => {
                            setFullPage(null)
                            createSession(projectId)
                          },
                        })
                      }
                    />
                  </SessionClientProvider>
                </ErrorBoundary>
              ) : null}
            </div>
          ) : null}
          {botsShown ? (
            <ErrorBoundary label="Bots">
              <BotsSpace
                projectNameOf={(projectId) =>
                  isLooseGroup(projectId)
                    ? LOOSE_GROUP_NAME
                    : (projects.find((project) => project.id === projectId)?.name ?? null)
                }
                onOpenSession={openStartedSession}
              />
            </ErrorBoundary>
          ) : null}
          {teamShown ? (
            <ErrorBoundary label="Team">
              <CoworkSpace />
            </ErrorBoundary>
          ) : null}
          {triageShown ? (
            <ErrorBoundary label="Ari Triage">
              <TriageStart
                key={triageRequest.nonce}
                description={triageRequest.description}
                defaults={triageRequest.agent ?? defaults}
                isKnownSession={(id) =>
                  navigation.sessions.some((session) => session.id === id && !session.archived)
                }
                onOpenSession={openStartedSession}
              />
            </ErrorBoundary>
          ) : null}
          {chiefShown && chiefs !== null && projectsLoaded ? (
            <ErrorBoundary label="Chiefs">
              <ChiefForm
                key={editedChief?.chief.id ?? 'new'}
                chiefs={chiefs}
                view={editedChief}
                projects={chiefProjects}
                initialProjectId={chiefProjectId}
                onOpenProject={() => setNewProject({})}
                onOpenChief={openChief}
                onSaved={(saved) => {
                  if (editedChief) openChief(saved)
                  else if (saved.chief.sessionId) openStartedSession(saved.chief.sessionId)
                  if (editedChief) closeChiefsPage()
                }}
                onRemoved={(removed, sessionId) => {
                  closeChiefsPage()
                  toast({
                    title: `${removed.chief.name} removed`,
                    ...(sessionId ? { description: 'The chat is still in your sessions.' } : {}),
                  })
                }}
                onCancel={closeChiefsPage}
              />
            </ErrorBoundary>
          ) : null}
          <div
            className={`${fullPage === null && !placeShown ? 'flex' : 'hidden'} ari-dock-row min-h-0 flex-1`}
            hidden={fullPage !== null || placeShown}
            inert={fullPage !== null || placeShown}
          >
            <div
              id={fullPage === null && !placeShown ? 'space-panel' : undefined}
              role="tabpanel"
              aria-labelledby={`space-tab-${spaceStore.activeSpaceId}`}
              className="ari-stage min-h-0 min-w-0 flex-1"
            >
              {/* The spaces visited last stay mounted, hidden: switching is a
                    same-frame swap, and every session and terminal in the
                    space comes back exactly as it was left. */}
              {mountedSpaces.map((space) => {
                const visible = space.id === spaceStore.activeSpaceId
                const layout = space.layout
                const activeSessionId = activeSessionOf(layout)
                return (
                  <div
                    key={space.id}
                    hidden={!visible}
                    inert={!visible}
                    className={`absolute inset-0 min-h-0 min-w-0 flex-col ${visible ? 'flex' : 'hidden'}`}
                  >
                    {activeSessionId === null &&
                    paneCount(layout) === 1 &&
                    !projectDrafts.some(
                      (draft) =>
                        draft.spaceId === space.id && draft.paneId === activePaneOf(layout),
                    ) &&
                    (leaves(layout.root)[0] === undefined ||
                      isBlankLeaf(leaves(layout.root)[0]!)) ? (
                      // Nothing open at all. With a project to work in, a draft is
                      // about to open here: hold its scene rather than flash the
                      // first-run card. Without one, the welcome panel is the view.
                      <ErrorBoundary label="Welcome">
                        {homePane !== null &&
                        activePaneOf(layout) === homePane &&
                        homeOpenedRef.current !== homePane ? (
                          <div className="relative h-full" aria-busy="true" />
                        ) : (
                          <WelcomePanel
                            startPending={sessionStart.pending}
                            onCreateSession={beginNewSession}
                          />
                        )}
                      </ErrorBoundary>
                    ) : (
                      <ErrorBoundary label="Session">
                        <SplitView
                          layout={layout}
                          titleOf={(id) => {
                            const session = navigation.sessions.find((s) => s.id === id)
                            if (session === undefined) return null
                            if (isHelmSession(session)) return 'Aria'
                            const projectName =
                              session.projectId === UNFILED_GROUP_ID
                                ? null
                                : (navigation.sidebarProjects.find(
                                    (p) => p.id === session.projectId,
                                  )?.name ?? null)
                            return formatPaneTitle(session.title, projectName)
                          }}
                          onFocus={splitLayoutActions.focus}
                          onClose={splitLayoutActions.close}
                          onSplit={splitWorkspacePane}
                          onToggleZoom={splitLayoutActions.toggleZoom}
                          onResize={splitLayoutActions.resize}
                          onDropSession={splitLayoutActions.dropSession}
                          onDropPane={splitLayoutActions.dropPane}
                          onOpenTerminal={openTerminalInPane}
                          canOpenTerminal={canOpenTerminalInPane}
                          terminalTitleOf={(id) =>
                            terminalDock.tabs.find((tab) => tab.id === id)?.title ?? 'Terminal'
                          }
                          terminalActionsFor={terminalActionsFor}
                          renderTerminal={(terminalId, paneId, actions) => {
                            const tab = terminalDock.tabs.find((entry) => entry.id === terminalId)
                            if (!tab) {
                              return (
                                <div className="flex h-full flex-col items-center justify-center gap-2 p-4">
                                  <p role="status" className="text-sm text-fg-muted">
                                    This terminal is no longer available.
                                  </p>
                                  <button
                                    type="button"
                                    className={outlineButton}
                                    onClick={() => splitLayoutActions.clear(paneId)}
                                  >
                                    Clear pane
                                  </button>
                                </div>
                              )
                            }
                            return (
                              <ErrorBoundary label="Terminal">
                                <div className="h-full min-h-0 overflow-hidden">
                                  <SessionClientProvider scope={terminalScopeOf(tab)}>
                                    <TerminalPane
                                      key={`${paneId}:${terminalId}`}
                                      terminalId={terminalId}
                                      cwd={tab.cwd}
                                      initialCommand={tab.command}
                                      attachOnly={tab.attachOnly}
                                      onRestart={actions?.restart}
                                      restartDisabled={
                                        actions?.busy || actions?.restartReason != null
                                      }
                                      active={visible && paneId === activePaneOf(layout)}
                                    />
                                  </SessionClientProvider>
                                </div>
                              </ErrorBoundary>
                            )
                          }}
                          renderSession={(current, paneId) =>
                            // With Aria switched off her chat is not drawn at all, and a Chief's
                            // not before it is known whether Chiefs are on.
                            sessionsLoadedRef.current &&
                            (chiefsOn !== undefined || !chiefChats.has(current)) &&
                            (ariaEnabled ||
                              !listedSessions.some(
                                (session) => session.id === current && isHelmSession(session),
                              )) ? (
                              // One view per session, never reused for another: composer
                              // seeds and review notes belong to the session, not to the
                              // position it sits in. Recent ones stay mounted, hidden.
                              <SessionKeepAlive
                                key={paneId}
                                poolId={paneId}
                                sessionId={current}
                                canRender={(sessionId) =>
                                  ariaEnabled ||
                                  !listedSessions.some(
                                    (session) => session.id === sessionId && isHelmSession(session),
                                  )
                                }
                                hidden={!visible}
                                render={(sessionId, hidden) => {
                                  const scope = parseSessionViewKey(sessionId)
                                  if (!scope)
                                    return (
                                      <div className="p-4 text-sm text-fg-muted" role="status">
                                        This saved session scope is unavailable.
                                      </div>
                                    )
                                  const summary = navigation.sessions.find(
                                    (row) => row.id === sessionId,
                                  )
                                  return (
                                    <SessionView
                                      sessionId={scope.sessionId}
                                      scope={scope}
                                      onOpenAria={ariaEnabled ? () => openAria() : undefined}
                                      startedByAria={ariaStartedIds.has(sessionId)}
                                      ariaStatus={ariaStatus}
                                      ariaDesk={ariaDesk}
                                      chief={chiefsOn ? chiefChats.get(sessionId) : undefined}
                                      hidden={hidden}
                                      onComposerReady={
                                        composerFocusRequest?.sessionId === sessionId &&
                                        composerFocusRequest.intent.scope.spaceId === space.id &&
                                        composerFocusRequest.intent.scope.paneId === paneId
                                          ? composerFocusRequest.intent.ready
                                          : undefined
                                      }
                                      defaults={defaultsFor(sessionId)}
                                      onDefaultsChange={(next) => writeDefaults(sessionId, next)}
                                      projectId={
                                        summary && !isHelmSession(summary)
                                          ? summary.projectId
                                          : undefined
                                      }
                                      localModelCatalog={localModels}
                                      // A child session opens in the pane it was opened from,
                                      // rather than yanking the whole shell to it.
                                      onOpenSession={(childId) => {
                                        if (navigation.sessions.some(({ id }) => id === childId))
                                          splitLayoutActions.assign(paneId, childId)
                                        else openStartedSession(childId)
                                      }}
                                      activityOf={activityOf}
                                      childSessions={navigation.sessions
                                        .filter(
                                          (session) =>
                                            session.parentSessionId === sessionId &&
                                            !session.archived,
                                        )
                                        .map((session) => ({
                                          ...session,
                                          id:
                                            parseSessionViewKey(session.id)?.sessionId ??
                                            session.id,
                                          parentSessionId: session.parentSessionId
                                            ? (parseSessionViewKey(session.parentSessionId)
                                                ?.sessionId ?? session.parentSessionId)
                                            : null,
                                        }))}
                                      sessionTitle={sessionTitle}
                                      parentSession={(() => {
                                        const parent = parentOf(navigation.sessions, sessionId)
                                        return parent
                                          ? {
                                              ...parent,
                                              id:
                                                parseSessionViewKey(parent.id)?.sessionId ??
                                                parent.id,
                                            }
                                          : null
                                      })()}
                                    />
                                  )
                                }}
                              />
                            ) : null
                          }
                          renderBlank={(paneId) => renderProjectDraft(space.id, paneId)}
                          blankTitleOf={(paneId) =>
                            projectDrafts.find(
                              (draft) => draft.spaceId === space.id && draft.paneId === paneId,
                            )?.group.name ?? null
                          }
                        />
                      </ErrorBoundary>
                    )}
                  </div>
                )
              })}
              <ErrorBoundary label="Web page">
                <SiteStage activeSessionId={activeSessionId} />
              </ErrorBoundary>
            </div>
            {inspector ? (
              <>
                <div
                  role="separator"
                  aria-label="Resize panel"
                  aria-orientation="vertical"
                  aria-valuenow={dock.width}
                  aria-valuemin={DOCK_WIDTH_BOUNDS.min}
                  aria-valuemax={DOCK_WIDTH_BOUNDS.max}
                  tabIndex={0}
                  title="Drag to resize · double-click to reset"
                  {...dock.handleProps}
                  data-dragging={dock.dragging ? '' : undefined}
                  className="ari-sidebar-resize z-pane-chrome -mx-1 w-2 shrink-0 cursor-col-resize focus-visible:outline-none"
                />
                <motion.aside
                  data-ari-part="panel"
                  initial={{ opacity: 0, x: 12 }}
                  animate={{ opacity: 1, x: 0 }}
                  transition={reducedMotion ? { duration: 0 } : transitions.fadeUp}
                  role="complementary"
                  aria-label={INSPECTOR_TITLES[inspector]}
                  className="ari-stage ari-dock-panel flex shrink-0 flex-col"
                  style={{
                    width:
                      inspector === 'overview'
                        ? Math.min(dock.width, OVERVIEW_MAX_WIDTH)
                        : inspector === 'chief'
                          ? Math.min(dock.width, CHIEF_MAX_WIDTH)
                          : dock.width,
                  }}
                >
                  <PanelTabs
                    tabs={[
                      ...(ariaActive ? [OVERVIEW_TAB] : []),
                      ...(activeChief ? [CHIEF_TAB] : []),
                      ...(sharedFile ? [PREVIEW_TAB] : []),
                      ...PANEL_TABS,
                    ]}
                    active={inspector}
                    onSelect={(id) => {
                      if (id === 'changes') setSourceControlTab('changes')
                      if (id === 'browser' || inspector === 'browser')
                        setBrowserAutoReveal(id === 'browser')
                      if (id === 'terminal') connectForTerminal()
                      setInspector(id)
                    }}
                    onClose={() => {
                      if (inspector === 'browser') setBrowserAutoReveal(false)
                      if (inspector === 'preview') closeSharedFile()
                      if (inspector === 'chief') setChiefBoardOpen(false)
                      setInspector(null)
                    }}
                  />
                  {inspector === 'preview' ? (
                    <div className="min-h-0 flex-1">
                      <ErrorBoundary label="Preview">
                        {sharedFile ? (
                          <SharedFilePreview file={sharedFile} />
                        ) : (
                          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-fg-subtle">
                            Files an agent shares in chat open here.
                          </div>
                        )}
                      </ErrorBoundary>
                    </div>
                  ) : inspector === 'chief' ? (
                    <div className="min-h-0 flex-1">
                      <ErrorBoundary label="Board">
                        {activeChiefView ? (
                          <ChiefPanel
                            key={activeChiefView.chief.id}
                            view={activeChiefView}
                            onOpen={(id) =>
                              sessions.some((session) => session.id === id)
                                ? selectSession(id)
                                : openStartedSession(id)
                            }
                          />
                        ) : activeChief ? (
                          <div className={CHIEF_PANEL_CLASS}>
                            <ChiefPanelHeader
                              chief={activeChief}
                              projectName={activeChiefProject}
                              state={null}
                            />
                          </div>
                        ) : null}
                      </ErrorBoundary>
                    </div>
                  ) : inspector === 'overview' ? (
                    <div className="min-h-0 flex-1">
                      <ErrorBoundary label="Overview">
                        <AriaOverview
                          sessions={sessions}
                          activityOf={activityOf}
                          attentionCountOf={attentionCountOf}
                          projectNameOf={(projectId) =>
                            projects.find((project) => project.id === projectId)?.name ?? null
                          }
                          onOpen={selectSession}
                        />
                      </ErrorBoundary>
                    </div>
                  ) : inspector === 'terminal' ? (
                    <div className="min-h-0 flex-1">
                      <ErrorBoundary label="Terminal">
                        <SessionClientProvider scope={terminalDockScope}>
                          <TerminalDock
                            cwd={terminalDockScope.kind === 'remote' ? '.' : shellRoot}
                            paneTerminalIds={paneTerminalIds}
                            onClose={() => setInspector(null)}
                          />
                        </SessionClientProvider>
                      </ErrorBoundary>
                    </div>
                  ) : inspector === 'browser' ? (
                    <div className="min-h-0 flex-1">
                      <ErrorBoundary label="Browser">
                        <BrowserPanel
                          sessionId={remoteActive ? undefined : (activeSessionId ?? undefined)}
                          visibleSessionIds={visibleSessionIds}
                          onClose={() => {
                            setBrowserAutoReveal(false)
                            setInspector(null)
                          }}
                        />
                      </ErrorBoundary>
                    </div>
                  ) : (
                    <>
                      <div className="min-h-0 flex-1">
                        {inspector === 'changes' ? (
                          <ErrorBoundary label="Changes">
                            <SessionClientProvider
                              scope={changesClientScope ?? { kind: 'local', sessionId: '' }}
                            >
                              <ChangesView
                                initialTab={sourceControlTab}
                                onTabChange={setSourceControlTab}
                                onExpand={() => {
                                  setInspector(null)
                                  setFullPage('changes')
                                }}
                                sessionId={changesWireSessionId}
                                projectId={
                                  changesClientScope?.kind === 'remote' ? null : changesProjectId
                                }
                                onRange={
                                  activeSessionId && changesSessionId === activeSessionId
                                    ? attachReviewRange
                                    : undefined
                                }
                                onCheckedOut={(path) =>
                                  openCheckedOutWorktree(path, {
                                    open: (folder) => rpc.invoke('project.open', { path: folder }),
                                    refreshProjects,
                                    startSession: (projectId) => {
                                      setInspector(null)
                                      createSession(projectId)
                                    },
                                  })
                                }
                              />
                            </SessionClientProvider>
                          </ErrorBoundary>
                        ) : activeProjectPath && activeScope ? (
                          <SessionClientProvider
                            scope={activeSessionScope ?? { kind: 'local', sessionId: '' }}
                          >
                            <FileExplorer
                              root={activeProjectPath}
                              scope={activeScope}
                              request={
                                fileRequest?.sessionId === activeSessionId ? fileRequest : null
                              }
                            />
                          </SessionClientProvider>
                        ) : (
                          <div className="flex h-full items-center justify-center p-8 text-center text-sm text-fg-subtle">
                            {activeSession?.machine
                              ? `The files of this chat are on ${activeSession.machine.name}.`
                              : 'Open a project to browse its files here.'}
                          </div>
                        )}
                      </div>
                    </>
                  )}
                </motion.aside>
              </>
            ) : null}
          </div>
        </main>
      </div>

      {setupProjectId !== null ? (
        <WorktreeSetupDialog
          project={
            projects.find((project) => project.id === setupProjectId) ?? {
              id: setupProjectId,
              name: 'this project',
            }
          }
          onSaved={refreshProjects}
          onClose={() => setSetupProjectId(null)}
        />
      ) : null}
      {importProjectId !== null ? (
        <SessionImportDialog
          open
          project={
            projects.find((project) => project.id === importProjectId) ?? {
              id: importProjectId,
              name: 'Project',
            }
          }
          onClose={() => setImportProjectId(null)}
          onImported={(sessionId) => {
            refreshSessions()
            selectSession(sessionId)
          }}
        />
      ) : null}
      <ErrorBoundary label="Image viewer">
        <ImageLightbox />
      </ErrorBoundary>
      <CommandPalette
        open={paletteOpen}
        onClose={() => setPaletteOpen(false)}
        commands={commands}
      />
      <ContentSearchOverlay
        open={searchOpen && !remoteActive}
        onClose={() => setSearchOpen(false)}
        root={remoteActive ? null : activeProjectPath}
        scope={remoteActive ? null : activeScope}
      />
      {setupCovered ? null : <KeyboardCheatSheet />}
      <NewSessionLauncher
        open={newSessionRequest !== null}
        projects={navigation.sidebarProjects
          .filter((project) => project.id !== TRIAGE_GROUP_ID)
          .filter(
            (project) =>
              !newSessionRequest?.preferredHostId ||
              navigation.groups
                .find((group) => group.id === project.id)
                ?.checkouts.some(
                  (checkout) => checkout.hostId === newSessionRequest.preferredHostId,
                ),
          )
          .map((project) => ({
            ...project,
            path:
              project.path ??
              navigation.groups.find((group) => group.id === project.id)?.label ??
              'Host checkout',
            lastOpenedAt: 0,
            createdAt: 0,
          }))}
        sessions={navigation.sessions}
        offerNoProject={
          !newSessionRequest?.preferredHostId ||
          navigation.loose.checkouts.some(
            (checkout) => checkout.hostId === newSessionRequest.preferredHostId,
          )
        }
        preferredProjectId={
          navigation.sessions.find((session) => session.id === activeSessionId)?.projectId ??
          activeDraftGroup?.id ??
          null
        }
        onCreate={(projectId, lead) => {
          createSession(projectId, lead ? { lead: true } : undefined)
          focusComposerWhenReady()
        }}
        onAddProject={(name) => {
          setNewProject({ name })
          closeNewSessionMenu()
        }}
        onClose={closeNewSessionMenu}
      />
      <NewProjectPopup
        open={newProject !== null}
        initialName={newProject?.name}
        knownPaths={openProjects.map((project) => project.path)}
        onClose={() => setNewProject(null)}
        machines={machines.filter(
          (machine) =>
            machine.identity !== null && !['revoked', 'unpaired'].includes(machine.status),
        )}
        onReady={(projectId, made, hostId) => {
          if (made) setMadeProjects((ids) => new Set(ids).add(projectId))
          startInNewProject(projectId, hostId)
        }}
        onCloned={({ name, hostName, error }) => {
          refreshProjects()
          void refreshInventory()
          toast(
            error === null
              ? { tone: 'success', title: `${name} is ready on ${hostName}.` }
              : { tone: 'warning', title: `${name} was not cloned.`, description: error },
          )
        }}
      />
      <RenameProjectPopup
        project={renaming}
        onClose={() => setRenaming(null)}
        onRenamed={() => {
          refreshProjects()
          void refreshInventory()
        }}
      />
      {draftHandoff && (
        <DraftHandoff
          key={sessionViewKey(draftHandoff.scope)}
          viewKey={sessionViewKey(draftHandoff.scope)}
          seed={draftHandoff.seed}
          onApplied={() => {
            finishProjectDraft(draftHandoff.entry, draftHandoff.scope)
            setDraftHandoff(null)
          }}
        />
      )}
    </div>
  )
}

/** Theme, motion, and toast context for the whole renderer tree. */
export function AppProviders({ children }: { children: React.ReactNode }) {
  return (
    <ThemeProvider persistence={themePersistence}>
      <RendererMotion>
        <ToastProvider>
          <MachinesProvider>
            <UpdateToastWatcher />
            <DictationRecoveryProvider>{children}</DictationRecoveryProvider>
          </MachinesProvider>
        </ToastProvider>
      </RendererMotion>
    </ThemeProvider>
  )
}

function RendererMotion({ children }: { children: React.ReactNode }) {
  const { settings } = useEngineSettings()
  const reducedMotion = settings?.appearance.reducedMotion ?? false
  useEffect(() => {
    if (!settings) return
    applyAppearance(settings.appearance)
    cacheAppearance(settings.appearance)
  }, [settings])
  useEffect(() => {
    document.documentElement.toggleAttribute('data-ari-reduced-motion', reducedMotion)
    return () => document.documentElement.removeAttribute('data-ari-reduced-motion')
  }, [reducedMotion])
  return <MotionProvider reducedMotion={reducedMotion}>{children}</MotionProvider>
}

/** Headless: announces updates and frontend changes once the toast context exists. */
function UpdateToastWatcher() {
  useVoicePlayback()
  useUpdateToasts()
  useAppUpdateToast()
  useFrontendNotices()
  return null
}

const log = createLogger('app:shell')

/**
 * The launch screen is part of the page, not a second window (see
 * features/moment/launch.css). The shell mounts underneath it as soon as the
 * engine answers, and the screen hands over once the shell has settled.
 */
export function App() {
  const [booted, setBooted] = useState(false)

  useEffect(() => {
    void Promise.allSettled([rpc.invoke('ping'), launchDrawn()]).then(() => setBooted(true))
    // A wedged engine must not hide the UI behind the launch screen forever.
    const ceiling = setTimeout(() => setBooted(true), LAUNCH_MAX_MS)
    return () => clearTimeout(ceiling)
  }, [])

  useEffect(() => (booted ? endLaunch() : undefined), [booted])

  return (
    <AppProviders>
      {booted ? <OnboardingGate>{(props) => <Shell {...props} />}</OnboardingGate> : null}
    </AppProviders>
  )
}
