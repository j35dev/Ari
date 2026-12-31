import { MAX_ATTACHMENTS, type AttachmentRef } from '@ari/contracts/attachments'
import {
  TEAM_MAX_BOTS,
  TEAM_MAX_HOPS,
  TEAM_MIN_BOTS,
  type Bot,
  type Team,
  type TeamMessage,
  type TeamThread,
  type TeamView,
} from '@ari/contracts/bots'
import {
  ControlFailure,
  type BotTeamControlMethod,
  type BotTeamInfo,
  type BotTeamTranscript,
  type ControlParams,
} from '@ari/contracts/agent-control'
import { exceedsPermission } from '@ari/contracts/common'
import type { JournalEvent } from '@ari/contracts/events'
import type { Session } from '@ari/contracts/session'
import { oneLine } from '@ari/engine/bot-routines'
import { readableFailure } from '@ari/contracts/missing-conversation'
import { createLogger } from '@ari/shared/logger'
import { withFileReferences } from '../../shared/prompt-files'
import type { RpcRegistry } from '../rpc-registry'
import type { BotService, TeamReply } from './service'
import { parseMentions, teamLine, TeamStore } from './team-store'
import { plainLine } from './view'

const log = createLogger('desktop:teams')

/** A bot that says exactly this adds nothing to the team's chat. */
export const PASS_MARKER = '[pass]'
/** A member that has been away is caught up on this many messages at most. */
const UNSEEN_MAX = 40
const THREAD_LIMIT = 200
/** A turn that runs longer than this is stopped, so a stuck bot cannot hold a team. */
const TURN_TIMEOUT_MS = 30 * 60_000

/** The part of `BotService` teams run on. */
export type TeamBots = Pick<
  BotService,
  | 'getBot'
  | 'listBots'
  | 'createThreadSession'
  | 'runThreadTurn'
  | 'stopTurn'
  | 'destroyThreadSession'
  | 'controlCaller'
>

/** Aria's chat, when it set a turn off: the turn reports there and stays within its permissions. */
type TeamAsker = Pick<Session, 'id' | 'permissionMode'>

export interface TeamNotice {
  title: string
  body: string
}

export interface TeamServiceDeps {
  /** One folder per team: `<userData>/bots/teams`. */
  dir: string
  bots: TeamBots
  /** Raises a desktop notification; the caller decides whether anyone is looking. */
  notify?(team: Team, notice: TeamNotice): void
  now?: () => number
}

export function isPass(text: string): boolean {
  return /^\[pass\][.!]?$/i.test(text.trim())
}

/**
 * What a member is told for one turn in a team: who is in it, what was said
 * since its last turn there, and how to answer.
 */
export function teamPrompt(input: {
  team: Team
  members: readonly Bot[]
  bot: Bot
  unseen: readonly TeamMessage[]
}): string {
  const { team, members, bot, unseen } = input
  const nameOf = (id: string): string => members.find((member) => member.id === id)?.name ?? 'A bot'
  const lead = members.find((member) => member.id === team.leadBotId)
  const roster = members.map(
    (member) =>
      `- ${member.name}${member.id === bot.id ? ' (you)' : ''}${member.role ? `: ${member.role}` : ''}`,
  )
  const lines = unseen.map((message) => {
    const sender =
      message.from.kind === 'user'
        ? message.from.via === 'aria'
          ? "Aria (the user's coordinator, on the user's behalf)"
          : 'User'
        : message.from.kind === 'bot'
          ? nameOf(message.from.botId)
          : 'Note'
    const text = withFileReferences(message.text, message.documents ?? [])
    const images = message.attachments?.map(({ name }) => `[Image: ${oneLine(name, 128)}]`) ?? []
    return `${sender}: ${[text, ...images].filter(Boolean).join('\n')}`
  })
  const other = members.find((member) => member.id !== bot.id)
  return [
    `[Team chat: ${team.name}]`,
    `You are ${bot.name}, in the team "${team.name}": a group chat with the user and your teammates.`,
    '',
    'Members:',
    ...roster,
    ...(lead ? [`Lead: ${lead.name}`] : []),
    '',
    'New in the chat since your last turn here:',
    ...lines,
    '',
    'Rules:',
    '- Answer briefly, as one chat message. Your final reply is posted to the team as it is.',
    `- To hand work to a teammate, @mention them by name${other ? ` (for example @${other.name})` : ''}. Mention someone only when you need them to act.`,
    `- If you have nothing to add, reply with exactly ${PASS_MARKER} and nothing else.`,
  ].join('\n')
}

interface Run {
  /** The thread session the turn runs in, once it is known. */
  sessionId: string | null
  /** The team has already been told this turn waits on the user. */
  waitingNoted: boolean
}

/** Everything set off by the user's latest message, until every bot is quiet again. */
interface Round {
  hops: number
  limitNoted: boolean
  /** Counts presses of Stop; a turn that began before one hands nothing on. */
  stops: number
  running: Map<string, Run>
  /** Bots asked again while already answering: one follow-up each, with who asked. */
  queued: Map<string, TeamAsker | null>
  /** The newest bot message of the round, for the notification. */
  spoke: { name: string; text: string } | null
  done: Promise<void>
  finish: () => void
}

/**
 * Teams: group chats of bots. Each member keeps one thread session per team,
 * so it carries that team's conversation, and a message is answered by the
 * bots it names (or the lead). A bot's reply is posted for it, and the bots
 * that reply names answer next, up to `TEAM_MAX_HOPS` handoffs per user
 * message.
 */
export class TeamService {
  readonly store: TeamStore
  readonly #deps: TeamServiceDeps
  readonly #rounds = new Map<string, Round>()
  readonly #threadTeams = new Map<string, string>()

  constructor(deps: TeamServiceDeps) {
    this.#deps = deps
    this.store = new TeamStore({ dir: deps.dir, ...(deps.now ? { now: deps.now } : {}) })
  }

  // ───────── reading ─────────

  /**
   * The team as it stands now. Bots can be deleted behind a team's back, so
   * members that are gone are dropped here, and a team left with fewer than
   * two is deleted.
   */
  async #live(team: Team): Promise<Team | null> {
    const existing = new Set((await this.#deps.bots.listBots()).map((bot) => bot.id))
    const kept = team.botIds.filter((id) => existing.has(id))
    if (kept.length === team.botIds.length) return team
    if (kept.length < TEAM_MIN_BOTS) {
      await this.#remove(team)
      return null
    }
    const gone = team.botIds.filter((id) => !existing.has(id))
    try {
      const next = await this.store.update(team.id, {
        botIds: kept,
        leadBotId: team.leadBotId !== null && kept.includes(team.leadBotId) ? team.leadBotId : null,
      })
      // Their thread sessions went with the bots; only the bookkeeping is left.
      await this.#forget(team.id, gone)
      return next
    } catch {
      // Deleted by a concurrent read that got there first.
      return this.store.get(team.id)
    }
  }

  async #require(teamId: string): Promise<Team> {
    const stored = await this.store.get(teamId)
    const team = stored ? await this.#live(stored) : null
    if (!team) throw new Error('That team no longer exists.')
    return team
  }

  async #members(team: Team): Promise<Bot[]> {
    const bots = await Promise.all(team.botIds.map((id) => this.#deps.bots.getBot(id)))
    return bots.filter((bot): bot is Bot => bot !== null)
  }

  async #forget(teamId: string, botIds: readonly string[]): Promise<void> {
    const without = (record: Record<string, string>): Record<string, string> =>
      Object.fromEntries(Object.entries(record).filter(([id]) => !botIds.includes(id)))
    await this.store.patchState(teamId, (state) => {
      for (const botId of botIds) {
        const sessionId = state.threads[botId]
        if (sessionId !== undefined) this.#threadTeams.delete(sessionId)
      }
      return { ...state, threads: without(state.threads), cursors: without(state.cursors) }
    })
  }

  #working(teamId: string): string[] {
    return [...(this.#rounds.get(teamId)?.running.keys() ?? [])]
  }

  async #view(team: Team): Promise<TeamView> {
    const members = await this.#members(team)
    const messages = await this.store.messages(team.id)
    const last = messages.at(-1)
    const theirs = [...messages].reverse().find((message) => message.from.kind !== 'user')
    const { seenAt } = await this.store.state(team.id)
    return {
      team,
      line: teamLine(last, (id) => members.find((bot) => bot.id === id)?.name),
      lineAt: last?.at ?? null,
      unread: theirs !== undefined && theirs.at > seenAt,
      workingBotIds: this.#working(team.id),
    }
  }

  /** Everything bots said in every team, for the cards they handed over. */
  async replies(): Promise<TeamReply[]> {
    const said = await Promise.all(
      (await this.store.list()).map(async (team) =>
        (await this.store.messages(team.id)).flatMap(({ from, text, at }) =>
          from.kind === 'bot'
            ? [{ botId: from.botId, text, at, team: { id: team.id, name: team.name } }]
            : [],
        ),
      ),
    )
    return said.flat()
  }

  async list(): Promise<TeamView[]> {
    const views: TeamView[] = []
    for (const stored of await this.store.list()) {
      const team = await this.#live(stored)
      if (team) views.push(await this.#view(team))
    }
    return views
  }

  async thread(teamId: string, limit = THREAD_LIMIT): Promise<TeamThread> {
    const team = await this.#require(teamId)
    const messages = await this.store.messages(teamId, limit)
    const waitingThreads: TeamThread['waitingThreads'] = []
    for (const [botId, run] of this.#rounds.get(teamId)?.running ?? []) {
      if (run.waitingNoted && run.sessionId !== null)
        waitingThreads.push({ botId, sessionId: run.sessionId })
    }
    return { team, messages, workingBotIds: this.#working(teamId), waitingThreads }
  }

  teamIdForSession(sessionId: string): string | undefined {
    return this.#threadTeams.get(sessionId)
  }

  async seen(teamId: string): Promise<{ seen: true }> {
    await this.#require(teamId)
    const now = this.#deps.now?.() ?? Date.now()
    await this.store.patchState(teamId, (state) => ({ ...state, seenAt: now }))
    return { seen: true }
  }

  // ───────── create, update, delete ─────────

  async #checkMembers(botIds: readonly string[]): Promise<string[]> {
    const unique = [...new Set(botIds)]
    if (unique.length < TEAM_MIN_BOTS) throw new Error('A team needs at least two bots.')
    if (unique.length > TEAM_MAX_BOTS)
      throw new Error(`A team has at most ${String(TEAM_MAX_BOTS)} bots.`)
    for (const id of unique)
      if (!(await this.#deps.bots.getBot(id)))
        throw new Error('One of those bots no longer exists.')
    return unique
  }

  async create(input: {
    name: string
    botIds: string[]
    leadBotId?: string | null | undefined
  }): Promise<TeamView> {
    const botIds = await this.#checkMembers(input.botIds)
    const leadBotId = input.leadBotId ?? null
    if (leadBotId !== null && !botIds.includes(leadBotId))
      throw new Error('The lead must be a member of the team.')
    return this.#view(await this.store.create({ name: input.name, botIds, leadBotId }))
  }

  /** Renames the team, changes who is in it, or changes its lead. */
  async update(
    teamId: string,
    patch: {
      name?: string | undefined
      botIds?: string[] | undefined
      leadBotId?: string | null | undefined
    },
  ): Promise<TeamView> {
    const team = await this.#require(teamId)
    const botIds = patch.botIds ? await this.#checkMembers(patch.botIds) : team.botIds
    if (patch.leadBotId != null && !botIds.includes(patch.leadBotId))
      throw new Error('The lead must be a member of the team.')
    let leadBotId = patch.leadBotId !== undefined ? patch.leadBotId : team.leadBotId
    // A lead that left the team leaves the first member to answer.
    if (leadBotId !== null && !botIds.includes(leadBotId)) leadBotId = null
    const names = new Map((await this.#deps.bots.listBots()).map((bot) => [bot.id, bot.name]))
    const next = await this.store.update(teamId, {
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      botIds,
      leadBotId,
    })
    const removed = team.botIds.filter((id) => !botIds.includes(id))
    const added = botIds.filter((id) => !team.botIds.includes(id))
    if (removed.length > 0) {
      const { threads } = await this.store.state(teamId)
      const queued = this.#rounds.get(teamId)?.queued
      for (const id of removed) queued?.delete(id)
      // Destroying a thread also stops the turn running in it.
      for (const id of removed) await this.#destroyThread(threads[id])
      await this.#forget(teamId, removed)
    }
    for (const id of removed)
      await this.#system(teamId, `${names.get(id) ?? 'A bot'} left the team`, id)
    for (const id of added)
      await this.#system(teamId, `${names.get(id) ?? 'A bot'} joined the team`, id)
    return this.#view(next)
  }

  async delete(teamId: string): Promise<{ deleted: true }> {
    const team = await this.store.get(teamId)
    if (!team) throw new Error('That team no longer exists.')
    await this.#remove(team)
    return { deleted: true }
  }

  async #destroyThread(sessionId: string | undefined): Promise<void> {
    if (!sessionId) return
    this.#threadTeams.delete(sessionId)
    await this.#deps.bots.destroyThreadSession(sessionId).catch((error: unknown) =>
      // Already gone with its bot, most often.
      log.debug('team thread could not be removed', { sessionId, error: String(error) }),
    )
  }

  /** Ends the team's round, removes every member's thread session, then the folder. */
  async #remove(team: Team): Promise<void> {
    const round = this.#rounds.get(team.id)
    if (round) {
      round.stops++
      round.queued.clear()
    }
    const { threads } = await this.store.state(team.id)
    for (const sessionId of Object.values(threads)) await this.#destroyThread(sessionId)
    await this.store.delete(team.id)
  }

  // ───────── the conversation ─────────

  async #system(teamId: string, text: string, botId?: string): Promise<void> {
    await this.store
      .append(teamId, { from: { kind: 'system', ...(botId ? { botId } : {}) }, text })
      .catch((error: unknown) =>
        log.debug('team note could not be written', { teamId, error: String(error) }),
      )
  }

  /**
   * Records the user's message and returns at once; the bots answer in the
   * background. The message goes to the bots it names, or to the lead, or to
   * the first member when there is no lead.
   */
  async send(
    teamId: string,
    text: string,
    files: Pick<TeamMessage, 'attachments' | 'documents'> = {},
    asker: TeamAsker | null = null,
  ): Promise<TeamThread> {
    const team = await this.#require(teamId)
    const members = await this.#members(team)
    const mentions = parseMentions(text, members)
    await this.store.append(teamId, {
      from: { kind: 'user', ...(asker ? { via: 'aria' as const } : {}) },
      text,
      mentions,
      ...files,
    })
    const first =
      team.leadBotId !== null && team.botIds.includes(team.leadBotId)
        ? team.leadBotId
        : team.botIds[0]
    const targets = mentions.length > 0 ? mentions : first ? [first] : []
    // Each message from the user gets its own budget of handoffs.
    const round = this.#round(teamId)
    round.hops = 0
    round.limitNoted = false
    for (const botId of targets) this.#trigger(teamId, round, botId, asker)
    return this.thread(teamId)
  }

  /** Stops every member that is answering, and drops what was queued behind them. */
  async stop(teamId: string): Promise<TeamThread> {
    await this.#require(teamId)
    const round = this.#rounds.get(teamId)
    if (round) {
      round.stops++
      round.queued.clear()
      const sessions = [...round.running.values()].flatMap((run) => run.sessionId ?? [])
      await Promise.all(sessions.map((sessionId) => this.#deps.bots.stopTurn(sessionId)))
    }
    return this.thread(teamId)
  }

  /** Resolves once nobody in the team is answering. */
  whenIdle(teamId: string): Promise<void> {
    return this.#rounds.get(teamId)?.done ?? Promise.resolve()
  }

  #round(teamId: string): Round {
    const current = this.#rounds.get(teamId)
    if (current) return current
    let finish: () => void = () => undefined
    const done = new Promise<void>((resolve) => {
      finish = resolve
    })
    const round: Round = {
      hops: 0,
      limitNoted: false,
      stops: 0,
      running: new Map(),
      queued: new Map(),
      spoke: null,
      done,
      finish,
    }
    this.#rounds.set(teamId, round)
    return round
  }

  /** One more turn for a bot that is answering. Whoever asks last, Aria still hears about its ask. */
  #queue(round: Round, botId: string, asker: TeamAsker | null): void {
    round.queued.set(botId, asker ?? round.queued.get(botId) ?? null)
  }

  #trigger(teamId: string, round: Round, botId: string, asker: TeamAsker | null): void {
    if (round.running.has(botId)) {
      // It is already answering: it gets one more turn afterwards, however
      // many times it is named meanwhile.
      this.#queue(round, botId, asker)
      return
    }
    const run: Run = { sessionId: null, waitingNoted: false }
    round.running.set(botId, run)
    void this.#answer(teamId, round, botId, run, asker)
      .catch((error: unknown) =>
        log.warn('team turn failed', { teamId, botId, error: String(error) }),
      )
      .then(() => {
        round.running.delete(botId)
        const next = round.queued.get(botId)
        if (round.queued.delete(botId)) this.#trigger(teamId, round, botId, next ?? null)
        if (round.running.size === 0) this.#finish(teamId, round)
      })
  }

  #finish(teamId: string, round: Round): void {
    if (this.#rounds.get(teamId) === round) this.#rounds.delete(teamId)
    round.finish()
    const { spoke } = round
    if (!spoke || !this.#deps.notify) return
    void this.store
      .get(teamId)
      .then((team) => {
        if (team)
          this.#deps.notify?.(team, {
            title: team.name,
            body: `${spoke.name}: ${oneLine(plainLine(spoke.text), 180)}`,
          })
      })
      .catch((error: unknown) => log.warn('team notification failed', { error: String(error) }))
  }

  async #threadFor(team: Team, bot: Bot): Promise<string> {
    const known = (await this.store.state(team.id)).threads[bot.id]
    if (known) return known
    const sessionId = await this.#deps.bots.createThreadSession(
      bot.id,
      `${bot.name} in ${team.name}`,
    )
    await this.store.patchState(team.id, (state) => ({
      ...state,
      threads: { ...state.threads, [bot.id]: sessionId },
    }))
    return sessionId
  }

  /** One bot's turn: show it what it missed, post what it says, hand on to whom it names. */
  async #answer(
    teamId: string,
    round: Round,
    botId: string,
    run: Run,
    asker: TeamAsker | null,
  ): Promise<void> {
    const team = await this.store.get(teamId)
    const bot = await this.#deps.bots.getBot(botId)
    if (!team || !bot || !team.botIds.includes(botId)) return
    // Checked again for every turn: the user may have raised a member, added one, or
    // lowered Aria, since.
    const now =
      asker && (await this.#deps.bots.controlCaller(asker.id).catch(() => ({ aria: null })))?.aria
    if (
      asker &&
      exceedsPermission(bot.permissionMode, now?.permissionMode ?? asker.permissionMode)
    ) {
      await this.#system(
        teamId,
        `${bot.name} did not answer: it has higher permissions than Aria, who asked`,
        botId,
      )
      return
    }
    const stops = round.stops
    const all = await this.store.messages(teamId)
    const cursor = (await this.store.state(teamId)).cursors[botId]
    const from = cursor ? all.findIndex((message) => message.id === cursor) + 1 : 0
    // Its own messages are already in its thread, as its replies.
    const unseen = all
      .slice(from)
      .filter((message) => !(message.from.kind === 'bot' && message.from.botId === botId))
      .slice(-UNSEEN_MAX)
    const newest = all.at(-1)
    if (unseen.length === 0 || !newest) return

    // A busy bot may have several messages with images waiting behind its turn.
    const attachments: AttachmentRef[] = []
    let end = 0
    for (const message of unseen) {
      const images = message.attachments ?? []
      if (attachments.length + images.length > MAX_ATTACHMENTS) break
      attachments.push(...images)
      end++
    }
    const hasMore = end < unseen.length
    const batch = hasMore ? unseen.slice(0, end) : unseen
    const through = hasMore ? batch.at(-1)! : newest
    const sessionId = await this.#threadFor(team, bot)
    run.sessionId = sessionId
    this.#threadTeams.set(sessionId, teamId)
    // Moved before the turn: whatever is posted while it runs is new to it next time.
    await this.store.patchState(teamId, (state) => ({
      ...state,
      cursors: { ...state.cursors, [botId]: through.id },
    }))
    if (round.stops !== stops) {
      await this.#system(teamId, `${bot.name} stopped`, botId)
      return
    }
    if (hasMore) this.#queue(round, botId, asker)

    const stillMember = async (): Promise<boolean> =>
      ((await this.store.get(teamId))?.botIds.includes(botId) ?? false) &&
      (await this.#deps.bots.getBot(botId)) !== null
    let result: Awaited<ReturnType<TeamBots['runThreadTurn']>>
    try {
      result = await this.#deps.bots.runThreadTurn(
        sessionId,
        teamPrompt({ team, members: await this.#members(team), bot, unseen: batch }),
        {
          timeoutMs: TURN_TIMEOUT_MS,
          ...(attachments.length > 0 ? { attachments } : {}),
          ...(asker ? { origin: { kind: 'session' as const, sessionId: asker.id } } : {}),
        },
      )
    } catch (error) {
      // A removed member's thread is deleted under its turn; that is not a failure.
      if (!(await stillMember())) return
      await this.#deps.bots.stopTurn(sessionId)
      const reason = error instanceof Error ? error.message : String(error)
      await this.#system(teamId, `${bot.name} failed: ${oneLine(reason, 160)}`, botId)
      return
    }
    if (!(await stillMember())) return
    if (result.stopReason === 'interrupted') {
      await this.#system(teamId, `${bot.name} stopped`, botId)
      return
    }
    if (result.stopReason === 'error') {
      const reason = oneLine(
        readableFailure(result.errorMessage ?? 'The turn ended with an error.'),
        160,
      )
      await this.#system(teamId, `${bot.name} failed: ${reason}`, botId)
      return
    }
    const text = result.text.trim()
    if (!text || isPass(text)) return
    const latest = await this.store.get(teamId)
    if (!latest) return
    const members = await this.#members(latest)
    // A bot never sets itself off.
    const mentions = parseMentions(text, members).filter((id) => id !== botId)
    await this.store.append(teamId, { from: { kind: 'bot', botId }, text, mentions })
    round.spoke = { name: bot.name, text }
    if (round.stops !== stops) return
    for (const id of mentions) {
      if (round.hops >= TEAM_MAX_HOPS) {
        if (!round.limitNoted) {
          round.limitNoted = true
          await this.#system(
            teamId,
            'The team has handed work on as often as it may, and is waiting for you.',
          )
        }
        break
      }
      round.hops++
      const name = members.find((member) => member.id === id)?.name ?? 'a teammate'
      await this.#system(teamId, `${bot.name} asked ${name}`, botId)
      this.#trigger(teamId, round, id, asker)
    }
  }

  // ───────── the `ari` CLI ─────────

  /** A team as `ari bot team` shows it. A bot is not told its teammates' permissions or sessions. */
  async #info(view: TeamView, aria: Session | null): Promise<BotTeamInfo> {
    const { team } = view
    const { threads } = await this.store.state(team.id)
    return {
      teamId: team.id,
      name: team.name,
      leadBotId: team.leadBotId,
      members: (await this.#members(team)).map((bot) => ({
        botId: bot.id,
        name: bot.name,
        role: bot.role,
        working: view.workingBotIds.includes(bot.id),
        ...(aria ? { permissionMode: bot.permissionMode, sessionId: threads[bot.id] ?? null } : {}),
      })),
      lastMessage: view.line,
      lastMessageAt: view.lineAt,
    }
  }

  async #transcript(
    team: Team,
    aria: Session | null,
    limits: { tailMessages: number; maxChars: number },
  ): Promise<BotTeamTranscript> {
    const names = new Map((await this.#members(team)).map((bot) => [bot.id, bot.name]))
    const all = await this.store.messages(team.id)
    const messages: BotTeamTranscript['messages'] = []
    let left = limits.maxChars
    let clipped = false
    for (const message of all.slice(-limits.tailMessages).reverse()) {
      if (left <= 0) break
      const { from } = message
      const whole = withFileReferences(message.text, message.documents ?? [])
      const text = whole.slice(0, left)
      clipped ||= text.length < whole.length
      left -= text.length
      messages.unshift({
        at: message.at,
        ...(from.kind === 'bot'
          ? { from: from.botId, name: names.get(from.botId) ?? 'A bot' }
          : from.kind === 'system'
            ? { from: 'note', name: 'Note' }
            : from.via === 'aria'
              ? { from: 'aria', name: 'Aria' }
              : { from: 'user', name: 'User' }),
        text,
      })
    }
    return {
      ...(await this.#info(await this.#view(team), aria)),
      messages,
      truncated: clipped || messages.length < all.length,
    }
  }

  /**
   * Aria does not steer a bot that may do more than Aria itself may, and any
   * member can be handed work by another, so this holds for the whole team.
   */
  async #checkReach(aria: Session, botIds: readonly string[]): Promise<void> {
    for (const id of botIds) {
      const bot = await this.#deps.bots.getBot(id)
      if (bot && exceedsPermission(bot.permissionMode, aria.permissionMode))
        throw new ControlFailure(
          'scope_denied',
          `${bot.name} has higher permissions than Aria. Ask the user to do this in the Bots space, or to raise Aria permissions.`,
        )
    }
  }

  /** `ari bot team …`: Aria manages every team, and a bot only reads the ones it is in. */
  async agentControl(
    callerId: string,
    method: Exclude<BotTeamControlMethod, 'bot.team.wait'>,
    raw: unknown,
  ): Promise<unknown> {
    const { aria, own } = await this.#deps.bots.controlCaller(callerId)
    if (method === 'bot.team.list') {
      const views = (await this.list()).filter(({ team }) => !own || team.botIds.includes(own.id))
      return { teams: await Promise.all(views.map((view) => this.#info(view, aria))) }
    }
    if (method === 'bot.team.show') {
      const { teamId, ...limits } = raw as ControlParams<'bot.team.show'>
      const team = await this.#require(teamId)
      if (own && !team.botIds.includes(own.id))
        throw new ControlFailure('scope_denied', 'A bot reads only the teams it is in.')
      return this.#transcript(team, aria, limits)
    }
    if (!aria) throw new ControlFailure('scope_denied', 'Only Aria manages and messages bot teams.')
    if (method === 'bot.team.create') {
      const p = raw as ControlParams<'bot.team.create'>
      await this.#checkReach(aria, p.botIds)
      return this.#info(await this.create(p), aria)
    }
    const team = await this.#require((raw as { teamId: string }).teamId)
    switch (method) {
      case 'bot.team.update': {
        const p = raw as ControlParams<'bot.team.update'>
        const removed = p.removeBotIds ?? []
        if (removed.some((id) => !team.botIds.includes(id)))
          throw new Error('That bot is not in the team. Run `ari bot team show` for its members.')
        const botIds = [
          ...new Set([
            ...team.botIds.filter((id) => !removed.includes(id)),
            ...(p.addBotIds ?? []),
          ]),
        ]
        // Taking a member out only ever narrows what the team can do.
        if (p.name !== undefined || p.addBotIds || p.leadBotId !== undefined)
          await this.#checkReach(aria, botIds)
        const view = await this.update(team.id, {
          name: p.name,
          leadBotId: p.leadBotId,
          ...(p.addBotIds || p.removeBotIds ? { botIds } : {}),
        })
        return this.#info(view, aria)
      }
      case 'bot.team.ask': {
        const { text } = raw as ControlParams<'bot.team.ask'>
        await this.#checkReach(aria, team.botIds)
        const { workingBotIds } = await this.send(team.id, text, {}, aria)
        return { teamId: team.id, name: team.name, posted: true, workingBotIds }
      }
      case 'bot.team.stop': {
        const stopped = this.#working(team.id)
        await this.stop(team.id)
        return { teamId: team.id, name: team.name, stoppedBotIds: stopped }
      }
      case 'bot.team.delete':
        await this.delete(team.id)
        return { teamId: team.id, name: team.name, deleted: true }
    }
  }

  // ───────── session events ─────────

  /**
   * Called for every journal event Ari publishes. A thread turn that stops
   * for an approval or a question would otherwise sit silently behind the
   * team, so the team says who is waiting. Never rejects.
   */
  async observe(sessionId: string, event: JournalEvent): Promise<void> {
    if (event.type !== 'approval.requested' && event.type !== 'input.requested') return
    try {
      for (const [teamId, round] of this.#rounds)
        for (const [botId, run] of round.running) {
          if (run.sessionId !== sessionId || run.waitingNoted) continue
          run.waitingNoted = true
          const name = (await this.#deps.bots.getBot(botId))?.name ?? 'A bot'
          const what =
            event.type === 'approval.requested' ? 'needs your approval' : 'has a question'
          await this.#system(teamId, `${name} ${what} before it can go on.`, botId)
        }
    } catch (error) {
      log.warn('team event handling failed', { sessionId, error: String(error) })
    }
  }
}

/** The renderer's team methods. */
export function registerTeamsRpc(r: RpcRegistry, teams: TeamService): void {
  r.register('bots.teams.list', () => teams.list())
  r.register('bots.teams.create', (input) => teams.create(input))
  r.register('bots.teams.update', ({ teamId, patch }) => teams.update(teamId, patch))
  r.register('bots.teams.delete', ({ teamId }) => teams.delete(teamId))
  r.register('bots.teams.thread', ({ teamId, limit }) => teams.thread(teamId, limit))
  r.register('bots.teams.send', ({ teamId, text, attachments, documents }) =>
    teams.send(teamId, text, { attachments, documents }),
  )
  r.register('bots.teams.seen', ({ teamId }) => teams.seen(teamId))
  r.register('bots.teams.stop', ({ teamId }) => teams.stop(teamId))
}
