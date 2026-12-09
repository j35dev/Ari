import type { Message } from '@ari/contracts/message'
import { groupBlocks } from '../../transcript/groupBlocks'
import { splitBlocks } from '../../transcript/splitBlocks'
import type { ToolGroupRow, TranscriptImage } from '../../transcript/types'

/** When a turn ran, from the journal's `turn.started` and `turn.settled`. */
export interface ChatTurn {
  startedAt: number
  endedAt: number | null
  error?: string
}

/** A session the bot started in a project, and the message it followed. */
export interface ChatSpawn {
  sessionId: string
  title: string
  at: number
  afterMessageId: string | null
}

export type BotPiece =
  | { kind: 'bubble'; key: string; text: string; streaming: boolean }
  | { kind: 'note'; key: string; tone: 'error' | 'notice'; text: string }
  | { kind: 'session'; key: string; sessionId: string; title: string }

/** Everything the bot said in one stretch, drawn as bubbles with its face beside the last. */
export interface BotGroup {
  kind: 'bot'
  key: string
  turnId: string | null
  pieces: BotPiece[]
  /** The bot's tool work in this stretch, collapsed to one line. */
  steps: ToolGroupRow[]
  stepCount: number
  /** How long the turn took; null while it runs or when the journal has no times. */
  durationMs: number | null
  /** The running turn is on this group. */
  live: boolean
  at: number | null
}

export interface MeItem {
  kind: 'me'
  key: string
  text: string
  images: TranscriptImage[]
}

/** A small centred line: a routine ran, another bot asked, a session reported back. */
export interface EventItem {
  kind: 'event'
  key: string
  icon: 'routine' | 'bot' | 'session'
  text: string
  /** The message behind the line, for a tooltip. */
  detail?: string
}

export type ChatItem = BotGroup | MeItem | EventItem

export interface ChatContext {
  botName: string
  running: boolean
  turns?: ReadonlyMap<string, ChatTurn>
  spawns?: readonly ChatSpawn[]
  /** What the user sent while the bot was working: not in the transcript until its turn starts. */
  queued?: readonly string[]
  /** A routine's name by id, for the line that marks its run. */
  routineName?: (routineId: string) => string | undefined
  /** Who a session id belongs to, when another bot or session wrote in. */
  senderName?: (sessionId: string) => string | undefined
  /** Formats a message time for an event line. */
  when?: (at: number) => string
}

const BLOCK_START = /^(\s*([-*+]|\d+[.)])\s|#{1,6}\s|>|\||\s{4,})/

/**
 * A reply of a few plain paragraphs reads as a few bubbles, the way a person
 * sends several short messages. Anything structured (a list, a table, a code
 * fence, a heading) stays one bubble so it is not torn apart.
 */
export function splitBubbles(text: string): string[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  if (trimmed.includes('```') || trimmed.includes('~~~')) return [trimmed]
  const paragraphs = trimmed
    .split(/\n\s*\n/)
    .map((part) => part.trim())
    .filter(Boolean)
  if (paragraphs.length < 2 || paragraphs.length > 4) return [trimmed]
  if (paragraphs.some((part) => part.split('\n').some((line) => BLOCK_START.test(line))))
    return [trimmed]
  return paragraphs
}

function messageIdOf(key: string): string {
  const cut = key.lastIndexOf('#')
  return cut === -1 ? key : key.slice(0, cut)
}

function firstLine(text: string): string {
  return text.trim().split('\n')[0]?.trim() ?? ''
}

/**
 * The header Ari puts ahead of a routine's prompt (`routinePrompt` in the
 * engine). The bot needs it; the user is shown the routine's name instead.
 */
const ROUTINE_HEADER = /^\[Routine "(.+?)": Ari sent this on its schedule[^\n]*\]\n*/

/** A routine run's name and the prompt the user wrote, read off the message Ari sent. */
export function routineMessage(text: string): { name: string | null; prompt: string } {
  const match = ROUTINE_HEADER.exec(text)
  return match
    ? { name: match[1] ?? null, prompt: text.slice(match[0].length) }
    : { name: null, prompt: text }
}

/** What a bot ends a quiet routine run with when it has nothing to tell the user. */
const QUIET_MARKER = '[quiet]'

/**
 * True for a reply that is only the quiet marker, which is a signal to Ari and
 * never something to read. While the reply streams, the marker's opening
 * characters count too, so it does not flash by as a bubble.
 */
function isQuietMarker(text: string, streaming: boolean): boolean {
  const said = text.trim().toLowerCase()
  if (said === '') return false
  return said === QUIET_MARKER || (streaming && QUIET_MARKER.startsWith(said))
}

/**
 * Turns a session's messages into a messaging thread. The user's own messages
 * go right; messages some other sender wrote into the session become event
 * lines; the bot's text becomes bubbles grouped per stretch; its tool calls,
 * results and reasoning fold into that group's single step line.
 */
export function chatItems(messages: Message[], context: ChatContext): ChatItem[] {
  const rows = groupBlocks(splitBlocks(messages))
  const createdAt = new Map(messages.map((message) => [message.id, message.createdAt]))
  const items: ChatItem[] = []
  let group: BotGroup | null = null

  const startedTitle = (sessionId: string): string | undefined => {
    const spawn = context.spawns?.find((entry) => entry.sessionId === sessionId)
    return spawn === undefined ? undefined : `"${spawn.title || 'A session'}"`
  }

  const botGroup = (key: string, turnId: string | null, at: number | null): BotGroup => {
    if (group !== null && group.turnId === turnId) return group
    const turn = turnId === null ? undefined : context.turns?.get(turnId)
    group = {
      kind: 'bot',
      key: `bot:${key}`,
      turnId,
      pieces: [],
      steps: [],
      stepCount: 0,
      durationMs:
        turn !== undefined && turn.endedAt !== null ? turn.endedAt - turn.startedAt : null,
      live: false,
      at,
    }
    items.push(group)
    return group
  }

  for (const row of rows) {
    if (row.kind === 'turn-diff') continue
    if (row.kind === 'tool-group') {
      const first = row.blocks[0]
      const target = botGroup(row.key, first?.turnId ?? null, null)
      target.steps.push(row)
      target.stepCount += row.calls.length
      continue
    }
    if (row.kind === 'subagent') {
      botGroup(row.key, row.call.turnId ?? null, null).stepCount += 1
      continue
    }
    const at = createdAt.get(messageIdOf(row.key)) ?? null
    if (row.role === 'user') {
      const origin = row.origin
      const text = row.text ?? ''
      if (origin === undefined || origin.kind === 'human') {
        group = null
        const previous = items.at(-1)
        // A message's images and its text are one bubble.
        if (previous?.kind === 'me' && messageIdOf(previous.key) === messageIdOf(row.key)) {
          if (row.kind === 'image') previous.images.push(...(row.images ?? []))
          else previous.text = previous.text ? `${previous.text}\n\n${text}` : text
          continue
        }
        items.push({
          kind: 'me',
          key: row.key,
          text: row.kind === 'image' ? '' : text,
          images: row.kind === 'image' ? [...(row.images ?? [])] : [],
        })
        continue
      }
      if (row.kind === 'image') continue
      const time = at !== null && context.when ? `, ${context.when(at)}` : ''
      let event: Omit<EventItem, 'kind' | 'key' | 'detail'> | null
      let detail = firstLine(text)
      switch (origin.kind) {
        case 'routine': {
          // The name the run was sent under outlives a rename or a delete.
          const sent = routineMessage(text)
          const name = sent.name ?? context.routineName?.(origin.routineId) ?? 'Routine'
          event = { icon: 'routine', text: `${name}${time}` }
          detail = firstLine(sent.prompt)
          break
        }
        case 'session': {
          // A session the bot started writes back; anyone else is asking.
          const started = startedTitle(origin.sessionId)
          event =
            started !== undefined
              ? { icon: 'session', text: `${started} wrote to ${context.botName}` }
              : {
                  icon: 'bot',
                  text: `${context.senderName?.(origin.sessionId) ?? 'Another session'} asked ${context.botName}`,
                }
          break
        }
        case 'completion': {
          const only = origin.sessionIds.length === 1 ? origin.sessionIds[0] : undefined
          const started = only === undefined ? undefined : startedTitle(only)
          event = {
            icon: 'session',
            text:
              started !== undefined
                ? `${started} finished`
                : origin.sessionIds.length > 1
                  ? `${String(origin.sessionIds.length)} sessions ${context.botName} started finished`
                  : `A session ${context.botName} started finished`,
          }
          break
        }
        case 'question':
          event = { icon: 'session', text: `A session asked ${context.botName} a question` }
          break
        case 'coordination':
          event = { icon: 'session', text: `An update reached ${context.botName}` }
          break
        default:
          event = null
      }
      if (event === null) continue
      group = null
      items.push({ kind: 'event', key: row.key, ...event, ...(detail ? { detail } : {}) })
      continue
    }
    // The bot's reasoning is work, not conversation.
    if (row.kind === 'thinking' || row.kind === 'tool-call' || row.kind === 'tool-result') continue
    if (row.kind === 'image') continue
    const target = botGroup(row.key, row.turnId ?? null, at)
    target.at = at ?? target.at
    if (row.kind === 'error-note' || row.kind === 'notice') {
      const text = (row.text ?? '').trim()
      if (text)
        target.pieces.push({
          kind: 'note',
          key: row.key,
          tone: row.kind === 'error-note' ? 'error' : 'notice',
          text,
        })
      continue
    }
    const said = row.text ?? ''
    if (isQuietMarker(said, context.running && row === rows.at(-1))) continue
    splitBubbles(said).forEach((text, index) => {
      target.pieces.push({ kind: 'bubble', key: `${row.key}/${index}`, text, streaming: false })
    })
  }

  const groups = items.filter((item): item is BotGroup => item.kind === 'bot')
  for (const spawn of context.spawns ?? []) {
    const piece: BotPiece = {
      kind: 'session',
      key: `session:${spawn.sessionId}`,
      sessionId: spawn.sessionId,
      title: spawn.title,
    }
    const prefix = spawn.afterMessageId === null ? null : `${spawn.afterMessageId}#`
    const home =
      (prefix === null
        ? undefined
        : groups.find((entry) => entry.pieces.some((other) => other.key.startsWith(prefix)))) ??
      groups.at(-1)
    if (home !== undefined) home.pieces.push(piece)
    else {
      const made = botGroup(piece.key, null, spawn.at)
      made.pieces.push(piece)
      groups.push(made)
    }
  }

  const last = items.at(-1)
  if (context.running && last?.kind === 'bot') {
    last.live = true
    last.durationMs = null
    const tail = last.pieces.at(-1)
    if (tail?.kind === 'bubble') tail.streaming = true
  }
  // A stretch with nothing said and nothing done has nothing to draw.
  const shown = items.filter(
    (item) => item.kind !== 'bot' || item.pieces.length > 0 || item.stepCount > 0 || item.live,
  )
  // A message waiting its turn is still something the user said: it shows at once.
  ;(context.queued ?? []).forEach((text, index) => {
    shown.push({ kind: 'me', key: `queued:${String(index)}`, text, images: [] })
  })
  return shown
}
