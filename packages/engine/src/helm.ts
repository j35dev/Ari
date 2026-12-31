import {
  HELM_MAX_PROJECTS,
  HELM_DESCRIPTION_CHARS,
  HELM_RECENT_SESSIONS,
  HELM_SESSION_TITLE_CHARS,
  HELM_ERROR_MESSAGE_CHARS,
  type HelmProjectContext,
  type HelmSessionRow,
  isHelmSession,
  isCoordinatorSession,
  isHiddenProjectId,
  isHelmProjectSession,
} from '@ari/contracts/helm'
import type { SessionListEntry, SessionStore } from './session-store'
import type { SessionReadModel } from './projection'
import { asksOf, type SessionState } from './session-outline'
import { childWorkState, finalAssistantText } from './delegation-state'
import type { ResolvedProjectAgent } from '@ari/contracts/project'

/**
 * The session whose instruction a turn answers, or null when a person asked.
 * A wake-up with children's results continues whatever started the work, so
 * Ari-written turns are walked past to the instruction behind them.
 */
/** The reads report routing needs. Every store in the engine fits. */
type RecipientStore = Pick<SessionStore, 'currentHelmSession'> & {
  loadExisting(id: string): Promise<SessionState | null>
  isRetiredCoordinator?: SessionStore['isRetiredCoordinator']
}

export function turnRequester(model: SessionState, turnId: string): string | null {
  const asks = asksOf(model)
  const start = asks.findIndex((message) => message.turnId === turnId)
  for (let i = start; i >= 0; i--) {
    const origin = asks[i]?.origin
    if (origin?.kind === 'session') return origin.sessionId
    if (!origin || !['completion', 'question', 'coordination'].includes(origin.kind)) return null
  }
  return null
}

/** Follow the work's requesters through leads, never through a human-started turn. */
export async function helmAttentionRecipient(
  store: RecipientStore,
  source: SessionState,
): Promise<string | null> {
  const seen = new Set<string>()
  let model = source
  while (model.session && !seen.has(model.session.id)) {
    seen.add(model.session.id)
    const turnId = model.activeTurnId ?? model.lastTurn?.turnId
    if (!turnId) return null
    const requester = turnRequester(model, turnId)
    if (!requester) return null
    const recipient = await helmRecipient(store, model, requester)
    if (recipient) return recipient
    // A worker only inherits coordination ownership through its real parent.
    if (requester !== model.session.parentSessionId) return null
    const parent = await store.loadExisting(requester)
    if (!parent) return null
    model = parent
  }
  return null
}

/** A new Aria topic inherits reports from project sessions whose requester was deleted. */
export async function helmReportRecipient(
  store: RecipientStore,
  model: SessionState,
  turnId: string,
): Promise<string | null> {
  return helmRecipient(store, model, turnRequester(model, turnId))
}

/** The only agent allowed to answer the active question; null means a human decision. */
export async function questionOwnerSessionId(
  store: RecipientStore,
  model: SessionState,
): Promise<string | null> {
  if (!model.activeTurnId) return null
  const requester = turnRequester(model, model.activeTurnId)
  if (requester && requester === model.session?.parentSessionId) return requester
  return helmReportRecipient(store, model, model.activeTurnId)
}

export async function helmTaskRecipient(
  store: RecipientStore,
  model: SessionState,
  rows: readonly SessionListEntry[],
): Promise<string | null> {
  const queued = [...model.queuedMessages]
    .reverse()
    .find((message) => message.origin?.kind === 'session')
  const asked = [...asksOf(model)].reverse().find((ask) => ask.origin?.kind === 'session')
  const requester =
    queued?.origin?.kind === 'session'
      ? queued.origin.sessionId
      : asked?.origin?.kind === 'session'
        ? asked.origin.sessionId
        : model.session?.createdBy?.kind === 'session'
          ? model.session.createdBy.sessionId
          : null
  return helmRecipient(store, model, requester, rows)
}

async function helmRecipient(
  store: RecipientStore,
  model: SessionState,
  requester: string | null,
  rows?: readonly SessionListEntry[],
): Promise<string | null> {
  if (!requester) return null
  const row = rows?.find((row) => row.id === requester)
  // Aria and bots both hear back from the sessions they start.
  if (row && !row.archived) return isCoordinatorSession(row) ? requester : null
  const asked = (await store.loadExisting(requester))?.session
  if (asked && !asked.archived) return isCoordinatorSession(asked) ? requester : null
  // Only a missing or archived Aria chat hands its reports to the current one;
  // a bot's archived chat (after a reset) does not pass them to Aria.
  if (asked && !isHelmSession(asked)) return null
  // A deleted bot's chat is gone for good: what it asked for reports to nobody.
  if (!asked && (await store.isRetiredCoordinator?.(requester))) return null
  if (!isHelmProjectSession(model.session)) return null
  if (!rows) return store.currentHelmSession()
  const current = [...rows]
    .filter((row) => isHelmSession(row) && !row.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)[0]
  return current?.id ?? null
}

/** Where a session stands, from its journal. */
export function sessionState(
  model: SessionState,
  questionOwner: string | null = model.activeTurnId
    ? turnRequester(model, model.activeTurnId)
    : null,
): HelmSessionRow['state'] {
  if (model.activeTurnId !== null)
    return model.pendingApprovals.length > 0
      ? 'needs_user'
      : model.pendingInputs.length > 0
        ? questionOwner !== null
          ? 'needs_agent'
          : 'needs_user'
        : 'working'
  return model.queuedMessages.length > 0 ? 'queued' : 'idle'
}

export interface HelmView {
  rows: readonly SessionListEntry[]
  /** Where a session stands; every row is asked for this. */
  state(id: string): Promise<SessionState>
  /** The whole transcript, only for a row whose last reply is shown. */
  load(id: string): Promise<SessionReadModel>
  projectName(id: string): string | null
}

/** A session as Aria is shown it. */
export async function helmRow(view: HelmView, row: SessionListEntry): Promise<HelmSessionRow> {
  const entry = await standing(view, row)
  const turnId = (await view.state(row.id)).activeTurnId ?? entry.latestTurn?.turnId
  const preview = turnId ? finalAssistantText(await view.load(row.id), turnId, 240).text : ''
  return { ...entry, preview: preview.length > 0 ? preview : null }
}

/** {@link helmRow} without the preview, which is the only part that needs the transcript. */
async function standing(
  view: HelmView,
  row: SessionListEntry,
): Promise<Omit<HelmSessionRow, 'preview'>> {
  const model = await view.state(row.id)
  const session = model.session
  const questionOwner = await questionOwnerSessionId(
    {
      // A missing requester must not be opened as a new journal by view.load.
      loadExisting: (id) =>
        view.rows.some((member) => member.id === id) ? view.state(id) : Promise.resolve(null),
      currentHelmSession: () =>
        Promise.resolve(
          [...view.rows]
            .filter((member) => isHelmSession(member) && !member.archived)
            .sort((a, b) => b.updatedAt - a.updatedAt)[0]?.id ?? null,
        ),
    },
    model,
  )
  const descendants = new Set<string>([row.id])
  let changed = true
  while (changed) {
    changed = false
    for (const member of view.rows)
      if (
        member.parentSessionId &&
        descendants.has(member.parentSessionId) &&
        !descendants.has(member.id)
      ) {
        descendants.add(member.id)
        changed = true
      }
  }
  let liveDescendants = 0
  for (const id of descendants)
    if (id !== row.id) {
      const child = await view.state(id)
      if (child.activeTurnId || child.queuedMessages.length) liveDescendants++
    }
  const workState = childWorkState(model, liveDescendants, questionOwner !== null)
  const lastTurn =
    model.activeTurnId === null &&
    model.queuedMessages.length === 0 &&
    workState !== 'waiting_for_children'
      ? model.lastTurn
      : undefined
  const latestTurn: HelmSessionRow['latestTurn'] = lastTurn
    ? {
        turnId: lastTurn.turnId,
        stopReason: lastTurn.stopReason,
        settledAt: lastTurn.settledAt,
        errorMessage:
          lastTurn.stopReason === 'error' && lastTurn.errorMessage
            ? compact(lastTurn.errorMessage, HELM_ERROR_MESSAGE_CHARS) || null
            : null,
      }
    : null
  return {
    sessionId: row.id,
    title: row.title,
    projectId: row.projectId,
    projectName: view.projectName(row.projectId),
    parentSessionId: row.parentSessionId ?? null,
    driverKind: row.driverKind ?? session?.driverKind ?? 'unknown',
    modelId: row.modelId ?? session?.modelId ?? null,
    state: sessionState(model, questionOwner),
    workState,
    lastSeq: model.lastSeq,
    questionOwnerSessionId: questionOwner,
    pendingInputs: model.pendingInputs,
    pendingApprovals: model.pendingApprovals,
    latestTurn,
    startedByAria: Boolean(
      session && !session.parentSessionId && session.createdBy?.kind === 'session',
    ),
    updatedAt: Math.max(model.lastObservedAt ?? 0, row.updatedAt),
  }
}

/** Sessions in the user's projects that are not archived: never Aria's own or a bot's chat. */
function reachable(view: HelmView): SessionListEntry[] {
  return view.rows.filter((row) => !row.archived && !isHiddenProjectId(row.projectId))
}

export interface FindSessions {
  query?: string | undefined
  projectId?: string | undefined
  scope: 'active' | 'all'
  limit: number
}

/**
 * Sessions across every project for Aria to find work again. Words match the
 * title or the last reply. Only the sessions that pass are opened in full.
 */
export async function findSessions(view: HelmView, find: FindSessions): Promise<HelmSessionRow[]> {
  const words = (find.query ?? '').toLowerCase().split(/\s+/).filter(Boolean)
  const out: HelmSessionRow[] = []
  for (const row of reachable(view)) {
    if (out.length >= find.limit) break
    if (find.projectId !== undefined && row.projectId !== find.projectId) continue
    const haystack = `${row.title} ${row.lastMessagePreview ?? ''}`.toLowerCase()
    if (!words.every((word) => haystack.includes(word))) continue
    const entry = await standing(view, row)
    // The listing can trail the journal by a turn; the journal decides.
    if (
      find.scope === 'active' &&
      entry.state === 'idle' &&
      entry.workState !== 'waiting_for_children'
    )
      continue
    out.push(await helmRow(view, row))
  }
  return out
}

const STATE = {
  working: 'working',
  queued: 'queued',
  needs_user: 'waiting on the user',
  needs_agent: 'waiting on the requesting agent',
  idle: 'idle',
} as const

const OUTCOME = {
  completed: 'completed',
  interrupted: 'interrupted',
  error: 'failed',
} as const

function ago(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000))
  if (minutes < 60) return `${minutes}m ago`
  const hours = Math.round(minutes / 60)
  return hours < 48 ? `${hours}h ago` : `${Math.round(hours / 24)}d ago`
}

function line(entry: Omit<HelmSessionRow, 'preview'>, titles: ReadonlyMap<string, string>): string {
  const where = entry.projectName ?? entry.projectId
  const parent = entry.parentSessionId ? titles.get(entry.parentSessionId) : undefined
  const under = parent ? `, child of "${parent}"` : ''
  const mine = entry.startedByAria ? ', started by you' : ''
  const settled = entry.state === 'idle' ? entry.latestTurn : null
  const state =
    entry.workState === 'waiting_for_children'
      ? 'waiting for delegated work'
      : settled
        ? OUTCOME[settled.stopReason]
        : STATE[entry.state]
  const error = settled?.errorMessage ? `: ${settled.errorMessage}` : ''
  const requests = [
    ...(entry.pendingInputs ?? []).map(
      (input) =>
        `question ${input.inputId}, owner ${entry.questionOwnerSessionId ?? 'human'}: ${compact(input.prompt, 300)}`,
    ),
    ...(entry.pendingApprovals ?? []).map(
      (approval) => `human approval ${approval.approvalId}: ${compact(approval.toolName, 80)}`,
    ),
  ]
  return `- "${entry.title}" (${entry.sessionId}) in ${where}${under}${mine}: ${state}${error}${requests.length ? `; ${requests.join('; ')}. Current context: ari session read ${entry.sessionId} --turns 1 --json` : ''}`
}

const MAX_ACTIVE = 25
const MAX_FINISHED = 8
const MAX_BOTS = 12
const MAX_CHIEFS = 25
const DAY_MS = 24 * 3_600_000

function compact(text: string, max: number): string {
  const value = text.replace(/\s+/g, ' ').trim()
  return value.length > max ? `${value.slice(0, max - 1)}…` : value
}

function projectLine(
  p: HelmProjectContext & {
    projectId: string
    name: string
    available: boolean
    agent?: ResolvedProjectAgent | null
    agentError?: string
  },
): string {
  const source = {
    arguments: 'explicit choice',
    project: 'project setting',
    lead: 'current lead',
  } as const
  const agent = p.agentError
    ? `, ${compact(p.agentError, 200)}`
    : p.agent
      ? `, ${p.agent.driverKind}/${p.agent.modelId}${p.agent.effort ? ` ${p.agent.effort}` : ''}, ${source[p.agent.source]}`
      : p.agent === null
        ? ', agent unset'
        : ''
  const clues = [
    ...(p.description ? [compact(p.description, HELM_DESCRIPTION_CHARS)] : []),
    ...(p.repository ? [`repo: ${compact(p.repository, 100)}`] : []),
    ...(p.recentSessionTitles?.length
      ? [
          `recent: ${p.recentSessionTitles
            .slice(0, HELM_RECENT_SESSIONS)
            .map((title) => JSON.stringify(compact(title, HELM_SESSION_TITLE_CHARS)))
            .join(' / ')}`,
        ]
      : []),
  ]
  return `- ${compact(p.name, 80)} (${p.projectId}${agent}${p.available ? '' : ', folder missing'})${clues.length ? ` — ${clues.join('; ')}` : ''}`
}

/** The user's bots for Aria's snapshot, one short line each; null when there are none. */
export function helmBotsBlock(
  bots: readonly { botId: string; name: string; role: string; status: string }[],
): string | null {
  if (bots.length === 0) return null
  const lines = bots.slice(0, MAX_BOTS).map((bot) => {
    const role = compact(bot.role, 80)
    return `- ${compact(bot.name, 40)} (${bot.botId})${role ? ` — ${role}` : ''}: ${bot.status}`
  })
  const more = bots.length > MAX_BOTS ? `\n(${bots.length - MAX_BOTS} more; use ari bot list.)` : ''
  return `Bots (message one with \`ari bot ask <botId> "<message>"\`):\n${lines.join('\n')}${more}`
}

/** The group chats of those bots, one line each with every member; null when there are none. */
export function helmBotTeamsBlock(
  teams: readonly {
    teamId: string
    name: string
    members: readonly { name: string; lead: boolean; working: boolean }[]
  }[],
): string | null {
  if (teams.length === 0) return null
  const lines = teams.slice(0, MAX_BOTS).map((team) => {
    const members = team.members.map(({ name, lead, working }) => {
      const notes = [...(lead ? ['lead'] : []), ...(working ? ['answering'] : [])]
      return `${compact(name, 40)}${notes.length > 0 ? ` (${notes.join(', ')})` : ''}`
    })
    return `- ${compact(team.name, 40)} (${team.teamId}): ${members.join(', ')}`
  })
  const more =
    teams.length > MAX_BOTS ? `\n(${teams.length - MAX_BOTS} more; use ari bot team list.)` : ''
  return `Bot teams (group chats of these bots, not teams of people; message one with \`ari bot team ask <teamId> "<message>"\`):\n${lines.join('\n')}${more}`
}

/** The projects' Chiefs for Aria's snapshot, one short line each; null when there are none. */
export function helmChiefsBlock(
  chiefs: readonly { chiefId: string; name: string; project: string; status: string }[],
): string | null {
  if (chiefs.length === 0) return null
  const lines = chiefs
    .slice(0, MAX_CHIEFS)
    .map(
      (chief) =>
        `- ${compact(chief.name, 40)} (${chief.chiefId}) leads ${compact(chief.project, 80)}: ${chief.status}`,
    )
  const more =
    chiefs.length > MAX_CHIEFS ? `\n(${chiefs.length - MAX_CHIEFS} more; use ari chief list.)` : ''
  return `Chiefs (work for these projects goes to \`ari chief ask <chiefId> "<message>"\`):\n${lines.join('\n')}${more}`
}

/**
 * What Aria is told at the start of every turn: the projects it can reach,
 * what is running across them, and which of the sessions it asked for work
 * finished in the last day. It saves a status call on every turn and keeps
 * Aria from starting work that already exists.
 */
export async function helmSnapshot(
  view: HelmView,
  helm: SessionReadModel,
  projects: readonly (HelmProjectContext & {
    projectId: string
    name: string
    available: boolean
    agent?: ResolvedProjectAgent | null
    agentError?: string
  })[],
  now = Date.now(),
): Promise<string> {
  const rows = reachable(view)
  const titles = new Map(rows.map((row) => [row.id, row.title]))
  const active: Omit<HelmSessionRow, 'preview'>[] = []
  for (const row of rows) {
    if (active.length >= MAX_ACTIVE) break
    const entry = await standing(view, row)
    if (entry.state !== 'idle' || entry.workState === 'waiting_for_children') active.push(entry)
  }
  const reported = Object.entries(helm.childCompletions ?? {})
    .filter(([, completion]) => now - (completion.settledAt ?? 0) < DAY_MS)
    .sort(([, a], [, b]) => (b.settledAt ?? 0) - (a.settledAt ?? 0))
  const finished: Omit<HelmSessionRow, 'preview'>[] = []
  for (const [id] of reported) {
    if (finished.length >= MAX_FINISHED) break
    const row = rows.find((candidate) => candidate.id === id)
    if (!row) continue
    const entry = await standing(view, row)
    if (entry.state === 'idle' && entry.workState !== 'waiting_for_children') finished.push(entry)
  }
  const others = projects
    .filter((project) => !isHiddenProjectId(project.projectId))
    .sort(
      (a, b) =>
        Number(Boolean(b.open)) - Number(Boolean(a.open)) ||
        Number(Boolean(b.lastViewed)) - Number(Boolean(a.lastViewed)) ||
        (b.lastOpenedAt ?? 0) - (a.lastOpenedAt ?? 0),
    )
  const lastViewed = others.find((project) => project.lastViewed)
  const projectBlock =
    others.length === 0
      ? 'Projects: none yet. Use `ari project create` when the user asks to build something new.'
      : `Projects:\n${others.slice(0, HELM_MAX_PROJECTS).map(projectLine).join('\n')}${others.length > HELM_MAX_PROJECTS ? `\n(${others.length - HELM_MAX_PROJECTS} more; use ari projects to list all.)` : ''}`
  return [
    "[Ari now: the live state of the user's projects, added automatically by Ari for Aria. The user does not see this.]",
    projectBlock,
    ...(lastViewed
      ? [`You were last in ${compact(lastViewed.name, 80)} (${lastViewed.projectId}).`]
      : []),
    active.length === 0
      ? 'Nothing is running.'
      : `Running now:\n${active.map((entry) => line(entry, titles)).join('\n')}`,
    ...(finished.length === 0
      ? []
      : [
          `Finished in the last day, from work you asked for:\n${finished
            .map((entry) => `${line(entry, titles)}, ${ago(now - entry.updatedAt)}`)
            .join('\n')}`,
        ]),
  ].join('\n\n')
}
