import type { RemoteApproval, RemoteAttention, RemoteInput } from '@ari/contracts/remote'
import { effectiveToolName, humanizeToolName, parseToolArgs, stringArg } from '@ari/ui/tool-labels'

const COMMAND_KEYS = ['command', 'cmd', 'script']
const PATH_KEYS = ['file_path', 'filePath', 'target_file', 'path']
const SUBJECT_KEYS = [...COMMAND_KEYS, ...PATH_KEYS, 'pattern', 'query', 'url']
/** Exact names only: a guess from a name fragment must never word a permission request. */
const EDIT_TOOLS = new Set([
  'edit',
  'multiedit',
  'write',
  'write_file',
  'apply_patch',
  'create_file',
])

export interface ApprovalText {
  /** "Run this command?" */
  question: string
  /** The command or the file, exactly as the agent gave it. */
  subject: string | null
  /** The agent's own words for why, when it gave any. */
  reason: string | null
}

/** A permission request in the words both the home deck and the chat use. */
export function describeApproval(approval: RemoteApproval): ApprovalText {
  const name = effectiveToolName(approval.toolName, approval.summaryJson)
  const payload = parseToolArgs(approval.summaryJson)?.payload
  const subject = payload === undefined ? null : stringArg(payload, SUBJECT_KEYS)
  const reason = payload === undefined ? null : stringArg(payload, ['description'])
  const question =
    payload !== undefined && stringArg(payload, COMMAND_KEYS) !== null
      ? 'Run this command?'
      : payload !== undefined &&
          EDIT_TOOLS.has(name.toLowerCase()) &&
          stringArg(payload, PATH_KEYS) !== null
        ? 'Edit this file?'
        : `Allow ${humanizeToolName(name)}?`
  return { question, subject, reason }
}

export function parseChoices(choicesJson: string | null): string[] {
  if (choicesJson === null) return []
  try {
    const parsed: unknown = JSON.parse(choicesJson)
    return Array.isArray(parsed)
      ? parsed.filter((entry): entry is string => typeof entry === 'string')
      : []
  } catch {
    return []
  }
}

/** One thing waiting on the user: one approval, or one question. */
export interface DeckCard {
  /** The request's own id, so an answered card never comes back under another. */
  id: string
  sessionId: string
  projectId: string
  title: string
  updatedAt: number
  request: { kind: 'approval'; approval: RemoteApproval } | { kind: 'question'; input: RemoteInput }
}

/** Every pending request as its own card, in the order the sessions are given. */
export function deckCards(
  items: RemoteAttention['items'],
  answered: ReadonlySet<string> = new Set(),
): DeckCard[] {
  return items.flatMap((item) => {
    const of = {
      sessionId: item.sessionId,
      projectId: item.projectId,
      title: item.title,
      updatedAt: item.updatedAt,
    }
    return [
      ...item.pendingApprovals.map((approval) => ({
        ...of,
        id: approval.approvalId,
        request: { kind: 'approval' as const, approval },
      })),
      ...item.pendingInputs.map((input) => ({
        ...of,
        id: input.inputId,
        request: { kind: 'question' as const, input },
      })),
    ].filter((card) => !answered.has(card.id))
  })
}
