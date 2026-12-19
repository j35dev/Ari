import { COWORK_ASKS_MAX, COWORK_MENTIONS_MAX, type CoworkSnapshot } from '@ari/contracts/cowork'
import { forgetUpload, uploadFile } from './cowork-files'
import { readMentions } from './cowork-mentions'
import { coworkOp, ensureAgentSetup } from './cowork-store'

/**
 * Posts a message and calls on whoever it names. The writer's own agent needs
 * a folder to work in first; closing that dialog keeps the message unsent, and
 * this answers false.
 */
export async function sendMessage(input: {
  teamId: string
  snapshot: CoworkSnapshot
  projectId: string
  /** The thread, or a way to make it once there is something to send. */
  threadId: string | (() => Promise<string>)
  text: string
  picked: ReadonlyMap<string, string>
  files?: readonly File[]
}): Promise<string | false> {
  const { teamId, snapshot, projectId, text, files = [] } = input
  const { mentions, ask } = readMentions(text, snapshot.members, snapshot.me, input.picked)
  if (ask.length > COWORK_ASKS_MAX)
    throw new Error(`One message can ask at most ${String(COWORK_ASKS_MAX)} agents.`)
  if (ask.some((entry) => entry.ownerId === snapshot.me)) {
    if (!(await ensureAgentSetup(teamId, projectId))) return false
  }
  const uploaded = await Promise.all(files.map((file) => uploadFile(teamId, file)))
  const threadId = typeof input.threadId === 'string' ? input.threadId : await input.threadId()
  await coworkOp(teamId, {
    op: 'message.send',
    threadId,
    text,
    ...(mentions.length > 0 ? { mentions: mentions.slice(0, COWORK_MENTIONS_MAX) } : {}),
    ...(ask.length > 0 ? { ask } : {}),
    ...(uploaded.length > 0 ? { files: uploaded.map((file) => file.id) } : {}),
  })
  files.forEach(forgetUpload)
  return threadId
}
