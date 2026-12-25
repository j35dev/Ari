import { useContext, useEffect, useState } from 'react'
import { WorkingPhaseContext } from './working-phase'
import { subscribeTick, TICK_MS, useTickingText } from './shared-clock'
import { FoldMark } from './FoldMark'

const WORD_CYCLE_MS = 2000
const TICKS_PER_WORD = WORD_CYCLE_MS / TICK_MS
const FLAVOUR_WORDS = ['forging', 'weighing', 'shaping', 'listening']

export function formatElapsed(s: number): string {
  if (s < 60) return `${s}s`
  return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`
}

/**
 * Self-ticking elapsed readout ("12s", "1m 04s"): repaints its own text on the
 * shared clock so long turns never trigger React commits (T3/comet practice
 * for zero-rerender timers).
 */
export function ElapsedSeconds({ startedAt }: { startedAt: number }) {
  const ref = useTickingText<HTMLSpanElement>(
    (now) => formatElapsed(Math.max(0, Math.floor((now - startedAt) / 1000))),
    startedAt,
  )

  return (
    <span ref={ref} className="text-fg-subtle tabular-nums">
      0s
    </span>
  )
}

export interface WorkingGlyphProps {
  /** Fixed label; omit to cycle the flavour words ("forging…"). */
  label?: string
  /** Turn start epoch-ms; renders a live elapsed counter beside the word. */
  startedAt?: number | null
  /** The turn is held on the user: says so, and stands still instead of chasing. */
  waiting?: boolean
}

/**
 * The working line: Ari's mark folding itself (slower while the agent thinks,
 * quicker while it writes) beside a word that says what it is doing, plus an
 * optional live elapsed timer when `startedAt` is given.
 */
export function WorkingGlyph({ label, startedAt, waiting = false }: WorkingGlyphProps) {
  const fixedLabel = waiting ? 'Waiting for you' : label
  const [wordIndex, setWordIndex] = useState(0)
  // Inside a transcript the word says what the turn is doing.
  const phase = useContext(WorkingPhaseContext)
  const shown = fixedLabel ?? (phase === undefined ? undefined : (phase ?? ''))

  useEffect(() => {
    if (shown !== undefined) return
    let ticks = 0
    return subscribeTick(() => {
      ticks += 1
      if (ticks % TICKS_PER_WORD === 0) {
        setWordIndex((index) => (index + 1) % FLAVOUR_WORDS.length)
      }
    })
  }, [shown])

  const word = shown ?? FLAVOUR_WORDS[wordIndex] ?? FLAVOUR_WORDS[0]!

  return (
    <span
      role="img"
      aria-label={fixedLabel ?? 'Agent working'}
      className="flex min-w-0 items-center gap-2.5"
    >
      <FoldMark
        width={20}
        still={waiting}
        pace={phase === 'Thinking' ? 'slow' : phase === 'Writing' ? 'quick' : 'steady'}
      />
      {/* Keyed so each word plays its entrance; no exit holds the next back. */}
      {word.length > 0 ? (
        <span
          key={word}
          className={`ari-enter-rise min-w-0 truncate text-[13.5px] font-medium ${waiting ? 'text-fg' : phase === undefined ? 'text-fg-subtle' : 'ari-shimmer'}`}
        >
          {word}
          {phase === undefined && !waiting ? '…' : null}
        </span>
      ) : null}
      {startedAt != null ? (
        <span className="shrink-0 text-xs">
          <ElapsedSeconds startedAt={startedAt} />
        </span>
      ) : null}
    </span>
  )
}
