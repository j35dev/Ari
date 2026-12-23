import { memo, useRef, type ReactNode } from 'react'
import { FoldMark } from '@ari/ui/fold-mark'
import { Elapsed } from '../../components/Elapsed'
import { PlaceTag } from '../../components/PlaceTag'
import { shortAge } from '../../lib/days'
import type { Place } from '../../lib/places'
import { isRunning, type ShelfRow } from '../../lib/shelves'
import type { LiveStep } from '../../lib/use-steps'

const HOLD_MS = 480

/** A press that opens, and a hold that offers more. */
export function useHold(
  onPress: () => void,
  onHold: () => void,
): {
  onClick: () => void
  onContextMenu: (event: { preventDefault: () => void }) => void
  onTouchStart: () => void
  onTouchMove: () => void
  onTouchEnd: () => void
  onTouchCancel: () => void
} {
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null)
  const held = useRef(false)
  const cancel = (): void => {
    if (timer.current !== null) clearTimeout(timer.current)
    timer.current = null
  }
  return {
    onClick: () => {
      // A hold has already opened the menu; the release must not also open the session.
      if (held.current) held.current = false
      else onPress()
    },
    onContextMenu: (event) => {
      event.preventDefault()
      cancel()
      onHold()
    },
    onTouchStart: () => {
      held.current = false
      timer.current = setTimeout(() => {
        held.current = true
        navigator.vibrate?.(10)
        onHold()
      }, HOLD_MS)
    },
    onTouchMove: cancel,
    onTouchEnd: cancel,
    onTouchCancel: cancel,
  }
}

const agentCount = (count: number): string => `${count} agent${count === 1 ? '' : 's'}`

/** A session at work: Ari's mark folding, what it is doing now, and for how long. */
export const WorkingRow = memo(function WorkingRow({
  row,
  place,
  step,
  stale,
  onOpen,
  onHold,
}: {
  row: ShelfRow
  place: Place | null
  step: LiveStep | undefined
  /** The computer is out of reach: this is the last state it reported. */
  stale: boolean
  onOpen: (sessionId: string) => void
  onHold: (session: ShelfRow['session']) => void
}): ReactNode {
  const { session, agents } = row
  const own = isRunning(session)
  const title = session.title || 'Untitled session'
  const preview = session.lastMessagePreview?.replace(/\s+/g, ' ').trim()
  const doing = stale
    ? 'Was working when last seen'
    : !own && agents !== undefined
      ? `${agents.working} of ${agentCount(agents.total)} working`
      : (step?.text ?? (preview || 'Working'))
  const helped = own && agents !== undefined && agents.working > 0
  const hold = useHold(
    () => onOpen(session.id),
    () => onHold(session),
  )
  return (
    <li data-row={session.id}>
      <button
        type="button"
        aria-label={`Open ${title}`}
        aria-haspopup="menu"
        className="row items-start py-2.5"
        {...hold}
      >
        <span className="mt-[5px] flex w-5 shrink-0 justify-center">
          <FoldMark width={19} still={stale} {...(stale ? { className: 'opacity-40' } : {})} />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-2">
            <span className="row-title">{title}</span>
            <span className="shrink-0 text-[13px] text-fg-subtle">
              {step?.since != null && !stale && own ? (
                <Elapsed since={step.since} />
              ) : (
                shortAge(session.updatedAt)
              )}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-baseline gap-3 text-[14px] leading-[20px]">
            {/* Keyed by its words, so a new step fades in where the last one was. */}
            <span key={doing} className="step-in min-w-0 flex-1 truncate text-fg-muted">
              {doing}
            </span>
            {helped ? (
              <span className="shrink-0 text-[13px] text-fg-subtle">
                {agentCount(agents.working)} working
              </span>
            ) : (
              place !== null && (
                <span className="flex min-w-0 max-w-[40%] shrink-0 text-[13px] text-fg-subtle">
                  <PlaceTag place={place} />
                </span>
              )
            )}
          </span>
        </span>
      </button>
    </li>
  )
})

/** Everything that is not asking for anything: a title, its project and its age. */
export const QuietRow = memo(function QuietRow({
  row,
  place,
  fresh = false,
  onOpen,
  onHold,
}: {
  row: ShelfRow
  place: Place | null
  /** It finished since this phone last opened it. */
  fresh?: boolean
  onOpen: (sessionId: string) => void
  onHold: (session: ShelfRow['session']) => void
}): ReactNode {
  const { session, state, agents, parentTitle, ask } = row
  const title = session.title || 'Untitled session'
  const word =
    ask !== null
      ? ask
      : state === 'stalled'
        ? 'Not responding'
        : state === 'failed'
          ? 'Stopped with an error'
          : null
  const hold = useHold(
    () => onOpen(session.id),
    () => onHold(session),
  )
  return (
    <li
      data-row={session.id}
      className="[contain-intrinsic-size:auto_58px] [content-visibility:auto]"
    >
      <button
        type="button"
        aria-label={`Open ${title}${fresh ? ', finished' : ''}`}
        aria-haspopup="menu"
        className="row min-h-[58px] py-2"
        {...hold}
      >
        <span className="min-w-0 flex-1">
          <span className="flex items-baseline gap-3">
            <span className={`row-title ${fresh ? '' : 'font-normal'}`}>{title}</span>
            <span className="shrink-0 text-[13px] tabular-nums text-fg-subtle">
              {shortAge(session.updatedAt)}
            </span>
          </span>
          <span className="mt-0.5 flex min-w-0 items-center gap-2 text-[13px] leading-[18px] text-fg-subtle">
            {place !== null && <PlaceTag place={place} />}
            {word !== null && (
              <span className={`truncate ${state === 'failed' ? 'text-danger' : 'text-warning'}`}>
                {word}
              </span>
            )}
            {parentTitle !== undefined && (
              <span className="truncate">Agent of {parentTitle || 'a session'}</span>
            )}
            {agents !== undefined && <span className="shrink-0">{agentCount(agents.total)}</span>}
            {fresh && (
              <span aria-hidden className="ml-auto size-2 shrink-0 rounded-full bg-accent" />
            )}
          </span>
        </span>
      </button>
    </li>
  )
})
