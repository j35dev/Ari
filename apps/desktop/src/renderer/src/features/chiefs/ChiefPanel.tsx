import { Pencil } from 'lucide-react'
import type { ChiefCard, ChiefColumn, ChiefView } from '@ari/contracts/chiefs'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { cx, iconButton } from '../../lib/recipes'
import { useModelLabel } from '../bots/BotBrain'
import { driverLabel } from '../composer/agent-mark'
import { cardDot, chiefOf, chiefState, DOT_CLASS, type ChiefDot } from './chief-status'
import { openChiefsPage, useChiefBoard } from './chiefs-store'

/** What the user can act on comes first. */
const GROUPS: readonly { column: ChiefColumn; label: string }[] = [
  { column: 'needs-you', label: 'Needs you' },
  { column: 'working', label: 'Working' },
  { column: 'planned', label: 'Planned' },
  { column: 'done', label: 'Done' },
]

const ROW = 'flex w-full min-w-0 gap-2.5 rounded-lg px-2.5 py-[7px] text-left'

function CardBody({ dot, title, detail }: { dot: ChiefDot; title: string; detail: string }) {
  return (
    <>
      <span
        aria-hidden
        data-dot={dot}
        className={cx('mt-[7px] size-1.5 shrink-0 rounded-full', DOT_CLASS[dot])}
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[13.5px] leading-5 text-fg">{title}</span>
        <span className="block truncate text-[12.5px] leading-[18px] text-fg-subtle">{detail}</span>
      </span>
    </>
  )
}

function CardRow({ card, onOpen }: { card: ChiefCard; onOpen: (sessionId: string) => void }) {
  const model = useModelLabel(card.agent.driverKind, card.agent.modelId)
  const { sessionId } = card
  const body = (
    <CardBody dot={cardDot(card)} title={card.title} detail={`${card.status}, ${model}`} />
  )
  // Work that waits its turn has no chat to open yet.
  return sessionId === null ? (
    <div className={ROW}>{body}</div>
  ) : (
    <button
      type="button"
      onClick={() => onOpen(sessionId)}
      className={cx(
        ROW,
        'transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-accent-ring',
      )}
    >
      {body}
    </button>
  )
}

/** Beside a Chief's chat: who it is, how it is doing, and all the work it handed out. */
export function ChiefPanel({
  view,
  onOpen,
}: {
  view: ChiefView
  onOpen: (sessionId: string) => void
}) {
  const { chief, projectName, rule } = view
  const board = useChiefBoard(chief.id)
  const { label, mood, dot } = chiefState(view)
  // The Chief's own question is not a job, but it is the user's to answer all the same.
  const asks =
    view.status === 'needs-you' &&
    board !== null &&
    !board['needs-you'].some((card) => card.state === 'needs-you')
      ? view.line
      : null
  const countOf = (column: ChiefColumn): number =>
    (board?.[column].length ?? 0) + (column === 'needs-you' && asks !== null ? 1 : 0)
  const groups = GROUPS.filter(({ column }) => countOf(column) > 0)
  return (
    <div className="ari-scroll flex h-full flex-col overflow-y-auto px-2.5 pb-4 pt-4">
      <header className="relative flex items-center gap-3.5 border-b border-border px-2.5 pb-4">
        <ChiefAvatar look={chief.look} size={68} mood={mood} />
        <div className="min-w-0 flex-1">
          <h2 className="truncate pr-7 text-[17px] font-semibold leading-snug tracking-tight text-fg">
            {chief.name}
          </h2>
          <p className="truncate text-[12.5px] text-fg-subtle">{chiefOf(projectName)}</p>
          <p
            role="status"
            className={cx(
              'mt-1.5 text-[13px]',
              dot === 'warning' ? 'text-warning' : dot === 'danger' ? 'text-danger' : 'text-fg',
            )}
          >
            {label}
          </p>
        </div>
        <button
          type="button"
          aria-label={`Edit ${chief.name}`}
          title="Edit"
          onClick={() => openChiefsPage({ kind: 'edit', chiefId: chief.id })}
          className={cx(iconButton, 'absolute -top-1 right-0.5')}
        >
          <Pencil size={14} strokeWidth={1.7} aria-hidden />
        </button>
      </header>
      {groups.map(({ column, label: heading }) => {
        const cards = board?.[column] ?? []
        return (
          <section key={column} aria-label={heading} className="mt-[18px]">
            <h3 className="flex justify-between px-2.5 pb-1 text-[12.5px] text-fg-muted">
              <span>{heading}</span>
              <span className="tabular-nums">{countOf(column)}</span>
            </h3>
            {column === 'needs-you' && asks !== null ? (
              <div className={ROW}>
                <CardBody dot="warning" title={asks} detail="Waiting for your answer" />
              </div>
            ) : null}
            {cards.map((card) => (
              <CardRow key={card.id} card={card} onOpen={onOpen} />
            ))}
          </section>
        )
      })}
      {board !== null && groups.length === 0 ? (
        <p className="px-2.5 pt-[18px] text-[13px] leading-5 text-fg-subtle">
          Jobs {chief.name} hands out appear here.
        </p>
      ) : null}
      {rule === null || rule === 'enforced' ? null : (
        <p className="mt-auto px-2.5 pt-6 text-[12.5px] leading-[18px] text-fg-subtle">
          {rule === 'partial'
            ? `On ${driverLabel(chief.driverKind)}, Ari stops most edits by ${chief.name} but not all.`
            : `On ${driverLabel(chief.driverKind)}, ${chief.name} is told not to edit files, but Ari can’t block it.`}
        </p>
      )}
    </div>
  )
}
