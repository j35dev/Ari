import type { Bot, BotRoutine, BotStatus, BotView } from '@ari/contracts/bots'
import { askedFor } from '@ari/contracts/bot-format'
import { isHiddenProjectId } from '@ari/contracts/helm'
import { readableFailure } from '@ari/contracts/missing-conversation'
import { finalAssistantText } from '@ari/engine/delegation-state'
import { sessionState } from '@ari/engine/helm'
import type { SessionReadModel } from '@ari/engine/projection'
import type { SessionListEntry } from '@ari/engine/session-store'
import { isQuietReply, oneLine, soonestFire } from '@ari/engine/bot-routines'

const LINE_CHARS = 200

/** What the roster needs from the bot's permanent chat, read off its journal. */
export interface ChatSnapshot {
  /** A turn is running. */
  active: boolean
  /** The running turn waits on an approval or on a question for the user. */
  waiting: string | null
  /** What the running turn last wrote, if anything yet. */
  activity: string | null
  /** The last settled turn. */
  last: {
    stopReason: 'completed' | 'interrupted' | 'error'
    text: string | null
    errorMessage: string | null
    at: number
  } | null
}

/**
 * A reply as one line of plain words for the roster: markdown markers and
 * links reduced to their text, and a reply of drafts summed up as such.
 */
export function plainLine(text: string): string {
  const cards = (text.match(/^ {0,3}(`{3,}|~{3,})ari-(?:card|post)\b/gm) ?? []).length
  let plain = text
    .replace(/^ {0,3}(`{3,}|~{3,})[^\n]*\n[\s\S]*?^ {0,3}\1[ \t]*$/gm, ' ')
    // A reply still being written can stop inside a fence or a bold phrase.
    .replace(/^ {0,3}(?:`{3,}|~{3,})[\s\S]*/m, ' ')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^ {0,3}#{1,6}\s+/gm, '')
    .replace(/^ {0,3}(?:[-*+]|\d+[.)])\s+/gm, '')
    .replace(/^ {0,3}>\s?/gm, '')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/\*\*/g, '')
    .replace(/(^|[^\w*])[*_]([^*_\n]+)[*_](?=[^\w*]|$)/g, '$1$2')
    .replace(/`([^`]+)`/g, '$1')
    .replace(/\s+/g, ' ')
    .trim()
  if (cards > 0) {
    const ready = cards === 1 ? '1 item for you' : `${String(cards)} items for you`
    plain = plain ? `${ready} · ${plain}` : ready
  }
  return plain
}

export function chatSnapshot(model: SessionReadModel): ChatSnapshot {
  const active = model.activeTurnId !== null
  const approval = model.pendingApprovals[0]
  const question = model.pendingInputs[0]
  const waiting = !active
    ? null
    : approval
      ? askedFor(approval.toolName)
      : question
        ? oneLine(question.prompt, LINE_CHARS)
        : null
  const activity = active ? finalAssistantText(model, model.activeTurnId, 2000).text : ''
  const last = model.lastTurn
  // A quiet routine's "[quiet]" is not something the bot said to the user:
  // the roster keeps showing the reply before it.
  const lastText = last ? lastSaid(model) : ''
  return {
    active,
    waiting,
    activity: activity ? oneLine(plainLine(activity), LINE_CHARS) : null,
    last: last
      ? {
          stopReason: last.stopReason,
          text: lastText ? oneLine(plainLine(lastText), LINE_CHARS) || null : null,
          errorMessage: last.errorMessage
            ? oneLine(readableFailure(last.errorMessage), LINE_CHARS)
            : null,
          at: last.settledAt,
        }
      : null,
  }
}

function lastSaid(model: SessionReadModel): string {
  const turns: string[] = []
  for (let i = model.messages.length - 1; i >= 0 && turns.length < 6; i--) {
    const message = model.messages[i]
    if (message?.role !== 'assistant' || !message.turnId || turns.includes(message.turnId)) continue
    if (message.turnId === model.activeTurnId) continue
    turns.push(message.turnId)
    // Room for a reply of several cards, so the roster counts every one.
    const text = finalAssistantText(model, message.turnId, 40_000).text
    if (text && !isQuietReply(text)) return text
  }
  return ''
}

/** A session a bot started in one of the user's projects, with the work under it. */
export interface LaunchedSnapshot {
  sessionId: string
  projectId: string
  title: string
  /** It, or a session below it, has a turn running. */
  working: boolean
  /** It, or a session below it, waits on the user. */
  needsUser: boolean
}

/**
 * The top-level sessions started from any of `ownIds` (a bot's chat and its
 * team threads), found the way Aria finds hers: a root in a real project whose
 * creator is one of them. Archived work and anything in a hidden home is not
 * the bot's work in a project.
 */
export function launchedRoots(
  rows: readonly SessionListEntry[],
  ownIds: ReadonlySet<string>,
): SessionListEntry[] {
  return rows.filter(
    (row) =>
      !row.archived &&
      !row.parentSessionId &&
      !isHiddenProjectId(row.projectId) &&
      row.createdBy?.kind === 'session' &&
      ownIds.has(row.createdBy.sessionId),
  )
}

/** `rootId` and every session delegated beneath it. */
export function subtreeIds(rows: readonly SessionListEntry[], rootId: string): string[] {
  const ids = new Set([rootId])
  let found = true
  while (found) {
    found = false
    for (const row of rows)
      if (!ids.has(row.id) && row.parentSessionId && ids.has(row.parentSessionId)) {
        ids.add(row.id)
        found = true
      }
  }
  return [...ids]
}

/**
 * Folds a launched root and its subtree into one row. Only sessions the
 * listing calls running are loaded: a session cannot wait on anyone without
 * a turn in flight.
 */
export async function launchedSnapshot(
  rows: readonly SessionListEntry[],
  root: SessionListEntry,
  load: (id: string) => Promise<SessionReadModel | null>,
): Promise<LaunchedSnapshot> {
  let working = false
  let needsUser = false
  const byId = new Map(rows.map((row) => [row.id, row]))
  for (const id of subtreeIds(rows, root.id)) {
    if (byId.get(id)?.status !== 'running') continue
    const model = await load(id)
    if (!model || model.activeTurnId === null) continue
    working = true
    if (sessionState(model) === 'needs_user') needsUser = true
  }
  return { sessionId: root.id, projectId: root.projectId, title: root.title, working, needsUser }
}

export interface BotViewInput {
  bot: Bot
  /** Null while the bot has no chat yet, or its journal is gone. */
  chat: ChatSnapshot | null
  launched: readonly LaunchedSnapshot[]
  routines: readonly BotRoutine[]
  unread: boolean
}

/**
 * One roster row. The order of the status checks is the order of urgency:
 * something waiting on the user outranks work in progress, which outranks a
 * failure that is already over.
 */
export function deriveBotView(input: BotViewInput): BotView {
  const { bot, chat, launched } = input
  const working = launched.filter((session) => session.working)
  const blocked = launched.find((session) => session.needsUser)
  const status: BotStatus =
    chat?.waiting || blocked
      ? 'needs-you'
      : chat?.active || working.length > 0
        ? 'working'
        : chat?.last?.stopReason === 'error'
          ? 'error'
          : 'idle'
  let line: string | null
  if (chat?.waiting) line = chat.waiting
  else if (blocked) line = oneLine(`"${blocked.title}" is waiting for you`, LINE_CHARS)
  else if (chat?.active) line = chat.activity ?? 'Working…'
  else if (working.length > 0)
    line = oneLine(
      working.length === 1
        ? `Working on "${working[0]?.title ?? ''}"`
        : `Working on ${String(working.length)} sessions`,
      LINE_CHARS,
    )
  else if (chat?.last?.stopReason === 'error')
    line = chat.last.errorMessage ?? 'The last turn failed.'
  else line = chat?.last?.text ?? null
  return {
    bot,
    status,
    line,
    lineAt: line === null ? null : (chat?.last?.at ?? null),
    unread: input.unread,
    nextRunAt: soonestFire(input.routines),
    routineCount: input.routines.length,
    working: working.map(({ sessionId, projectId, title }) => ({ sessionId, projectId, title })),
  }
}
