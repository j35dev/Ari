import { isLooseSession, LOOSE_GROUP_NAME } from '@ari/contracts/loose'
import { projectLabel } from '@ari/contracts/project'
import type { RemoteProject } from '@ari/contracts/remote'

/** The filter value that stands for every chat without a project. */
export const LOOSE_PLACE = 'loose'

/** Where a session lives, as a person reads it: a project's icon and name, or "Chats". */
export interface Place {
  emoji: string | null
  label: string
}

export function placeOf(
  projects: readonly Pick<RemoteProject, 'id' | 'name'>[],
  projectId: string,
): Place | null {
  if (isLooseSession({ projectId })) return { emoji: null, label: LOOSE_GROUP_NAME }
  const project = projects.find((entry) => entry.id === projectId)
  return project === undefined ? null : projectLabel(project.name)
}
