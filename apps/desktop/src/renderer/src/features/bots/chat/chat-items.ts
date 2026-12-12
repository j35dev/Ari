import type { Message } from '@ari/contracts/message'
import { groupBlocks } from '../../transcript/groupBlocks'
import { pendingToolCallIds, splitBlocks } from '../../transcript/splitBlocks'
import { effectiveToolName } from '../../transcript/toolLabels'
import type { ToolGroupRow, TranscriptBlock, TranscriptImage } from '../../transcript/types'

/** When a turn ran, from the journal's `turn.started` and `turn.settled`. */
export interface ChatTurn {
  startedAt: number
  endedAt: number | null
  /** The turn began on this subscription, so its text should reveal even if it settles in one frame. */
  startedLive?: boolean
  error?: string
  interrupted?: boolean
}

/** A session the bot started in a project, and the message it followed. */
export interface ChatSpawn {
  sessionId: string
  title: string
  at: number
  afterMessageId: string | null
}

export type BotPiece =
  | { kind: 'bubble'; key: string; text: string }
  | { kind: 'note'; key: string; tone: 'error' | 'notice' | 'stopped'; text: string }
  | { kind: 'session'; key: string; sessionId: string; title: string }

/** Everything the bot said in one stretch, drawn as its bubbles and tool line. */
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
  /** Plain-language activity for an outstanding tool in the live turn, when identifiable. */
  toolStatus: string | null
  startedLive: boolean
  at: number | null
}

export function replyHasWork(group: BotGroup): boolean {
  return (
    group.toolStatus !== null ||
    group.stepCount > 0 ||
    group.pieces.some((piece) => piece.kind === 'session')
  )
}

export interface MeItem {
  kind: 'me'
  key: string
  text: string
  images: TranscriptImage[]
  queued?: boolean
}

/** A small centred line: a routine ran, another bot asked, a session reported back. */
export interface EventItem {
  kind: 'event'
  key: string
  icon: 'routine' | 'bot' | 'session' | 'stopped'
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

/**
 * A line that starts structure markdown keeps together: a list, quote, table,
 * code fence, or an indented continuation. Such a block joins the prose before
 * it, so a lead-in stays with what it introduces. The test is deliberately on
 * the first character alone, so it can never change its mind as the line
 * streams in. A `#` is not structure here: an issue reference is far more
 * common in a bot's reply, and a heading simply starts a bubble of its own.
 */
const STRUCTURED_START = /^[\s\d>`~|*+-]/

/**
 * A reply of a few plain paragraphs reads as a few bubbles, the way a person
 * sends several short messages. A structured block stays with the prose before
 * it; only a new plain paragraph starts a new bubble. A block is committed
 * only once that next paragraph begins, so a reply that streams in never makes
 * earlier bubbles merge or split again.
 */
export function splitBubbles(text: string): string[] {
  const trimmed = text.trim()
  if (trimmed === '') return []
  const blocks: string[] = []
  let lines: string[] = []
  let blank = false
  let fence: string | null = null

  const flush = (): void => {
    const block = lines.join('\n').trim()
    if (block !== '') blocks.push(block)
    lines = []
    blank = false
  }

  for (const line of trimmed.split('\n')) {
    if (fence !== null) {
      lines.push(line)
      const close = /^\s*(`{3,}|~{3,})\s*$/.exec(line)
      if (close?.[1]?.startsWith(fence)) fence = null
      continue
    }
    const open = /^\s*(`{3,}|~{3,})/.exec(line)
    if (open?.[1]) {
      if (blank) lines.push('')
      lines.push(line)
      fence = open[1]
      blank = false
      continue
    }
    if (line.trim() === '') {
      blank = true
      continue
    }
    if (blank) {
      if (STRUCTURED_START.test(line)) lines.push('')
      else flush()
      blank = false
    }
    lines.push(line)
  }
  flush()
  return blocks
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

function pendingToolStatus(blocks: TranscriptBlock[], turnId: string | null): string | null {
  if (turnId === null) return null
  // A result can land on the other side of a bubble or a steered message.
  const turnBlocks = blocks.filter((block) => block.turnId === turnId)
  const pending = pendingToolCallIds(turnBlocks)
  const call = turnBlocks.findLast(
    (block) =>
      block.kind === 'tool-call' && block.callId !== undefined && pending.has(block.callId),
  )
  const name = effectiveToolName(call?.name, call?.argsJson).toLowerCase().replace(/[_-]/g, '')
  switch (name) {
    case 'websearch':
      return 'Searching the web'
    case 'webfetch':
      return 'Reading a web page'
    case 'browsernavigate':
      return 'Opening a web page'
    case 'browsersnapshot':
    case 'browserstate':
    case 'browserscreenshot':
      return 'Inspecting a web page'
    case 'bash':
    case 'powershell':
    case 'shell':
    case 'execcommand':
    case 'runterminalcommand':
      return 'Running a command'
    case 'read':
    case 'readfile':
      return 'Reading a file'
    default:
      return null
  }
}

/**
 * Turns a session's messages into a messaging thread. The user's own messages
 * go right; messages some other sender wrote into the session become event
 * lines; the bot's text becomes bubbles grouped per stretch; its tool calls,
 * results and reasoning fold into that group's single step line.
 */
export function chatItems(messages: Message[], context: ChatContext): ChatItem[] {
  const blocks = splitBlocks(messages)
  const rows = groupBlocks(blocks)
  const byId = new Map(messages.map((message) => [message.id, message]))
  const items: ChatItem[] = []
  const groupedTurns = new Set<string>()
  let group: BotGroup | null = null

  const startedTitle = (sessionId: string): string | undefined => {
    const spawn = context.spawns?.find((entry) => entry.sessionId === sessionId)
    return spawn === undefined ? undefined : `"${spawn.title || 'A session'}"`
  }

  const botGroup = (key: string, turnId: string | null, at: number | null): BotGroup => {
    if (group !== null && group.turnId === turnId) return group
    const turn = turnId === null ? undefined : context.turns?.get(turnId)
    // Keep the first reply's identity from the waiting row through to the answer.
    const firstInTurn = turnId !== null && !groupedTurns.has(turnId)
    if (turnId !== null) groupedTurns.add(turnId)
    group = {
      kind: 'bot',
      key: firstInTurn ? `turn:${turnId}` : `bot:${key}`,
      turnId,
      pieces: [],
      steps: [],
      stepCount: 0,
      durationMs:
        turn !== undefined && turn.endedAt !== null ? turn.endedAt - turn.startedAt : null,
      live: false,
      toolStatus: null,
      startedLive: turn?.startedLive ?? false,
      at: at ?? turn?.endedAt ?? null,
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
    const at = byId.get(messageIdOf(row.key))?.createdAt ?? null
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
      target.pieces.push({ kind: 'bubble', key: `${row.key}/${index}`, text })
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

  if (context.running) {
    const last = items.at(-1)
    const activeTurnId = [...(context.turns ?? [])].findLast(
      ([, turn]) => turn.endedAt === null,
    )?.[0]
    const lastTurnId = last?.kind === 'bot' ? last.turnId : undefined
    const settledAt = lastTurnId ? (context.turns?.get(lastTurnId)?.endedAt ?? null) : null
    const writing =
      last?.kind === 'bot' &&
      settledAt === null &&
      (activeTurnId === undefined || activeTurnId === lastTurnId)
    const promptTurnId =
      last && last.kind !== 'bot' ? byId.get(messageIdOf(last.key))?.turnId : null
    const reply = writing ? last : botGroup('pending', activeTurnId ?? promptTurnId ?? null, null)
    reply.live = true
    reply.toolStatus = pendingToolStatus(blocks, reply.turnId)
    reply.durationMs = null
  }
  const interrupted = new Set(
    [...(context.turns ?? [])].filter(([, turn]) => turn.interrupted).map(([id]) => id),
  )
  for (let index = items.length - 1; index >= 0 && interrupted.size > 0; index--) {
    const item = items[index]!
    const turnId = item.kind === 'bot' ? item.turnId : byId.get(messageIdOf(item.key))?.turnId
    if (!turnId || !interrupted.delete(turnId)) continue
    const key = `stopped:${turnId}`
    if (item.kind === 'bot') {
      item.pieces.push({ kind: 'note', key, tone: 'stopped', text: 'Stopped' })
      item.at ??= context.turns?.get(turnId)?.endedAt ?? null
    } else items.splice(index + 1, 0, { kind: 'event', key, icon: 'stopped', text: 'Stopped' })
  }
  // A stretch with nothing said and nothing done has nothing to draw.
  const shown = items.filter(
    (item) => item.kind !== 'bot' || item.pieces.length > 0 || item.stepCount > 0 || item.live,
  )
  // A message waiting its turn is still something the user said: it shows at once.
  ;(context.queued ?? []).forEach((text, index) => {
    shown.push({ kind: 'me', key: `queued:${String(index)}`, text, images: [], queued: true })
  })
  return shown
}
