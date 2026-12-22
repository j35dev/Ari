import { useCallback, useEffect, useRef, useState } from 'react'
import { ArrowUpRight, Bug } from 'lucide-react'
import type { ProjectAgent } from '@ari/contracts/project'
import {
  TRIAGE_REPOSITORY,
  type TriageCase,
  type TriageDraft,
  type TriageMatch,
} from '@ari/contracts/triage'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { DiffViewer } from '../diffs'
import { composerTabSection } from '../session/ChildSessionActivity'
import { isOutline, roleOf, triageError } from './triage-case'

type Review = Awaited<ReturnType<typeof readDiff>>

function readDiff(id: string) {
  return rpc.invoke('triage.diff', { id })
}

/**
 * The one thing to do next in a triage, as a row on the composer: read the
 * report, try a fix, check it, open the pull request. The work itself is the
 * chat above. Nothing is posted until the user presses the button that says so.
 */
export function TriageBar({
  item,
  onChange,
  sessionId,
  running,
  agent,
  onOpenSession,
}: {
  item: TriageCase
  onChange: (next: TriageCase) => void
  sessionId: string
  running: boolean
  agent: ProjectAgent
  onOpenSession?: (sessionId: string) => void
}) {
  const role = roleOf(item, sessionId)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [review, setReview] = useState<Review | null>(null)
  const id = item.id
  const published = role === 'pr' ? item.pr : item.issue
  const latest = useRef(item)
  latest.current = item

  const run = async (label: string, action: () => Promise<void>): Promise<void> => {
    setBusy(label)
    setError(null)
    try {
      await action()
    } catch (cause) {
      setError(triageError(cause))
      // A failed step can still have moved the case on, such as a post left unconfirmed.
      await rpc
        .invoke('triage.get', { id })
        .then((fresh) => onChange(fresh.case))
        .catch(() => undefined)
    } finally {
      setBusy(null)
    }
  }

  // When the agent stops, pick up what it left: the draft it wrote, or the state of its fix.
  useEffect(() => {
    if (running) return
    let alive = true
    if (isOutline(latest.current, role))
      rpc
        .invoke('triage.refreshDraft', { id, kind: role })
        .then((next) => {
          if (alive) onChange(next)
        })
        // Not written yet; the row says so.
        .catch(() => undefined)
    if (role === 'pr')
      readDiff(id)
        .then((next) => {
          if (alive) setReview(next)
        })
        .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [id, role, running, onChange])

  const written = !isOutline(item, role)
  const changed = review !== null && review.diff.trim() !== ''
  const verified = changed && review.verificationCurrent
  const failed = changed && !verified && item.verification?.passed === false

  const check = (): void =>
    void run('Running the checks. This can take a few minutes…', async () => {
      onChange(await rpc.invoke('triage.verify', { id }))
      setReview(await readDiff(id))
    })
  const fix = (): void => {
    if (item.fixSessionId) {
      onOpenSession?.(item.fixSessionId)
      return
    }
    void run('Getting a clean copy of Ari ready…', async () => {
      const next = await rpc.invoke('triage.start', {
        id,
        mode: 'fix',
        agent: {
          driverKind: agent.driverKind,
          modelId: agent.modelId,
          effort: agent.effort,
          permissionMode: agent.permissionMode,
        },
        includeLogs: item.includeLogs === true,
      })
      onChange(next.case)
      if (next.case.fixSessionId) onOpenSession?.(next.case.fixSessionId)
    })
  }

  const status = busy
    ? busy
    : running
      ? role === 'pr'
        ? 'Working on a fix'
        : 'Looking into it'
      : published
        ? role === 'pr'
          ? 'Pull request opened'
          : 'Report posted'
        : role === 'issue'
          ? written
            ? 'The report is ready'
            : 'No report yet'
          : !changed
            ? 'No changes yet'
            : verified
              ? 'The fix passed its checks'
              : failed
                ? 'The checks found a problem'
                : 'The fix is ready to check'
  const idle = busy === null && !running

  return (
    <section aria-label="Ari Triage" className={composerTabSection}>
      {open && idle && !published ? (
        <>
          {failed && !verified ? (
            <pre className="ari-scroll max-h-[min(24rem,45vh)] overflow-y-auto whitespace-pre-wrap break-words py-3 font-mono text-xs leading-5 text-fg-muted">
              {item.verification?.output}
            </pre>
          ) : (
            <DraftForm
              key={`${id}:${role}`}
              item={item}
              role={role}
              review={review}
              onChange={onChange}
              onPublished={() => setOpen(false)}
            />
          )}
        </>
      ) : null}
      <div className="flex h-11 min-w-0 items-center gap-2 text-[13px]">
        <Bug size={14} aria-hidden="true" className="shrink-0 text-fg-subtle" />
        <span role="status" className="min-w-0 flex-1 truncate text-fg-muted" title={status}>
          {status}
        </span>
        {published ? (
          <a
            href={published.url}
            target="_blank"
            rel="noreferrer"
            className={cx(quietButton, 'shrink-0')}
          >
            {role === 'pr' ? 'Pull request' : 'Issue'} #{published.number}
            <ArrowUpRight size={13} aria-hidden="true" />
          </a>
        ) : null}
        {idle && role === 'issue' && onOpenSession ? (
          <button type="button" onClick={fix} className={cx(quietButton, 'shrink-0')}>
            {item.fixSessionId ? 'Open the fix' : 'Try a fix'}
          </button>
        ) : null}
        {idle && failed ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={cx(quietButton, 'shrink-0')}
          >
            {open ? 'Hide output' : 'See output'}
          </button>
        ) : null}
        {idle && role === 'pr' && changed && !verified && !published ? (
          <button type="button" onClick={check} className={cx(primaryButton, 'shrink-0')}>
            {failed ? 'Check again' : 'Check the fix'}
          </button>
        ) : null}
        {idle && !published && (role === 'issue' || verified) ? (
          <button
            type="button"
            aria-expanded={open}
            onClick={() => setOpen(!open)}
            className={cx(open || !written ? quietButton : primaryButton, 'shrink-0')}
          >
            {open
              ? 'Close'
              : role === 'pr'
                ? 'Review pull request'
                : written
                  ? 'Review report'
                  : 'Write it yourself'}
          </button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="pb-2.5 text-[13px] leading-5 text-danger">
          {error}
        </p>
      ) : null}
    </section>
  )
}

const FIELD =
  'w-full rounded-lg bg-transparent text-fg placeholder:text-fg-subtle focus:outline-none'

/** What will be posted, editable, with the button that posts it. */
function DraftForm({
  item,
  role,
  review,
  onChange,
  onPublished,
}: {
  item: TriageCase
  role: 'issue' | 'pr'
  review: Review | null
  onChange: (next: TriageCase) => void
  onPublished: () => void
}) {
  const id = item.id
  const stored = role === 'pr' ? item.prDraft : item.issueDraft
  const [draft, setDraft] = useState<TriageDraft>(stored)
  const [dirty, setDirty] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [account, setAccount] = useState<{ account: string | null; error: string | null }>()
  const [matches, setMatches] = useState<TriageMatch[]>([])
  const pendingPost = (role === 'pr' ? item.prReceipt : item.issueReceipt)?.pending === true

  const save = useCallback(
    (next: TriageDraft) => rpc.invoke('triage.saveDraft', { id, kind: role, draft: next }),
    [id, role],
  )
  const unsaved = useRef<TriageDraft | null>(null)
  unsaved.current = dirty && draft.title.trim() !== '' ? draft : null
  useEffect(() => {
    if (!dirty || draft.title.trim() === '') return
    const timer = window.setTimeout(() => {
      save(draft)
        .then((next) => {
          // A newer edit is not replaced by the answer to an older one.
          if (unsaved.current !== draft) return
          onChange(next)
          setDraft(role === 'pr' ? next.prDraft : next.issueDraft)
          setDirty(false)
        })
        .catch((cause: unknown) => setError(triageError(cause)))
    }, 350)
    return () => window.clearTimeout(timer)
  }, [draft, dirty, role, save, onChange])
  // Closing the row keeps the last words typed, the same as pausing does.
  const flush = useRef(() => undefined as void)
  flush.current = () => {
    if (unsaved.current)
      void save(unsaved.current)
        .then(onChange)
        .catch(() => undefined)
  }
  useEffect(() => () => flush.current(), [])

  const title = useRef(draft.title)
  useEffect(() => {
    let alive = true
    rpc
      .invoke('triage.account')
      .then((next) => {
        if (alive) setAccount(next)
      })
      .catch((cause: unknown) => {
        if (alive) setAccount({ account: null, error: triageError(cause) })
      })
    if (role === 'issue' && title.current.trim() !== '')
      rpc
        .invoke('triage.search', { id, query: title.current.slice(0, 300) })
        .then((found) => {
          if (alive) setMatches(found.slice(0, 3))
        })
        .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [id, role])

  const act = async (action: () => Promise<TriageCase>): Promise<void> => {
    setBusy(true)
    setError(null)
    try {
      const next = await action()
      setDirty(false)
      onChange(next)
      if (role === 'pr' ? next.pr : next.issue) onPublished()
      else if ((role === 'pr' ? next.prReceipt : next.issueReceipt)?.pending)
        setError('No finished post was found yet. Your draft is safe; look again in a moment.')
    } catch (cause) {
      setError(triageError(cause))
      await rpc
        .invoke('triage.get', { id })
        .then((fresh) => onChange(fresh.case))
        .catch(() => undefined)
    } finally {
      setBusy(false)
    }
  }
  const edit = (patch: Partial<TriageDraft>): void => {
    setDraft((previous) => ({ ...previous, ...patch }))
    setDirty(true)
  }

  return (
    <div className="pb-1">
      {/* The text scrolls; what it takes to post it stays in view. */}
      <div className="ari-scroll -mr-2 max-h-[min(24rem,45vh)] overflow-y-auto pr-2 pt-3">
        <input
          aria-label="Title"
          maxLength={240}
          value={draft.title}
          disabled={busy}
          placeholder="Title"
          onChange={(event) => edit({ title: event.target.value })}
          className={cx(FIELD, 'text-[15px] font-semibold')}
        />
        <textarea
          aria-label="Description"
          maxLength={60_000}
          value={draft.body}
          disabled={busy}
          placeholder="Description"
          onChange={(event) => edit({ body: event.target.value })}
          className={cx(
            FIELD,
            'mt-1.5 min-h-24 resize-none text-[13px] leading-[1.6] text-fg-muted [field-sizing:content]',
          )}
        />
        {role === 'pr' && review?.diff ? (
          <details className="mt-2 text-[13px] text-fg-muted">
            <summary className="cursor-pointer py-1 hover:text-fg">What changed</summary>
            <div className="ari-scroll mt-1 max-h-72 overflow-auto rounded-xl border border-border">
              <DiffViewer diffText={review.diff} />
            </div>
          </details>
        ) : null}
        {matches.length > 0 ? (
          <div className="mt-2 text-[13px]">
            <p className="text-fg-subtle">Already reported?</p>
            <ul>
              {matches.map((match) => (
                <li key={match.url}>
                  <a
                    href={match.url}
                    target="_blank"
                    rel="noreferrer"
                    className="flex h-7 min-w-0 items-center gap-2 text-fg-muted hover:text-fg"
                  >
                    <span className="shrink-0 tabular-nums text-fg-subtle">#{match.number}</span>
                    <span className="min-w-0 truncate">{match.title}</span>
                    <span className="shrink-0 text-xs text-fg-subtle">{match.state}</span>
                  </a>
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {item.sourceError || item.source?.match === 'approximate' ? (
          <p className="mt-2 text-xs leading-5 text-fg-subtle">
            {item.sourceError
              ? 'Your agent could not get Ari’s source, so this is from the error messages alone.'
              : 'Checked against Ari’s newest source, which can differ from the version you run.'}
          </p>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="mt-2 text-[13px] leading-5 text-danger">
          {error}
        </p>
      ) : null}
      <div className="mt-2 flex flex-wrap items-center gap-x-1.5 gap-y-1 border-t border-border pt-2">
        <span className="min-w-0 flex-1 truncate text-xs text-fg-subtle">
          {account === undefined
            ? 'Checking your GitHub account…'
            : (account.error ??
              `Posts publicly to ${TRIAGE_REPOSITORY} as ${account.account ?? 'you'}`)}
        </span>
        <button
          type="button"
          disabled={busy}
          title="Replaces this text with the newest draft your agent wrote"
          onClick={() =>
            void act(async () => {
              const next = await rpc.invoke('triage.refreshDraft', { id, kind: role })
              setDraft(role === 'pr' ? next.prDraft : next.issueDraft)
              return next
            })
          }
          className={quietButton}
        >
          Use the agent’s version
        </button>
        {pendingPost ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => void act(() => rpc.invoke('triage.recover', { id }))}
            className={outlineButton}
          >
            See if it was posted
          </button>
        ) : null}
        <button
          type="button"
          disabled={
            busy ||
            !account?.account ||
            draft.title.trim() === '' ||
            (role === 'pr' && !review?.verificationCurrent)
          }
          onClick={() => {
            const name = account?.account
            if (!name) return
            void act(() =>
              role === 'pr'
                ? rpc.invoke('triage.publishPr', {
                    id,
                    draft,
                    revision: review?.revision ?? '',
                    account: name,
                  })
                : rpc.invoke('triage.publishIssue', { id, draft, account: name }),
            )
          }}
          className={primaryButton}
        >
          {busy ? 'One moment…' : role === 'pr' ? 'Open draft pull request' : 'Post to GitHub'}
        </button>
      </div>
    </div>
  )
}
