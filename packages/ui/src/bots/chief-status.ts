import { BOT_HUES, BOT_SHAPES, type BotMood } from '@ari/contracts/bots'
import type {
  ChiefBoard,
  ChiefCard,
  ChiefColumn,
  ChiefLook,
  ChiefRule,
  ChiefView,
} from '@ari/contracts/chiefs'

/** The colour of a status dot; `null` draws none. */
export type ChiefDot = 'warning' | 'danger' | 'info' | 'success' | 'subtle'

export interface ChiefState {
  label: string
  mood: BotMood
  dot: ChiefDot | null
}

/** How a Chief is doing, as its face, its dot and its words all say it. */
export function chiefState(
  view: Pick<ChiefView, 'projectAvailable' | 'status' | 'counts'>,
): ChiefState {
  if (!view.projectAvailable)
    return { label: 'Project folder missing', mood: 'sleep', dot: 'danger' }
  if (view.status === 'needs-you')
    return { label: 'Needs your answer', mood: 'need', dot: 'warning' }
  if (view.status === 'error')
    return { label: 'Stopped with an error', mood: 'sleep', dot: 'danger' }
  if (view.status === 'working') return { label: 'Working', mood: 'work', dot: 'info' }
  // Work that failed waits to be looked at even though nobody is asking.
  if (view.counts['needs-you'] > 0) return { label: 'Needs a look', mood: 'need', dot: 'warning' }
  if (view.counts.done > 0 && view.counts.planned === 0)
    return { label: 'All done', mood: 'done', dot: 'success' }
  return { label: 'Ready', mood: 'idle', dot: null }
}

export function cardDot(card: ChiefCard): ChiefDot {
  if (card.state === 'failed') return 'danger'
  switch (card.column) {
    case 'needs-you':
      return 'warning'
    case 'working':
      return 'info'
    case 'done':
      return card.state === 'interrupted' ? 'subtle' : 'success'
    case 'planned':
      return 'subtle'
  }
}

export const DOT_CLASS: Record<ChiefDot, string> = {
  warning: 'bg-warning',
  danger: 'bg-danger',
  info: 'bg-info',
  success: 'bg-success',
  subtle: 'bg-fg-subtle',
}

export const chiefOf = (projectName: string | null): string =>
  projectName === null ? 'Chief' : `Chief of ${projectName}`

/** A board's groups in reading order: what the user can act on comes first. */
export const CHIEF_GROUPS: readonly { column: ChiefColumn; label: string }[] = [
  { column: 'needs-you', label: 'Needs you' },
  { column: 'working', label: 'Working' },
  { column: 'planned', label: 'Planned' },
  { column: 'done', label: 'Done' },
]

/**
 * What the Chief itself is asking, when no job on its board is. Its own
 * question is not a job, but it is the user's to answer all the same.
 */
export function chiefQuestion(
  view: Pick<ChiefView, 'status' | 'line'>,
  board: ChiefBoard,
): string | null {
  return view.status === 'needs-you' &&
    !board['needs-you'].some((card) => card.state === 'needs-you')
    ? view.line
    : null
}

/** Said where "never codes" is not a full block; null where it is, or is not known yet. */
export function chiefRuleNote(
  name: string,
  provider: string,
  rule: ChiefRule | null,
): string | null {
  if (rule === null || rule === 'enforced') return null
  return rule === 'partial'
    ? `On ${provider}, Ari stops most edits by ${name} but not all.`
    : `On ${provider}, ${name} is told not to edit files, but Ari can’t block it.`
}

/** A look no other Chief is wearing, so two are told apart from the start. */
export function unusedChiefLook(worn: readonly ChiefLook[]): ChiefLook {
  const roll = (length: number): number => Math.floor(Math.random() * length)
  const shapes = BOT_SHAPES.filter((shape) => !worn.some((look) => look.shape === shape))
  const colours = BOT_HUES.map((_, colour) => colour).filter(
    (colour) => !worn.some((look) => look.colour === colour),
  )
  return {
    shape: shapes[roll(shapes.length)] ?? BOT_SHAPES[roll(BOT_SHAPES.length)] ?? 'round',
    colour: colours[roll(colours.length)] ?? roll(BOT_HUES.length),
  }
}

/** What removing a Chief does and leaves alone, for the question before it. */
export const chiefRemovalText = (projectName: string | null): string =>
  `${projectName ?? 'The project'} will have no Chief. The chat stays in your sessions, and so do the agents, their worktrees and every project file. Work that is running carries on.`
