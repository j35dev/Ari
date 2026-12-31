import type { BotMood } from '@ari/contracts/bots'
import type { ChiefCard, ChiefView } from '@ari/contracts/chiefs'

/** The colour of a status dot; `null` draws none. */
export type ChiefDot = 'warning' | 'danger' | 'info' | 'success' | 'subtle'

export interface ChiefState {
  label: string
  mood: BotMood
  dot: ChiefDot | null
}

/** How a Chief is doing, as its face, its dot and its words all say it. */
export function chiefState(view: Omit<ChiefView, 'chief'>): ChiefState {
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
