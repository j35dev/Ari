/**
 * Loose chats: sessions a person starts without choosing a project.
 *
 * A session always runs in some folder, so each loose chat gets a plain folder
 * of its own that Ari makes when the chat starts. The folder resolves as a
 * project whose id is `chat_<slug>`, but it is never in the project list: a
 * loose chat is listed under "Chats", not as a project of one.
 *
 * To start one, pass `LOOSE_PROJECT_ID` as the project id of `session.create`
 * (on this computer or from a phone). The host makes the folder, and the
 * created session carries the real `chat_` id. `LOOSE_PROJECT_ID` itself never
 * appears on a stored session.
 */
export const LOOSE_PROJECT_ID = 'loose'
export const CHAT_ID_PREFIX = 'chat_'
/** How people see it, on the desktop and on the phone. */
export const LOOSE_GROUP_NAME = 'Chats'

const CHAT_ID = /^chat_[a-z0-9]+(?:-[a-z0-9]+)*$/

/** True for the folder id of one loose chat. Strict, because the id names a folder. */
export function isChatProjectId(projectId: string | null | undefined): projectId is string {
  return typeof projectId === 'string' && projectId.length <= 80 && CHAT_ID.test(projectId)
}

export function isLooseSession(session: { projectId: string } | null | undefined): boolean {
  return isChatProjectId(session?.projectId)
}
