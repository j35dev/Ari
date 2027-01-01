import { useMemo, useRef } from 'react'
import type { SessionSummary } from '@ari/contracts/rpc'
import type { Project } from '@ari/contracts/project'
import { sessionViewKey, type SessionScope } from '../session/session-client'
import {
  groupRepositories,
  projectSessionSummary,
  remoteCheckout,
  type ProjectCheckout,
} from './repository-groups'
import { useMachines } from './use-machines'
import { atRest } from './reaching'
import { isLooseGroup, LOOSE_GROUP_ID, looseGroup } from './loose-group'
import { isTriagePath, TRIAGE_GROUP_ID, TRIAGE_GROUP_KEY } from '../triage/triage-group'

export function useMachineProjects(projects: Project[], localSessions: SessionSummary[]) {
  const { machines, local, inventories } = useMachines()
  const everOurs = useRef(new Set<string>())
  return useMemo(() => {
    const checkouts: ProjectCheckout[] = projects.map((project) => {
      if (isTriagePath(project.path))
        return {
          hostId: 'local',
          hostName: 'This PC',
          projectId: project.id,
          name: 'Ari Triage',
          checkoutLabel: project.path,
          local: true,
          repository: { canonicalKey: TRIAGE_GROUP_KEY },
        }
      const identity = local?.catalog.projects.find(
        (entry) => entry.id === project.id,
      )?.repositoryIdentity
      return {
        hostId: 'local',
        hostName: 'This PC',
        projectId: project.id,
        name: project.name,
        checkoutLabel: project.path,
        local: true,
        repository: identity
          ? {
              canonicalKey: identity.canonicalKey,
              originKey: identity.origin?.canonicalKey,
              label: identity.origin?.displayName,
            }
          : null,
      }
    })
    for (const machine of machines)
      for (const project of inventories.get(machine.id)?.projects ?? [])
        checkouts.push(remoteCheckout(machine, project))
    const groups = groupRepositories(checkouts)
    const groupByCheckout = new Map(
      groups.flatMap((group) =>
        group.checkouts.map(
          (checkout) => [JSON.stringify([checkout.hostId, checkout.projectId]), group.id] as const,
        ),
      ),
    )
    // Agents that sessions here started on a machine. They have one id and two chats, and
    // the one here is theirs; what they started there themselves goes below it.
    const ours = new Set(localSessions.flatMap(({ id, machine }) => (machine ? [id] : [])))
    // One deleted here may still be in the list that was read before.
    for (const id of ours) everOurs.current.add(id)
    const scopes = new Map<string, SessionScope>()
    const hosts = new Map<
      string,
      { name: string; status: string; readOnly: boolean; administrationReason?: string }
    >()
    const project = (summary: SessionSummary, hostId: string): SessionSummary => {
      const machine = machines.find((item) => item.id === hostId)
      const scope: SessionScope =
        hostId === 'local'
          ? { kind: 'local', sessionId: summary.id }
          : { kind: 'remote', machineId: hostId, sessionId: summary.id }
      const key = sessionViewKey(scope)
      scopes.set(key, scope)
      if (scope.kind === 'remote')
        hosts.set(key, {
          name: machine?.name ?? 'Remote machine',
          status: machine && atRest(machine) ? 'not connected' : (machine?.status ?? 'offline'),
          readOnly: machine?.status !== 'connected' || machine.versionReady === false,
          administrationReason: 'Session archive and deletion are unavailable on this host.',
        })
      const groupId = isLooseGroup(summary.projectId)
        ? LOOSE_GROUP_ID
        : (groupByCheckout.get(JSON.stringify([hostId, summary.projectId])) ??
          (scope.kind === 'local'
            ? summary.projectId
            : `checkout:${JSON.stringify([hostId, summary.projectId])}`))
      return projectSessionSummary(
        summary,
        (id) =>
          sessionViewKey(
            scope.kind === 'local' || ours.has(id)
              ? { kind: 'local', sessionId: id }
              : { ...scope, sessionId: id },
          ),
        groupId,
      )
    }
    const sessions = localSessions.map((summary) => project(summary, 'local'))
    for (const machine of machines)
      sessions.push(
        ...(inventories.get(machine.id)?.sessions ?? [])
          .filter(({ id }) => !everOurs.current.has(id))
          .map((summary) => project(summary, machine.id)),
      )
    const sidebarProjects = groups
      .filter((group) =>
        group.checkouts.some(
          (checkout) =>
            !checkout.local || projects.some((item) => item.id === checkout.projectId && item.open),
        ),
      )
      .map((group) => {
        const localCheckout = group.checkouts.find((checkout) => checkout.local)
        const localProject = projects.find((item) => item.id === localCheckout?.projectId)
        return {
          id: group.id,
          name: group.label ? `${group.name} · ${group.label}` : group.name,
          path: localProject?.path,
          status: localProject?.status,
          hostLabel: localCheckout
            ? undefined
            : [...new Set(group.checkouts.map((checkout) => checkout.hostName))].join(', '),
          localProjectId: localProject?.id,
          localActions: group.checkouts.filter((checkout) => checkout.local).length === 1,
        }
      })
    // Folders the user added: a new session can go in any of these, not in a triage.
    const workGroups = groups.filter((group) => group.id !== TRIAGE_GROUP_ID)
    // A machine takes chats only from someone it trusts with every project.
    const loose = looseGroup(
      machines.filter(
        (machine) =>
          machine.identity?.looseChats === true &&
          inventories.get(machine.id)?.permissions?.projectScope.kind === 'all',
      ),
    )
    return { groups, workGroups, loose, sessions, scopes, hosts, sidebarProjects }
  }, [projects, localSessions, machines, local, inventories])
}
