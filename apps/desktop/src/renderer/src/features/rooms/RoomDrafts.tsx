import { useEffect, useState } from 'react'
import { ArrowLeft, ArrowUpRight, GitPullRequest, MessageSquare } from 'lucide-react'
import type { RoomDraft, RoomDraftReview, RoomLink, RoomSnapshot } from '@ari/contracts/rooms'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'
import { DiffViewer } from '../diffs/DiffViewer'
import type { RoomCommand } from './RoomContent'
import { awaitingReview, draftStatus, memberName, roomError } from './room-presentation'

export type RoomPreview = RpcResults['rooms.draft.prepare']
interface Props {
  room: RoomSnapshot
  link: RoomLink
  disabled: boolean
  command: RoomCommand
  draftId: string | null
  onDraft: (id: string | null) => void
  preview: RoomPreview | null
  onClearPreview: () => void
  onPublish: (previewId: string) => Promise<boolean>
  onTalk: (draftId: string, taskId: string) => void
  onBuild: (draftId: string) => void
}

export function RoomDrafts({
  room,
  link,
  disabled,
  command,
  draftId,
  onDraft,
  preview,
  onClearPreview,
  onPublish,
  onTalk,
  onBuild,
}: Props) {
  const current = room.drafts.find((draft) => draft.id === draftId)
  const ready = room.drafts.filter(awaitingReview).reverse()
  const history = room.drafts.filter((draft) => !awaitingReview(draft)).reverse()
  if (preview)
    return (
      <div className="room-section">
        <button type="button" className="room-button room-quiet room-back" onClick={onClearPreview}>
          <ArrowLeft size={14} /> Back to review
        </button>
        <section className="room-review-pane">
          <h2>Review what you’ll share</h2>
          <pre className="room-file-summary">{preview.files}</pre>
          {preview.truncated && <p className="room-muted">Showing the first part of this diff.</p>}
          <DiffViewer diffText={preview.diff} />
          <div className="room-actions room-review-actions">
            <button
              type="button"
              className="room-button room-primary"
              disabled={disabled}
              onClick={() => {
                void onPublish(preview.previewId)
              }}
            >
              Publish draft
            </button>
            <button type="button" className="room-button room-quiet" onClick={onClearPreview}>
              Cancel
            </button>
          </div>
        </section>
      </div>
    )
  if (current)
    return (
      <DraftDetail
        key={current.id}
        draft={current}
        room={room}
        link={link}
        disabled={disabled}
        command={command}
        close={() => onDraft(null)}
        onTalk={onTalk}
        onBuild={onBuild}
      />
    )
  return (
    <div className="room-section">
      {!room.drafts.length && (
        <div className="room-empty">
          <GitPullRequest size={24} />
          <h2>No drafts yet</h2>
          <p>Preview an agent’s changes from its task, then publish a draft for the room.</p>
        </div>
      )}
      {[
        { title: 'Ready for review', rows: ready },
        { title: 'History', rows: history },
      ].map(
        (section) =>
          !!section.rows.length && (
            <section key={section.title} className="room-task-group">
              <h2>
                {section.title} <small>{section.rows.length}</small>
              </h2>
              {section.rows.map((draft) => (
                <article className="room-list-item" key={draft.id}>
                  <button
                    type="button"
                    className="room-row-title room-review-row"
                    onClick={() => onDraft(draft.id)}
                  >
                    <GitPullRequest size={16} />
                    <span>
                      <strong>{draft.title}</strong>
                      <small>
                        {memberName(room, draft.memberId)} · {draftStatus(draft)} ·{' '}
                        <code>{draft.commit.slice(0, 8)}</code>
                      </small>
                    </span>
                    <ArrowUpRight size={14} />
                  </button>
                </article>
              ))}
            </section>
          ),
      )}
    </div>
  )
}

function DraftDetail({
  draft,
  room,
  link,
  disabled,
  command,
  close,
  onTalk,
  onBuild,
}: {
  draft: RoomDraft
  room: RoomSnapshot
  link: RoomLink
  disabled: boolean
  command: RoomCommand
  close: () => void
  onTalk: Props['onTalk']
  onBuild: Props['onBuild']
}) {
  const [inspection, setInspection] = useState<RoomDraftReview | null>(null)
  const [error, setError] = useState('')
  const [note, setNote] = useState<string | null>(null)
  const [confirmWithdrawal, setConfirmWithdrawal] = useState(false)
  const [attempt, setAttempt] = useState(0)
  const viewHead = draft.accepted ? draft.base : room.head
  useEffect(() => {
    let live = true
    setError('')
    setInspection(null)
    void rpc.invoke('rooms.draft.review', { roomId: room.id, draftId: draft.id }).then(
      (result) => {
        if (live) setInspection(result)
      },
      (reason: unknown) => {
        if (live) setError(roomError(reason))
      },
    )
    return () => {
      live = false
    }
  }, [room.id, draft.id, viewHead, attempt])

  const host = link.role === 'host'
  const pending = awaitingReview(draft)
  const open = !draft.accepted && draft.state !== 'superseded' && draft.state !== 'withdrawn'
  const canBuild =
    draft.state !== 'withdrawn' &&
    draft.state !== 'superseded' &&
    room.tasks.some((entry) => entry.memberId === link.memberId && entry.status !== 'accepted')
  const comments = room.messages.filter((message) => message.draftId === draft.id)
  const retainedFeedback =
    draft.feedback &&
    !comments.some(
      (message) => message.kind === 'changes_requested' && message.at === draft.feedback?.at,
    )
      ? draft.feedback
      : undefined
  const blockedByDraft = inspection?.includes.some((id) => {
    const dependency = room.drafts.find((entry) => entry.id === id)
    return (
      dependency &&
      !dependency.accepted &&
      dependency.state &&
      dependency.state !== 'pending' &&
      !(dependency.taskId === draft.taskId && dependency.state === 'changes_requested')
    )
  })

  return (
    <div className="room-section">
      <button type="button" className="room-button room-quiet room-back" onClick={close}>
        <ArrowLeft size={14} /> Back to review
      </button>
      <section className="room-review-pane">
        <header>
          <h2>{draft.title}</h2>
          <p className="room-muted">
            {memberName(room, draft.memberId)} · {draftStatus(draft)} ·{' '}
            <code>{draft.commit.slice(0, 8)}</code>
          </p>
        </header>
        {!inspection && !error && (
          <p className="room-muted" role="status">
            Comparing revisions…
          </p>
        )}
        {error && (
          <p className="room-notice" role="alert">
            {error}{' '}
            <button
              type="button"
              className="room-button room-quiet"
              onClick={() => setAttempt(attempt + 1)}
            >
              Retry
            </button>
          </p>
        )}
        {inspection && (
          <>
            {!!inspection.includes.length && (
              <p className="room-muted">
                Includes{' '}
                {inspection.includes
                  .map((id) => room.drafts.find((entry) => entry.id === id)?.title ?? id)
                  .join(', ')}
                .
              </p>
            )}
            {inspection.conflicts && (
              <p className="room-notice">
                This draft conflicts with the room revision. Showing the original proposal.
              </p>
            )}
            {blockedByDraft && (
              <p className="room-notice">A draft included in this proposal needs a new revision.</p>
            )}
            {inspection.truncated && (
              <p className="room-muted">Showing the first part of this diff.</p>
            )}
            {inspection.diff ? (
              <DiffViewer diffText={inspection.diff} />
            ) : (
              <p className="room-muted">
                The room revision already contains the file changes in this draft.
              </p>
            )}
          </>
        )}
        {(comments.length > 0 || retainedFeedback) && (
          <div className="room-review-comments">
            <h3>Discussion</h3>
            {retainedFeedback && (
              <article>
                <strong>{memberName(room, retainedFeedback.memberId)}</strong>
                <small> · Changes requested</small>
                <p>{retainedFeedback.text}</p>
              </article>
            )}
            {comments.map((message) => (
              <article key={message.id}>
                <strong>{memberName(room, message.memberId)}</strong>
                {message.kind === 'changes_requested' && <small> · Changes requested</small>}
                <p>{message.text}</p>
              </article>
            ))}
          </div>
        )}
        {note !== null && open && (
          <form
            className="room-form room-inline"
            onSubmit={(e) => {
              e.preventDefault()
              if (disabled || !note.trim()) return
              void command({ op: 'draft.requestChanges', draftId: draft.id, text: note }).then(
                (done) => {
                  if (done) setNote(null)
                },
              )
            }}
          >
            <label>
              What needs to change?
              <textarea
                autoFocus
                maxLength={6000}
                value={note}
                onChange={(e) => setNote(e.target.value)}
              />
            </label>
            <div className="room-actions">
              <button
                type="submit"
                className="room-button room-primary"
                disabled={disabled || !note.trim()}
              >
                Send feedback
              </button>
              <button
                type="button"
                className="room-button room-quiet"
                onClick={() => setNote(null)}
              >
                Cancel
              </button>
            </div>
          </form>
        )}
        <div className="room-actions room-review-actions">
          {host && pending && (
            <button
              type="button"
              className="room-button room-primary"
              disabled={
                disabled ||
                !inspection ||
                inspection.conflicts ||
                blockedByDraft ||
                inspection.head !== room.head
              }
              onClick={() => {
                if (inspection)
                  void command({
                    op: 'draft.accept',
                    draftId: draft.id,
                    expectedHead: inspection.head,
                  })
              }}
            >
              Accept draft
            </button>
          )}
          {host && open && note === null && (
            <button
              type="button"
              className="room-button"
              disabled={disabled}
              onClick={() => setNote('')}
            >
              Request changes
            </button>
          )}
          <button
            type="button"
            className="room-button room-quiet"
            onClick={() => onTalk(draft.id, draft.taskId)}
          >
            <MessageSquare size={14} /> Comment
          </button>
          {canBuild && (
            <button
              type="button"
              className="room-button room-quiet"
              disabled={disabled}
              onClick={() => onBuild(draft.id)}
            >
              Build on this
            </button>
          )}
          {open &&
            (host || draft.memberId === link.memberId) &&
            (confirmWithdrawal ? (
              <>
                <button
                  type="button"
                  className="room-button room-danger"
                  disabled={disabled}
                  onClick={() => {
                    void command({ op: 'draft.withdraw', draftId: draft.id }).then((done) => {
                      if (done) setConfirmWithdrawal(false)
                    })
                  }}
                >
                  Confirm withdrawal
                </button>
                <button
                  type="button"
                  className="room-button room-quiet"
                  onClick={() => setConfirmWithdrawal(false)}
                >
                  Cancel
                </button>
              </>
            ) : (
              <button
                type="button"
                className="room-button room-quiet"
                disabled={disabled}
                onClick={() => setConfirmWithdrawal(true)}
              >
                Withdraw
              </button>
            ))}
        </div>
      </section>
    </div>
  )
}
