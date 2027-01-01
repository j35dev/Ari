import { z } from 'zod'
import type { ChildTask } from './agent-control'
import { botLookSchema } from './bots'
import { driverKindSchema, permissionModeSchema, timestampSchema } from './common'
import type { OrchestrationTask } from './orchestration'
import { presentChildTask, type WorkState } from './orchestration-presentation'

/**
 * Chiefs: a named lead for one project. The user asks the Chief for work; the
 * Chief plans it, starts agents in that project, checks their results and
 * reports back. It never edits the project itself.
 *
 * A Chief is this record plus one ordinary top-level session in its project
 * that carries the `lead` flag. The record's `sessionId` is what makes that
 * session a Chief's; the session itself has no extra field. A session list
 * marks the chat from the record, so nothing has to draw it as a plain session.
 */
export const CHIEF_ID_PREFIX = 'chief_'
export const chiefIdSchema = z.string().regex(/^chief_[a-z0-9]{6,40}$/)

/**
 * How many Chiefs one project may have. Records are a plain list keyed by
 * Chief id and only {@link ChiefStore.create} reads this, so raising it is the
 * one change several Chiefs per project would need in the store.
 */
export const CHIEFS_PER_PROJECT = 1

// ───────── look ─────────

/**
 * A bot's shape and colour. The style is left out because every Chief wears the
 * same one, which no bot can pick, so it belongs to the drawing and not the record.
 * The only place a look is checked.
 */
export const chiefLookSchema = z.strictObject({
  shape: botLookSchema.shape.shape,
  colour: botLookSchema.shape.colour,
})
export type ChiefLook = z.infer<typeof chiefLookSchema>

// ───────── record ─────────

export const CHIEF_NAME_MAX = 40
export const CHIEF_INSTRUCTIONS_MAX = 16_000
export const CHIEF_AGENTS_DEFAULT = 3
export const CHIEF_AGENTS_MAX = 16

/** A provider, its model and the effort it runs at. */
export const chiefBrainSchema = z.strictObject({
  driverKind: driverKindSchema,
  modelId: z.string().min(1).max(300).nullable(),
  effort: z.string().min(1).max(60).nullable(),
})
export type ChiefBrain = z.infer<typeof chiefBrainSchema>

export const chiefSchema = z.object({
  id: chiefIdSchema,
  projectId: z.string().min(1).max(128),
  name: z.string().trim().min(1).max(CHIEF_NAME_MAX),
  look: chiefLookSchema,
  /** What the Chief itself runs on. */
  ...chiefBrainSchema.shape,
  /** The ceiling for the Chief's agents, as for any session that delegates. */
  permissionMode: permissionModeSchema,
  /** Standing instructions, in Markdown, the Chief always runs under. */
  instructions: z.string().max(CHIEF_INSTRUCTIONS_MAX),
  /** Agents working at once; further work waits its turn. */
  maxAgents: z.number().int().min(1).max(CHIEF_AGENTS_MAX),
  /** The Chief's chat. Null only until it is opened. */
  sessionId: z.string().min(1).nullable(),
  createdAt: timestampSchema,
  updatedAt: timestampSchema,
})
export type Chief = z.output<typeof chiefSchema>

/** Who a Chief is, as the session list marks its chat. Chiefs are listed oldest first. */
export const chiefMarkSchema = chiefSchema
  .pick({ id: true, name: true, look: true, createdAt: true })
  .extend({
    /** Set only while Chiefs are turned off: this hidden chat waits for the user's answer. */
    waiting: z.boolean().optional(),
  })
export type ChiefMark = z.infer<typeof chiefMarkSchema>

/** Ari 0.6.0 and its phone app still send what a Chief's agents run on. It has no effect. */
const sentBy060 = { agents: chiefBrainSchema.nullish() }

export const chiefCreateSchema = z.strictObject({
  projectId: chiefSchema.shape.projectId,
  name: chiefSchema.shape.name,
  look: chiefLookSchema.optional(),
  driverKind: driverKindSchema,
  modelId: chiefSchema.shape.modelId,
  effort: chiefSchema.shape.effort.optional(),
  ...sentBy060,
  permissionMode: permissionModeSchema.optional(),
  instructions: chiefSchema.shape.instructions.optional(),
  maxAgents: chiefSchema.shape.maxAgents.optional(),
  /** An existing lead session of this project to carry on as the Chief, history included. */
  adoptSessionId: z.string().min(1).max(128).optional(),
})
export type ChiefCreate = z.output<typeof chiefCreateSchema>

/** The project and the chat stay; everything else about a Chief can change. */
export const chiefPatchSchema = z
  .strictObject({
    name: chiefSchema.shape.name,
    look: chiefLookSchema,
    ...chiefBrainSchema.shape,
    ...sentBy060,
    permissionMode: permissionModeSchema,
    instructions: chiefSchema.shape.instructions,
    maxAgents: chiefSchema.shape.maxAgents,
  })
  .partial()
export type ChiefPatch = z.output<typeof chiefPatchSchema>

/**
 * What an agent the Chief starts runs on when the launch names nothing: the
 * Chief's own provider, model and effort. The Chief picks each agent's brain
 * per task from the catalog when it wants another.
 */
export function chiefAgentBrain(chief: Chief): ChiefBrain {
  return { driverKind: chief.driverKind, modelId: chief.modelId, effort: chief.effort }
}

/** Fills in what a launch left out from the Chief's own provider and model. */
export function withChiefAgent<
  T extends {
    driverKind?: ChiefBrain['driverKind'] | undefined
    modelId?: string | null | undefined
    effort?: string | null | undefined
  },
>(launch: T, chief: Chief | null): T {
  if (chief === null) return launch
  const brain = chiefAgentBrain(chief)
  // A named provider brings its own models, so only the same one takes the default's.
  if (launch.driverKind !== undefined && launch.driverKind !== brain.driverKind) return launch
  const modelId = launch.modelId ?? brain.modelId
  return {
    ...launch,
    driverKind: brain.driverKind,
    modelId,
    effort: launch.effort ?? (modelId === brain.modelId ? brain.effort : null),
  }
}

/**
 * Whether "never codes" is a block or a request on the Chief's provider.
 * `enforced`: every edit and project-changing command is refused, shown by a
 * test. `partial`: most are, but the provider has ways around it that Ari cannot
 * close. `instructions`: the Chief is only told.
 */
export type ChiefRule = 'enforced' | 'partial' | 'instructions'

export type ChiefStatus = 'idle' | 'working' | 'needs-you' | 'error'

/** One Chief as a sidebar draws it, without loading its chat. */
export interface ChiefView {
  chief: Chief
  projectName: string | null
  /** False when the project's folder is missing or the project was removed. */
  projectAvailable: boolean
  /** Null until Ari has found the provider, so nothing untrue is said about it. */
  rule: ChiefRule | null
  status: ChiefStatus
  /** What the Chief is doing or last said, one line; null before any turn. */
  line: string | null
  lineAt: number | null
  /** How many pieces of work stand in each column of its board. */
  counts: Record<ChiefColumn, number>
}

// ───────── board ─────────

export const CHIEF_COLUMNS = ['planned', 'working', 'needs-you', 'done'] as const
export type ChiefColumn = (typeof CHIEF_COLUMNS)[number]

/** One piece of a Chief's work. */
export interface ChiefCard {
  /** Stable across updates: the task's id, or the session's for plain delegated work. */
  id: string
  column: ChiefColumn
  title: string
  agent: ChiefBrain
  /** The agent's chat; null while the work waits for something before it starts. */
  sessionId: string | null
  /** The orchestration state the column came from. */
  state: WorkState
  /** That state in words, such as "Queued", "Failed" or "Integrated". */
  status: string
}
export type ChiefBoard = Record<ChiefColumn, ChiefCard[]>

const COLUMN: Record<WorkState, ChiefColumn> = {
  idle: 'planned',
  queued: 'planned',
  starting: 'working',
  working: 'working',
  waiting: 'working',
  // The Chief's to answer, so the user has nothing to do yet.
  'needs-lead': 'working',
  stopping: 'working',
  'needs-you': 'needs-you',
  // Neither finished nor moving. Shown where it gets looked at, never as done.
  failed: 'needs-you',
  unknown: 'needs-you',
  // Cut off by a restart or a crash. Work somebody chose to stop is `done`.
  interrupted: 'needs-you',
  completed: 'done',
}

function isOrchestrationTask(task: ChildTask | OrchestrationTask): task is OrchestrationTask {
  return 'currentActivity' in task
}

/** Sorts a Chief's work into its four columns, keeping the order it came in. */
export function chiefBoard(tasks: readonly (ChildTask | OrchestrationTask)[]): ChiefBoard {
  const board: ChiefBoard = { planned: [], working: [], 'needs-you': [], done: [] }
  for (const task of tasks) {
    const { state, label } = presentChildTask(task)
    if (!isOrchestrationTask(task)) {
      const column = COLUMN[state]
      board[column].push({
        id: task.sessionId,
        column,
        title: task.title,
        agent: {
          driverKind: driverKindSchema.parse(task.driverKind),
          modelId: task.modelId,
          effort: null,
        },
        sessionId: task.sessionId,
        state,
        status: label,
      })
      continue
    }
    // A provider's own helpers and shells are how an agent works, not work the Chief gave out.
    if (task.native) continue
    const { phase, waitReason, decisionOwner } = task.currentActivity
    const held =
      phase === 'waiting' &&
      decisionOwner === null &&
      (waitReason === 'dependencies' || waitReason === 'capacity')
    const result = task.results.find((entry) => entry.resultId === task.currentResultId)
    const stopped = state === 'interrupted' && task.stopRequestedAt !== null
    const settled =
      state === 'interrupted' &&
      (stopped || result?.reviewState === 'accepted' || result?.reviewState === 'integrated')
    const column = held ? 'planned' : settled ? 'done' : COLUMN[state]
    const attempt = task.attempts.find((entry) => entry.attemptId === task.currentAttemptId)
    board[column].push({
      id: task.taskId,
      column,
      title: task.title,
      agent: { driverKind: task.driverKind, modelId: task.modelId, effort: task.effort },
      sessionId: attempt?.sessionId ?? task.child?.sessionId ?? null,
      state,
      status: stopped ? 'Stopped' : label,
    })
  }
  return board
}

export function chiefCounts(board: ChiefBoard): Record<ChiefColumn, number> {
  return {
    planned: board.planned.length,
    working: board.working.length,
    'needs-you': board['needs-you'].length,
    done: board.done.length,
  }
}

// ───────── rpc ─────────

/** Published on `chiefs.changed`: read `chiefs.list` or `chiefs.get` again. */
export interface ChiefsChangedFrame {
  chiefId: string
  projectId: string
  /** `activity` is the Chief or one of its agents moving; its record did not change. */
  reason: 'created' | 'updated' | 'removed' | 'activity'
}

const chief = { chiefId: chiefIdSchema }

export const chiefsRpcParams = {
  'chiefs.list': z.undefined().optional(),
  'chiefs.get': z.strictObject(chief),
  'chiefs.create': z.strictObject({ chief: chiefCreateSchema }),
  'chiefs.update': z.strictObject({ ...chief, patch: chiefPatchSchema }),
  /** Forgets the Chief. Its chat, agents, worktrees and project files all stay. */
  'chiefs.remove': z.strictObject(chief),
  'chiefs.board': z.strictObject(chief),
}

export interface ChiefsRpcResults {
  'chiefs.list': ChiefView[]
  /** Opens the Chief's chat again if it was deleted. */
  'chiefs.get': ChiefView
  'chiefs.create': ChiefView
  'chiefs.update': ChiefView
  /** `sessionId` is the chat that stays behind as an ordinary session. */
  'chiefs.remove': { removed: true; sessionId: string | null }
  'chiefs.board': ChiefBoard
}
