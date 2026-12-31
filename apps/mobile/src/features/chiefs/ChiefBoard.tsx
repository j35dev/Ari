import type { ReactNode } from 'react'
import type { ChiefBoard as Board, ChiefCard } from '@ari/contracts/chiefs'
import type { RemoteChief } from '@ari/contracts/remote'
import {
  cardDot,
  CHIEF_GROUPS,
  chiefOf,
  chiefQuestion,
  chiefRuleNote,
  chiefState,
  DOT_CLASS,
  type ChiefDot,
} from '@ari/ui/chief-status'
import { modelChipLabel, providerName } from '../../components/ModelPicker'
import { useApp } from '../../lib/app-state'

const ROW = 'flex min-h-[60px] w-full items-start gap-3 py-2.5 text-left'

/** All the work a Chief handed out. A job with a chat opens it; the Chief's own question leads back to the chat. */
export function ChiefBoard({
  chief,
  board,
  failure,
  onOpen,
  onAnswer,
}: {
  chief: RemoteChief
  /** Null until the computer has sent it. */
  board: Board | null
  /** Why it could not be read again; what is shown may be old. */
  failure: string | null
  onOpen: (sessionId: string) => void
  onAnswer: () => void
}): ReactNode {
  const app = useApp()
  const { label, dot } = chiefState(chief)
  const alert = failure !== null && app.connection === 'connected' && (
    <p role="alert" className="error-banner mb-4">
      {`Could not read this board. ${failure}`}
    </p>
  )
  if (board === null)
    return (
      alert || (
        <p role="status" className="text-[15px] text-fg-muted">
          {app.connection === 'connected'
            ? 'Reading from your computer'
            : 'Shows once your computer is back.'}
        </p>
      )
    )
  const question = chiefQuestion(chief, board)
  const note = chiefRuleNote(chief.name, providerName(chief.driverKind), chief.rule)
  const groups = CHIEF_GROUPS.map((group) => {
    const cards = board[group.column]
    const asks = group.column === 'needs-you' ? question : null
    return { ...group, cards, asks, count: cards.length + (asks === null ? 0 : 1) }
  }).filter(({ count }) => count > 0)
  return (
    <div className="pb-4">
      {alert}
      <p className="text-[15px] text-fg-muted">
        {chiefOf(chief.projectName)}
        <span
          role="status"
          className={`block ${dot === 'warning' ? 'text-warning' : dot === 'danger' ? 'text-danger' : 'text-fg'}`}
        >
          {label}
        </span>
      </p>
      {groups.map(({ column, label: heading, cards, asks, count }) => (
        <section key={column} aria-label={heading} className="mt-6">
          <h2 className="flex justify-between pb-1 text-[13px] font-medium text-fg-subtle">
            <span>{heading}</span>
            <span className="tabular-nums">{count}</span>
          </h2>
          <ul>
            {asks !== null && (
              <li>
                <button type="button" className={ROW} onClick={onAnswer}>
                  <Job dot="warning" title={asks} detail="Waiting for your answer" />
                </button>
              </li>
            )}
            {cards.map((card) => (
              <li key={card.id}>
                <JobRow card={card} onOpen={onOpen} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {groups.length === 0 && (
        <p className="mt-6 text-[15px] leading-relaxed text-fg-muted">
          Jobs {chief.name} hands out appear here.
        </p>
      )}
      {note !== null && <p className="mt-8 text-[14px] leading-relaxed text-fg-subtle">{note}</p>}
    </div>
  )
}

function JobRow({
  card,
  onOpen,
}: {
  card: ChiefCard
  onOpen: (sessionId: string) => void
}): ReactNode {
  const app = useApp()
  const { sessionId, agent } = card
  const job = (
    <Job
      dot={cardDot(card)}
      title={card.title}
      detail={`${card.status}, ${modelChipLabel(app.catalog, agent.driverKind, agent.modelId ?? '')}`}
    />
  )
  // Work that waits its turn has no chat to open yet.
  return sessionId === null ? (
    <div className={ROW}>{job}</div>
  ) : (
    <button type="button" className={ROW} onClick={() => onOpen(sessionId)}>
      {job}
    </button>
  )
}

function Job({ dot, title, detail }: { dot: ChiefDot; title: string; detail: string }): ReactNode {
  return (
    <>
      <span
        aria-hidden
        data-dot={dot}
        className={`mt-[7px] size-2 shrink-0 rounded-full ${DOT_CLASS[dot]}`}
      />
      <span className="min-w-0 flex-1">
        <span className="line-clamp-2 text-[16px] leading-[21px]">{title}</span>
        <span className="mt-0.5 block truncate text-[14px] text-fg-subtle">{detail}</span>
      </span>
    </>
  )
}
