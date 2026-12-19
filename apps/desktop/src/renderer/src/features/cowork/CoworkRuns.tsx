import { useEffect, useState } from 'react'
import { AriaMark } from '@ari/ui/aria-mark'
import {
  coworkRunFinished,
  type CoworkAgentOptions,
  type CoworkFile,
  type CoworkProject,
  type CoworkRun,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { PERMISSION_OPTIONS, useModelLabel } from '../bots/BotBrain'
import { SharedText } from './SharedText'
import { AgentMark, memberById } from './cowork-parts'
import {
  addCoworkTab,
  answerRun,
  askAgentSetup,
  coworkOp,
  errorText,
  openCoworkSession,
  useCowork,
} from './cowork-store'

export function agentName(run: CoworkRun, snapshot: CoworkSnapshot): string {
  if (run.kind === 'lead') return 'Aria'
  const owner =
    run.ownerId === snapshot.me
      ? 'Your agent'
      : `${memberById(snapshot, run.ownerId)?.name ?? 'Someone'}’s agent`
  return run.agent ? `${run.agent.name}` : owner
}

/** What a run is up to, in words for the person reading. */
export function runWords(run: CoworkRun, snapshot: CoworkSnapshot): string {
  const mine = run.ownerId === snapshot.me
  const owner = memberById(snapshot, run.ownerId)?.name ?? 'its owner'
  switch (run.status) {
    case 'asked':
      return mine ? 'is waiting for you to start it' : `is waiting for ${owner} to allow it`
    case 'waiting':
      return mine ? 'needs your answer' : `is waiting for ${owner}`
    case 'running':
      return run.activity ? run.activity.charAt(0).toLowerCase() + run.activity.slice(1) : 'working'
    case 'declined':
      return `was turned down by ${mine ? 'you' : owner}`
    case 'stopped':
      return run.note ? `stopped · ${run.note}` : 'was stopped'
    case 'failed':
      return run.note ? `did not finish · ${run.note}` : 'did not finish'
    case 'done':
      return 'is done'
  }
}

/** Opens the local session behind a thread's agent; only its owner has one. */
export function OpenSession({
  teamId,
  threadId,
  kind,
  className,
}: {
  teamId: string
  threadId: string
  kind: CoworkRun['kind']
  className?: string
}) {
  const { links } = useCowork()
  const link = links.find(
    (entry) => entry.teamId === teamId && entry.threadId === threadId && entry.kind === kind,
  )
  if (!link) return null
  return (
    <button
      type="button"
      onClick={() => {
        // The thread stays a tab away while the session is open.
        addCoworkTab(teamId, threadId)
        openCoworkSession(link.sessionId)
      }}
      className={cx(quietButton, className)}
    >
      Open session
    </button>
  )
}

function RunMark({ run, snapshot }: { run: CoworkRun; snapshot: CoworkSnapshot }) {
  return run.kind === 'lead' ? (
    <AriaMark size={18} />
  ) : (
    <AgentMark owner={memberById(snapshot, run.ownerId)} agent={run.agent?.name} size={20} />
  )
}

/** Where and how this machine would run a request, read before it is allowed. */
function Where({ teamId, projectId }: { teamId: string; projectId: string }) {
  const { setup: asking } = useCowork()
  const [options, setOptions] = useState<CoworkAgentOptions | null>(null)
  useEffect(() => {
    // Read again once the setup dialog closes.
    if (asking) return
    let live = true
    rpc
      .invoke('cowork.agent.options', { teamId, projectId })
      .then((next) => live && setOptions(next))
      .catch(() => undefined)
    return () => {
      live = false
    }
  }, [teamId, projectId, asking])
  const setup = options?.setup ?? null
  const model = useModelLabel(setup?.driverKind ?? 'claude', setup?.modelId ?? null)
  if (!options) return <span>&nbsp;</span>
  if (!setup) return <span>You choose the folder and agent next.</span>
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-x-1.5">
      <span>
        {model} in {options.projects.find((entry) => entry.id === setup.localProjectId)?.name} ·{' '}
        {PERMISSION_OPTIONS.find(
          (option) => option.value === setup.permissionMode,
        )?.label.toLowerCase()}
      </span>
      <button
        type="button"
        onClick={() => void askAgentSetup(teamId, projectId)}
        className="rounded text-fg-muted underline decoration-fg/20 underline-offset-2 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
      >
        Change
      </button>
    </span>
  )
}

/**
 * One agent's work under the message that asked for it. A finished run says
 * nothing here: its answer is in the thread.
 */
export function RunCard({
  teamId,
  run,
  snapshot,
  project,
  shown,
  files = [],
}: {
  teamId: string
  run: CoworkRun
  snapshot: CoworkSnapshot
  project: CoworkProject
  /** The message text above this card. */
  shown: string
  /** The files that message carries; they go to the agent with it. */
  files?: readonly CoworkFile[]
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { me } = snapshot
  const mine = run.ownerId === me
  if (run.status === 'done') return null

  const act = (work: () => Promise<unknown>) => () => {
    setBusy(true)
    setError(null)
    work()
      .catch((reason: unknown) => setError(errorText(reason)))
      .finally(() => setBusy(false))
  }
  const problem = error ? <p className="mt-1.5 text-[12.5px] text-danger">{error}</p> : null

  if (run.status === 'asked' && mine) {
    const asker = run.askedBy === me ? null : memberById(snapshot, run.askedBy)
    return (
      <div
        role="group"
        aria-label="Agent request"
        className="ari-theme-panel mt-2.5 rounded-xl border border-border-strong bg-surface-0 p-3"
      >
        <div className="flex items-start gap-2.5">
          <RunMark run={run} snapshot={snapshot} />
          <div className="min-w-0 flex-1 text-[13px]">
            <p className="font-medium text-fg">
              {run.askedBy === me
                ? 'Your agent has not started'
                : `${asker?.name ?? 'Someone'} is asking your agent to do this`}
            </p>
            <div className="mt-0.5 text-[12.5px] text-fg-subtle">
              <Where teamId={teamId} projectId={project.id} />
              {files.length > 0 ? (
                <p className="truncate" title={files.map((file) => file.name).join('\n')}>
                  Gets{' '}
                  {files.length === 1 ? files[0]?.name : `the ${String(files.length)} files above`}
                </p>
              ) : null}
            </div>
            {/* The agent is given this text. Say so if it is not the message above. */}
            {run.prompt.trim() !== shown.trim() ? (
              <div className="ari-scroll mt-2 max-h-40 overflow-y-auto rounded-lg bg-fg/[0.04] px-2.5 py-2">
                <SharedText text={run.prompt} />
              </div>
            ) : null}
          </div>
          <div className="flex shrink-0 items-center gap-1.5">
            <button
              type="button"
              disabled={busy}
              onClick={act(() => answerRun(teamId, project.id, run, false))}
              className={quietButton}
            >
              {run.askedBy === me ? 'Cancel' : 'Decline'}
            </button>
            <button
              type="button"
              disabled={busy}
              onClick={act(() => answerRun(teamId, project.id, run, true, files))}
              className={primaryButton}
            >
              Run it
            </button>
          </div>
        </div>
        {problem}
      </div>
    )
  }

  const live = !coworkRunFinished(run)
  return (
    <div className="mt-2 text-[12.5px] text-fg-subtle">
      <div role={live ? 'status' : undefined} className="flex min-h-7 items-center gap-2">
        <RunMark run={run} snapshot={snapshot} />
        <span className="min-w-0 truncate">
          <span className="font-medium text-fg-muted">{agentName(run, snapshot)}</span>{' '}
          <span className={run.status === 'running' ? 'ari-working-pulse' : undefined}>
            {runWords(run, snapshot)}
          </span>
        </span>
        {live && (mine || run.askedBy === me) ? (
          <button
            type="button"
            disabled={busy}
            onClick={act(() => coworkOp(teamId, { op: 'run.stop', runId: run.id }))}
            className={quietButton}
          >
            {run.status === 'asked' ? 'Cancel' : 'Stop'}
          </button>
        ) : null}
        {mine && run.status !== 'declined' ? (
          <OpenSession
            teamId={teamId}
            threadId={run.threadId}
            kind={run.kind}
            className={run.status === 'waiting' ? cx(outlineButton, 'text-fg') : undefined}
          />
        ) : null}
      </div>
      {problem}
    </div>
  )
}
