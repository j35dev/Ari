import { useCallback, useEffect, useMemo, useRef } from 'react'
import type { Project, ProjectAgent } from '@ari/contracts/project'
import type { SessionSummary } from '@ari/contracts/rpc'
import type { MachineView } from '@ari/contracts/machines'
import { remoteModelCatalogSchema, type RemoteHostPermissions, type RemoteModelCatalog, type RemoteHostResources } from '@ari/contracts/remote'
import type { SessionDefaults } from '../../App'
import type { LastPick } from '../composer/last-pick'
import type { OnboardingOutcome } from '../onboarding/onboarding-completion'
import { rpc } from '../../lib/rpc'
import { useMachines } from './use-machines'
import { ProjectDraft, type ProjectDraftClient } from './ProjectDraft'
import { localProjectDraftClient, remoteProjectDraftClient } from './project-draft-adapter'
import type { ProjectDraftEntry } from './project-draft-registry'
import type { ComposerSeed } from '../composer/Composer'
import type { SessionScope } from '../session/session-client'
import type { SelectionHost } from './machine-policy'
import { isLooseGroup } from './loose-group'
import { canSetUpProjects, UPDATE_FOR_PROJECTS } from './machine-projects'
import { NO_REMOTE, NOT_ON_THIS_PC, useMachineSetup, type MachineSetup } from './machine-setup'
import { remoteCheckout, repositoryGroupKey, type RepositoryGroup } from './repository-groups'

const usable = (catalog: RemoteModelCatalog | null) => catalog?.providers.some((provider) =>
  provider.available !== false && provider.installed !== false && provider.authStatus !== 'unauthenticated' && provider.models.length > 0,
) === true
const resource = (sample: RemoteHostResources | null): SelectionHost['resources'] => sample ? {
  sampledAt: sample.sampledAt ?? 0, available: sample.status === 'available', cpuUtilization: sample.cpuUtilization,
  availableMemoryBytes: sample.availableMemoryBytes, totalMemoryBytes: sample.totalMemoryBytes,
} : null

/**
 * The draft's own group, with what its machines got since it was opened. A project
 * that was just cloned runs this draft before the next list names it.
 */
function liveGroup(entry: ProjectDraftEntry, metadata: ReturnType<typeof useMachines>, setup: MachineSetup | null): RepositoryGroup {
  const checkouts = [...entry.group.checkouts]
  const add = (checkout: RepositoryGroup['checkouts'][number]) => {
    if (!checkouts.some((item) => item.hostId === checkout.hostId && item.projectId === checkout.projectId)) checkouts.push(checkout)
  }
  for (const machine of metadata.machines)
    for (const project of metadata.inventories.get(machine.id)?.projects ?? []) {
      const checkout = remoteCheckout(machine, project)
      if (repositoryGroupKey(checkout) === entry.groupId) add(checkout)
    }
  if (setup?.projectId && setup.groupId === entry.groupId)
    add({ hostId: setup.hostId, hostName: setup.hostName, projectId: setup.projectId, name: entry.group.name,
      checkoutLabel: entry.group.name, local: false, repository: null })
  return checkouts.length === entry.group.checkouts.length ? entry.group : { ...entry.group, checkouts }
}

/** Why a machine cannot clone this project, before anybody asks it to. */
function cloneReason(group: RepositoryGroup, machine: MachineView, permissions: RemoteHostPermissions | null | undefined): string | null {
  if (!group.checkouts.some((checkout) => checkout.local)) return NOT_ON_THIS_PC
  // A project is grouped by its remote; one without is a group of its own.
  if (group.id.startsWith('checkout:')) return NO_REMOTE
  if (machine.status !== 'connected') return null
  if (!canSetUpProjects(machine)) return UPDATE_FOR_PROJECTS
  return permissions?.projectScope.kind === 'ids' ? 'This machine gives this PC only some of its projects.' : null
}

function selectionHosts(entry: ProjectDraftEntry, group: RepositoryGroup, projects: Project[], metadata: ReturnType<typeof useMachines>,
  samples = metadata.resources): SelectionHost[] {
  // A chat's folder is made when it starts, so there is no project to find.
  const loose = isLooseGroup(entry.groupId)
  return [
    { id: 'local', name: 'This PC', connected: true, compatible: true,
      hasProject: loose || group.checkouts.some((checkout) => checkout.local && projects.some((project) => project.id === checkout.projectId && project.status !== 'missing')),
      usableCatalog: usable(metadata.localModels), preference: metadata.preferences.hostTiers.local ?? 'normal',
      resources: resource(samples.get('local') ?? null) },
    ...metadata.machines.map((machine) => {
      const inventory = metadata.inventories.get(machine.id)
      return { id: machine.id, name: machine.name, connected: machine.status === 'connected',
        compatible: machine.versionReady !== false && machine.identity?.machinesExtensions?.operations.includes('session.desktop.create') === true,
        connects: machine.status === 'offline' && machine.identity !== null,
        ...(loose ? {} : { cloneReason: cloneReason(group, machine, inventory?.permissions) }),
        hasProject: group.checkouts.some((checkout) => checkout.hostId === machine.id &&
          (loose || inventory?.projects.some((project) => project.id === checkout.projectId && project.status !== 'missing'))),
        usableCatalog: inventory?.permissions !== null && inventory?.permissions !== undefined && usable(inventory?.catalog ?? null),
        preference: metadata.preferences.hostTiers[machine.id] ?? 'normal', resources: resource(samples.get(machine.id) ?? null),
      }
    }),
  ].filter((host) => !entry.lead || host.id === 'local')
}

export function ProjectDraftPane({ entry, remembered, setup, projects, defaults, createLocal, onCreated, projectChoices, onSwitchProject, onNewProject, empty, onSetUpAgent, recents, onOpenRecent }: {
  entry: ProjectDraftEntry
  /** The agent setup left behind; null when nobody has chosen one. */
  remembered: LastPick | null
  /** The setup finished last in this window. */
  setup: OnboardingOutcome | null
  projects: Project[]
  defaults: SessionDefaults
  createLocal: (projectId: string, defaults: Partial<SessionDefaults>) => Promise<string>
  projectChoices?: readonly { id: string; name: string }[]
  onSwitchProject?: (groupId: string) => void
  onNewProject?: () => void
  empty?: boolean
  onSetUpAgent?: () => void
  recents?: readonly SessionSummary[]
  onOpenRecent?: (sessionId: string) => void
  onCreated: (scope: SessionScope, seed?: ComposerSeed, pick?: ProjectAgent) => void
}) {
  const metadata = useMachines()
  const machineSetup = useMachineSetup(entry.id)
  const group = useMemo(() => liveGroup(entry, metadata, machineSetup), [entry, metadata, machineSetup])
  const latest = useRef({ metadata, projects, defaults, remembered, createLocal, group })
  latest.current = { metadata, projects, defaults, remembered, createLocal, group }
  const { refreshInventory } = metadata
  const added = machineSetup?.projectId
  // The sidebar and the other pickers learn about the new project now, not at the next poll.
  useEffect(() => { if (added) void refreshInventory() }, [added, refreshInventory])
  const clients = useMemo(() => new Map<string, ProjectDraftClient>(), [entry.id])
  const clientFor = useCallback((hostId: string) => {
    const previous = clients.get(hostId)
    if (previous) return previous
    const client = hostId === 'local' ? localProjectDraftClient({
      catalog: async () => {
        // Same safe host catalog reader. Remote drafts never mount local probes.
        const snapshot = await rpc.invoke('machines.localSnapshot')
        const catalog = remoteModelCatalogSchema.parse((snapshot as { models?: unknown }).models)
        void latest.current.metadata.refreshInventory()
        return catalog
      },
      create: (projectId, pick, workspaceMode) => latest.current.createLocal(projectId, {
        ...pick, workspaceMode, ...(entry.lead ? { lead: true } : {}),
      }),
    }) : remoteProjectDraftClient(hostId, entry.id)
    clients.set(hostId, client)
    return client
  }, [clients, entry.id, entry.lead])
  const defaultFor = useCallback((hostId: string, projectId: string) => {
    if (hostId !== 'local')
      return latest.current.metadata.inventories.get(hostId)?.projects.find((project) => project.id === projectId)?.defaultAgent ?? null
    const { defaults, projects, remembered } = latest.current
    return projects.find((project) => project.id === projectId)?.defaultAgent ?? {
      driverKind: remembered?.driverKind ?? null,
      modelId: remembered?.driverKind === 'ari-core' ? remembered.modelId : null,
      permissionMode: defaults.permissionMode, effort: null,
    }
  }, [])
  const hosts = useMemo(() => selectionHosts(entry, group, projects, metadata), [entry, group, projects, metadata])
  const refreshHosts = useCallback(async (hostIds: readonly string[]) => {
    const samples = await latest.current.metadata.refreshResources(hostIds)
    return selectionHosts(entry, latest.current.group, latest.current.projects, latest.current.metadata, samples)
  }, [entry])
  const autoReady = metadata.inventoryReady
  return <ProjectDraft draftId={entry.id} setup={setup} machineSetup={machineSetup} group={group} hosts={hosts} initialHostId={entry.initialHostId}
    autoEnabled={metadata.preferences.autoEnabled} autoReady={autoReady} lastManualHostId={metadata.preferences.projectHosts[entry.groupId]}
    projectChoices={projectChoices} onSwitchProject={onSwitchProject} onNewProject={onNewProject} empty={empty} onSetUpAgent={onSetUpAgent} recents={recents} onOpenRecent={onOpenRecent}
    clientFor={clientFor} defaultFor={defaultFor} refreshHosts={refreshHosts} onCreated={onCreated}
    onRememberHost={(hostId) => { void rpc.invoke('machines.rememberProjectHost', { projectKey: entry.groupId, machineId: hostId })
      .then(() => metadata.refreshInventory()).catch(() => undefined) }} />
}
