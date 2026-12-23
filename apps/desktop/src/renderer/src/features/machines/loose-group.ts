import { isChatProjectId, LOOSE_GROUP_NAME, LOOSE_PROJECT_ID } from '@ari/contracts/loose'
import type { RepositoryGroup } from './repository-groups'

/** The sidebar's Chats group and the start page's "No project" share one id. */
export const LOOSE_GROUP_ID = LOOSE_PROJECT_ID
/** What the choice is called where projects are picked. */
export const NO_PROJECT_LABEL = 'No project'

/** True for a chat without a project, by its own folder id or by its group's. */
export function isLooseGroup(projectId: string | null | undefined): boolean {
  return projectId === LOOSE_GROUP_ID || isChatProjectId(projectId)
}

/** Where a chat without a project can start: this PC, and each machine that offers it. */
export function looseGroup(machines: readonly { id: string; name: string }[]): RepositoryGroup {
  const checkout = (hostId: string, hostName: string, local: boolean) => ({
    hostId,
    hostName,
    projectId: LOOSE_PROJECT_ID,
    name: LOOSE_GROUP_NAME,
    checkoutLabel: NO_PROJECT_LABEL,
    repository: null,
    local,
  })
  return {
    id: LOOSE_GROUP_ID,
    name: LOOSE_GROUP_NAME,
    label: null,
    checkouts: [
      checkout('local', 'This PC', true),
      ...machines.map((machine) => checkout(machine.id, machine.name, false)),
    ],
  }
}
