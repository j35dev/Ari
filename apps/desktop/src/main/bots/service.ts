import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import type { BotControlMethod } from '@ari/contracts/agent-control'
import { ControlFailure, controlParams } from '@ari/contracts/agent-control'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { exceedsPermission } from '@ari/contracts/common'
import { isHelmSession } from '@ari/contracts/helm'
import { asPost, platformHint, splitCards } from '@ari/contracts/bot-cards'
import {
  BOT_CARD_STATES_MAX,
  BOT_RUN_HISTORY,
  botCardStateSchema,
  isBotSession,
  type Bot,
  type BotBlueprint,
  type BotCreate,
  type BotFact,
  type BotKnowledgeFile,
  type BotPatch,
  type BotCardState,
  type BotRoutine,
  type BotRoutineInput,
  type BotRun,
  type BotView,
  type GlobalInboxItem,
} from '@ari/contracts/bots'
import type { Command } from '@ari/contracts/commands'
import type { JournalEvent } from '@ari/contracts/events'
import type { Message, MessageOrigin } from '@ari/contracts/message'
import { readableFailure } from '@ari/contracts/missing-conversation'
import type { Session } from '@ari/contracts/session'
import { BotMemory } from '@ari/engine/bot-memory'
import {
  afterOutcome,
  BotRoutines,
  BotRuns,
  chainRoutinePrompt,
  durationNote,
  isDue,
  isQuietReply,
  newRunId,
  oneLine,
  rearm,
  routinePrompt,
} from '@ari/engine/bot-routines'
import { BotStore, JsonListFile, writeAtomic } from '@ari/engine/bots'
import { BOT_CHAT_STYLE, botChangeNote, type BotPersona } from '@ari/engine/control-preamble'
import { finalAssistantText } from '@ari/engine/delegation-state'
import type { SessionStore } from '@ari/engine/session-store'
import { createLogger } from '@ari/shared/logger'
import { BotKnowledgeStore } from './knowledge'
import {
  chatSnapshot,
  deriveBotView,
  launchedRoots,
  launchedSnapshot,
  subtreeIds,
  type LaunchedSnapshot,
} from './view'
import { evaluateWatcher } from './watcher'

const log = createLogger('desktop:bots')

const SWEEP_INTERVAL_MS = 20_000
/** A routine message that never became a turn is given up on after this long. */
const NEVER_STARTED_MS = 10 * 60_000
/** Deleted bots' session ids kept to recognise a late report; the oldest fall off. */
const RETIRED_SESSIONS_MAX = 500

/** Something a bot said in a team chat. */
export interface TeamReply {
  botId: string
  text: string
  at: number | null
  team?: { id: string; name: string }
}

export interface BotServiceDeps {
  /** What bots said in their teams, so what they handed over there reaches the Inbox too. */
  teamReplies?: () => Promise<TeamReply[]>
  /** Posts the user's words in a team chat. */
  tellTeam?: (teamId: string, text: string) => Promise<unknown>
  /** One folder per bot, plus `teams/`: `<userData>/bots`. */
  dir: string
  store: Pick<SessionStore, 'load' | 'loadExisting' | 'listSessions'>
  /** Journals a new session; the bot's hidden project must already resolve. */
  createSession(session: Session): Promise<void>
  dispatch(
    command: Command,
    origin?: MessageOrigin,
  ): Promise<{ accepted: boolean; reason?: string }>
  /** Deletes a session and everything delegated beneath it. */
  destroySession(sessionId: string): Promise<unknown>
  /** Lets what a bot owns outside its folder go with it, such as its cloud desktop. */
  onDelete?(botId: string): Promise<void>
  /** Closes the bot's own browser tab and forgets its logins. */
  closeBrowser?(botId: string): Promise<void>
  now?: () => number
}

/** What a bot remembers about its own chat between runs of Ari. */
interface BotState {
  /** When the user last opened the chat. */
  seenAt: number
  /** When the bot last said something that deserves a mark. */
  unreadAt: number | null
  /** Per session: the instructions, memory and chat style it has already been told. */
  told: Record<string, Told>
}

interface Told {
  instructions: string
  memory: string
  knowledge?: string
  /** Missing for a chat told before Ari described how replies are shown. */
  style?: string
}

const STYLE_DIGEST = createHash('sha256').update(BOT_CHAT_STYLE).digest('hex').slice(0, 16)

const EMPTY_STATE: BotState = { seenAt: 0, unreadAt: null, told: {} }

/** What one turn run for a bot came back with. */
export interface BotTurnResult {
  sessionId: string
  turnId: string | null
  stopReason: 'completed' | 'interrupted' | 'error'
  /** The bot's final text for that turn; empty when it said nothing. */
  text: string
  errorMessage: string | null
}

function digest(value: string): string {
  return createHash('sha256').update(value).digest('hex').slice(0, 16)
}

/** What Aria is told about a bot it made or changed. */
function agentReceipt(bot: Bot) {
  return {
    botId: bot.id,
    name: bot.name,
    role: bot.role,
    sessionId: bot.sessionId,
    agent: {
      driverKind: bot.driverKind,
      modelId: bot.modelId,
      effort: bot.effort,
      permissionMode: bot.permissionMode,
    },
  }
}

function newSessionId(now: number): string {
  return `sess_${now.toString(36)}_${Math.random().toString(36).slice(2, 8)}`
}

/**
 * What a reply says, as one text. A stream is stored in many small pieces, so
 * neighbours join as they are: anything put between them would break the JSON
 * of a card that was cut across two. Only a tool call starts a new paragraph.
 */
export function spokenText(parts: Message['parts']): string {
  let text = ''
  let broken = false
  for (const part of parts) {
    if (part.type === 'text') {
      if (broken && text !== '') text += '\n\n'
      broken = false
      text += part.text
    } else if (part.type !== 'thinking') broken = true
  }
  return text
}

/**
 * Bots in the main process: the records, each bot's permanent chat, memory,
 * routines and their scheduler, and the roster the shell draws.
 *
 * A bot is not a session. Its chat is an ordinary engine session inside a
 * hidden project whose id is the bot's id, so `isBotSession` is all it takes
 * to tell a bot's chat from the user's sessions, and nothing here adds a field
 * to sessions.
 *
 * Seams for teams (all public, all stable):
 *  - `getBot(id)`, `findBotByName('@name')`, `listBots()` look bots up.
 *  - `createThreadSession(botId, title)` makes a separate session in the bot's
 *    home with the same brain and instructions as its chat.
 *  - `runThreadTurn(sessionId, prompt)` runs one turn there and resolves with
 *    the bot's final text once the turn settles.
 *  - `stopTurn(sessionId)` interrupts it; `runThreadTurn` then resolves with
 *    `stopReason: 'interrupted'`.
 *  - `destroyThreadSession(sessionId)` removes a thread for good.
 */
export class BotService {
  readonly bots: BotStore
  readonly #deps: BotServiceDeps
  readonly #states = new Map<string, BotState>()
  readonly #settled = new Map<string, Set<() => void>>()
  #timer: ReturnType<typeof setInterval> | null = null
  #sweeping: Promise<void> = Promise.resolve()
  #stateTail: Promise<unknown> = Promise.resolve()
  /** Session ids of deleted bots, in `retired-sessions.json` beside the bot folders. */
  readonly #retiredFile: JsonListFile<string>
  #retired: Promise<Set<string>> | null = null

  constructor(deps: BotServiceDeps) {
    this.#deps = deps
    this.#retiredFile = new JsonListFile(join(deps.dir, 'retired-sessions.json'), z.string().min(1))
    this.bots = new BotStore({ dir: deps.dir, ...(deps.now ? { now: deps.now } : {}) })
  }

  #now(): number {
    return this.#deps.now?.() ?? Date.now()
  }

  // ───────── lookups (also the teams seam) ─────────

  listBots(): Promise<Bot[]> {
    return this.bots.list()
  }

  getBot(botId: string): Promise<Bot | null> {
    return this.bots.get(botId)
  }

  /** Looks a bot up by the name typed after an `@`; case and spaces do not matter. */
  findBotByName(name: string): Promise<Bot | null> {
    return this.bots.findByName(name)
  }

  async #require(botId: string): Promise<Bot> {
    const bot = await this.bots.get(botId)
    if (!bot) throw new Error('That bot no longer exists.')
    return bot
  }

  /** The bot a session belongs to: its chat or one of its threads. Null for any other session. */
  async botForSession(session: Pick<Session, 'projectId'> | null | undefined): Promise<Bot | null> {
    return session && isBotSession(session) ? this.bots.get(session.projectId) : null
  }

  memory(botId: string): BotMemory {
    return new BotMemory(this.bots.paths(botId).memory, () => this.#now())
  }

  routines(botId: string): BotRoutines {
    return new BotRoutines(this.bots.paths(botId).routines, botId, () => this.#now())
  }

  runs(botId: string): BotRuns {
    return new BotRuns(this.bots.paths(botId).runs)
  }

  knowledge(botId: string): BotKnowledgeStore {
    return new BotKnowledgeStore(this.bots.paths(botId).knowledge)
  }

  // ───────── per-bot state ─────────

  async #state(botId: string): Promise<BotState> {
    const cached = this.#states.get(botId)
    if (cached) return cached
    let state: BotState = { ...EMPTY_STATE, told: {} }
    try {
      const raw = JSON.parse(
        await readFile(this.bots.paths(botId).state, 'utf8'),
      ) as Partial<BotState>
      state = {
        seenAt: typeof raw.seenAt === 'number' ? raw.seenAt : 0,
        unreadAt: typeof raw.unreadAt === 'number' ? raw.unreadAt : null,
        told: raw.told && typeof raw.told === 'object' ? raw.told : {},
      }
    } catch {
      // A missing or torn file is a bot that has not been opened yet.
    }
    this.#states.set(botId, state)
    return state
  }

  async #patchState(botId: string, change: (state: BotState) => BotState): Promise<void> {
    const next = change(await this.#state(botId))
    this.#states.set(botId, next)
    const save = this.#stateTail
      .catch(() => undefined)
      .then(async () => {
        // The bot may have been deleted while this waited its turn.
        if (await this.bots.get(botId))
          await writeAtomic(this.bots.paths(botId).state, JSON.stringify(next, null, 2))
      })
    this.#stateTail = save
    await save.catch((error: unknown) =>
      log.warn('bot state could not be saved', { botId, error: String(error) }),
    )
  }

  // ───────── roster ─────────

  async list(): Promise<BotView[]> {
    const bots = await this.bots.list()
    if (bots.length === 0) return []
    const rows = await this.#deps.store.listSessions()
    return Promise.all(bots.map((bot) => this.#view(bot, rows)))
  }

  async get(botId: string): Promise<BotView> {
    const bot = await this.#require(botId)
    const sessionId = await this.#chatFor(bot)
    const fresh = sessionId === bot.sessionId ? bot : ((await this.bots.get(botId)) ?? bot)
    return this.#view(fresh, await this.#deps.store.listSessions())
  }

  async #view(bot: Bot, rows: Awaited<ReturnType<SessionStore['listSessions']>>): Promise<BotView> {
    const model = bot.sessionId ? await this.#deps.store.loadExisting(bot.sessionId) : null
    const own = new Set(rows.filter((row) => row.projectId === bot.id).map((row) => row.id))
    const launched: LaunchedSnapshot[] = []
    for (const root of launchedRoots(rows, own))
      launched.push(await launchedSnapshot(rows, root, (id) => this.#deps.store.loadExisting(id)))
    const state = await this.#state(bot.id)
    return deriveBotView({
      bot,
      chat: model?.session ? chatSnapshot(model) : null,
      launched,
      routines: await this.routines(bot.id).list(),
      unread: state.unreadAt !== null && state.unreadAt > state.seenAt,
    })
  }

  // ───────── create, update, delete ─────────

  #session(bot: Bot, title: string): Session {
    const now = this.#now()
    return {
      id: newSessionId(now),
      projectId: bot.id,
      title,
      driverKind: bot.driverKind,
      modelId: bot.modelId,
      effort: bot.effort,
      permissionMode: bot.permissionMode,
      createdBy: { kind: 'human' },
      workspace: { kind: 'project' },
      status: 'idle',
      createdAt: now,
      updatedAt: now,
    }
  }

  async create(input: BotCreate): Promise<BotView> {
    const created = await this.bots.create(input)
    try {
      const session = this.#session(created, created.name)
      await this.#deps.createSession(session)
      await this.bots.update(created.id, { sessionId: session.id })
    } catch (error) {
      // A bot without its chat is nothing the user can talk to.
      await this.bots.delete(created.id).catch(() => undefined)
      throw error
    }
    return this.get(created.id)
  }

  /**
   * Applies a profile edit. Brain changes reach the bot's chat and threads
   * through the engine's own commands, so a running turn finishes on the old
   * provider and the next one starts on the new.
   */
  async update(botId: string, patch: BotPatch): Promise<BotView> {
    const before = await this.#require(botId)
    const bot = await this.bots.update(botId, patch)
    const brain =
      bot.driverKind !== before.driverKind ||
      bot.modelId !== before.modelId ||
      bot.effort !== before.effort
    const permission = bot.permissionMode !== before.permissionMode
    const renamed = bot.name !== before.name
    if (brain || permission || renamed) {
      const rows = await this.#deps.store.listSessions()
      for (const row of rows) {
        if (row.projectId !== bot.id || row.archived) continue
        await this.#applyBrain(bot, row.id, {
          provider: bot.driverKind !== before.driverKind,
          brain,
          permission,
          title: renamed && row.id === bot.sessionId ? bot.name : null,
        }).catch((error: unknown) =>
          log.warn('bot session could not take the new profile', {
            botId,
            sessionId: row.id,
            error: String(error),
          }),
        )
      }
    }
    return this.get(botId)
  }

  async #applyBrain(
    bot: Bot,
    sessionId: string,
    changed: { provider: boolean; brain: boolean; permission: boolean; title: string | null },
  ): Promise<void> {
    const refused = (result: { accepted: boolean; reason?: string }): void => {
      if (!result.accepted) throw new Error(result.reason ?? 'refused')
    }
    // A chat with history carries its conversation to the new provider; the
    // dispatcher treats an empty one as a plain update.
    if (changed.provider)
      refused(
        await this.#deps.dispatch({
          type: 'session.provider.switch',
          sessionId,
          driverKind: bot.driverKind,
          modelId: bot.modelId,
          effort: bot.effort,
        }),
      )
    else if (changed.brain)
      refused(
        await this.#deps.dispatch({
          type: 'session.update',
          sessionId,
          modelId: bot.modelId,
          effort: bot.effort,
        }),
      )
    if (changed.permission || changed.title !== null)
      refused(
        await this.#deps.dispatch({
          type: 'session.update',
          sessionId,
          ...(changed.permission ? { permissionMode: bot.permissionMode } : {}),
          ...(changed.title !== null ? { title: changed.title } : {}),
        }),
      )
  }

  /** Stops the bot's work, then removes its routines, sessions and home. */
  async delete(botId: string): Promise<{ deleted: true }> {
    const bot = await this.#require(botId)
    const rows = await this.#deps.store.listSessions()
    const own = rows.filter((row) => row.projectId === bot.id)
    const ownIds = new Set(own.map((row) => row.id))
    // Work it started in projects stays, as the user's to keep, but stops.
    for (const root of launchedRoots(rows, ownIds))
      for (const id of subtreeIds(rows, root.id)) await this.stopTurn(id)
    for (const row of own) await this.stopTurn(row.id)
    // Before they go: a turn the bot asked for may still settle afterwards, and
    // with its chat missing that report would otherwise be handed to Aria.
    await this.#retire(own.map((row) => row.id))
    for (const row of own) {
      if (row.parentSessionId && ownIds.has(row.parentSessionId)) continue
      await this.#deps.destroySession(row.id).catch((error: unknown) =>
        log.warn('bot session could not be deleted', {
          botId,
          sessionId: row.id,
          error: String(error),
        }),
      )
    }
    await this.#deps.onDelete?.(botId)
    await this.#deps
      .closeBrowser?.(botId)
      .catch((error: unknown) =>
        log.warn('bot browser could not be cleared', { botId, error: String(error) }),
      )
    await this.bots.delete(botId)
    this.#states.delete(botId)
    return { deleted: true }
  }

  async #retiredIds(): Promise<Set<string>> {
    this.#retired ??= this.#retiredFile.read().then((ids) => new Set(ids))
    return this.#retired
  }

  async #retire(sessionIds: readonly string[]): Promise<void> {
    if (sessionIds.length === 0) return
    const known = await this.#retiredIds()
    for (const id of sessionIds) known.add(id)
    await this.#retiredFile
      .mutate((ids) => ({
        items: [...new Set([...ids, ...sessionIds])].slice(-RETIRED_SESSIONS_MAX),
        result: undefined,
      }))
      .catch((error: unknown) =>
        log.warn('deleted bot sessions could not be recorded', { error: String(error) }),
      )
  }

  /**
   * True for a session that was a deleted bot's chat or thread. The engine asks
   * before it reroutes a report whose requester is missing, so work a deleted
   * bot started reports to nobody instead of to Aria.
   */
  async isRetiredSession(sessionId: string): Promise<boolean> {
    return (await this.#retiredIds()).has(sessionId)
  }

  /** The bot whose chat or thread this session is; null for any other session. */
  async botIdForSession(sessionId: string): Promise<string | null> {
    const session = (await this.#deps.store.loadExisting(sessionId))?.session
    return (await this.botForSession(session))?.id ?? null
  }

  async seen(botId: string): Promise<{ seen: true }> {
    await this.#require(botId)
    await this.#patchState(botId, (state) => ({ ...state, seenAt: this.#now() }))
    return { seen: true }
  }

  /**
   * Starts the chat over. The old session is archived rather than deleted:
   * sessions it started in projects keep a requester that still exists, so
   * their late reports are not rerouted to anyone else.
   */
  async resetChat(botId: string): Promise<BotView> {
    const bot = await this.#require(botId)
    const session = this.#session(bot, bot.name)
    await this.#deps.createSession(session)
    await this.bots.update(botId, { sessionId: session.id })
    if (bot.sessionId) {
      await this.stopTurn(bot.sessionId)
      await this.#deps
        .dispatch({ type: 'session.update', sessionId: bot.sessionId, archived: true })
        .catch((error: unknown) =>
          log.warn('old bot chat could not be archived', { botId, error: String(error) }),
        )
    }
    await this.#patchState(botId, (state) => ({ ...state, unreadAt: null, seenAt: this.#now() }))
    return this.get(botId)
  }

  // ───────── memory ─────────

  async memoryList(botId: string): Promise<BotFact[]> {
    await this.#require(botId)
    return this.memory(botId).list()
  }

  async memoryAdd(botId: string, text: string, by: BotFact['by']): Promise<BotFact[]> {
    await this.#require(botId)
    return (await this.memory(botId).add(text, by)).facts
  }

  async memoryRemove(botId: string, factId: string): Promise<BotFact[]> {
    await this.#require(botId)
    return (await this.memory(botId).remove(factId)).facts
  }

  // ───────── knowledge ─────────

  async knowledgeList(botId: string): Promise<BotKnowledgeFile[]> {
    await this.#require(botId)
    return this.knowledge(botId).list()
  }

  async knowledgeAddFile(botId: string, sourcePath: string): Promise<BotKnowledgeFile[]> {
    await this.#require(botId)
    return this.knowledge(botId).addFile(sourcePath)
  }

  async knowledgeAddNote(
    botId: string,
    name: string,
    content: string,
  ): Promise<BotKnowledgeFile[]> {
    await this.#require(botId)
    return this.knowledge(botId).addNote(name, content)
  }

  async knowledgeRemove(botId: string, name: string): Promise<BotKnowledgeFile[]> {
    await this.#require(botId)
    return this.knowledge(botId).remove(name)
  }

  // ───────── blueprints ─────────

  async exportBlueprint(botId: string, extensions: string[] = []): Promise<BotBlueprint> {
    const bot = await this.#require(botId)
    const routines = (await this.routines(botId).list())
      .filter((routine) => routine.schedule.kind !== 'after')
      .slice(0, 10)
      .map((routine) => ({
        name: routine.name,
        prompt: routine.prompt,
        schedule: routine.schedule,
        ...(routine.watch ? { watch: routine.watch } : {}),
        quiet: routine.quiet,
        enabled: routine.enabled,
      }))
    return {
      version: 1,
      name: bot.name,
      role: bot.role,
      instructions: bot.instructions,
      look: bot.look,
      extensions,
      routines,
    }
  }

  async createFromBlueprint(
    input: {
      blueprint: BotBlueprint
      driverKind: Bot['driverKind']
      modelId: Bot['modelId']
      effort?: Bot['effort']
      permissionMode?: Bot['permissionMode']
      accountId?: Bot['accountId']
    },
    installExtensions?: (botId: string, slugs: readonly string[]) => Promise<void>,
  ): Promise<BotView> {
    const { blueprint } = input
    const view = await this.create({
      name: blueprint.name,
      role: blueprint.role,
      instructions: blueprint.instructions,
      driverKind: input.driverKind,
      modelId: input.modelId,
      ...(blueprint.look ? { look: blueprint.look } : {}),
      ...(input.effort === undefined ? {} : { effort: input.effort }),
      ...(input.permissionMode === undefined ? {} : { permissionMode: input.permissionMode }),
      ...(input.accountId === undefined ? {} : { accountId: input.accountId }),
    })
    for (const routine of blueprint.routines) {
      if (routine.schedule.kind === 'after') continue
      await this.routines(view.bot.id)
        .add(routine)
        .catch((error: unknown) =>
          log.warn('blueprint starter routine could not be added', {
            botId: view.bot.id,
            error: String(error),
          }),
        )
    }
    if (installExtensions && blueprint.extensions.length > 0) {
      await installExtensions(view.bot.id, blueprint.extensions).catch((error: unknown) =>
        log.warn('blueprint extensions could not be installed', {
          botId: view.bot.id,
          error: String(error),
        }),
      )
    }
    return this.get(view.bot.id)
  }

  // ───────── cards ─────────

  #cards(botId: string): JsonListFile<BotCardState> {
    return new JsonListFile(this.bots.paths(botId).cards, botCardStateSchema)
  }

  async cardList(botId: string): Promise<BotCardState[]> {
    await this.#require(botId)
    return this.#cards(botId).read()
  }

  /** Records what the user did with a card; a card back to untouched is forgotten. */
  async cardSet(
    botId: string,
    change: {
      id: string
      status?: BotCardState['status']
      text?: string | null
      checked?: number[]
      choice?: string | null
    },
  ): Promise<BotCardState[]> {
    const bot = await this.#require(botId)
    let picked: string | null = null
    const saved = await this.#cards(botId).mutate((items) => {
      const before = items.find((item) => item.id === change.id)
      if (change.choice && change.choice !== before?.choice) picked = change.choice
      const next: BotCardState = {
        id: change.id,
        status: change.status === undefined ? (before?.status ?? null) : change.status,
        text: change.text === undefined ? (before?.text ?? null) : change.text,
        checked: change.checked ?? before?.checked ?? [],
        choice: change.choice === undefined ? (before?.choice ?? null) : change.choice,
        at: this.#now(),
      }
      const rest = items.filter((item) => item.id !== change.id)
      const untouched =
        next.status === null &&
        next.text === null &&
        next.checked.length === 0 &&
        (next.choice ?? null) === null
      const kept = untouched ? rest : [...rest, next]
      const trimmed = kept.slice(-BOT_CARD_STATES_MAX)
      return { items: trimmed, result: trimmed }
    })
    if (picked !== null) await this.#tellChoice(bot, change.id, picked)
    return saved
  }

  #teamReplies(): Promise<TeamReply[]> {
    return this.#deps.teamReplies?.().catch(() => []) ?? Promise.resolve([])
  }

  /** Every card a bot handed over, in its chat and its teams: newest reply first, each once. */
  async #handedOver(
    bot: Bot,
    teamReplies: readonly TeamReply[],
  ): Promise<Pick<GlobalInboxItem, 'card' | 'at' | 'team'>[]> {
    const model = bot.sessionId ? await this.#deps.store.loadExisting(bot.sessionId) : null
    const said: Omit<TeamReply, 'botId'>[] = (model?.messages ?? [])
      .filter((message) => message.role === 'assistant')
      .map((message) => ({ text: spokenText(message.parts), at: message.createdAt ?? null }))
    for (const reply of teamReplies) if (reply.botId === bot.id) said.push(reply)
    said.sort((a, b) => (b.at ?? 0) - (a.at ?? 0))
    const hint = platformHint(bot)
    const seen = new Set<string>()
    // The cards of one reply keep the order they were written in.
    return said.flatMap(({ text, at, team }) =>
      splitCards(text, false).flatMap((segment) => {
        if (segment.kind !== 'card' || !segment.card.complete) return []
        const card =
          segment.card.type === 'text' && hint ? asPost(segment.card, hint) : segment.card
        if (seen.has(card.id)) return []
        seen.add(card.id)
        return [{ card, at, ...(team ? { team } : {}) }]
      }),
    )
  }

  /** The user picked an option on a card, so the bot that asked is told, where it asked. */
  async #tellChoice(bot: Bot, cardId: string, choice: string): Promise<void> {
    const handed = await this.#handedOver(bot, await this.#teamReplies())
    const entry = handed.find(({ card }) => card.id === cardId)
    const option = entry?.card.options.find(({ value }) => value === choice)
    if (!entry || !option) return
    const text = entry.card.title ? `${entry.card.title}\n${option.label}` : option.label
    if (entry.team) await this.#deps.tellTeam?.(entry.team.id, `@${bot.name} ${text}`)
    else if (bot.sessionId)
      await this.#deps.dispatch({
        type: 'message.enqueue',
        live: true,
        sessionId: bot.sessionId,
        text,
        attachments: [],
      })
  }

  /**
   * Cross-bot Inbox ("Morning Desk"): collects cards handed over across every
   * bot's chat, paired with their saved state, newest first.
   */
  async inboxList(
    options: { includeDone?: boolean; limit?: number } = {},
  ): Promise<GlobalInboxItem[]> {
    const includeDone = options.includeDone ?? false
    const limit = options.limit ?? 80
    const [bots, teamReplies] = await Promise.all([this.bots.list(), this.#teamReplies()])
    const items: GlobalInboxItem[] = []
    for (const bot of bots) {
      const [handed, states] = await Promise.all([
        this.#handedOver(bot, teamReplies),
        this.#cards(bot.id).read(),
      ])
      const stateById = new Map(states.map((s) => [s.id, s]))
      for (const entry of handed) {
        const state = stateById.get(entry.card.id) ?? null
        if (!includeDone && state?.status) continue
        items.push({ botId: bot.id, botName: bot.name, botLook: bot.look, state, ...entry })
      }
    }
    return items.sort((a, b) => (b.at ?? 0) - (a.at ?? 0)).slice(0, limit)
  }

  // ───────── what a bot's session is told ─────────

  async #persona(bot: Bot): Promise<BotPersona> {
    const [facts, knowledge] = await Promise.all([
      this.memory(bot.id).list(),
      this.knowledge(bot.id).list(),
    ])
    return {
      name: bot.name,
      role: bot.role,
      instructions: bot.instructions,
      facts: facts.map(({ id, text }) => ({ id, text })),
      knowledge: knowledge.map(({ name, size }) => ({ name, size })),
    }
  }

  #fingerprint(persona: BotPersona): Required<Told> {
    return {
      instructions: digest(`${persona.name}\n${persona.role}\n${persona.instructions}`),
      memory: digest(JSON.stringify(persona.facts)),
      knowledge: digest(JSON.stringify(persona.knowledge ?? [])),
      style: STYLE_DIGEST,
    }
  }

  /**
   * The engine's `botPersona` hook: who the bot is, for a session starting a
   * fresh provider context. It also records what that context was told, so a
   * later edit can be noticed.
   */
  async persona(session: Session): Promise<BotPersona | null> {
    const bot = await this.botForSession(session)
    if (!bot) return null
    const persona = await this.#persona(bot)
    const told = this.#fingerprint(persona)
    await this.#patchState(bot.id, (state) => ({
      ...state,
      told: { ...state.told, [session.id]: told },
    }))
    return persona
  }

  /**
   * The engine's `turnContext` for bot sessions: a note ahead of the next turn
   * when instructions or memory changed since this chat was last told them.
   * A running conversation still holds the old copy, so it needs the new one.
   */
  async turnContext(session: Session): Promise<string | null> {
    const bot = await this.botForSession(session)
    if (!bot) return null
    const persona = await this.#persona(bot)
    const now = this.#fingerprint(persona)
    const told = (await this.#state(bot.id)).told[session.id]
    await this.#patchState(bot.id, (state) => ({
      ...state,
      told: { ...state.told, [session.id]: now },
    }))
    // A chat from before this bookkeeping has nothing to compare against.
    if (!told) return null
    return botChangeNote(persona, {
      instructions: told.instructions !== now.instructions,
      memory: told.memory !== now.memory,
      knowledge: (told.knowledge ?? '') !== now.knowledge,
      style: told.style !== now.style,
    })
  }

  // ───────── the bot's own CLI ─────────

  /** Who runs an `ari bot` command: Aria, or the bot whose session it is. */
  async controlCaller(
    callerId: string,
  ): Promise<{ aria: Session; own: null } | { aria: null; own: Bot }> {
    const session = (await this.#deps.store.loadExisting(callerId))?.session
    const own = await this.botForSession(session)
    if (own) return { aria: null, own }
    if (!session || !isHelmSession(session))
      throw new Error('Bot commands work only inside a bot’s own chat, or from Aria.')
    return { aria: session, own: null }
  }

  /**
   * Answers `ari bot …`. From a bot's session it acts on that bot. From Aria
   * it acts on the bot the command names, and also creates, changes, asks and
   * deletes bots; the engine has already checked the brain and who may call.
   */
  async agentControl(callerId: string, method: BotControlMethod, raw: unknown): Promise<unknown> {
    const { aria, own } = await this.controlCaller(callerId)
    const named = (raw as { botId?: unknown } | null)?.botId
    if (own && named !== undefined && named !== own.id)
      throw new ControlFailure('scope_denied', 'A bot changes only its own memory and routines.')
    if (method === 'bot.list')
      return {
        bots: (await this.list()).map((view) => ({
          botId: view.bot.id,
          name: view.bot.name,
          role: view.bot.role,
          status: view.status,
          ...(own
            ? { you: view.bot.id === own.id }
            : {
                sessionId: view.bot.sessionId,
                driverKind: view.bot.driverKind,
                modelId: view.bot.modelId,
                effort: view.bot.effort,
                permissionMode: view.bot.permissionMode,
              }),
        })),
      }
    if (method === 'bot.create') {
      if (!aria) throw new ControlFailure('scope_denied', 'Only Aria creates bots.')
      const p = controlParams['bot.create'].parse(raw)
      const view = await this.create({
        name: p.name,
        role: p.role ?? '',
        instructions: p.instructions ?? '',
        driverKind: p.driverKind,
        modelId: p.modelId,
        effort: p.effort === 'auto' ? null : (p.effort ?? null),
        ...(p.permissionMode === undefined ? {} : { permissionMode: p.permissionMode }),
      })
      return agentReceipt(view.bot)
    }
    const bot = own ?? (await this.#require(typeof named === 'string' ? named : ''))
    // Aria does not steer a bot that may do more than Aria itself may.
    const steers =
      method === 'bot.update' ||
      method === 'bot.memory.add' ||
      method === 'bot.routine.add' ||
      (method === 'bot.routine.setEnabled' &&
        controlParams['bot.routine.setEnabled'].parse(raw).enabled)
    if (aria && steers && exceedsPermission(bot.permissionMode, aria.permissionMode))
      throw new ControlFailure(
        'scope_denied',
        'This bot has higher permissions than Aria. Ask the user to change it or raise Aria permissions.',
      )
    switch (method) {
      case 'bot.update': {
        if (!aria) throw new ControlFailure('scope_denied', 'Only Aria changes bots.')
        const { botId, idempotencyKey: _key, ...patch } = controlParams['bot.update'].parse(raw)
        const view = await this.update(botId, {
          ...patch,
          ...(patch.effort === undefined
            ? {}
            : { effort: patch.effort === 'auto' ? null : patch.effort }),
        })
        return agentReceipt(view.bot)
      }
      case 'bot.ask': {
        if (!aria) throw new ControlFailure('scope_denied', 'Only Aria asks bots.')
        return { botId: bot.id, name: bot.name, sessionId: await this.#chatFor(bot) }
      }
      case 'bot.delete':
        if (!aria) throw new ControlFailure('scope_denied', 'Only Aria deletes bots.')
        await this.delete(bot.id)
        return { botId: bot.id, name: bot.name, deleted: true }
      case 'bot.memory.list':
        return { facts: await this.memory(bot.id).list() }
      case 'bot.memory.add': {
        const { text } = controlParams['bot.memory.add'].parse(raw)
        // Aria saves facts on the user's word, not the bot's.
        const { fact, added, facts } = await this.memory(bot.id).add(text, aria ? 'user' : 'bot')
        return { fact, added, count: facts.length }
      }
      case 'bot.memory.remove': {
        const { factId } = controlParams['bot.memory.remove'].parse(raw)
        const { removed, facts } = await this.memory(bot.id).remove(factId)
        if (!removed) throw new Error('No fact has that id. Run `ari bot memory` to list them.')
        return { removed: true, count: facts.length }
      }
      case 'bot.routine.list':
        return { routines: await this.routines(bot.id).list() }
      case 'bot.routine.add': {
        const { routine } = controlParams['bot.routine.add'].parse(raw)
        return { routine: await this.routines(bot.id).add(routine) }
      }
      case 'bot.routine.setEnabled': {
        const { routineId, enabled } = controlParams['bot.routine.setEnabled'].parse(raw)
        return { routine: await this.routines(bot.id).update(routineId, { enabled }) }
      }
      case 'bot.routine.remove': {
        const { routineId } = controlParams['bot.routine.remove'].parse(raw)
        if (!(await this.routines(bot.id).remove(routineId)))
          throw new Error('No routine has that id. Run `ari bot routine list`.')
        return { removed: true }
      }
    }
    throw new Error('Unknown bot command.')
  }

  /** The bot's chat, opened now when it has none. */
  async #chatFor(bot: Bot): Promise<string> {
    if (bot.sessionId && (await this.#deps.store.loadExisting(bot.sessionId))?.session)
      return bot.sessionId
    const session = this.#session(bot, bot.name)
    await this.#deps.createSession(session)
    await this.bots.update(bot.id, { sessionId: session.id })
    return session.id
  }

  // ───────── routines ─────────

  async routineList(botId?: string): Promise<BotRoutine[]> {
    const bots = botId ? [await this.#require(botId)] : await this.bots.list()
    const lists = await Promise.all(bots.map((bot) => this.routines(bot.id).list()))
    return lists.flat()
  }

  async routineAdd(botId: string, input: BotRoutineInput): Promise<BotRoutine> {
    await this.#require(botId)
    return this.routines(botId).add(input)
  }

  async routineUpdate(
    botId: string,
    routineId: string,
    patch: Partial<BotRoutineInput>,
  ): Promise<BotRoutine> {
    await this.#require(botId)
    return this.routines(botId).update(routineId, patch)
  }

  async routineRemove(botId: string, routineId: string): Promise<{ removed: true }> {
    await this.#require(botId)
    await this.routines(botId).remove(routineId)
    return { removed: true }
  }

  /** Newest first; every bot's runs when no bot is named. */
  async runList(botId?: string, limit = BOT_RUN_HISTORY): Promise<BotRun[]> {
    const bots = botId ? [await this.#require(botId)] : await this.bots.list()
    const lists = await Promise.all(bots.map((bot) => this.runs(bot.id).list()))
    return lists
      .flat()
      .sort((a, b) => b.startedAt - a.startedAt)
      .slice(0, limit)
  }

  /** Runs a routine now, whatever its schedule or watcher says, and leaves the schedule alone. */
  async runNow(botId: string, routineId: string): Promise<BotRun> {
    const bot = await this.#require(botId)
    const routine = await this.routines(botId).get(routineId)
    if (!routine) throw new Error('That routine no longer exists.')
    return this.#fire(bot, routine, { skipWatch: true })
  }

  /** Begins the timer. Runs left open by a previous process are closed first. */
  async start(): Promise<void> {
    const bots = await this.bots.list()
    for (const bot of bots)
      await this.runs(bot.id)
        .closeStale(this.#now())
        .catch((error: unknown) =>
          log.warn('stale bot runs could not be closed', { botId: bot.id, error: String(error) }),
        )
    await this.#restoreNames(bots)
    this.#timer ??= setInterval(() => void this.sweep(), SWEEP_INTERVAL_MS)
    this.#timer.unref?.()
    void this.sweep()
  }

  /** Earlier versions could name a bot's chat after a prompt; it goes by the bot's name again. */
  async #restoreNames(bots: readonly Bot[]): Promise<void> {
    if (bots.length === 0) return
    try {
      const titles = new Map(
        (await this.#deps.store.listSessions()).map((row) => [row.id, row.title]),
      )
      for (const bot of bots) {
        const title = bot.sessionId ? titles.get(bot.sessionId) : undefined
        if (bot.sessionId && title !== undefined && title !== bot.name)
          await this.#deps.dispatch({
            type: 'session.update',
            sessionId: bot.sessionId,
            title: bot.name,
          })
      }
    } catch (error) {
      log.warn('bot chat names could not be restored', { error: String(error) })
    }
  }

  dispose(): void {
    if (this.#timer !== null) clearInterval(this.#timer)
    this.#timer = null
  }

  /** Fires every due routine and settles finished runs. Serialized, and never rejects. */
  sweep(): Promise<void> {
    this.#sweeping = this.#sweeping
      .then(() => this.#sweep())
      .catch((error: unknown) => log.warn('bot routine sweep failed', { error: String(error) }))
    return this.#sweeping
  }

  async #sweep(): Promise<void> {
    const now = this.#now()
    for (const bot of await this.bots.list()) {
      await this.#reconcile(bot)
      for (const routine of await this.routines(bot.id).list()) {
        if (!isDue(routine, now)) continue
        // Re-armed before the send: a crash in between must not send it twice,
        // and however long Ari was closed only this one fire happens.
        const armed = await this.routines(bot.id).change(routine.id, (current) =>
          rearm(current, now),
        )
        if (armed) await this.#fire(bot, routine)
      }
    }
  }

  async #fire(
    bot: Bot,
    routine: BotRoutine,
    options: { skipWatch?: boolean; promptOverride?: string } = {},
  ): Promise<BotRun> {
    const now = this.#now()
    const runs = this.runs(bot.id)
    const base: BotRun = {
      id: newRunId(),
      botId: bot.id,
      routineId: routine.id,
      name: routine.name,
      startedAt: now,
      endedAt: now,
      outcome: 'skipped',
      detail: null,
      turnId: null,
    }
    if (
      (await runs.list()).some((run) => run.routineId === routine.id && run.outcome === 'running')
    )
      return runs.record({ ...base, detail: 'Skipped: its previous run was still going.' })
    if (!bot.sessionId) return runs.record({ ...base, detail: 'Skipped: the bot has no chat.' })

    // Zero-token local watcher pre-check: skip waking the model when unchanged.
    if (routine.watch && !options.skipWatch) {
      try {
        const checked = await evaluateWatcher(
          routine.watch,
          routine.lastWatchHash,
          this.bots.paths(bot.id).home,
        )
        if (checked.hash !== routine.lastWatchHash) {
          await this.routines(bot.id).change(routine.id, (current) => ({
            ...current,
            lastWatchHash: checked.hash,
          }))
        }
        if (!checked.changed) {
          return runs.record({ ...base, detail: checked.detail })
        }
      } catch (error) {
        log.warn('bot routine watcher check failed; proceeding with run', {
          botId: bot.id,
          routineId: routine.id,
          error: String(error),
        })
      }
    }

    const run = await runs.record({ ...base, endedAt: null, outcome: 'running' })
    let result: { accepted: boolean; reason?: string }
    try {
      // Queued rather than started: a message the user is waiting on goes first.
      result = await this.#deps.dispatch(
        {
          type: 'message.enqueue',
          sessionId: bot.sessionId,
          text: options.promptOverride ?? routinePrompt(routine),
          attachments: [],
        },
        { kind: 'routine', routineId: routine.id },
      )
    } catch (error) {
      result = { accepted: false, reason: String(error) }
    }
    if (result.accepted) return run
    return this.#finish(bot, run, 'failed', result.reason ?? 'Ari could not start the run.', null)
  }

  async #finish(
    bot: Bot,
    run: BotRun,
    outcome: 'completed' | 'failed',
    detail: string | null,
    turnId: string | null,
    counts = true,
  ): Promise<BotRun> {
    const finished = await this.runs(bot.id).record({
      ...run,
      outcome,
      detail,
      turnId,
      endedAt: this.#now(),
    })
    if (counts)
      await this.routines(bot.id).change(run.routineId, (routine) =>
        afterOutcome(routine, outcome, detail),
      )
    return finished
  }

  /**
   * Closes the runs whose turn has settled, reading the chat's journal rather
   * than trusting that every event was seen. Returns the turns that turned out
   * to be quiet, which leave no mark.
   */
  async #reconcile(bot: Bot): Promise<Set<string>> {
    const quiet = new Set<string>()
    const open = (await this.runs(bot.id).list()).filter((run) => run.outcome === 'running')
    if (open.length === 0 || !bot.sessionId) return quiet
    const model = await this.#deps.store.loadExisting(bot.sessionId)
    for (const run of open) {
      const isRun = (origin: MessageOrigin | undefined): boolean =>
        origin?.kind === 'routine' && origin.routineId === run.routineId
      const sent = model
        ? [...model.messages]
            .reverse()
            .find(
              (message) =>
                message.role === 'user' &&
                isRun(message.origin) &&
                message.createdAt >= run.startedAt,
            )
        : undefined
      if (!model || !sent?.turnId) {
        const queued = model?.queuedMessages.some((message) => isRun(message.origin)) ?? false
        if (!queued && this.#now() - run.startedAt > NEVER_STARTED_MS)
          await this.#finish(bot, run, 'failed', 'The run never started.', null)
        continue
      }
      if (model.activeTurnId === sent.turnId) continue
      const last = model.lastTurn?.turnId === sent.turnId ? model.lastTurn : null
      const text = finalAssistantText(model, sent.turnId, 2000).text
      const took = durationNote(run.startedAt, last?.settledAt ?? this.#now())
      if (last?.stopReason === 'error')
        await this.#finish(
          bot,
          run,
          'failed',
          readableFailure(last.errorMessage ?? 'The turn failed.'),
          sent.turnId,
        )
      else if (last?.stopReason === 'interrupted')
        // Someone stopped it; that says nothing about whether the routine works.
        await this.#finish(bot, run, 'failed', `Stopped after ${took}.`, sent.turnId, false)
      else {
        const routine = await this.routines(bot.id).get(run.routineId)
        const nothingNew = (routine?.quiet ?? false) && isQuietReply(text)
        if (nothingNew) quiet.add(sent.turnId)
        await this.#finish(
          bot,
          run,
          'completed',
          nothingNew ? `Nothing new (${took}).` : oneLine(text || `Done in ${took}.`, 300),
          sent.turnId,
        )
        if (!nothingNew) {
          void this.#triggerChained(bot, run, text).catch((error: unknown) =>
            log.warn('chained bot routines failed to fire', {
              botId: bot.id,
              routineId: run.routineId,
              error: String(error),
            }),
          )
        }
      }
    }
    return quiet
  }

  /** Fires any enabled `after` routines across other bots waiting on this bot/routine. */
  async #triggerChained(sourceBot: Bot, sourceRun: BotRun, output: string): Promise<void> {
    const allBots = await this.bots.list()
    for (const target of allBots) {
      if (target.id === sourceBot.id) continue
      const routines = await this.routines(target.id).list()
      for (const routine of routines) {
        if (!routine.enabled || routine.schedule.kind !== 'after') continue
        if (routine.schedule.sourceBotId !== sourceBot.id) continue
        if (
          routine.schedule.sourceRoutineId &&
          routine.schedule.sourceRoutineId !== sourceRun.routineId
        )
          continue
        await this.#fire(target, routine, {
          skipWatch: true,
          promptOverride: chainRoutinePrompt(routine, {
            botName: sourceBot.name,
            routineName: sourceRun.name,
            output,
          }),
        })
      }
    }
  }

  // ───────── session events ─────────

  /**
   * Called for every journal event Ari publishes. Keeps unread marks and
   * routine runs current, and wakes anyone waiting on a turn. Resolves true
   * when the usual desktop notification should be skipped: a quiet routine
   * that had nothing to say, or a team thread, whose team speaks for it.
   * Never rejects.
   */
  async observe(sessionId: string, event: JournalEvent): Promise<boolean> {
    if (
      event.type !== 'turn.settled' &&
      event.type !== 'approval.requested' &&
      event.type !== 'input.requested'
    )
      return false
    try {
      if (event.type === 'turn.settled') {
        for (const wake of this.#settled.get(sessionId) ?? []) wake()
      }
      const session = (await this.#deps.store.loadExisting(sessionId))?.session
      const bot = await this.botForSession(session)
      if (!bot) return false
      if (bot.sessionId !== sessionId) return event.type === 'turn.settled'
      if (event.type === 'turn.settled') {
        const quiet = await this.#reconcile(bot)
        if (event.stopReason === 'interrupted') return false
        if (event.stopReason === 'completed' && quiet.has(event.turnId)) return true
      }
      await this.#patchState(bot.id, (state) => ({ ...state, unreadAt: this.#now() }))
      return false
    } catch (error) {
      log.warn('bot event handling failed', { sessionId, error: String(error) })
      return false
    }
  }

  // ───────── threads: the seam teams run on ─────────

  /**
   * A separate session in the bot's home, with the bot's brain; it gets the
   * same identity, instructions and memory as the chat because those follow
   * the home project, not the session. Hidden everywhere the chat is.
   */
  async createThreadSession(botId: string, title: string): Promise<string> {
    const bot = await this.#require(botId)
    const session = this.#session(bot, title.trim() || bot.name)
    await this.#deps.createSession(session)
    return session.id
  }

  /**
   * Runs one turn in a bot session and resolves once it settles, with the
   * bot's final text. If the session is busy the prompt waits its turn.
   * `origin` marks who sent it in the transcript; omitted, it reads as the user.
   */
  async runThreadTurn(
    sessionId: string,
    prompt: string,
    options: { origin?: MessageOrigin; timeoutMs?: number; attachments?: AttachmentRef[] } = {},
  ): Promise<BotTurnResult> {
    const before = await this.#deps.store.loadExisting(sessionId)
    if (!before?.session || !isBotSession(before.session))
      throw new Error('That is not a bot session.')
    const known = new Set(
      before.messages.flatMap((message) => (message.turnId ? [message.turnId] : [])),
    )
    let wake: () => void = () => undefined
    const waiters = this.#settled.get(sessionId) ?? new Set<() => void>()
    this.#settled.set(sessionId, waiters)
    const listener = (): void => wake()
    waiters.add(listener)
    const deadline = options.timeoutMs === undefined ? null : this.#now() + options.timeoutMs
    try {
      const result = await this.#deps.dispatch(
        {
          type: 'message.enqueue',
          sessionId,
          text: prompt,
          attachments: options.attachments ?? [],
        },
        options.origin,
      )
      if (!result.accepted) throw new Error(result.reason ?? 'The bot could not start this turn.')
      for (;;) {
        const model = await this.#deps.store.loadExisting(sessionId)
        if (!model?.session) throw new Error('The bot session was deleted.')
        // The turn this prompt became: the first new turn whose user message is ours.
        const mine = model.messages.find(
          (message) =>
            message.role === 'user' &&
            message.turnId !== null &&
            !known.has(message.turnId) &&
            message.parts.some((part) => part.type === 'text' && part.text.includes(prompt)),
        )
        const queued = model.queuedMessages.some((message) => message.text === prompt)
        if (mine?.turnId && model.activeTurnId !== mine.turnId) {
          const last = model.lastTurn?.turnId === mine.turnId ? model.lastTurn : null
          return {
            sessionId,
            turnId: mine.turnId,
            stopReason: last?.stopReason ?? 'completed',
            text: finalAssistantText(model, mine.turnId, 32_000).text,
            errorMessage: last?.errorMessage ?? null,
          }
        }
        if (!mine && !queued && model.activeTurnId === null)
          // Dropped from the queue (the session was stopped before it ran).
          return {
            sessionId,
            turnId: null,
            stopReason: 'interrupted',
            text: '',
            errorMessage: null,
          }
        if (deadline !== null && this.#now() >= deadline)
          throw new Error('The bot did not finish in time.')
        await new Promise<void>((resolve) => {
          const timer = setTimeout(resolve, 2_000)
          wake = () => {
            clearTimeout(timer)
            resolve()
          }
        })
      }
    } finally {
      waiters.delete(listener)
      if (waiters.size === 0) this.#settled.delete(sessionId)
    }
  }

  /** Interrupts whatever a session is doing. Safe to call on an idle or missing one. */
  async stopTurn(sessionId: string): Promise<void> {
    try {
      const model = await this.#deps.store.loadExisting(sessionId)
      if (model?.activeTurnId) await this.#deps.dispatch({ type: 'turn.interrupt', sessionId })
    } catch (error) {
      log.warn('bot turn could not be stopped', { sessionId, error: String(error) })
    }
  }

  async destroyThreadSession(sessionId: string): Promise<void> {
    const session = (await this.#deps.store.loadExisting(sessionId))?.session
    const bot = await this.botForSession(session)
    if (!bot || bot.sessionId === sessionId) throw new Error('That is not a bot thread.')
    await this.stopTurn(sessionId)
    await this.#deps.destroySession(sessionId)
  }
}
