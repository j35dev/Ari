import type { RoomAction, RoomDraft, RoomSnapshot, RoomTask } from '@ari/contracts/rooms'

type Mutation = Extract<RoomAction, { requestId: string }>
type WithoutRequest<T> = T extends Mutation ? Omit<T, 'requestId'> : never
export type RoomMutation = WithoutRequest<Mutation>
export const providerNames: Record<string, string> = {
  claude: 'Claude Code',
  codex: 'Codex',
  opencode: 'OpenCode',
  'ari-core': 'Ari Core',
  antigravity: 'Antigravity',
  qoder: 'Qoder',
  grok: 'Grok',
  pi: 'Pi',
  hermes: 'Hermes',
  muse: 'Muse Code',
}
export const taskStatus: Record<RoomTask['status'], string> = {
  open: 'Open',
  claimed: 'In progress',
  review: 'In review',
  accepted: 'Accepted',
}
const draftStates = {
  pending: 'Ready for review',
  changes_requested: 'Changes requested',
  withdrawn: 'Withdrawn',
  superseded: 'Superseded',
}
export function draftStatus(draft: RoomDraft): string {
  return draft.accepted ? 'Accepted' : draftStates[draft.state ?? 'pending']
}
export function awaitingReview(draft: RoomDraft): boolean {
  return !draft.accepted && (!draft.state || draft.state === 'pending')
}
export function roomError(error: unknown): string {
  return error instanceof Error ? error.message : 'The room action failed.'
}
export function memberName(room: RoomSnapshot, id: string | null): string {
  return room.members.find((member) => member.id === id)?.name ?? 'Unassigned'
}
