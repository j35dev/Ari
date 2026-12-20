import { createHash, randomBytes, randomUUID } from 'node:crypto'
import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import {
  COWORK_ACTIVITY_DAYS,
  COWORK_FILE_MAX,
  COWORK_PICTURE_MAX,
  coworkFileName,
  coworkProjectKey,
  coworkRunFinished,
  type CoworkActivityDay,
  type CoworkAgent,
  type CoworkAuthor,
  type CoworkFile,
  type CoworkMember,
  type CoworkMessage,
  type CoworkMyTeam,
  type CoworkPlan,
  type CoworkPlanTask,
  type CoworkProject,
  type CoworkReceipt,
  type CoworkRecap,
  type CoworkRun,
  type CoworkRunStatus,
  type CoworkTask,
  type CoworkTaskStatus,
  type CoworkTeam,
  type CoworkThread,
} from '@ari/contracts/cowork'

/** An operation a member may not do, or on something that is not there. Its message is shown to people. */
export class CoworkError extends Error {}

export interface CoworkAsk {
  ownerId: string
  kind: 'agent' | 'lead'
  taskId?: string
}
export interface CoworkMessageExtra {
  receipt?: CoworkReceipt
  mentions?: string[]
  runId?: string
  plan?: CoworkPlanTask[]
  files?: string[]
}
export interface NewTask {
  projectId: string
  title: string
  notes?: string
  status?: CoworkTaskStatus
  threadId?: string
  assigneeId?: string | null
  agent?: boolean
}
/** Everything a sent message changed. */
export interface CoworkChange {
  message: CoworkMessage
  thread: CoworkThread
  runs: CoworkRun[]
  tasks: CoworkTask[]
}

/** Invites last a week; a new one is a click away. */
export const INVITE_TTL_MS = 7 * 24 * 60 * 60 * 1000

/** Finished runs a snapshot carries, newest first, next to every unfinished one. */
const RECENT_RUNS = 100
/** Keeps one team from growing without bound on a shared server. */
const MAX_MEMBERS = 100
/** Files a team can keep, unless the server's owner says otherwise. */
export const TEAM_STORAGE = 1024 * 1024 * 1024
/** An upload that never went out with a message is dropped after this long. */
export const UNSENT_FILE_MS = 24 * 60 * 60 * 1000

const SCHEMA = `
CREATE TABLE IF NOT EXISTS teams (
  id TEXT PRIMARY KEY, name TEXT NOT NULL, created_at INTEGER NOT NULL, recap TEXT
);
CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY, github_id TEXT NOT NULL UNIQUE, login TEXT NOT NULL
);
CREATE TABLE IF NOT EXISTS members (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id), name TEXT NOT NULL,
  role TEXT NOT NULL, color INTEGER NOT NULL, user_id TEXT REFERENCES users(id),
  joined_at INTEGER NOT NULL, removed INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS members_team ON members(team_id);
CREATE TABLE IF NOT EXISTS member_pictures (
  member_id TEXT PRIMARY KEY REFERENCES members(id), team_id TEXT NOT NULL,
  sha256 TEXT NOT NULL, type TEXT NOT NULL, data BLOB NOT NULL, updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS member_tokens (
  token_hash TEXT PRIMARY KEY, member_id TEXT NOT NULL REFERENCES members(id),
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS member_tokens_member ON member_tokens(member_id);
CREATE TABLE IF NOT EXISTS invites (
  code_hash TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id),
  created_by TEXT NOT NULL, expires_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id), name TEXT NOT NULL,
  key TEXT NOT NULL, repo TEXT, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  next_task INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX IF NOT EXISTS projects_team ON projects(team_id);
CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id), project_id TEXT NOT NULL,
  title TEXT NOT NULL, created_by TEXT NOT NULL, created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL, archived INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS threads_team ON threads(team_id);
CREATE TABLE IF NOT EXISTS messages (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, thread_id TEXT NOT NULL,
  author TEXT NOT NULL, text TEXT NOT NULL, at INTEGER NOT NULL, receipt TEXT,
  mentions TEXT, run_id TEXT, plan TEXT
);
CREATE INDEX IF NOT EXISTS messages_thread ON messages(thread_id, at);
CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL, project_id TEXT NOT NULL, number INTEGER NOT NULL,
  title TEXT NOT NULL, notes TEXT NOT NULL DEFAULT '', status TEXT NOT NULL, assignee_id TEXT,
  agent INTEGER NOT NULL DEFAULT 0, thread_id TEXT,
  created_by TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS tasks_team ON tasks(team_id);
CREATE TABLE IF NOT EXISTS runs (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id), thread_id TEXT NOT NULL,
  message_id TEXT NOT NULL, task_id TEXT, owner_id TEXT NOT NULL, asked_by TEXT NOT NULL,
  kind TEXT NOT NULL, prompt TEXT NOT NULL, status TEXT NOT NULL, agent TEXT, activity TEXT,
  note TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS runs_team ON runs(team_id, updated_at);
CREATE TABLE IF NOT EXISTS files (
  id TEXT PRIMARY KEY, team_id TEXT NOT NULL REFERENCES teams(id), member_id TEXT NOT NULL,
  message_id TEXT, position INTEGER NOT NULL DEFAULT 0, name TEXT NOT NULL, size INTEGER NOT NULL,
  sha256 TEXT NOT NULL, image TEXT, created_at INTEGER NOT NULL, data BLOB NOT NULL
);
CREATE INDEX IF NOT EXISTS files_team ON files(team_id);
CREATE INDEX IF NOT EXISTS files_message ON files(message_id);
`

type Row = Record<string, SQLInputValue>

function str(row: Row, key: string): string {
  const value = row[key]
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'bigint') return value.toString()
  if (value instanceof Uint8Array) return Buffer.from(value).toString('utf8')
  return ''
}
function num(row: Row, key: string): number {
  return Number(row[key])
}
function nullableStr(row: Row, key: string): string | null {
  const value = row[key]
  return value === null || value === undefined ? null : str(row, key)
}

export function hashSecret(secret: string): string {
  return createHash('sha256').update(secret).digest('hex')
}

function newSecret(): string {
  return randomBytes(32).toString('base64url')
}

function toMember(row: Row): CoworkMember {
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    role: str(row, 'role') === 'owner' ? 'owner' : 'member',
    color: num(row, 'color'),
    joinedAt: num(row, 'joined_at'),
    picture: nullableStr(row, 'picture'),
  }
}

/** Members with the hash of their picture, if they have one. */
const MEMBERS =
  'SELECT m.*, (SELECT p.sha256 FROM member_pictures p WHERE p.member_id = m.id) AS picture FROM members m'

/** YYYY-MM-DD for a time, moved by `offset` minutes from UTC. */
function localDay(at: number, offset: number): string {
  return new Date(at + offset * 60_000).toISOString().slice(0, 10)
}
function toProject(row: Row): CoworkProject {
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    key: str(row, 'key'),
    repo: nullableStr(row, 'repo'),
    createdBy: str(row, 'created_by'),
    createdAt: num(row, 'created_at'),
  }
}
function toThread(row: Row): CoworkThread {
  return {
    id: str(row, 'id'),
    projectId: str(row, 'project_id'),
    title: str(row, 'title'),
    createdBy: str(row, 'created_by'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
    archived: num(row, 'archived') === 1,
  }
}
function toMessage(row: Row): CoworkMessage {
  const receipt = nullableStr(row, 'receipt')
  const mentions = nullableStr(row, 'mentions')
  const runId = nullableStr(row, 'run_id')
  const plan = nullableStr(row, 'plan')
  return {
    id: str(row, 'id'),
    threadId: str(row, 'thread_id'),
    author: JSON.parse(str(row, 'author')) as CoworkAuthor,
    text: str(row, 'text'),
    at: num(row, 'at'),
    ...(receipt ? { receipt: JSON.parse(receipt) as CoworkReceipt } : {}),
    ...(mentions ? { mentions: JSON.parse(mentions) as string[] } : {}),
    ...(runId ? { runId } : {}),
    ...(plan ? { plan: JSON.parse(plan) as CoworkPlan } : {}),
  }
}
const FILE_COLUMNS = 'id, message_id, name, size, sha256, image'
function toFile(row: Row): CoworkFile {
  return {
    id: str(row, 'id'),
    name: str(row, 'name'),
    size: num(row, 'size'),
    sha256: str(row, 'sha256'),
    image: nullableStr(row, 'image') as CoworkFile['image'],
  }
}

/** The picture format these bytes really are, whatever the file was called. */
export function imageType(bytes: Uint8Array): CoworkFile['image'] {
  const head = Buffer.from(bytes.subarray(0, 12)).toString('latin1')
  if (head.startsWith('\x89PNG\r\n\x1a\n')) return 'image/png'
  if (head.startsWith('\xff\xd8\xff')) return 'image/jpeg'
  if (head.startsWith('GIF87a') || head.startsWith('GIF89a')) return 'image/gif'
  if (head.startsWith('RIFF') && head.slice(8) === 'WEBP') return 'image/webp'
  return null
}

function toRun(row: Row): CoworkRun {
  const agent = nullableStr(row, 'agent')
  return {
    id: str(row, 'id'),
    threadId: str(row, 'thread_id'),
    messageId: str(row, 'message_id'),
    taskId: nullableStr(row, 'task_id'),
    ownerId: str(row, 'owner_id'),
    askedBy: str(row, 'asked_by'),
    kind: str(row, 'kind') === 'lead' ? 'lead' : 'agent',
    prompt: str(row, 'prompt'),
    status: str(row, 'status') as CoworkRunStatus,
    agent: agent ? (JSON.parse(agent) as CoworkAgent) : null,
    activity: nullableStr(row, 'activity'),
    note: nullableStr(row, 'note'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  }
}
function toTask(row: Row): CoworkTask {
  return {
    id: str(row, 'id'),
    projectId: str(row, 'project_id'),
    number: num(row, 'number'),
    title: str(row, 'title'),
    notes: str(row, 'notes'),
    status: str(row, 'status') as CoworkTaskStatus,
    assigneeId: nullableStr(row, 'assignee_id'),
    agent: num(row, 'agent') === 1,
    threadId: nullableStr(row, 'thread_id'),
    createdBy: str(row, 'created_by'),
    createdAt: num(row, 'created_at'),
    updatedAt: num(row, 'updated_at'),
  }
}

/**
 * Everything the server keeps, in one SQLite file. Every read and write is
 * scoped to a team, so an id from another team is "not found", never a leak.
 */
export class CoworkStore {
  readonly #db: DatabaseSync
  readonly #now: () => number

  constructor(path: string, now: () => number = Date.now) {
    this.#db = new DatabaseSync(path)
    this.#db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;')
    this.#db.exec(SCHEMA)
    this.#db.exec(
      'CREATE TABLE IF NOT EXISTS server_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)',
    )
    this.#now = now
  }

  close(): void {
    this.#db.close()
  }

  /**
   * This server's id: random, made once and kept with its data, so a client can
   * tell the same server at a new address from a different one.
   */
  serverId(): string {
    this.#run(
      "INSERT OR IGNORE INTO server_meta (key, value) VALUES ('server_id', ?)",
      randomUUID(),
    )
    return str(this.#get("SELECT value FROM server_meta WHERE key = 'server_id'") ?? {}, 'value')
  }

  #tx<T>(work: () => T): T {
    this.#db.exec('BEGIN IMMEDIATE')
    try {
      const result = work()
      this.#db.exec('COMMIT')
      return result
    } catch (error) {
      this.#db.exec('ROLLBACK')
      throw error
    }
  }

  #get(sql: string, ...params: SQLInputValue[]): Row | undefined {
    return this.#db.prepare(sql).get(...params)
  }
  #all(sql: string, ...params: SQLInputValue[]): Row[] {
    return this.#db.prepare(sql).all(...params)
  }
  #run(sql: string, ...params: SQLInputValue[]): void {
    this.#db.prepare(sql).run(...params)
  }

  // ── teams and members ──

  createTeam(
    teamName: string,
    ownerName: string,
    userId: string | null = null,
  ): { team: CoworkTeam; member: CoworkMember; token: string } {
    return this.#tx(() => {
      const now = this.#now()
      const team: CoworkTeam = { id: randomUUID(), name: teamName, createdAt: now }
      this.#run(
        'INSERT INTO teams (id, name, created_at) VALUES (?, ?, ?)',
        team.id,
        team.name,
        now,
      )
      const { member, token } = this.#addMember(team.id, ownerName, 'owner', userId)
      return { team, member, token }
    })
  }

  #addMember(teamId: string, memberName: string, role: 'owner' | 'member', userId: string | null) {
    const count = num(
      this.#get('SELECT COUNT(*) AS n FROM members WHERE team_id = ?', teamId) ?? { n: 0 },
      'n',
    )
    const member: CoworkMember = {
      id: randomUUID(),
      name: memberName,
      role,
      color: count % 8,
      joinedAt: this.#now(),
    }
    this.#run(
      'INSERT INTO members (id, team_id, name, role, color, user_id, joined_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      member.id,
      teamId,
      member.name,
      member.role,
      member.color,
      userId,
      member.joinedAt,
    )
    return { member, token: this.#issueToken(member.id) }
  }

  /** Each device a member uses holds its own token. */
  #issueToken(memberId: string): string {
    const token = newSecret()
    this.#run(
      'INSERT INTO member_tokens (token_hash, member_id, created_at) VALUES (?, ?, ?)',
      hashSecret(token),
      memberId,
      this.#now(),
    )
    return token
  }

  /** The user behind a GitHub account, created on first sign-in. */
  signIn(githubId: string, login: string): string {
    return this.#tx(() => {
      const row = this.#get('SELECT id FROM users WHERE github_id = ?', githubId)
      if (row) {
        this.#run('UPDATE users SET login = ? WHERE id = ?', login, str(row, 'id'))
        return str(row, 'id')
      }
      const userId = randomUUID()
      this.#run(
        'INSERT INTO users (id, github_id, login) VALUES (?, ?, ?)',
        userId,
        githubId,
        login,
      )
      return userId
    })
  }

  teamsOf(userId: string): CoworkMyTeam[] {
    return this.#all(
      'SELECT t.id, t.name FROM teams t JOIN members m ON m.team_id = t.id WHERE m.user_id = ? AND m.removed = 0 ORDER BY m.joined_at',
      userId,
    ).map((row) => ({
      teamId: str(row, 'id'),
      teamName: str(row, 'name'),
      members: this.members(str(row, 'id')).length,
    }))
  }

  /** A new token for someone who is already in the team, for another of their machines. */
  openTeam(
    userId: string,
    teamId: string,
  ): { team: CoworkTeam; member: CoworkMember; token: string } {
    const row = this.#get(
      `${MEMBERS} WHERE m.user_id = ? AND m.team_id = ? AND m.removed = 0`,
      userId,
      teamId,
    )
    const team = this.team(teamId)
    if (!row || !team) throw new CoworkError('You are not in that team.')
    const member = toMember(row)
    return { team, member, token: this.#issueToken(member.id) }
  }

  team(teamId: string): CoworkTeam | null {
    const row = this.#get('SELECT * FROM teams WHERE id = ?', teamId)
    return row
      ? { id: str(row, 'id'), name: str(row, 'name'), createdAt: num(row, 'created_at') }
      : null
  }

  renameTeam(teamId: string, teamName: string): CoworkTeam {
    this.#run('UPDATE teams SET name = ? WHERE id = ?', teamName, teamId)
    const team = this.team(teamId)
    if (!team) throw new CoworkError('That team is gone.')
    return team
  }

  /** The member these credentials belong to, or why not. */
  authenticate(
    teamId: string,
    memberId: string,
    token: string,
  ): { member: CoworkMember } | { reason: 'unauthorized' | 'removed' } {
    const row = this.#get(
      `${MEMBERS} JOIN member_tokens t ON t.member_id = m.id WHERE t.token_hash = ? AND m.id = ? AND m.team_id = ?`,
      hashSecret(token),
      memberId,
      teamId,
    )
    if (!row) return { reason: 'unauthorized' }
    if (num(row, 'removed') === 1) return { reason: 'removed' }
    return { member: toMember(row) }
  }

  members(teamId: string): CoworkMember[] {
    return this.#all(
      `${MEMBERS} WHERE m.team_id = ? AND m.removed = 0 ORDER BY m.joined_at`,
      teamId,
    ).map(toMember)
  }

  member(teamId: string, memberId: string): CoworkMember | null {
    const row = this.#get(
      `${MEMBERS} WHERE m.id = ? AND m.team_id = ? AND m.removed = 0`,
      memberId,
      teamId,
    )
    return row ? toMember(row) : null
  }

  renameMember(teamId: string, memberId: string, memberName: string): CoworkMember {
    this.#run(
      'UPDATE members SET name = ? WHERE id = ? AND team_id = ?',
      memberName,
      memberId,
      teamId,
    )
    const member = this.member(teamId, memberId)
    if (!member) throw new CoworkError('That person is no longer in the team.')
    return member
  }

  /** Sets or, with null, removes a member's own picture. Only small still images are kept. */
  setPicture(teamId: string, memberId: string, data: Uint8Array | null): CoworkMember {
    if (data === null) {
      this.#run('DELETE FROM member_pictures WHERE member_id = ? AND team_id = ?', memberId, teamId)
    } else {
      const type = imageType(data)
      if (type === null || type === 'image/gif')
        throw new CoworkError('A picture has to be a PNG, JPEG or WebP image.')
      if (data.length > COWORK_PICTURE_MAX) throw new CoworkError('That picture is too large.')
      this.#run(
        'INSERT INTO member_pictures (member_id, team_id, sha256, type, data, updated_at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(member_id) DO UPDATE SET sha256 = excluded.sha256, type = excluded.type, data = excluded.data, updated_at = excluded.updated_at',
        memberId,
        teamId,
        createHash('sha256').update(data).digest('hex'),
        type,
        data,
        this.#now(),
      )
    }
    const member = this.member(teamId, memberId)
    if (!member) throw new CoworkError('That person is no longer in the team.')
    return member
  }

  /** A member's picture, for anyone in the same team. */
  picture(teamId: string, memberId: string): { type: string; data: Uint8Array } | null {
    const row = this.#get(
      'SELECT type, data FROM member_pictures WHERE member_id = ? AND team_id = ?',
      memberId,
      teamId,
    )
    return row ? { type: str(row, 'type'), data: row.data as Uint8Array } : null
  }

  /** What someone did in the team each day of the last year, oldest first, quiet days left out. */
  activity(teamId: string, memberId: string, offset: number): CoworkActivityDay[] {
    const since = this.#now() - COWORK_ACTIVITY_DAYS * 24 * 60 * 60 * 1000
    const days = new Map<string, CoworkActivityDay>()
    const day = (at: number) => {
      const date = localDay(at, offset)
      let entry = days.get(date)
      if (!entry) days.set(date, (entry = { date, messages: 0, agent: 0, tasks: 0 }))
      return entry
    }
    for (const row of this.#all(
      "SELECT at, json_extract(author, '$.kind') AS kind FROM messages WHERE team_id = ? AND at >= ? AND json_extract(author, '$.memberId') = ?",
      teamId,
      since,
      memberId,
    )) {
      const entry = day(num(row, 'at'))
      if (str(row, 'kind') === 'agent') entry.agent++
      else entry.messages++
    }
    for (const row of this.#all(
      "SELECT updated_at FROM tasks WHERE team_id = ? AND assignee_id = ? AND status = 'done' AND updated_at >= ?",
      teamId,
      memberId,
      since,
    ))
      day(num(row, 'updated_at')).tasks++
    return [...days.values()].sort((a, b) => a.date.localeCompare(b.date))
  }

  /** Owners make other owners, so a team is never stuck with one who wants to leave. */
  setRole(
    teamId: string,
    actorId: string,
    memberId: string,
    role: 'owner' | 'member',
  ): CoworkMember {
    const target = this.member(teamId, memberId)
    if (!target) throw new CoworkError('That person is no longer in the team.')
    if (this.member(teamId, actorId)?.role !== 'owner')
      throw new CoworkError('Only a team owner can change roles.')
    if (target.role === 'owner' && role === 'member') {
      const owners = this.members(teamId).filter((member) => member.role === 'owner')
      if (owners.length <= 1) throw new CoworkError('A team needs at least one owner.')
    }
    this.#run('UPDATE members SET role = ? WHERE id = ? AND team_id = ?', role, memberId, teamId)
    return { ...target, role }
  }

  /**
   * Owners remove anyone, and anyone can remove themselves (leave). The last
   * owner stays while there are people to look after; the last person out
   * closes the team, invites included. Removing someone also voids the
   * team's open invites.
   */
  removeMember(teamId: string, actorId: string, memberId: string): void {
    const actor = this.member(teamId, actorId)
    const target = this.member(teamId, memberId)
    if (!actor || !target) throw new CoworkError('That person is no longer in the team.')
    if (actorId !== memberId && actor.role !== 'owner') {
      throw new CoworkError('Only a team owner can remove people.')
    }
    const members = this.members(teamId)
    const alone = members.length === 1
    if (target.role === 'owner' && !alone) {
      const owners = members.filter((member) => member.role === 'owner')
      if (owners.length <= 1) throw new CoworkError('The last owner cannot leave the team.')
    }
    this.#tx(() => {
      // Invite links can be reused, so a removed person's link must not let them back in.
      if (alone || actorId !== memberId) this.#run('DELETE FROM invites WHERE team_id = ?', teamId)
      this.#run('UPDATE members SET removed = 1 WHERE id = ? AND team_id = ?', memberId, teamId)
      this.#run(
        "UPDATE tasks SET assignee_id = NULL, agent = 0 WHERE team_id = ? AND assignee_id = ? AND status != 'done'",
        teamId,
        memberId,
      )
    })
  }

  // ── invites ──

  createInvite(teamId: string, createdBy: string): { code: string; expiresAt: number } {
    const code = newSecret()
    const expiresAt = this.#now() + INVITE_TTL_MS
    this.#run(
      'INSERT INTO invites (code_hash, team_id, created_by, expires_at) VALUES (?, ?, ?, ?)',
      hashSecret(code),
      teamId,
      createdBy,
      expiresAt,
    )
    return { code, expiresAt }
  }

  #invite(code: string): Row {
    const row = this.#get('SELECT * FROM invites WHERE code_hash = ?', hashSecret(code))
    if (!row || num(row, 'expires_at') < this.#now()) {
      throw new CoworkError('This invite link has expired or was never valid. Ask for a new one.')
    }
    return row
  }

  previewInvite(code: string): {
    teamName: string
    invitedBy: string
    members: number
    expiresAt: number
  } {
    const invite = this.#invite(code)
    const teamId = str(invite, 'team_id')
    const team = this.team(teamId)
    if (!team) throw new CoworkError('That team is gone.')
    const inviter = this.#get('SELECT name FROM members WHERE id = ?', str(invite, 'created_by'))
    return {
      teamName: team.name,
      invitedBy: inviter ? str(inviter, 'name') : team.name,
      members: this.members(teamId).length,
      expiresAt: num(invite, 'expires_at'),
    }
  }

  join(
    code: string,
    memberName: string,
    userId: string | null = null,
  ): { team: CoworkTeam; member: CoworkMember; token: string } {
    return this.#tx(() => {
      const invite = this.#invite(code)
      const team = this.team(str(invite, 'team_id'))
      if (!team) throw new CoworkError('That team is gone.')
      // Someone already here is opening the team on another machine, not joining twice.
      if (userId && this.teamsOf(userId).some((mine) => mine.teamId === team.id))
        return this.openTeam(userId, team.id)
      if (this.members(team.id).length >= MAX_MEMBERS)
        throw new CoworkError(`A team can have up to ${String(MAX_MEMBERS)} people.`)
      const { member, token } = this.#addMember(team.id, memberName, 'member', userId)
      return { team, member, token }
    })
  }

  // ── projects ──

  projects(teamId: string): CoworkProject[] {
    return this.#all('SELECT * FROM projects WHERE team_id = ? ORDER BY created_at', teamId).map(
      toProject,
    )
  }

  project(teamId: string, projectId: string): CoworkProject {
    const row = this.#get('SELECT * FROM projects WHERE id = ? AND team_id = ?', projectId, teamId)
    if (!row) throw new CoworkError('That project is gone.')
    return toProject(row)
  }

  createProject(
    teamId: string,
    createdBy: string,
    input: { name: string; key?: string; repo?: string },
  ): CoworkProject {
    const key = input.key ?? coworkProjectKey(input.name)
    const taken = this.#get('SELECT id FROM projects WHERE team_id = ? AND key = ?', teamId, key)
    if (taken) throw new CoworkError(`Another project already uses the key ${key}.`)
    const project: CoworkProject = {
      id: randomUUID(),
      name: input.name,
      key,
      repo: input.repo?.trim() ? input.repo.trim() : null,
      createdBy,
      createdAt: this.#now(),
    }
    this.#run(
      'INSERT INTO projects (id, team_id, name, key, repo, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
      project.id,
      teamId,
      project.name,
      project.key,
      project.repo,
      project.createdBy,
      project.createdAt,
    )
    return project
  }

  updateProject(
    teamId: string,
    projectId: string,
    patch: { name?: string; repo?: string | null },
  ): CoworkProject {
    const project = this.project(teamId, projectId)
    const next = {
      name: patch.name ?? project.name,
      repo: patch.repo === undefined ? project.repo : patch.repo?.trim() ? patch.repo.trim() : null,
    }
    this.#run(
      'UPDATE projects SET name = ?, repo = ? WHERE id = ? AND team_id = ?',
      next.name,
      next.repo,
      projectId,
      teamId,
    )
    return { ...project, ...next }
  }

  // ── threads and messages ──

  threads(teamId: string): CoworkThread[] {
    return this.#all(
      'SELECT * FROM threads WHERE team_id = ? ORDER BY updated_at DESC',
      teamId,
    ).map(toThread)
  }

  thread(teamId: string, threadId: string): CoworkThread {
    const row = this.#get('SELECT * FROM threads WHERE id = ? AND team_id = ?', threadId, teamId)
    if (!row) throw new CoworkError('That thread is gone.')
    return toThread(row)
  }

  createThread(
    teamId: string,
    createdBy: string,
    input: { projectId: string; title: string; text?: string },
  ): { thread: CoworkThread; message: CoworkMessage | null } {
    this.project(teamId, input.projectId)
    return this.#tx(() => {
      const now = this.#now()
      const thread: CoworkThread = {
        id: randomUUID(),
        projectId: input.projectId,
        title: input.title,
        createdBy,
        createdAt: now,
        updatedAt: now,
        archived: false,
      }
      this.#run(
        'INSERT INTO threads (id, team_id, project_id, title, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)',
        thread.id,
        teamId,
        thread.projectId,
        thread.title,
        createdBy,
        now,
        now,
      )
      const message = input.text
        ? this.#insertMessage(
            teamId,
            thread.id,
            { kind: 'member', memberId: createdBy },
            input.text,
          )
        : null
      return { thread, message }
    })
  }

  // ── files ──

  /** Keeps an upload until its sender sends it with a message. */
  addFile(
    teamId: string,
    memberId: string,
    name: string,
    data: Uint8Array,
    storage = TEAM_STORAGE,
  ): CoworkFile {
    if (data.length === 0) throw new CoworkError('That file is empty.')
    if (data.length > COWORK_FILE_MAX) throw new CoworkError('That file is too large.')
    return this.#tx(() => {
      const now = this.#now()
      this.#run(
        'DELETE FROM files WHERE message_id IS NULL AND created_at < ?',
        now - UNSENT_FILE_MS,
      )
      const used = this.#get(
        'SELECT COALESCE(SUM(size), 0) AS n FROM files WHERE team_id = ?',
        teamId,
      )
      if ((used ? num(used, 'n') : 0) + data.length > storage)
        throw new CoworkError('This team has used all the space its server gives it for files.')
      const file: CoworkFile = {
        id: randomUUID(),
        name: coworkFileName(name),
        size: data.length,
        sha256: createHash('sha256').update(data).digest('hex'),
        image: imageType(data),
      }
      this.#run(
        'INSERT INTO files (id, team_id, member_id, name, size, sha256, image, created_at, data) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)',
        file.id,
        teamId,
        memberId,
        file.name,
        file.size,
        file.sha256,
        file.image,
        now,
        data,
      )
      return file
    })
  }

  /** A file's bytes, for anyone in the team once it is sent and for its sender before. */
  readFile(teamId: string, memberId: string, fileId: string): Uint8Array {
    const row = this.#get(
      'SELECT data FROM files WHERE id = ? AND team_id = ? AND (message_id IS NOT NULL OR member_id = ?)',
      fileId,
      teamId,
      memberId,
    )
    if (!(row?.data instanceof Uint8Array)) throw new CoworkError('That file is gone.')
    return row.data
  }

  #attach(
    teamId: string,
    memberId: string,
    messageId: string,
    fileIds: readonly string[],
  ): CoworkFile[] {
    return [...new Set(fileIds)].map((fileId, position) => {
      const row = this.#get(
        `SELECT ${FILE_COLUMNS} FROM files WHERE id = ? AND team_id = ? AND member_id = ? AND message_id IS NULL`,
        fileId,
        teamId,
        memberId,
      )
      if (!row) throw new CoworkError('One of those files is no longer there. Attach it again.')
      this.#run(
        'UPDATE files SET message_id = ?, position = ? WHERE id = ?',
        messageId,
        position,
        fileId,
      )
      return toFile(row)
    })
  }

  #withFiles(messages: CoworkMessage[]): CoworkMessage[] {
    if (messages.length === 0) return messages
    const files = new Map<string, CoworkFile[]>()
    for (const row of this.#all(
      `SELECT ${FILE_COLUMNS} FROM files WHERE message_id IN (${messages.map(() => '?').join(', ')}) ORDER BY position`,
      ...messages.map((message) => message.id),
    )) {
      const messageId = str(row, 'message_id')
      files.set(messageId, [...(files.get(messageId) ?? []), toFile(row)])
    }
    return messages.map((message) => {
      const own = files.get(message.id)
      return own ? { ...message, files: own } : message
    })
  }

  renameThread(teamId: string, threadId: string, threadTitle: string): CoworkThread {
    this.thread(teamId, threadId)
    this.#run(
      'UPDATE threads SET title = ? WHERE id = ? AND team_id = ?',
      threadTitle,
      threadId,
      teamId,
    )
    return this.thread(teamId, threadId)
  }

  archiveThread(teamId: string, threadId: string, archived: boolean): CoworkThread {
    this.thread(teamId, threadId)
    this.#run(
      'UPDATE threads SET archived = ? WHERE id = ? AND team_id = ?',
      archived ? 1 : 0,
      threadId,
      teamId,
    )
    return this.thread(teamId, threadId)
  }

  #insertMessage(
    teamId: string,
    threadId: string,
    author: CoworkAuthor,
    text: string,
    extra: CoworkMessageExtra = {},
  ): CoworkMessage {
    // Strictly increasing per thread, so `before` paging never skips a message.
    const last = this.#get('SELECT MAX(at) AS at FROM messages WHERE thread_id = ?', threadId)
    const lastAt = last && last.at !== null ? num(last, 'at') : 0
    const message: CoworkMessage = {
      id: randomUUID(),
      threadId,
      author,
      text,
      at: Math.max(this.#now(), lastAt + 1),
      ...(extra.receipt ? { receipt: extra.receipt } : {}),
      ...(extra.mentions?.length ? { mentions: extra.mentions } : {}),
      ...(extra.runId ? { runId: extra.runId } : {}),
      ...(extra.plan ? { plan: { tasks: extra.plan, addedBy: null } } : {}),
    }
    if (extra.files?.length && author.kind !== 'system')
      message.files = this.#attach(teamId, author.memberId, message.id, extra.files)
    this.#run(
      'INSERT INTO messages (id, team_id, thread_id, author, text, at, receipt, mentions, run_id, plan) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      message.id,
      teamId,
      threadId,
      JSON.stringify(author),
      text,
      message.at,
      message.receipt ? JSON.stringify(message.receipt) : null,
      message.mentions ? JSON.stringify(message.mentions) : null,
      message.runId ?? null,
      message.plan ? JSON.stringify(message.plan) : null,
    )
    this.#run('UPDATE threads SET updated_at = ? WHERE id = ?', message.at, threadId)
    return message
  }

  sendMessage(
    teamId: string,
    threadId: string,
    author: CoworkAuthor,
    text: string,
    extra: CoworkMessageExtra & { ask?: CoworkAsk[] } = {},
  ): CoworkChange {
    const thread = this.thread(teamId, threadId)
    if (thread.archived) throw new CoworkError('This thread is archived. Unarchive it to reply.')
    if (!text && !extra.files?.length) throw new CoworkError('Write something or attach a file.')
    const memberId = author.kind === 'system' ? null : author.memberId
    const mentions = [...new Set(extra.mentions ?? [])].filter((id) => this.member(teamId, id))
    return this.#tx(() => {
      const answered = extra.runId ? this.run(teamId, extra.runId) : null
      if (
        answered &&
        (author.kind !== 'agent' || answered.ownerId !== memberId || answered.threadId !== threadId)
      )
        throw new CoworkError('That agent run belongs to someone else.')
      if (answered && answered.status !== 'running' && answered.status !== 'waiting')
        throw new CoworkError('That agent run is not in progress.')
      const message = this.#insertMessage(teamId, threadId, author, text, { ...extra, mentions })
      const runs = memberId
        ? (extra.ask ?? []).map((ask) => this.#insertRun(teamId, message, memberId, ask, text))
        : []
      const tasks: CoworkTask[] = []
      if (answered) {
        runs.push(this.#saveRun(teamId, { ...answered, status: 'done', activity: null }))
        const task = this.#moveTask(teamId, answered.taskId, 'in_progress', 'review')
        if (task) tasks.push(task)
      }
      return { message, thread: { ...thread, updatedAt: message.at }, runs, tasks }
    })
  }

  // ── agent runs ──

  /** Unfinished runs, and the latest finished ones for context. */
  runs(teamId: string): CoworkRun[] {
    const open = this.#all(
      "SELECT * FROM runs WHERE team_id = ? AND status IN ('asked', 'running', 'waiting')",
      teamId,
    )
    const recent = this.#all(
      "SELECT * FROM runs WHERE team_id = ? AND status NOT IN ('asked', 'running', 'waiting') ORDER BY updated_at DESC LIMIT ?",
      teamId,
      RECENT_RUNS,
    )
    return [...open, ...recent].map(toRun).sort((a, b) => a.createdAt - b.createdAt)
  }

  run(teamId: string, runId: string): CoworkRun {
    const row = this.#get('SELECT * FROM runs WHERE id = ? AND team_id = ?', runId, teamId)
    if (!row) throw new CoworkError('That agent run is gone.')
    return toRun(row)
  }

  #insertRun(
    teamId: string,
    message: CoworkMessage,
    askedBy: string,
    ask: CoworkAsk,
    prompt: string,
  ): CoworkRun {
    if (!this.member(teamId, ask.ownerId))
      throw new CoworkError('That person is no longer in the team.')
    if (ask.kind === 'lead' && ask.ownerId !== askedBy)
      throw new CoworkError('Aria answers the person who asks, on their own machine.')
    const now = this.#now()
    const run: CoworkRun = {
      id: randomUUID(),
      threadId: message.threadId,
      messageId: message.id,
      taskId: ask.taskId ?? null,
      ownerId: ask.ownerId,
      askedBy,
      kind: ask.kind,
      prompt,
      status: 'asked',
      agent: null,
      activity: null,
      note: null,
      createdAt: now,
      updatedAt: now,
    }
    this.#run(
      'INSERT INTO runs (id, team_id, thread_id, message_id, task_id, owner_id, asked_by, kind, prompt, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      run.id,
      teamId,
      run.threadId,
      run.messageId,
      run.taskId,
      run.ownerId,
      run.askedBy,
      run.kind,
      run.prompt,
      run.status,
      now,
      now,
    )
    return run
  }

  #saveRun(teamId: string, run: CoworkRun): CoworkRun {
    const next = { ...run, updatedAt: this.#now() }
    this.#run(
      'UPDATE runs SET status = ?, agent = ?, activity = ?, note = ?, updated_at = ? WHERE id = ? AND team_id = ?',
      next.status,
      next.agent ? JSON.stringify(next.agent) : null,
      next.activity,
      next.note,
      next.updatedAt,
      next.id,
      teamId,
    )
    return next
  }

  /** Moves a run's task along, unless a person has already put it somewhere else. */
  #moveTask(
    teamId: string,
    taskId: string | null,
    from: CoworkTaskStatus,
    to: CoworkTaskStatus,
  ): CoworkTask | null {
    const row = taskId
      ? this.#get('SELECT * FROM tasks WHERE id = ? AND team_id = ?', taskId, teamId)
      : undefined
    if (!row || toTask(row).status !== from) return null
    return this.updateTask(teamId, str(row, 'id'), { status: to })
  }

  #ownRun(teamId: string, memberId: string, runId: string): CoworkRun {
    const run = this.run(teamId, runId)
    if (run.ownerId !== memberId) throw new CoworkError('That agent belongs to someone else.')
    if (coworkRunFinished(run)) throw new CoworkError('That agent run was already finished.')
    return run
  }

  claimRun(
    teamId: string,
    memberId: string,
    runId: string,
    agent: CoworkAgent,
  ): { run: CoworkRun; task: CoworkTask | null } {
    return this.#tx(() => {
      const run = this.#ownRun(teamId, memberId, runId)
      if (run.status !== 'asked') throw new CoworkError('Another of your machines took this.')
      return {
        run: this.#saveRun(teamId, { ...run, status: 'running', agent }),
        task: this.#moveTask(teamId, run.taskId, 'todo', 'in_progress'),
      }
    })
  }

  updateRun(
    teamId: string,
    memberId: string,
    runId: string,
    patch: {
      status?: 'running' | 'waiting' | 'failed' | 'declined' | 'stopped'
      activity?: string | null
      note?: string
    },
  ): CoworkRun {
    const run = this.#ownRun(teamId, memberId, runId)
    const status = patch.status ?? run.status
    if (run.status === 'asked' && (status === 'running' || status === 'waiting'))
      throw new CoworkError('Claim the run before working on it.')
    const activity = patch.activity === undefined ? run.activity : patch.activity
    return this.#saveRun(teamId, {
      ...run,
      status,
      activity: coworkRunFinished({ status }) ? null : activity,
      note: patch.note ?? run.note,
    })
  }

  stopRun(teamId: string, memberId: string, runId: string): CoworkRun {
    const run = this.run(teamId, runId)
    if (run.ownerId !== memberId && run.askedBy !== memberId)
      throw new CoworkError('Only the person who asked or the agent’s owner can stop it.')
    if (coworkRunFinished(run)) return run
    const by = this.member(teamId, memberId)
    return this.#saveRun(teamId, {
      ...run,
      status: 'stopped',
      activity: null,
      note: by ? `Stopped by ${by.name}` : null,
    })
  }

  /** Puts a plan's tasks on the board, once. */
  addPlan(
    teamId: string,
    memberId: string,
    messageId: string,
  ): { message: CoworkMessage; tasks: CoworkTask[] } {
    return this.#tx(() => {
      const row = this.#get(
        'SELECT * FROM messages WHERE id = ? AND team_id = ?',
        messageId,
        teamId,
      )
      const message = row ? this.#withFiles([toMessage(row)])[0] : null
      if (!message?.plan) throw new CoworkError('That plan is gone.')
      if (message.plan.addedBy) throw new CoworkError('That plan is already on the board.')
      const { projectId } = this.thread(teamId, message.threadId)
      const tasks = message.plan.tasks.map((task) => {
        const assigneeId =
          task.assigneeId && this.member(teamId, task.assigneeId) ? task.assigneeId : null
        return this.#insertTask(teamId, memberId, {
          projectId,
          title: task.title,
          ...(task.notes ? { notes: task.notes } : {}),
          assigneeId,
          agent: task.agent === true,
          // The discussion the plan came from is the context whoever takes it needs.
          threadId: message.threadId,
        })
      })
      const plan: CoworkPlan = { ...message.plan, addedBy: memberId }
      this.#run('UPDATE messages SET plan = ? WHERE id = ?', JSON.stringify(plan), messageId)
      return { message: { ...message, plan }, tasks }
    })
  }

  recap(teamId: string): CoworkRecap | null {
    const row = this.#get('SELECT recap FROM teams WHERE id = ?', teamId)
    const recap = row ? nullableStr(row, 'recap') : null
    return recap ? (JSON.parse(recap) as CoworkRecap) : null
  }

  setRecap(teamId: string, memberId: string, text: string): CoworkRecap {
    const recap: CoworkRecap = { text, by: memberId, at: this.#now() }
    this.#run('UPDATE teams SET recap = ? WHERE id = ?', JSON.stringify(recap), teamId)
    return recap
  }

  messages(
    teamId: string,
    threadId: string,
    before: number | undefined,
    limit: number,
  ): { messages: CoworkMessage[]; more: boolean } {
    this.thread(teamId, threadId)
    const rows = this.#all(
      'SELECT * FROM messages WHERE team_id = ? AND thread_id = ? AND at < ? ORDER BY at DESC LIMIT ?',
      teamId,
      threadId,
      before ?? Number.MAX_SAFE_INTEGER,
      limit + 1,
    )
    const more = rows.length > limit
    return { messages: this.#withFiles(rows.slice(0, limit).map(toMessage).reverse()), more }
  }

  // ── tasks ──

  tasks(teamId: string): CoworkTask[] {
    return this.#all('SELECT * FROM tasks WHERE team_id = ? ORDER BY created_at', teamId).map(
      toTask,
    )
  }

  task(teamId: string, taskId: string): CoworkTask {
    const row = this.#get('SELECT * FROM tasks WHERE id = ? AND team_id = ?', taskId, teamId)
    if (!row) throw new CoworkError('That task is gone.')
    return toTask(row)
  }

  #checkAssignee(teamId: string, assigneeId: string | null | undefined): void {
    if (assigneeId && !this.member(teamId, assigneeId)) {
      throw new CoworkError('That person is no longer in the team.')
    }
  }
  #checkThread(teamId: string, threadId: string | null | undefined): void {
    if (threadId) this.thread(teamId, threadId)
  }

  createTask(teamId: string, createdBy: string, input: NewTask): CoworkTask {
    this.project(teamId, input.projectId)
    this.#checkAssignee(teamId, input.assigneeId)
    this.#checkThread(teamId, input.threadId)
    return this.#tx(() => this.#insertTask(teamId, createdBy, input))
  }

  #insertTask(teamId: string, createdBy: string, input: NewTask): CoworkTask {
    const counter = this.#get('SELECT next_task FROM projects WHERE id = ?', input.projectId)
    const number = counter ? num(counter, 'next_task') : 1
    this.#run('UPDATE projects SET next_task = ? WHERE id = ?', number + 1, input.projectId)
    const now = this.#now()
    const task: CoworkTask = {
      id: randomUUID(),
      projectId: input.projectId,
      number,
      title: input.title,
      notes: input.notes ?? '',
      status: input.status ?? 'todo',
      assigneeId: input.assigneeId ?? null,
      agent: input.agent === true && Boolean(input.assigneeId),
      threadId: input.threadId ?? null,
      createdBy,
      createdAt: now,
      updatedAt: now,
    }
    this.#run(
      'INSERT INTO tasks (id, team_id, project_id, number, title, notes, status, assignee_id, agent, thread_id, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
      task.id,
      teamId,
      task.projectId,
      task.number,
      task.title,
      task.notes,
      task.status,
      task.assigneeId,
      task.agent ? 1 : 0,
      task.threadId,
      createdBy,
      now,
      now,
    )
    return task
  }

  removeTask(teamId: string, taskId: string): void {
    this.task(teamId, taskId)
    this.#run('DELETE FROM tasks WHERE id = ? AND team_id = ?', taskId, teamId)
  }

  /** Hands a task to a member's agent, in the task's thread (opened if it has none). */
  startTask(
    teamId: string,
    memberId: string,
    taskId: string,
    ownerId: string,
  ): CoworkChange & { task: CoworkTask } {
    const task = this.task(teamId, taskId)
    const owner = this.member(teamId, ownerId)
    if (!owner) throw new CoworkError('That person is no longer in the team.')
    if (this.runs(teamId).some((run) => run.taskId === taskId && !coworkRunFinished(run)))
      throw new CoworkError('An agent is already on this task.')
    const linked = task.threadId
      ? this.#get(
          'SELECT id FROM threads WHERE id = ? AND team_id = ? AND archived = 0',
          task.threadId,
          teamId,
        )
      : undefined
    const threadId = linked
      ? str(linked, 'id')
      : this.createThread(teamId, memberId, { projectId: task.projectId, title: task.title }).thread
          .id
    const label = `${this.project(teamId, task.projectId).key}-${String(task.number)}`
    const change = this.sendMessage(
      teamId,
      threadId,
      { kind: 'member', memberId },
      [`@${owner.name}’s agent please take ${label}: ${task.title}`, task.notes]
        .filter(Boolean)
        .join('\n\n'),
      { ask: [{ ownerId, kind: 'agent', taskId }] },
    )
    const next = this.updateTask(teamId, taskId, { assigneeId: ownerId, agent: true, threadId })
    return { ...change, task: next, tasks: [next] }
  }

  updateTask(
    teamId: string,
    taskId: string,
    patch: {
      title?: string
      notes?: string
      status?: CoworkTaskStatus
      assigneeId?: string | null
      agent?: boolean
      threadId?: string | null
    },
  ): CoworkTask {
    const task = this.task(teamId, taskId)
    this.#checkAssignee(teamId, patch.assigneeId)
    this.#checkThread(teamId, patch.threadId)
    const assigneeId = patch.assigneeId === undefined ? task.assigneeId : patch.assigneeId
    // A new assignee takes the task in person unless the change says otherwise.
    const agent = patch.agent ?? (patch.assigneeId === undefined ? task.agent : false)
    const next: CoworkTask = {
      ...task,
      title: patch.title ?? task.title,
      notes: patch.notes ?? task.notes,
      status: patch.status ?? task.status,
      assigneeId,
      agent: agent && assigneeId !== null,
      threadId: patch.threadId === undefined ? task.threadId : patch.threadId,
      updatedAt: this.#now(),
    }
    this.#run(
      'UPDATE tasks SET title = ?, notes = ?, status = ?, assignee_id = ?, agent = ?, thread_id = ?, updated_at = ? WHERE id = ? AND team_id = ?',
      next.title,
      next.notes,
      next.status,
      next.assigneeId,
      next.agent ? 1 : 0,
      next.threadId,
      next.updatedAt,
      taskId,
      teamId,
    )
    return next
  }
}
