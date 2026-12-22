import {
  ACTIVITY_LABEL,
  type SessionActivity,
  type SessionActivityPhase,
} from '../session/session-activity'
import { FoldMark } from './FoldMark'

/** Settled and waiting phases use the shared status glyphs (styles/frame.css). */
const STATUS_GLYPH: Record<Exclude<SessionActivityPhase, 'working'>, string> = {
  queued: 'queued',
  paused: 'attention',
  done: 'done',
  error: 'error',
}

export interface SessionActivityMarkProps {
  activity: SessionActivity
}

/**
 * Row-scale status in a 14px slot, so rows do not jump as a session moves
 * between phases. Working is Ari's own mark folding itself. Every
 * other phase is one glyph from the shared vocabulary: a dashed ring while
 * queued, the accent dot when it needs you, a grey check when done, a red dot
 * when it failed. The phase is announced through the label, never a word.
 */
export function SessionActivityMark({ activity }: SessionActivityMarkProps) {
  const label = ACTIVITY_LABEL[activity.phase]
  if (activity.phase !== 'working') {
    return (
      <span
        role="status"
        aria-label={label}
        title={label}
        className="ari-status"
        data-status={STATUS_GLYPH[activity.phase]}
      />
    )
  }
  return (
    <span
      role="status"
      aria-label={label}
      title={label}
      className="inline-grid size-3.5 shrink-0 place-items-center"
    >
      <FoldMark width={14} />
    </span>
  )
}
