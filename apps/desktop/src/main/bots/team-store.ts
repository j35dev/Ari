import { appendFile, mkdir, readdir, readFile, rm } from 'node:fs/promises'
import { join } from 'node:path'
import {
  TEAM_ID_PREFIX,
  TEAM_TEXT_MAX,
  teamIdSchema,
  teamMessageSchema,
  teamSchema,
  type Team,
  type TeamMessage,
} from '@ari/contracts/bots'
import { oneLine } from '@ari/engine/bot-routines'
import { shortId, writeAtomic } from '@ari/engine/bots'
import { plainLine } from './view'

export { mentionSpans, parseMentions } from '../../shared/team-mentions'

/** What a team remembers besides its record and its messages. */
export interface TeamState {
  /** When the user last had the team's chat open. */
  seenAt: number
  /** Each member's thread session for this team: one per bot, kept for its context. */
  threads: Record<string, string>
  /** Per member: the last message its thread has been shown. */
  cursors: Record<string, string>
}

const EMPTY_STATE: TeamState = { seenAt: 0, threads: {}, cursors: {} }

function stringRecord(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object') return {}
  return Object.fromEntries(
    Object.entries(value).filter(
      (entry): entry is [string, string] => typeof entry[1] === 'string',
    ),
  )
}

// ───────── the roster line ─────────

/** A team's last message as one line; a bot's is prefixed with its name. */
export function teamLine(
  message: TeamMessage | undefined,
  nameOf: (botId: string) => string | undefined,
  max = 160,
): string | null {
  if (!message) return null
  const files = [...(message.attachments ?? []), ...(message.documents ?? [])]
  const text = oneLine(plainLine(message.text) || files.map((file) => file.name).join(', '), max)
  if (message.from.kind === 'system') return text || null
  const name =
    message.from.kind === 'bot'
      ? nameOf(message.from.botId)
      : message.from.via === 'aria'
        ? 'Aria'
        : undefined
  return name ? `${name}: ${text}` : text || null
}

// ───────── the store ─────────

export function teamPaths(dir: string, teamId: string) {
  const root = join(dir, teamId)
  return {
    root,
    record: join(root, 'team.json'),
    messages: join(root, 'messages.jsonl'),
    state: join(root, 'state.json'),
  }
}

export interface TeamStoreOptions {
  /** Directory holding one folder per team: `<userData>/bots/teams`. */
  dir: string
  now?: () => number
}

/**
 * Teams on disk. Each team is a folder holding `team.json`, an append-only
 * `messages.jsonl` and `state.json` (the seen marker and the members' thread
 * sessions). Records and messages are cached after the first read: the chat
 * is polled every couple of seconds and only this store writes them.
 */
export class TeamStore {
  readonly dir: string
  readonly #now: () => number
  #cache: Map<string, Team> | null = null
  #loading: Promise<Map<string, Team>> | null = null
  readonly #messages = new Map<string, Promise<TeamMessage[]>>()
  readonly #states = new Map<string, TeamState>()
  #tail: Promise<unknown> = Promise.resolve()

  constructor(options: TeamStoreOptions) {
    this.dir = options.dir
    this.#now = options.now ?? Date.now
  }

  paths(teamId: string) {
    return teamPaths(this.dir, teamId)
  }

  #serial<R>(work: () => Promise<R>): Promise<R> {
    const run = this.#tail.catch(() => undefined).then(work)
    this.#tail = run
    return run
  }

  async #all(): Promise<Map<string, Team>> {
    if (this.#cache) return this.#cache
    this.#loading ??= (async () => {
      let entries: string[] = []
      try {
        entries = await readdir(this.dir)
      } catch {
        // No folder yet means no teams.
      }
      const teams = new Map<string, Team>()
      for (const entry of entries) {
        if (!teamIdSchema.safeParse(entry).success) continue
        try {
          const parsed = teamSchema.safeParse(
            JSON.parse(await readFile(this.paths(entry).record, 'utf8')),
          )
          if (parsed.success && parsed.data.id === entry) teams.set(entry, parsed.data)
        } catch {
          // A folder without a readable record is not a team.
        }
      }
      this.#cache = teams
      return teams
    })().finally(() => {
      this.#loading = null
    })
    return this.#loading
  }

  /** Every team, oldest first. */
  async list(): Promise<Team[]> {
    return [...(await this.#all()).values()].sort(
      (a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id),
    )
  }

  async get(teamId: string): Promise<Team | null> {
    return (await this.#all()).get(teamId) ?? null
  }

  create(input: Pick<Team, 'name' | 'botIds' | 'leadBotId'>): Promise<Team> {
    return this.#serial(async () => {
      const teams = await this.#all()
      let id = `${TEAM_ID_PREFIX}${shortId()}`
      while (teams.has(id)) id = `${TEAM_ID_PREFIX}${shortId()}`
      const at = this.#now()
      const team = teamSchema.parse({ ...input, id, createdAt: at, updatedAt: at })
      await writeAtomic(this.paths(id).record, JSON.stringify(team, null, 2))
      teams.set(id, team)
      return team
    })
  }

  update(
    teamId: string,
    patch: Partial<Pick<Team, 'name' | 'botIds' | 'leadBotId'>>,
  ): Promise<Team> {
    return this.#serial(async () => {
      const teams = await this.#all()
      const current = teams.get(teamId)
      if (!current) throw new Error('That team no longer exists.')
      const defined = Object.fromEntries(
        Object.entries(patch).filter(([, value]) => value !== undefined),
      )
      const team = teamSchema.parse({ ...current, ...defined, id: teamId, updatedAt: this.#now() })
      await writeAtomic(this.paths(teamId).record, JSON.stringify(team, null, 2))
      teams.set(teamId, team)
      return team
    })
  }

  /** Removes the team's folder: its record, messages and state. */
  delete(teamId: string): Promise<boolean> {
    return this.#serial(async () => {
      const teams = await this.#all()
      if (!teams.has(teamId) || !teamIdSchema.safeParse(teamId).success) return false
      teams.delete(teamId)
      this.#messages.delete(teamId)
      this.#states.delete(teamId)
      // The record goes first: without it the team is gone even if a busy file
      // keeps part of the folder around.
      await rm(this.paths(teamId).record, { force: true })
      await rm(this.paths(teamId).root, {
        recursive: true,
        force: true,
        maxRetries: 5,
        retryDelay: 50,
      })
      return true
    })
  }

  // ───────── messages ─────────

  #load(teamId: string): Promise<TeamMessage[]> {
    let loading = this.#messages.get(teamId)
    if (!loading) {
      loading = (async () => {
        let raw = ''
        try {
          raw = await readFile(this.paths(teamId).messages, 'utf8')
        } catch {
          // No file yet means nobody has spoken.
        }
        // A line torn by a crash mid-append is dropped; the rest still read.
        return raw.split('\n').flatMap((line) => {
          if (!line.trim()) return []
          try {
            const parsed = teamMessageSchema.safeParse(JSON.parse(line))
            return parsed.success ? [parsed.data] : []
          } catch {
            return []
          }
        })
      })()
      this.#messages.set(teamId, loading)
    }
    return loading
  }

  /** The team's messages, oldest first; `limit` keeps only the newest. */
  async messages(teamId: string, limit?: number): Promise<TeamMessage[]> {
    const all = await this.#load(teamId)
    return limit === undefined ? [...all] : all.slice(-limit)
  }

  /** Appends one message. Appends run one at a time, so lines never interleave. */
  append(
    teamId: string,
    message: Pick<TeamMessage, 'from' | 'text' | 'attachments' | 'documents'> & {
      mentions?: string[]
    },
  ): Promise<TeamMessage> {
    return this.#serial(async () => {
      if (!(await this.#all()).has(teamId)) throw new Error('That team no longer exists.')
      const all = await this.#load(teamId)
      const last = all.at(-1)
      const saved = teamMessageSchema.parse({
        id: shortId(),
        teamId,
        // Never earlier than the message before it, so order and time agree.
        at: Math.max(this.#now(), last?.at ?? 0),
        from: message.from,
        text: message.text.slice(0, TEAM_TEXT_MAX),
        ...(message.attachments?.length ? { attachments: message.attachments } : {}),
        ...(message.documents?.length ? { documents: message.documents } : {}),
        mentions: message.mentions ?? [],
      })
      await mkdir(this.paths(teamId).root, { recursive: true })
      await appendFile(this.paths(teamId).messages, `${JSON.stringify(saved)}\n`, 'utf8')
      all.push(saved)
      return saved
    })
  }

  // ───────── state ─────────

  async state(teamId: string): Promise<TeamState> {
    const cached = this.#states.get(teamId)
    if (cached) return cached
    let state: TeamState = { ...EMPTY_STATE }
    try {
      const raw = JSON.parse(await readFile(this.paths(teamId).state, 'utf8')) as Partial<TeamState>
      state = {
        seenAt: typeof raw.seenAt === 'number' ? raw.seenAt : 0,
        threads: stringRecord(raw.threads),
        cursors: stringRecord(raw.cursors),
      }
    } catch {
      // A missing or torn file is a team nobody has opened yet.
    }
    // Two first reads can overlap; the one that landed first is the one kept.
    const raced = this.#states.get(teamId)
    if (raced) return raced
    this.#states.set(teamId, state)
    return state
  }

  patchState(teamId: string, change: (state: TeamState) => TeamState): Promise<TeamState> {
    return this.#serial(async () => {
      const next = change(await this.state(teamId))
      // The team may have been deleted while this waited its turn.
      if (!(await this.#all()).has(teamId)) return next
      this.#states.set(teamId, next)
      await writeAtomic(this.paths(teamId).state, JSON.stringify(next, null, 2))
      return next
    })
  }
}
