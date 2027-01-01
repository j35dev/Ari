import { DEFAULT_PERMISSION_MODE, type DriverKind } from '@ari/contracts/common'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { z } from 'zod'
import type { ProjectAgent } from '@ari/contracts/project'
import type { SessionSummary } from '@ari/contracts/rpc'
import { projectAgentSchema } from '@ari/contracts/project'
import type { RemoteModelCatalog, RemoteProjectWorkspaces } from '@ari/contracts/remote'
import type { SessionScope } from '../session/session-client'
import { Composer, type ComposerSeed } from '../composer/Composer'
import { readSessionDraftText } from '../composer/use-drafts'
import { readSessionDraftIntent } from '../composer/draft-recovery-store'
import { ModelSelector } from '../composer/ModelSelector'
import {
  projectModelOffered,
  projectProviderDefault,
  readProjectModels,
  readyProjectProvider,
  rememberProjectModel,
} from '../composer/project-models'
import { ComposerDock } from '../session/ComposerDock'
import { AgentNeeded, useAgentNeeded } from '../onboarding/AgentNeeded'
import { onOnboardingShownChange } from '../onboarding/onboarding-presence'
import { MachinePicker, type DraftMachineSelection } from './MachinePicker'
import { HeadingProject } from './HeadingProject'
import { isLooseGroup } from './loose-group'
import { outlineButton } from '../../lib/recipes'
import { TextPicker, sentenceCase } from '../session/TextPicker'
import { ModeMark } from '../session/mode-mark'
import { modeEntries, modeEntryKey, selectedModeEntry } from '../session/permission-modes'
import { checkoutChoices, type RepositoryGroup } from './repository-groups'
import {
  machineChoice,
  manualEligibility,
  selectAutoHost,
  validateSelection,
  type SelectionHost,
} from './machine-policy'
import { messageOf } from './remote-client'
import {
  endMachineSetup,
  holdMessage,
  machineSetupDone,
  releaseMessage,
  startMachineSetup,
  type MachineSetup,
} from './machine-setup'
import { reachingText, useReaching } from './reaching'
import { MachineSetupFailure, MachineSetupLine } from './MachineSetupLine'

/** The session owner's draft facade supplies these narrow operations. */
export interface ProjectDraftClient {
  catalog(): Promise<RemoteModelCatalog>
  workspaces(projectId: string): Promise<RemoteProjectWorkspaces>
  create(input: {
    draftId: string
    projectId: string
    title: string
    pick: ProjectAgent
    workspaceToken?: string
    workspaceMode?: 'auto' | 'isolated' | 'shared'
  }): Promise<SessionScope>
  stage(scope: SessionScope, files: File[]): Promise<string[]>
  prompt(
    scope: SessionScope,
    input: { draftId: string; text: string; attachmentIds: string[] },
  ): Promise<void>
  /** `null` is still unknown; 'not-created' means the host knows no session was made. */
  checkCreate(draftId: string, projectId: string): Promise<SessionScope | null | 'not-created'>
  checkPrompt(draftId: string, scope: SessionScope): Promise<boolean>
}
const scopeSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('local'), sessionId: z.string().min(1) }).strict(),
  z
    .object({
      kind: z.literal('remote'),
      machineId: z.string().min(1),
      sessionId: z.string().min(1),
    })
    .strict(),
])
const attemptSchema = z
  .object({
    draftId: z.string(),
    groupId: z.string(),
    hostId: z.string(),
    projectId: z.string(),
    text: z.string(),
    pick: projectAgentSchema.optional(),
    modelSelected: z.boolean().optional(),
    submittedAt: z.number().optional(),
    phase: z.enum(['create', 'stage', 'prompt']),
    scope: scopeSchema.nullable(),
  })
  .strict()
type Attempt = z.infer<typeof attemptSchema>
const attemptKey = (id: string) => `ari.machines.projectDraft.attempt.v1:${id}`
const choiceKey = (id: string) => `ari.machines.projectDraft.choice.v1:${id}`
const choiceSchema = z.object({
  groupId: z.string(),
  selection: z.object({
    mode: z.enum(['manual', 'auto']),
    hostId: z.string().nullable(),
    reason: z.string(),
  }),
  checkoutId: z.string().nullable(),
  workspaceToken: z.string().optional(),
  workspaceLocked: z.boolean(),
  pick: projectAgentSchema.nullable(),
  modelSelected: z.boolean().optional(),
  offer: z
    .object({
      hostId: z.string(),
      projectId: z.string(),
      agent: projectAgentSchema.pick({
        driverKind: true,
        modelId: true,
        effort: true,
        speed: true,
      }),
    })
    .nullish(),
})
function offersSpeed(
  model: RemoteModelCatalog['providers'][number]['models'][number] | undefined,
  speed: string,
): boolean {
  return model?.speeds?.some((option) => option.id === speed) ?? false
}

/** Stands for a project that a machine is still getting, so its agent can be chosen meanwhile. */
const COMING_PROJECT = 'ari:project-on-its-way'

function readAttempt(draftId: string, groupId: string): Attempt | null {
  const raw = localStorage.getItem(attemptKey(draftId))
  if (!raw) return null
  const attempt = attemptSchema.parse(JSON.parse(raw))
  if (attempt.draftId !== draftId || attempt.groupId !== groupId)
    throw new Error('Wrong draft scope')
  return attempt
}

/** The agent the composer proposed by itself, and the place it was proposed for. */
type Offer = NonNullable<z.infer<typeof choiceSchema>['offer']>

/** What is saved for a project. The driver is null when nobody has chosen one. */
export type SavedAgent = Omit<ProjectAgent, 'driverKind'> & { driverKind: DriverKind | null }

interface AgentHints {
  preference: ReturnType<typeof readProjectModels>
  saved: SavedAgent | null
}
type AgentRow = RemoteModelCatalog['providers'][number]

function suggestModel(
  available: readonly AgentRow[],
  { preference, saved }: AgentHints,
  kind: ProjectAgent['driverKind'],
): string | null {
  const row = available.find((provider) => provider.driverKind === kind)
  if (!row) return null
  const modelId =
    preference?.models[kind]?.modelId ?? (saved?.driverKind === kind ? saved.modelId : null)
  return (modelId && projectModelOffered(row, modelId)) || projectProviderDefault(row)
}

/** The agent a project's messages go to while nobody has chosen one. */
function proposeAgent(
  available: readonly AgentRow[],
  configured: RemoteModelCatalog['defaults'],
  hints: AgentHints & { setupAgent: DriverKind | null },
): Offer['agent'] | null {
  const { preference, saved, setupAgent } = hints
  const provider =
    available.find((row) => row.driverKind === setupAgent) ??
    available.find((row) => row.driverKind === preference?.driverKind) ??
    available.find((row) => row.driverKind === saved?.driverKind) ??
    available.find((row) => row.driverKind === configured?.driverKind) ??
    available[0]
  if (!provider) return null
  const modelId = suggestModel(available, hints, provider.driverKind)
  const model = provider.models.find((row) => row.id === modelId)
  const previous = preference?.models[provider.driverKind]
  const savedEffort =
    saved?.driverKind === provider.driverKind &&
    (saved.modelId === null ||
      (modelId !== null && projectModelOffered(provider, saved.modelId) === modelId))
      ? saved.effort
      : null
  const remembered =
    previous &&
    (previous.modelId === null
      ? modelId === null
      : modelId !== null && projectModelOffered(provider, previous.modelId) === modelId)
  const effort = remembered ? previous.effort : savedEffort
  return {
    driverKind: provider.driverKind,
    modelId,
    effort: (model?.efforts ?? provider.efforts ?? []).some((row) => row.id === effort)
      ? effort
      : null,
    ...(remembered && previous.speed && offersSpeed(model, previous.speed)
      ? { speed: previous.speed }
      : {}),
  }
}

export function ProjectDraft({
  draftId,
  setup = null,
  machineSetup = null,
  group,
  hosts,
  initialHostId,
  autoEnabled,
  lastManualHostId,
  clientFor,
  defaultFor,
  refreshHosts,
  autoReady = true,
  onRememberHost,
  onCreated,
  projectChoices = [],
  onSwitchProject,
  onNewProject,
  empty = false,
  onSetUpAgent,
  recents = [],
  onOpenRecent,
}: {
  draftId: string
  /** The setup finished last in this window; a new one brings its agent to an open draft. */
  setup?: { driverKind: DriverKind | null } | null
  /** What is being done on the chosen machine before it can run this draft. */
  machineSetup?: MachineSetup | null
  group: RepositoryGroup
  /** Every project this draft could move to, the current one included. */
  projectChoices?: readonly { id: string; name: string }[]
  /** Moves the draft, with what is typed in it, to another project. */
  onSwitchProject?: (groupId: string) => void
  /** Makes a project from the heading's picker. */
  onNewProject?: () => void
  /** The project was just made: there is no code in it to explain or fix. */
  empty?: boolean
  /** Opens setup, offered when no agent on this PC can take a prompt. */
  onSetUpAgent?: () => void
  /** The project's latest sessions, offered under the composer. */
  recents?: readonly SessionSummary[]
  onOpenRecent?: (sessionId: string) => void
  hosts: SelectionHost[]
  initialHostId?: string
  autoEnabled: boolean
  autoReady?: boolean
  refreshHosts: (hostIds: readonly string[]) => Promise<SelectionHost[]>
  lastManualHostId?: string
  clientFor: (hostId: string) => ProjectDraftClient
  defaultFor: (hostId: string, projectId: string) => SavedAgent | null
  onRememberHost: (hostId: string) => void
  onCreated: (scope: SessionScope, seed?: ComposerSeed, pick?: ProjectAgent) => void
}) {
  /** A chat with no project: there is no folder to describe or to choose a copy of. */
  const loose = isLooseGroup(group.id)
  const [restored] = useState(() => {
    try {
      return { attempt: readAttempt(draftId, group.id), error: null }
    } catch {
      return {
        attempt: null,
        error: 'This draft receipt cannot be read. Inspect its original host before sending again.',
      }
    }
  })
  const [attempt, setAttempt] = useState<Attempt | null>(restored.attempt)
  const [savedChoice] = useState(() => {
    try {
      const raw = localStorage.getItem(choiceKey(draftId))
      const value = raw ? choiceSchema.parse(JSON.parse(raw)) : null
      return value?.groupId === group.id ? value : null
    } catch {
      return null
    }
  })
  const attemptRef = useRef(attempt)
  attemptRef.current = attempt
  const [selection, setSelection] = useState<DraftMachineSelection>(() => {
    if (restored.attempt)
      return {
        mode: 'manual',
        hostId: restored.attempt.hostId,
        reason: 'Original submission — check its status.',
      }
    if (savedChoice)
      return savedChoice.selection.hostId !== null
        ? savedChoice.selection
        : {
            ...savedChoice.selection,
            reason: 'Select Auto again for fresh resources, or choose a machine manually.',
          }
    if (!initialHostId && autoEnabled)
      return { mode: 'auto', hostId: null, reason: 'Checking fresh machine resources…' }
    const remembered = hosts.find(
      (host) => host.id === lastManualHostId && manualEligibility(host) === null,
    )
    // A project that is not here runs where it is, also while that machine is asleep.
    const owner = hosts.find((host) => host.id === 'local' && host.hasProject)
      ? undefined
      : hosts.find((host) => host.hasProject && machineChoice(host).selectable)
    const hostId = initialHostId ?? remembered?.id ?? owner?.id ?? 'local'
    return {
      mode: 'manual',
      hostId,
      reason: `${hosts.find((host) => host.id === hostId)?.name ?? 'This PC'} runs this draft.`,
    }
  })
  // One that began for another project or machine is not this choice's.
  const machine =
    machineSetup?.groupId === group.id && machineSetup.hostId === selection.hostId
      ? machineSetup
      : null
  const listedHost = hosts.find((host) => host.id === selection.hostId)
  // The machine has just said that the project is there; its lists follow in a moment.
  const selectedHost =
    listedHost && machine?.status === 'ready'
      ? { ...listedHost, hasProject: true, usableCatalog: true }
      : listedHost
  /** The chosen machine cannot run this yet, but it is being set up, or will be at Send. */
  const preparing =
    machine !== null
      ? machine.status !== 'ready'
      : selection.mode === 'manual' &&
        selectedHost !== undefined &&
        manualEligibility(selectedHost) !== null &&
        machineChoice(selectedHost).selectable
  const hostsRef = useRef(hosts)
  hostsRef.current = hosts
  const choices = checkoutChoices(group, selection.hostId ?? '')
  const [checkoutId, setCheckoutId] = useState<string | null>(
    restored.attempt?.projectId ?? savedChoice?.checkoutId ?? null,
  )
  const projectId =
    checkoutId && choices.some((checkout) => checkout.projectId === checkoutId)
      ? checkoutId
      : choices.length === 1
        ? choices[0]!.projectId
        : machine?.projectId && choices.some((row) => row.projectId === machine.projectId)
          ? machine.projectId
          : null
  const [listed, setListed] = useState<{ hostId: string; catalog: RemoteModelCatalog } | null>(null)
  // Another machine's agents must not be proposed in the moment after switching.
  const catalog = listed?.hostId === selection.hostId ? listed.catalog : null
  const [catalogFailed, setCatalogFailed] = useState(false)
  // Setup may have connected an agent since the catalog was read.
  const [setupRuns, setSetupRuns] = useState(0)
  useEffect(() => onOnboardingShownChange((shown) => !shown && setSetupRuns((n) => n + 1)), [])
  /**
   * The first agent proposed here stays until the user changes it. Agents are
   * still being found seconds after launch, and other chats and settings move
   * the project's usual agent; none of that may move a message being written.
   */
  const [offer, setOffer] = useState<Offer | null>(() =>
    savedChoice?.offer &&
    (readSessionDraftText(`project-draft:${draftId}`).trim() !== '' ||
      readSessionDraftIntent(`project-draft:${draftId}`).images.length > 0)
      ? savedChoice.offer
      : null,
  )
  const [setupAgent, setSetupAgent] = useState<DriverKind | null>(null)
  const setupSeen = useRef(setup)
  useEffect(() => {
    if (setupSeen.current === setup) return
    setupSeen.current = setup
    if (!setup?.driverKind) return
    // Finishing setup is a choice, so its agent takes the place of the proposed one.
    setSetupAgent(setup.driverKind)
    setOffer(null)
    setListed(null)
    setSetupRuns((n) => n + 1)
  }, [setup])
  // With another machine to choose, the picker below the composer has to stay.
  const agentNeeded =
    useAgentNeeded(selection.hostId === 'local' ? catalog : null) &&
    selection.hostId === 'local' &&
    hosts.length === 1
  /** A first prompt goes into the composer, to be read and changed before it is sent. */
  const [idea, setIdea] = useState<ComposerSeed>()
  const [workspaces, setWorkspaces] = useState<RemoteProjectWorkspaces | null>(null)
  const [workspaceToken, setWorkspaceToken] = useState<string | undefined>(
    savedChoice?.workspaceToken,
  )
  const [workspaceLocked, setWorkspaceLocked] = useState(savedChoice?.workspaceLocked ?? false)
  const [chosenPick, setChosenPick] = useState<ProjectAgent | null>(savedChoice?.pick ?? null)
  const [modelSelected, setModelSelected] = useState(
    savedChoice?.modelSelected ?? Boolean(savedChoice?.pick),
  )
  // An agent can name several of its modes for one Ari level (Auto and Bypass
  // are both full). The level is what is saved; this remembers which name was
  // picked, so exactly one row is ticked.
  const [nativeModeId, setNativeModeId] = useState<string | null>(null)
  const [pending, setPending] = useState(false)
  const [checking, setChecking] = useState(false)
  const [handingOff, setHandingOff] = useState(false)
  const [autoSampling, setAutoSampling] = useState(false)
  const pendingRef = useRef(false)
  const reaching = useReaching(selection.hostId ?? '')
  const waiting = pending || machine?.held === true
  const autoGeneration = useRef(0)
  const defaultAutoHandled = useRef(
    Boolean(initialHostId || restored.attempt || savedChoice || restored.error),
  )
  useEffect(
    () => () => {
      autoGeneration.current++
    },
    [],
  )
  const [failure, setFailure] = useState<string | null>(restored.error)
  /** Why this draft could not read from its machine. Says nothing once that is offline. */
  const [readError, setReadError] = useState<string | null>(null)
  const handOff: typeof onCreated = (...args) => {
    onCreated(...args)
    endMachineSetup(draftId)
    setHandingOff(true)
  }
  // A message that was held may have been sent by an earlier view of this draft.
  const sendError = machine?.held === false ? machine.sendError : null
  const wasHeld = useRef(machine?.held === true)
  useEffect(() => {
    const ended = wasHeld.current && machine?.held !== true
    wasHeld.current = machine?.held === true
    if (!ended || pendingRef.current) return
    if (sendError) setFailure(sendError)
    try {
      attemptRef.current = readAttempt(draftId, group.id)
      setAttempt(attemptRef.current)
    } catch (error) {
      setFailure(messageOf(error))
    }
  }, [draftId, group.id, machine?.held, sendError])
  const canvasRef = useRef<HTMLDivElement>(null)
  const client = useMemo(
    () => (selection.hostId ? clientFor(selection.hostId) : null),
    [clientFor, selection.hostId],
  )
  const locked = workspaceLocked || attempt !== null || restored.error !== null
  const place = projectId ?? (preparing ? COMING_PROJECT : null)
  const saved = selection.hostId && projectId ? defaultFor(selection.hostId, projectId) : null
  const preference = place ? readProjectModels(group.id) : null
  const available = catalog?.providers.filter(readyProjectProvider) ?? []
  const configured = catalog?.defaults
  const suggestedModelFor = (kind: ProjectAgent['driverKind']) =>
    suggestModel(available, { preference, saved }, kind)
  const held =
    offer &&
    offer.hostId === selection.hostId &&
    (offer.projectId === place || offer.projectId === COMING_PROJECT)
      ? offer.agent
      : null
  const proposed =
    held ?? (place ? proposeAgent(available, configured, { preference, saved, setupAgent }) : null)
  if (!held && !chosenPick && proposed && place && selection.hostId)
    setOffer({ hostId: selection.hostId, projectId: place, agent: proposed })
  const pick =
    chosenPick ??
    (proposed && {
      ...proposed,
      permissionMode:
        saved?.permissionMode ?? configured?.permissionMode ?? DEFAULT_PERMISSION_MODE,
    })
  // The first look at the agents can take seconds. Writing goes on; sending waits for it.
  const finding =
    catalog === null &&
    !catalogFailed &&
    selectedHost?.connected === true &&
    selectedHost.compatible === true
  const shownFailure = failure ?? (selectedHost?.connected ? readError : null)
  const provider = catalog?.providers.find((row) => row.driverKind === pick?.driverKind)
  const model = provider?.models.find(
    (row) => row.id === pick?.modelId || row.aliases?.includes(pick?.modelId ?? ''),
  )
  const efforts = model?.efforts ?? provider?.efforts ?? []
  const modes = provider?.modes ?? []
  const permissionEntries = useMemo(() => modeEntries(modes), [modes])
  const pickReason = !pick
    ? 'Choose an agent and model on this machine.'
    : !provider || !readyProjectProvider(provider)
      ? (provider?.reason ?? 'This agent is unavailable on the selected machine.')
      : pick.modelId !== null && !model
        ? 'The saved model is unavailable. Choose a model from this host.'
        : pick.effort !== null && !efforts.some((effort) => effort.id === pick.effort)
          ? 'The saved effort is unavailable on this host.'
          : null

  const chooseAuto = useCallback(() => {
    const generation = ++autoGeneration.current
    setCheckoutId(null)
    setChosenPick(null)
    setModelSelected(false)
    setNativeModeId(null)
    setWorkspaceToken(undefined)
    setFailure(null)
    setAutoSampling(true)
    setSelection({ mode: 'auto', hostId: null, reason: 'Checking fresh machine resources…' })
    const candidates = hostsRef.current.filter(
      (host) => host.preference !== 'manual-only' && manualEligibility(host) === null,
    )
    void refreshHosts(candidates.map((host) => host.id))
      .then((fresh) => {
        if (autoGeneration.current === generation)
          setSelection({
            mode: 'auto',
            ...selectAutoHost(
              fresh.filter((host) => candidates.some((candidate) => candidate.id === host.id)),
            ),
          })
      })
      .catch(() => {
        if (autoGeneration.current === generation)
          setSelection({
            mode: 'auto',
            hostId: null,
            reason: 'Fresh CPU and memory data required — select a machine manually.',
          })
      })
      .finally(() => {
        if (autoGeneration.current === generation) setAutoSampling(false)
      })
  }, [refreshHosts])
  useEffect(() => {
    if (workspaceLocked || attempt !== null) defaultAutoHandled.current = true
    if (!defaultAutoHandled.current && autoEnabled && autoReady) {
      defaultAutoHandled.current = true
      chooseAuto()
    }
  }, [autoEnabled, autoReady, chooseAuto, workspaceLocked, attempt])

  useEffect(() => {
    let alive = true
    const hostId = selection.hostId
    setListed(null)
    setCatalogFailed(false)
    setReadError(null)
    if (!client || !hostId || !selectedHost?.connected || !selectedHost.compatible) return
    void client
      .catalog()
      .then((next) => {
        if (alive) setListed({ hostId, catalog: next })
      })
      .catch((error) => {
        if (!alive) return
        setCatalogFailed(true)
        setReadError(messageOf(error))
      })
    return () => {
      alive = false
    }
  }, [client, selection.hostId, selectedHost?.connected, selectedHost?.compatible, setupRuns])
  useEffect(() => {
    let alive = true
    setWorkspaces(null)
    if (!workspaceLocked) setWorkspaceToken(undefined)
    if (!client || !projectId || loose || attemptRef.current) return
    void client
      .workspaces(projectId)
      .then((next) => {
        if (alive) setWorkspaces(next)
      })
      .catch((error) => {
        if (alive) setReadError(messageOf(error))
      })
    return () => {
      alive = false
    }
  }, [client, projectId, loose])
  useEffect(() => {
    try {
      localStorage.setItem(
        choiceKey(draftId),
        JSON.stringify({
          groupId: group.id,
          selection,
          checkoutId: projectId,
          workspaceToken,
          workspaceLocked,
          pick: chosenPick,
          modelSelected,
          offer,
        }),
      )
    } catch {
      /* The mutation receipt is required separately. */
    }
  }, [
    draftId,
    group.id,
    selection,
    projectId,
    workspaceToken,
    workspaceLocked,
    chosenPick,
    modelSelected,
    offer,
  ])

  const rememberAttempt = (next: Attempt) => {
    // Persist before the actual effect; a lost renderer never authorizes another create.
    localStorage.setItem(attemptKey(draftId), JSON.stringify(next))
    attemptRef.current = next
    setAttempt(next)
  }
  const verifyScope = (scope: SessionScope, hostId: string) => {
    scopeSchema.parse(scope)
    if (
      hostId === 'local'
        ? scope.kind !== 'local'
        : scope.kind !== 'remote' || scope.machineId !== hostId
    )
      throw new Error(
        'The creation result belongs to a different machine. Check the original submission.',
      )
  }
  const setUpMachine = (hostId: string, projectThere: string | null = null) =>
    startMachineSetup(draftId, {
      hostId,
      hostName: hosts.find((host) => host.id === hostId)?.name ?? 'this machine',
      groupId: group.id,
      localProjectId: group.checkouts.find((checkout) => checkout.local)?.projectId ?? null,
      projectThere,
    })
  /** What a message goes to that was sent before the machine had named its agents. */
  const agentOf = async (from: ProjectDraftClient, hostId: string, project: string) => {
    const { providers, defaults } = await from.catalog()
    const ready = providers.filter(readyProjectProvider)
    const usual = defaultFor(hostId, project)
    const agent = proposeAgent(ready, defaults, {
      preference: readProjectModels(group.id),
      saved: usual,
      setupAgent,
    })
    if (!agent) throw new Error('No agent is ready on this machine yet. Set one up there first.')
    return {
      pick: {
        ...agent,
        permissionMode:
          usual?.permissionMode ?? defaults?.permissionMode ?? DEFAULT_PERMISSION_MODE,
      },
      provider: ready.find((row) => row.driverKind === agent.driverKind),
    }
  }
  const chooseHost = (id: string) => {
    const host = hosts.find((row) => row.id === id)
    autoGeneration.current++
    defaultAutoHandled.current = true
    endMachineSetup(draftId)
    setCheckoutId(null)
    setChosenPick(null)
    setModelSelected(false)
    setNativeModeId(null)
    setWorkspaceToken(undefined)
    setFailure(null)
    if (id === 'auto') {
      chooseAuto()
      return
    }
    setAutoSampling(false)
    setSelection({
      mode: 'manual',
      hostId: id,
      reason: `${host?.name ?? id} runs this draft.`,
    })
    if (host && manualEligibility(host) !== null && machineChoice(host).selectable) setUpMachine(id)
    onRememberHost(id)
  }
  const localHost = hosts.find((host) => host.id === 'local')
  const localReady = localHost !== undefined && manualEligibility(localHost) === null
  const stopSetup = () => {
    if (localReady) {
      chooseHost('local')
      return
    }
    endMachineSetup(draftId)
    setSelection({ mode: 'manual', hostId: null, reason: 'Choose a machine for this draft.' })
  }
  const send = (text: string, files: File[]) => {
    if (pendingRef.current || handingOff || autoSampling || attemptRef.current || restored.error)
      return false
    // A connection can be dead before Ari knows, so a message makes sure of the machine
    // first, and does not wait for the first look at its agents.
    const settingUp =
      preparing || (selection.mode === 'manual' && selection.hostId !== 'local')
    const early = preparing || (finding && settingUp && (projectId !== null || choices.length < 2))
    const reason = early
      ? // Nothing to say about an agent before the machine has named its own.
        catalog && pickReason
      : (validateSelection(selectedHost, false) ??
        pickReason ??
        (!projectId ? 'Choose the checkout on this machine.' : null))
    const hostId = selection.hostId
    if (reason || !client || !hostId || (!early && (!pick || !projectId))) {
      setFailure(reason)
      return false
    }
    // A machine whose model lacks the chosen speed runs at standard, and is not sent it.
    const chosen = pick && {
      ...pick,
      speed: pick.speed && offersSpeed(model, pick.speed) ? pick.speed : undefined,
    }
    const option = workspaces?.options.find((item) => item.token === workspaceToken)
    if (settingUp) {
      if (!preparing) setUpMachine(hostId, projectId)
      else if (machine === null || machine.status === 'failed') setUpMachine(hostId)
      holdMessage(draftId)
    }
    pendingRef.current = true
    setPending(true)
    setFailure(null)
    void (async () => {
      let refused: string | null = null
      try {
        const readyProject = settingUp ? await machineSetupDone(draftId) : projectId
        // The setup says by itself why it failed. The message stays where it was typed.
        if (readyProject === null) return
        const agent = chosen
          ? { pick: chosen, provider }
          : await agentOf(client, hostId, readyProject)
        const frozenPick = agent.pick
        const started: Attempt = {
          draftId,
          groupId: group.id,
          hostId,
          projectId: readyProject,
          text,
          pick: frozenPick,
          modelSelected,
          phase: 'create',
          scope: null,
        }
        // The original Auto host alone is re-sampled. Refusal precedes any durable effect.
        const freshHost =
          selection.mode === 'auto'
            ? (await refreshHosts([hostId])).find((host) => host.id === hostId)
            : selectedHost
        const currentHost = () => {
          // This view may be gone since the message was sent, and with it what it knew.
          if (settingUp && listedHost)
            return {
              ...listedHost,
              connected: true,
              compatible: true,
              hasProject: true,
              usableCatalog: true,
            }
          const current = hostsRef.current.find((host) => host.id === hostId)
          return (
            current && {
              ...current,
              resources: freshHost?.resources ?? null,
              ...(machine?.status === 'ready' ? { hasProject: true, usableCatalog: true } : {}),
            }
          )
        }
        const beforeCreate = validateSelection(currentHost(), selection.mode === 'auto')
        if (beforeCreate) {
          refused = beforeCreate
          return
        }
        try {
          rememberAttempt(started)
        } catch {
          refused = 'Save the draft receipt before sending. Free browser storage and try again.'
          return
        }
        const scope = await client.create({
          draftId,
          projectId: readyProject,
          title: text.trim().slice(0, 120) || 'New session',
          pick: frozenPick,
          workspaceToken,
          workspaceMode: option?.workspaceMode ?? 'auto',
        })
        verifyScope(scope, hostId)
        rememberAttempt({ ...started, scope, phase: 'stage' })
        const stageReason = validateSelection(currentHost(), selection.mode === 'auto')
        if (stageReason) throw new Error(stageReason)
        const attachmentIds = files.length > 0 ? await client.stage(scope, files) : []
        const dispatchReason = validateSelection(currentHost(), selection.mode === 'auto')
        if (dispatchReason) throw new Error(dispatchReason)
        const submittedAt = Date.now()
        rememberAttempt({ ...started, scope, phase: 'prompt', submittedAt })
        await client.prompt(scope, { draftId, text, attachmentIds })
        rememberProjectModel(group.id, frozenPick, agent.provider, modelSelected, submittedAt)
        localStorage.removeItem(attemptKey(draftId))
        handOff(scope, undefined, frozenPick)
      } catch (error) {
        refused = attemptRef.current
          ? `${messageOf(error)} Check the original submission; it will not be sent again.`
          : `${messageOf(error)} Select a machine manually.`
      } finally {
        if (refused !== null) setFailure(refused)
        if (settingUp) releaseMessage(draftId, refused)
        pendingRef.current = false
        setPending(false)
      }
    })()
    // Keep text and image bytes in the normal Composer until confirmed handoff.
    return false
  }
  const check = async () => {
    const original = attemptRef.current
    if (!original || !client || pendingRef.current) return
    pendingRef.current = true
    setPending(true)
    setChecking(true)
    try {
      if (original.phase === 'create') {
        const scope = await client.checkCreate(draftId, original.projectId)
        if (scope === 'not-created') {
          // Nothing exists to duplicate: the draft and its text are free to send again.
          localStorage.removeItem(attemptKey(draftId))
          attemptRef.current = null
          setAttempt(null)
          setFailure(null)
          setSelection({
            mode: 'manual',
            hostId: original.hostId,
            reason: `${hostsRef.current.find((host) => host.id === original.hostId)?.name ?? 'This PC'} runs this draft.`,
          })
          return
        }
        if (!scope) {
          setFailure('The creation outcome is still unknown. Reconnect and check again.')
          return
        }
        verifyScope(scope, original.hostId)
        rememberAttempt({ ...original, scope, phase: 'stage' })
        handOff(
          scope,
          {
            text: original.text,
            nonce: Date.now(),
            images: readSessionDraftIntent(`project-draft:${draftId}`).images,
          },
          original.pick ?? pick ?? undefined,
        )
      } else if (original.phase === 'prompt' && original.scope) {
        if (await client.checkPrompt(draftId, original.scope)) {
          if (original.pick) {
            const row = catalog?.providers.find(
              (entry) => entry.driverKind === original.pick?.driverKind,
            )
            rememberProjectModel(
              group.id,
              original.pick,
              row,
              original.modelSelected === true,
              original.submittedAt,
            )
          }
          localStorage.removeItem(attemptKey(draftId))
          handOff(original.scope, undefined, original.pick ?? pick ?? undefined)
        } else
          setFailure(
            'The first prompt outcome is still unknown. This draft remains on its original machine.',
          )
      } else
        setFailure(
          'The attachment outcome is uncertain. Open the created session to inspect its original receipt.',
        )
    } catch (error) {
      setFailure(messageOf(error))
    } finally {
      pendingRef.current = false
      setPending(false)
      setChecking(false)
    }
  }
  const openCreated = (scope: SessionScope, text: string, createdPick?: ProjectAgent) =>
    handOff(
      scope,
      {
        text,
        nonce: Date.now(),
        images: readSessionDraftIntent(`project-draft:${draftId}`).images,
      },
      createdPick ?? pick ?? undefined,
    )
  return (
    <div
      className="ari-session-canvas relative isolate flex h-full min-h-0 flex-col"
      ref={canvasRef}
    >
      <div className="min-h-0 flex-1" />
      <ComposerDock
        centered
        heading={
          <>
            <span className="ari-heading-ask">
              {loose ? 'What should we' : 'What should we build in'}
            </span>{' '}
            {onSwitchProject ? (
              <HeadingProject
                // The list has the name as it is now; the draft kept the one it began with.
                current={projectChoices.find((choice) => choice.id === group.id) ?? group}
                choices={projectChoices}
                disabled={locked || waiting}
                onSwitch={onSwitchProject}
                onNewProject={onNewProject}
              />
            ) : (
              <span>{loose ? 'build?' : `${group.name}?`}</span>
            )}
          </>
        }
        canvasRef={canvasRef}
        reducedMotion={false}
        onStart={(text) => setIdea({ text, nonce: Date.now() })}
        instead={agentNeeded ? <AgentNeeded /> : undefined}
        blank={loose || empty}
        recents={waiting || handingOff || attempt ? [] : recents}
        onOpenRecent={onOpenRecent}
      >
        {machine && preparing && machine.status !== 'failed' && (
          <MachineSetupLine setup={machine} onCancel={stopSetup} />
        )}
        {machine?.status === 'ready' && !waiting && <MachineSetupLine setup={machine} />}
        {/* A choice kept from before: nothing starts on that machine until the user sends. */}
        {preparing && machine === null && selectedHost && !waiting && !attempt && (
          <p className="mb-3 px-1 text-[13px] text-fg-subtle">
            {selectedHost.connected
              ? `The project is cloned on ${selectedHost.name} when you send.`
              : `${selectedHost.name} is offline. Ari connects it when you send.`}
          </p>
        )}
        {machine?.status === 'failed' && !waiting && (
          <MachineSetupFailure
            setup={machine}
            onRetry={() => setUpMachine(machine.hostId)}
            onUseThisPc={localReady ? stopSetup : undefined}
          />
        )}
        {(handingOff || (waiting && !preparing)) && (
          <p role="status" className="mb-3 px-1 text-[13px] text-fg-subtle">
            {handingOff ? 'Opening session…' : checking ? 'Checking session…' : 'Starting session…'}
          </p>
        )}
        {!waiting && !handingOff && (shownFailure || attempt) && (
          <div className="mb-3 flex items-start gap-3 rounded-xl border border-border bg-surface-1 px-3.5 py-3">
            <span aria-hidden className="ari-status mt-[3px]" data-status="attention" />
            <div className="min-w-0 flex-1">
              <p role="status" className="text-[13px] text-fg">
                {shownFailure ?? 'Check the original submission before continuing.'}
              </p>
              {attempt ? (
                <div className="mt-2 flex flex-wrap gap-2">
                  <button type="button" className={outlineButton} onClick={() => void check()}>
                    Check original submission
                  </button>
                  {attempt?.scope && attempt.phase === 'stage' && (
                    <button
                      type="button"
                      disabled={pending}
                      className={outlineButton}
                      onClick={() => openCreated(attempt.scope!, attempt.text, attempt.pick)}
                    >
                      Open created session
                    </button>
                  )}
                </div>
              ) : null}
            </div>
          </div>
        )}
        <Composer
          sessionId={`project-draft:${draftId}`}
          seed={idea}
          draftOnly
          remoteInput={selection.hostId !== 'local'}
          centered
          disabled={
            waiting || handingOff || autoSampling || attempt !== null || restored.error !== null
          }
          sendPending={waiting || handingOff || (finding && selection.hostId === 'local')}
          sendNote={
            preparing
              ? null
              : finding
                ? pick
                  ? 'Finding your agents…'
                  : null
                : reaching
                  ? reachingText(selectedHost?.name ?? 'this machine', reaching)
                  : undefined
          }
          onSend={send}
          placeholder={
            loose
              ? 'Ask anything, or describe what you want to make…'
              : 'Describe what you want to do in this project…'
          }
          leading={
            <div className="ari-picker-group">
              {(finding || (preparing && machine?.status !== 'failed')) && !pick ? (
                <span
                  role="status"
                  className="inline-flex h-[30px] items-center px-2.5 text-[12.5px] text-fg-muted"
                >
                  Finding your agents…
                </span>
              ) : (
                <ModelSelector
                  driverKind={pick?.driverKind ?? 'ari-core'}
                  modelId={pick?.modelId ?? null}
                  hostCatalog={catalog}
                  suggestedModelFor={place ? suggestedModelFor : undefined}
                  disabled={attempt !== null || waiting}
                  onChange={(next) => {
                    if (attemptRef.current) return
                    // The reasoning level carries over within one agent, as in a
                    // session, when the new model offers it; another agent starts over.
                    const nextProvider = catalog?.providers.find(
                      (row) => row.driverKind === next.driverKind,
                    )
                    const nextModel = nextProvider?.models.find(
                      (row) => row.id === next.modelId || row.aliases?.includes(next.modelId ?? ''),
                    )
                    const kept =
                      next.driverKind === pick?.driverKind &&
                      pick.effort !== null &&
                      (nextModel?.efforts ?? nextProvider?.efforts ?? []).some(
                        (effort) => effort.id === pick.effort,
                      )
                        ? pick.effort
                        : null
                    setChosenPick({
                      ...next,
                      effort: kept,
                      ...(next.driverKind === pick?.driverKind &&
                      pick.speed &&
                      offersSpeed(nextModel, pick.speed)
                        ? { speed: pick.speed }
                        : {}),
                      permissionMode: catalog?.defaults?.permissionMode ?? DEFAULT_PERMISSION_MODE,
                    })
                    setModelSelected(true)
                  }}
                  speed={{
                    value: pick?.speed ?? null,
                    onChange: (speed) => {
                      if (pick && !attemptRef.current)
                        setChosenPick({ ...pick, speed: speed ?? undefined })
                    },
                    disabled: attempt !== null || waiting,
                  }}
                  effort={
                    pick && (efforts.length > 0 || pick.effort !== null)
                      ? {
                          options: efforts,
                          value: pick.effort,
                          label: pick.effort ? sentenceCase(pick.effort) : 'Agent default',
                          onChange: (effort) => setChosenPick({ ...pick, effort }),
                          resettable: true,
                          disabled: attempt !== null || waiting,
                        }
                      : null
                  }
                />
              )}
              {pick && (
                <TextPicker
                  label="Permission mode"
                  disabled={attempt !== null || waiting}
                  value={modeEntryKey(
                    selectedModeEntry(permissionEntries, pick.permissionMode, nativeModeId),
                  )}
                  onChange={(value) => {
                    const entry = permissionEntries.find((item) => modeEntryKey(item) === value)
                    if (!entry) return
                    setNativeModeId(entry.nativeId ?? null)
                    setChosenPick({
                      ...pick,
                      permissionMode: entry.value,
                    })
                  }}
                  mark={<ModeMark mode={pick.permissionMode} />}
                  options={permissionEntries.map((entry) => ({
                    value: modeEntryKey(entry),
                    label: entry.label,
                    hint: entry.hint,
                    mark: <ModeMark mode={entry.value} />,
                  }))}
                />
              )}
            </div>
          }
          belowControls={
            <>
              <MachinePicker
                hosts={hosts}
                selection={selection}
                locked={locked || waiting}
                onSelect={(id) => {
                  if (!locked && !waiting) chooseHost(id)
                }}
              >
                {choices.length > 1 && (
                  <TextPicker
                    label="Project checkout"
                    value={projectId ?? ''}
                    disabled={locked}
                    placeholder="Choose a checkout"
                    onChange={(value) => {
                      setCheckoutId(value || null)
                      setChosenPick(null)
                      setModelSelected(false)
                      setNativeModeId(null)
                    }}
                    options={choices.map((checkout) => ({
                      value: checkout.projectId,
                      label: checkout.checkoutLabel,
                    }))}
                  />
                )}
                {workspaces && (
                  <TextPicker
                    label="Project workspace"
                    value={workspaceToken ?? ''}
                    disabled={locked || waiting || autoSampling}
                    onChange={(value) => {
                      const token = value || undefined
                      setWorkspaceToken(token)
                      const kind = workspaces.options.find((option) => option.token === token)?.kind
                      if (kind === 'branch' || kind === 'worktree') setWorkspaceLocked(true)
                    }}
                    options={[
                      {
                        value: '',
                        label: 'Automatic folder',
                        hint: 'Works in the project folder, or in a copy when that is busy',
                      },
                      ...workspaces.options.map((option) => ({
                        value: option.token,
                        label: option.label,
                        hint:
                          option.kind === 'worktree'
                            ? 'Your folder stays as it is'
                            : option.branch
                              ? `Works on ${option.branch}`
                              : undefined,
                      })),
                    ]}
                  />
                )}
              </MachinePicker>
              {/* Until the agents have been read there is nothing to choose from yet. */}
              {!attempt && catalog && pickReason && (
                <p className="mt-1 text-xs text-fg-subtle" role="status">
                  {available.length === 0 && selection.hostId === 'local' && onSetUpAgent ? (
                    <>
                      No agent is ready on this PC yet.{' '}
                      <button
                        type="button"
                        onClick={onSetUpAgent}
                        className="rounded-sm font-medium text-fg underline decoration-border-strong underline-offset-2 hover:decoration-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                      >
                        Set one up
                      </button>
                    </>
                  ) : (
                    pickReason
                  )}
                </p>
              )}
            </>
          }
        />
      </ComposerDock>
    </div>
  )
}
