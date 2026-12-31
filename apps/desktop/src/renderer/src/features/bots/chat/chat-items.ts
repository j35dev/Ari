import type { QueuedMessage } from '@ari/contracts/attachments'
import type { Message } from '@ari/contracts/message'
import { needsFreshConversation, readableFailure } from '@ari/contracts/missing-conversation'
import { groupBlocks } from '../../transcript/groupBlocks'
import { pendingToolCallIds, splitBlocks } from '../../transcript/splitBlocks'
import { effectiveToolName } from '../../transcript/toolLabels'
import type {
  GroupedRow,
  ToolGroupRow,
  TranscriptBlock,
  TranscriptImage,
} from '../../transcript/types'
import {
  asPost,
  linksOnly,
  siteOf,
  splitCards,
  type Card,
  type CardSegment,
  type PostPlatform,
} from '@ari/contracts/bot-cards'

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
  | {
      kind: 'bubble'
      key: string
      text: string
      /**
       * The bot narrating its own work ("I'll check the releases first") before
       * it went and did it. Shown as its live status, not kept as a message.
       */
      narration?: boolean
    }
  | { kind: 'card'; key: string; card: Card }
  | {
      kind: 'note'
      key: string
      tone: 'error' | 'notice' | 'stopped'
      text: string
      /** A fresh provider conversation is the way out of this failure. */
      startFresh?: boolean
    }
  | { kind: 'session'; key: string; sessionId: string; title: string }

/** A page the bot read or opened while it worked. */
export interface WorkSource {
  url: string
  title: string | null
  site: string
}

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
  /** Pages the bot read or opened in this stretch, oldest first, one per URL. */
  sources: WorkSource[]
  /** When the turn began, for the live elapsed time. */
  startedAt: number | null
  startedLive: boolean
  at: number | null
}

/** A card and when the bot handed it over, for the Inbox. */
export interface DatedCard {
  card: Card
  at: number | null
}

/** Every finished card in the chat, newest first, each once. */
export function chatCards(items: readonly ChatItem[]): DatedCard[] {
  const seen = new Set<string>()
  const out: DatedCard[] = []
  for (let i = items.length - 1; i >= 0; i--) {
    const item = items[i]!
    if (item.kind !== 'bot') continue
    for (const piece of item.pieces) {
      if (piece.kind !== 'card' || !piece.card.complete || seen.has(piece.card.id)) continue
      seen.add(piece.card.id)
      out.push({ card: piece.card, at: item.at })
    }
  }
  return out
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
  /** Set while the bot has not read it. */
  pending?: QueuedMessage
}

/** A small centred line: a routine ran, another bot asked, a session reported back. */
export interface EventItem {
  kind: 'event'
  key: string
  icon: 'routine' | 'bot' | 'session' | 'stopped'
  text: string
  /** The message behind the line, for a tooltip. */
  detail?: string
  /** The turn a routine's message started, so a run with nothing to say can leave no trace. */
  turnId?: string | null
}

export type ChatItem = BotGroup | MeItem | EventItem

export interface ChatContext {
  botName: string
  running: boolean
  turns?: ReadonlyMap<string, ChatTurn>
  spawns?: readonly ChatSpawn[]
  /** Older messages are still to come, so a session started among them waits for its place. */
  earlierPending?: boolean
  /** What the user sent and the bot has not read: not in the transcript until it does. */
  pending?: readonly QueuedMessage[]
  /** A routine's name by id, for the line that marks its run. */
  routineName?: (routineId: string) => string | undefined
  /** Who a session id belongs to, when another bot or session wrote in. */
  senderName?: (sessionId: string) => string | undefined
  /** Formats a message time for an event line. */
  when?: (at: number) => string
  /** Where this bot's plain drafts are meant to go, e.g. X for a bot that writes tweets; null for most bots. */
  draftPlatform?: PostPlatform | null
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

/** What a finished text says, split once for as long as its block lives. */
const segmentsByBlock = new WeakMap<TranscriptBlock, readonly CardSegment[][]>()

function segmentsOf(row: TranscriptBlock, streaming: boolean): readonly CardSegment[][] {
  const known = streaming ? undefined : segmentsByBlock.get(row)
  if (known) return known
  const segments = splitBubbles(row.text ?? '').map((text) => splitCards(text, streaming))
  if (!streaming) segmentsByBlock.set(row, segments)
  return segments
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
 * A tool's own name without its server prefix, lower-case and unpunctuated:
 * `mcp.ari-browser.browser_navigate` and `mcp__ari-web__web_fetch` read as
 * `browsernavigate` and `webfetch`.
 */
function compactToolName(call: TranscriptBlock | undefined): string {
  let name = effectiveToolName(call?.name, call?.argsJson)
  // Codex wraps MCP calls as `execute` with the real tool inside its arguments.
  if (/^(execute|exec|tool|mcp|call)$/i.test(name.trim()) && call?.argsJson) {
    try {
      const args = JSON.parse(call.argsJson) as {
        title?: unknown
        tool?: unknown
        input?: { tool?: unknown }
      }
      const inner = args.input?.tool ?? args.tool ?? args.title
      if (typeof inner === 'string' && inner.trim()) name = inner
    } catch {
      // Keep the outer name.
    }
  }
  const own = name.split(/\.|__/).at(-1) ?? name
  return own.toLowerCase().replace(/[_-]/g, '')
}

const MAX_SOURCE_SCAN = 40_000

/** Every `{url, title}` a tool's arguments or result mention, including JSON inside strings. */
function collectUrls(value: unknown, found: Map<string, string | null>, depth = 0): void {
  if (depth > 8 || value === null || value === undefined) return
  if (typeof value === 'string') {
    const text = value.trim()
    if ((text.startsWith('{') || text.startsWith('[')) && text.length < MAX_SOURCE_SCAN) {
      try {
        collectUrls(JSON.parse(text), found, depth + 1)
      } catch {
        // Not JSON after all.
      }
    }
    return
  }
  if (Array.isArray(value)) {
    for (const entry of value.slice(0, 40)) collectUrls(entry, found, depth + 1)
    return
  }
  if (typeof value !== 'object') return
  const record = value as Record<string, unknown>
  for (const key of ['url', 'finalUrl', 'uri', 'href']) {
    const url = record[key]
    if (typeof url !== 'string' || !/^https?:\/\//.test(url)) continue
    const clean = url.replace(/#.*$/, '')
    const title = typeof record['title'] === 'string' && record['title'] ? record['title'] : null
    if (!found.has(clean) || (title && !found.get(clean))) found.set(clean, title)
    break
  }
  const urls = record['urls']
  if (Array.isArray(urls))
    for (const url of urls)
      if (typeof url === 'string' && /^https?:\/\//.test(url) && !found.has(url))
        found.set(url, null)
  for (const [key, entry] of Object.entries(record))
    if (key !== 'url' && key !== 'urls') collectUrls(entry, found, depth + 1)
}

/** Tools whose URLs are pages the bot read, rather than links it merely mentioned. */
const READING_TOOLS = new Set([
  'webfetch',
  'fetch',
  'browsernavigate',
  'browsersnapshot',
  'navigate',
  'openurl',
  'computeropenurl',
  'readurl',
  'scrape',
])

/**
 * The pages one call read. A chat is worked out again for every streamed frame,
 * and reading each page's result again took longer than drawing the frame.
 */
const pagesByCall = new WeakMap<
  TranscriptBlock,
  { result: TranscriptBlock | undefined; pages: readonly WorkSource[] }
>()

function pagesOf(
  call: TranscriptBlock,
  result: TranscriptBlock | undefined,
): readonly WorkSource[] {
  const known = pagesByCall.get(call)
  if (known && known.result === result) return known.pages
  const urls = new Map<string, string | null>()
  if (READING_TOOLS.has(compactToolName(call)))
    try {
      collectUrls(call.argsJson ? JSON.parse(call.argsJson) : null, urls)
      if (result?.resultJson && result.resultJson.length < MAX_SOURCE_SCAN * 4)
        collectUrls(JSON.parse(result.resultJson), urls)
    } catch {
      // A malformed record names no source.
    }
  const pages = [...urls].map(([url, title]) => ({ url, title, site: siteOf(url) }))
  pagesByCall.set(call, { result, pages })
  return pages
}

function sourcesOf(row: ToolGroupRow): WorkSource[] {
  const found = new Map<string, WorkSource>()
  for (const call of row.calls)
    for (const page of pagesOf(
      call,
      call.callId ? row.resultsByCallId.get(call.callId) : undefined,
    )) {
      const known = found.get(page.url)
      if (!known || (page.title && !known.title)) found.set(page.url, page)
    }
  return [...found.values()]
}

/**
 * The bot announcing its next step: "I'll check the releases first", "Let me
 * look", "Checking CI…". Only that, followed by work, folds into its status;
 * a finding it reported along the way stays a message.
 */
const ANNOUNCES =
  /^(?:I['’]ll|I will|I['’]m (?:going to|about to|now|checking|looking|starting|setting|reading|pulling|gathering|finishing|searching|opening|fetching|running|verifying|confirming)|I am (?:going to|now)|Let me|Let['’]s|Now,? (?:I|let)|Next,? (?:I|let)|First,? (?:I|let)|Ok(?:ay)?,? (?:I|let)|On it|Checking|Looking|Starting|Pulling|Gathering|Reading|Searching|Fetching|Opening|Running|Verifying|Working on)\b/i

function narrates(text: string): boolean {
  if (text.length > 420 || text.includes('\n\n') || /^[\s\d>`~|*+#-]/.test(text)) return false
  return ANNOUNCES.test(text) || /(?:…|\.\.\.|:)$/.test(text.trim())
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
  const name = compactToolName(call)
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
    case 'execute':
    case 'exec':
    case 'runcommand':
    case 'runterminalcommand':
      return 'Running a command'
    case 'read':
    case 'readfile':
      return 'Reading a file'
    default:
      return null
  }
}

function failureNote(key: string, text: string): BotPiece {
  return {
    kind: 'note',
    key,
    tone: 'error',
    text: readableFailure(text),
    ...(needsFreshConversation(text) ? { startFresh: true } : {}),
  }
}

/**
 * What the last pass over a chat read. Handing it to the next one keeps the
 * parts that did not change, so opening a chat again and every streamed frame
 * cost only what is new.
 */
export interface KeptRows {
  blocks: TranscriptBlock[]
  rows: GroupedRow[]
}

/**
 * Turns a session's messages into a messaging thread. The user's own messages
 * go right; messages some other sender wrote into the session become event
 * lines; the bot's text becomes bubbles grouped per stretch; its tool calls,
 * results and reasoning fold into that group's single step line.
 */
export function chatItems(
  messages: Message[],
  context: ChatContext,
  kept: KeptRows = { blocks: [], rows: [] },
): ChatItem[] {
  const blocks = splitBlocks(messages, kept.blocks)
  const rows = groupBlocks(blocks, undefined, kept.rows)
  kept.blocks = blocks
  kept.rows = rows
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
      sources: [],
      startedAt: turn?.startedAt ?? null,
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
      const known = new Set(target.sources.map((source) => source.url))
      for (const source of sourcesOf(row)) if (!known.has(source.url)) target.sources.push(source)
      // What the bot said before going off to work was narrating that work,
      // unless it introduced a card it was handing over.
      target.pieces.forEach((piece, index) => {
        if (piece.kind !== 'bubble' || piece.narration !== undefined) return
        piece.narration = narrates(piece.text) && target.pieces[index + 1]?.kind !== 'card'
      })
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
          event = {
            icon: 'routine',
            text: `${name}${time}`,
            turnId: byId.get(messageIdOf(row.key))?.turnId ?? null,
          }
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
        target.pieces.push(
          row.kind === 'error-note'
            ? failureNote(row.key, text)
            : { kind: 'note', key: row.key, tone: 'notice', text },
        )
      continue
    }
    const said = row.text ?? ''
    if (isQuietMarker(said, context.running && row === rows.at(-1))) continue
    const streaming = context.running && row === rows.at(-1)
    segmentsOf(row, streaming).forEach((segments, index) => {
      segments.forEach((segment, part) => {
        const key = `${row.key}/${String(index)}${part === 0 ? '' : `.${String(part)}`}`
        const previous = target.pieces.at(-1)
        if (segment.kind === 'text') {
          // A plain draft's links were written as the paragraph under it.
          const links =
            previous?.kind === 'card' && previous.card.sources.length === 0
              ? linksOnly(segment.text)
              : null
          if (links && previous?.kind === 'card') previous.card.sources = links
          else target.pieces.push({ kind: 'bubble', key, text: segment.text })
          return
        }
        const card =
          segment.card.type === 'text' && context.draftPlatform
            ? asPost(segment.card, context.draftPlatform)
            : { ...segment.card }
        target.pieces.push({ kind: 'card', key, card })
      })
    })
  }

  const groups = items.filter((item): item is BotGroup => item.kind === 'bot')
  const groupByMessage = new Map<string, BotGroup>()
  if (context.spawns?.length)
    for (const entry of groups)
      for (const piece of entry.pieces) {
        const messageId = messageIdOf(piece.key)
        if (!groupByMessage.has(messageId)) groupByMessage.set(messageId, entry)
      }
  for (const spawn of context.spawns ?? []) {
    if (context.earlierPending && spawn.afterMessageId !== null && !byId.has(spawn.afterMessageId))
      continue
    const piece: BotPiece = {
      kind: 'session',
      key: `session:${spawn.sessionId}`,
      sessionId: spawn.sessionId,
      title: spawn.title,
    }
    const home =
      (spawn.afterMessageId === null ? undefined : groupByMessage.get(spawn.afterMessageId)) ??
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
  const stoppedTurns = new Set(interrupted)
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
  // A turn that failed before the bot wrote anything has its reason only in the journal.
  const explained = new Set(
    items.flatMap((item) =>
      item.kind === 'bot' &&
      item.pieces.some((piece) => piece.kind === 'note' && piece.tone === 'error')
        ? [item.turnId]
        : [],
    ),
  )
  const failed = new Map(
    [...(context.turns ?? [])].flatMap(([id, turn]) =>
      turn.error !== undefined && !explained.has(id) ? [[id, turn.error] as const] : [],
    ),
  )
  for (let index = items.length - 1; index >= 0 && failed.size > 0; index--) {
    const item = items[index]!
    const turnId = item.kind === 'bot' ? item.turnId : byId.get(messageIdOf(item.key))?.turnId
    const reason = turnId ? failed.get(turnId) : undefined
    if (!turnId || reason === undefined) continue
    failed.delete(turnId)
    const note = failureNote(`failed:${turnId}`, reason)
    if (item.kind === 'bot') item.pieces.push(note)
    else {
      group = null
      botGroup(`failed:${turnId}`, turnId, null).pieces.push(note)
      items.splice(index + 1, 0, items.pop()!)
    }
  }
  // A routine run that had nothing to tell the user leaves no trace, and one
  // that was stopped before it said anything is a single line.
  const dropped = new Set<ChatItem>()
  const replies = new Map<string, BotGroup>()
  const stopLines = new Map<string, ChatItem>()
  for (const item of items) {
    if (item.key.startsWith('stopped:')) stopLines.set(item.key, item)
    if (item.kind === 'bot' && item.turnId !== null && !replies.has(item.turnId))
      replies.set(item.turnId, item)
  }
  for (const item of items) {
    if (item.kind !== 'event' || item.icon !== 'routine' || !item.turnId) continue
    const turnId = item.turnId
    const reply = replies.get(turnId)
    const said = reply?.pieces.some(
      (piece) =>
        piece.kind === 'card' ||
        piece.kind === 'session' ||
        (piece.kind === 'bubble' && !piece.narration) ||
        (piece.kind === 'note' && piece.tone !== 'stopped'),
    )
    if (reply?.live || said) continue
    if (reply) dropped.add(reply)
    const stopLine = stopLines.get(`stopped:${turnId}`)
    if (stopLine) dropped.add(stopLine)
    if (stoppedTurns.has(turnId)) {
      item.text = `${item.text} · stopped`
      item.icon = 'stopped'
    } else dropped.add(item)
  }
  // A stretch with nothing said and nothing done has nothing to draw.
  const shown = items.filter(
    (item) =>
      !dropped.has(item) &&
      (item.kind !== 'bot' || item.pieces.length > 0 || item.stepCount > 0 || item.live),
  )
  // A message the bot has not read is still something the user said: it shows at once.
  context.pending?.forEach((message, index) => {
    shown.push({
      kind: 'me',
      key: `pending:${message.id ?? String(index)}`,
      text: message.text,
      images: message.attachments.map(({ id, ...image }) => ({ attachmentId: id, ...image })),
      pending: message,
    })
  })
  return shown
}
