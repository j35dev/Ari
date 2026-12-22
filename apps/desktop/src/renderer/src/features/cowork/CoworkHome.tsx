import { useRef, useState, type ReactNode } from 'react'
import { AriaMark } from '@ari/ui/aria-mark'
import {
  COWORK_TITLE_MAX,
  coworkRunFinished,
  coworkTaskLabel,
  type CoworkConnectionView,
  type CoworkSnapshot,
} from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { cx, outlineButton, primaryButton, quietButton, sectionLabel } from '../../lib/recipes'
import { TextPicker } from '../session/TextPicker'
import { agentName, runWords } from './CoworkRuns'
import { InviteDialog, NewProjectDialog } from './CoworkDialogs'
import { MentionField } from './MentionField'
import { AttachFiles, DraftFileList, useDraftFiles } from './cowork-files'
import { SharedText } from './SharedText'
import { TaskDialog } from './TaskDialog'
import { askWords } from './ThreadComposer'
import { readMentions } from './cowork-mentions'
import { AgentMark, AvatarStack, ago, memberById, onlineIds } from './cowork-parts'
import { sendMessage } from './cowork-send'
import { coworkOp, ensureAgentSetup, errorText, setCoworkRoute } from './cowork-store'
import { TaskGlyph } from './cowork-tasks'

function greeting(now: Date): string {
  const hour = now.getHours()
  if (hour < 5) return 'Up late'
  if (hour < 12) return 'Good morning'
  if (hour < 18) return 'Good afternoon'
  return 'Good evening'
}

/** A new thread's title is its first line without the names it calls on, cut to fit. */
export function threadTitle(text: string): string {
  const first = text.trim().split('\n')[0]?.trim() ?? ''
  return first.length > 80 ? `${first.slice(0, 77)}…` : first.slice(0, COWORK_TITLE_MAX)
}

function StartThread({ teamId, snapshot }: { teamId: string; snapshot: CoworkSnapshot }) {
  const [text, setText] = useState('')
  const [projectId, setProjectId] = useState(snapshot.projects[0]?.id ?? '')
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const [picked] = useState(() => new Map<string, string>())
  const draft = useDraftFiles()
  const ready = text.trim() !== '' || draft.files.length > 0
  /** Made but not written in yet, when sending failed; a retry uses it. */
  const made = useRef<{ projectId: string; threadId: string } | null>(null)
  const project = snapshot.projects.find((entry) => entry.id === projectId) ?? snapshot.projects[0]

  async function submit(): Promise<void> {
    const body = text.trim()
    if (!ready || !project || busy) return
    setBusy(true)
    setError(null)
    try {
      const threadId = await sendMessage({
        teamId,
        snapshot,
        projectId: project.id,
        threadId: async () => {
          if (made.current?.projectId === project.id) return made.current.threadId
          const { thread } = await coworkOp(teamId, {
            op: 'thread.create',
            projectId: project.id,
            title: threadTitle(body || (draft.files[0]?.name ?? '')) || 'Shared files',
          })
          made.current = { projectId: project.id, threadId: thread.id }
          return thread.id
        },
        text: body,
        picked,
        files: draft.files,
      })
      if (threadId !== false) setCoworkRoute({ kind: 'thread', threadId })
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setBusy(false)
    }
  }

  const { ask } = readMentions(text, snapshot.members, snapshot.me, picked)
  const words = busy && draft.files.length > 0 ? 'Sending files…' : askWords(ask, snapshot)
  return (
    <div
      {...draft.events}
      className={cx(
        'ari-theme-panel rounded-2xl border border-border-strong bg-surface-0 px-3.5 pb-2 pt-3 focus-within:border-fg/25',
        draft.dragging && 'border-dashed border-accent',
      )}
    >
      <DraftFileList draft={draft} />
      <MentionField
        snapshot={snapshot}
        value={text}
        onChange={setText}
        onSubmit={() => void submit()}
        picked={picked}
        rows={2}
        menuSide="below"
        label="Start a team thread"
        placeholder="Start a thread. Type @ to put your agent, a teammate’s or Aria to work."
      />
      <div className="flex items-center gap-2 pt-1">
        <AttachFiles draft={draft} disabled={busy} />
        <div>
          <TextPicker
            label="Project"
            value={project?.id ?? ''}
            options={snapshot.projects.map((entry) => ({ value: entry.id, label: entry.name }))}
            onChange={setProjectId}
          />
        </div>
        <span className={cx('truncate text-[12px]', error ? 'text-danger' : 'text-fg-subtle')}>
          {error ?? words}
        </span>
        <span className="flex-1" />
        <button
          type="button"
          onClick={() => void submit()}
          disabled={!ready || busy}
          className={primaryButton}
        >
          Start thread
        </button>
      </div>
    </div>
  )
}

const LINE =
  'flex min-h-[38px] w-full items-center gap-3 border-t border-border py-1.5 text-left text-[13.5px] transition-colors hover:bg-fg/5 focus-visible:bg-fg/5 focus-visible:outline-none'

function Section({
  id,
  title,
  action,
  children,
}: {
  id: string
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-labelledby={id} className="mt-8">
      <div className="mb-2 flex h-7 items-center">
        <h2 id={id} className={cx(sectionLabel, 'text-[13px]')}>
          {title}
        </h2>
        <span className="flex-1" />
        {action}
      </div>
      {children}
    </section>
  )
}

/** Where the team stands, as Aria last wrote it. Anyone can ask for a fresh one. */
function Recap({
  teamId,
  snapshot,
  now,
}: {
  teamId: string
  snapshot: CoworkSnapshot
  now: number
}) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const { recap } = snapshot

  async function write(): Promise<void> {
    setBusy(true)
    setError(null)
    try {
      // Any project this machine's agent is set up for will do; else ask for the first.
      const options = await Promise.all(
        snapshot.projects.map((project) =>
          rpc.invoke('cowork.agent.options', { teamId, projectId: project.id }),
        ),
      )
      const first = snapshot.projects[0]
      const ready = options.some((entry) => entry.setup !== null)
      if (!ready && (!first || !(await ensureAgentSetup(teamId, first.id)))) return
      await rpc.invoke('cowork.recap', { teamId })
    } catch (reason) {
      setError(errorText(reason, 'Aria could not write the recap.'))
    } finally {
      setBusy(false)
    }
  }

  return (
    <Section
      id="cowork-recap"
      title="Where things stand"
      action={
        <button
          type="button"
          disabled={busy || snapshot.threads.length === 0}
          onClick={() => void write()}
          className={quietButton}
        >
          {busy ? 'Aria is writing…' : recap ? 'Refresh' : 'Ask Aria'}
        </button>
      }
    >
      <div className="flex gap-3 border-t border-border pt-3">
        <AriaMark size={22} className="mt-0.5 shrink-0" />
        <div className="min-w-0 flex-1">
          {recap ? (
            <>
              <SharedText text={recap.text} />
              <p className="mt-1.5 text-[12px] text-fg-subtle">
                {ago(recap.at, now) === 'now' ? 'Just now' : `${ago(recap.at, now)} ago`}, asked for
                by{' '}
                {recap.by === snapshot.me
                  ? 'you'
                  : (memberById(snapshot, recap.by)?.name ?? 'a teammate')}
              </p>
            </>
          ) : (
            <p className="text-[13.5px] text-fg-subtle">
              Aria can read the threads and the board and write the team a short recap.
            </p>
          )}
          {error ? <p className="mt-1.5 text-[12.5px] text-danger">{error}</p> : null}
        </div>
      </div>
    </Section>
  )
}

/** Requests and questions only this person can answer, then the tasks they hold themselves. */
function NeedsYou({ teamId, snapshot }: { teamId: string; snapshot: CoworkSnapshot }) {
  const [openId, setOpenId] = useState<string | null>(null)
  const { me } = snapshot
  const runs = snapshot.runs.filter(
    (run) => run.ownerId === me && (run.status === 'asked' || run.status === 'waiting'),
  )
  const tasks = snapshot.tasks
    .filter(
      (task) =>
        task.assigneeId === me && (task.agent ? task.status === 'review' : task.status !== 'done'),
    )
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 6)
  const open = snapshot.tasks.find((task) => task.id === openId)
  if (runs.length + tasks.length === 0) return null
  return (
    <Section id="cowork-needs-you" title="Needs you">
      <ul>
        {runs.map((run) => {
          const thread = snapshot.threads.find((entry) => entry.id === run.threadId)
          return (
            <li key={run.id}>
              <button
                type="button"
                onClick={() => setCoworkRoute({ kind: 'thread', threadId: run.threadId })}
                className={LINE}
              >
                <AgentMark owner={memberById(snapshot, me)} size={20} />
                <span className="min-w-0 flex-1 truncate">
                  <span className="font-medium text-fg">
                    {run.status === 'waiting'
                      ? `${agentName(run, snapshot)} needs your answer`
                      : run.askedBy === me
                        ? 'Your agent has not started'
                        : `${memberById(snapshot, run.askedBy)?.name ?? 'Someone'} is asking your agent`}
                  </span>{' '}
                  <span className="text-fg-subtle">{thread?.title}</span>
                </span>
              </button>
            </li>
          )
        })}
        {tasks.map((task) => {
          const project = snapshot.projects.find((entry) => entry.id === task.projectId)
          return (
            <li key={task.id}>
              <button type="button" onClick={() => setOpenId(task.id)} className={LINE}>
                <span className="grid size-5 place-items-center">
                  <TaskGlyph status={task.status} size={15} />
                </span>
                <span className="min-w-0 flex-1 truncate text-fg">{task.title}</span>
                <span className="shrink-0 text-[12.5px] text-fg-subtle">
                  {task.agent ? 'Your agent’s work to review' : null}
                </span>
                <span className="tabular-nums shrink-0 text-[11px] text-fg-subtle">
                  {project ? coworkTaskLabel(project, task) : null}
                </span>
              </button>
            </li>
          )
        })}
      </ul>
      {open ? (
        <TaskDialog
          key={open.id}
          teamId={teamId}
          task={open}
          snapshot={snapshot}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </Section>
  )
}

function AtWork({ snapshot }: { snapshot: CoworkSnapshot }) {
  const runs = snapshot.runs.filter(
    (run) => !coworkRunFinished(run) && (run.status !== 'asked' || run.ownerId !== snapshot.me),
  )
  if (runs.length === 0) return null
  return (
    <Section id="cowork-at-work" title="Agents at work">
      <ul>
        {runs.map((run) => (
          <li key={run.id}>
            <button
              type="button"
              onClick={() => setCoworkRoute({ kind: 'thread', threadId: run.threadId })}
              className={LINE}
            >
              {run.kind === 'lead' ? (
                <AriaMark size={20} />
              ) : (
                <AgentMark
                  owner={memberById(snapshot, run.ownerId)}
                  agent={run.agent?.name}
                  size={20}
                />
              )}
              <span className="min-w-0 truncate">
                <span className="font-medium text-fg">{agentName(run, snapshot)}</span>{' '}
                <span className="text-fg-subtle">{runWords(run, snapshot)}</span>
              </span>
              <span className="ml-auto max-w-[45%] shrink-0 truncate text-[12.5px] text-fg-subtle">
                {snapshot.threads.find((entry) => entry.id === run.threadId)?.title}
              </span>
            </button>
          </li>
        ))}
      </ul>
    </Section>
  )
}

/** Team home: who is here, a way to start a thread, what needs you and what moved lately. */
export function CoworkHome({
  connection,
  snapshot,
}: {
  connection: CoworkConnectionView
  snapshot: CoworkSnapshot | undefined
}) {
  const [dialog, setDialog] = useState<'project' | 'invite' | null>(null)
  const now = Date.now()

  if (!snapshot) {
    return (
      <section aria-label={connection.teamName} className="ari-stage flex min-w-0 flex-1">
        <div className="m-auto max-w-sm text-center">
          <p className="text-sm font-medium text-fg">
            {connection.status === 'connecting'
              ? `Connecting to ${connection.teamName}…`
              : connection.teamName}
          </p>
          {connection.error ? (
            <p className="mt-1 text-[13px] text-fg-subtle">{connection.error}</p>
          ) : null}
          <p className="mt-1 text-[12px] text-fg-subtle">{connection.server}</p>
          {connection.status === 'unauthorized' || connection.status === 'removed' ? (
            <button
              type="button"
              onClick={() => setCoworkRoute({ kind: 'join' })}
              className={cx(outlineButton, 'mt-4')}
            >
              Join with an invite
            </button>
          ) : null}
        </div>
      </section>
    )
  }

  const online = onlineIds(snapshot.presence)
  const here = snapshot.members.filter((member) => online.has(member.id))
  const recent = snapshot.threads
    .filter((thread) => !thread.archived)
    .sort((a, b) => b.updatedAt - a.updatedAt)
    .slice(0, 12)

  return (
    <section aria-label={snapshot.team.name} className="ari-stage flex min-w-0 flex-1 flex-col">
      <div className="ari-scroll min-h-0 flex-1 overflow-y-auto px-12 pb-10 pt-14">
        <div className="mx-auto w-full max-w-[736px]">
          <header className="mb-6 flex flex-wrap items-end gap-x-4 gap-y-2">
            <div className="min-w-0">
              <h1 className="text-[32px] font-semibold leading-tight tracking-tight text-fg">
                {greeting(new Date(now))}, {snapshot.team.name}.
              </h1>
              <p className="mt-1.5 flex items-center gap-2 text-[14px] text-fg-muted">
                <AvatarStack members={here} size={18} />
                {here.length <= 1 ? 'Just you online' : `${String(here.length)} online`}
                {connection.status !== 'online' ? (
                  <span className="text-fg-subtle">· {connection.error ?? 'reconnecting…'}</span>
                ) : null}
              </p>
            </div>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => setDialog('invite')}
              className={cx(outlineButton, 'h-[30px] px-3')}
            >
              Invite people
            </button>
          </header>

          {snapshot.projects.length === 0 ? (
            <div className="rounded-2xl border border-dashed border-border-strong px-6 py-10 text-center">
              <p className="text-sm font-medium text-fg">No projects yet</p>
              <p className="mx-auto mt-1 max-w-sm text-[13px] text-fg-subtle">
                A project holds the team’s threads and tasks for one piece of work, usually one
                repository.
              </p>
              <button
                type="button"
                onClick={() => setDialog('project')}
                className={cx(primaryButton, 'mt-4 h-[30px] px-3')}
              >
                Add a project
              </button>
            </div>
          ) : (
            <StartThread teamId={connection.teamId} snapshot={snapshot} />
          )}

          <NeedsYou teamId={connection.teamId} snapshot={snapshot} />
          <AtWork snapshot={snapshot} />
          {snapshot.projects.length > 0 ? (
            <Recap teamId={connection.teamId} snapshot={snapshot} now={now} />
          ) : null}

          <Section id="cowork-recent" title="Recent threads">
            {recent.length === 0 ? (
              <p className="border-t border-border py-3 text-[13px] text-fg-subtle">
                No threads yet. Start one above.
              </p>
            ) : (
              <ul>
                {recent.map((thread) => {
                  const project = snapshot.projects.find((entry) => entry.id === thread.projectId)
                  const author = memberById(snapshot, thread.createdBy)
                  const viewers = snapshot.presence
                    .filter((entry) => entry.threadId === thread.id)
                    .flatMap((entry) => snapshot.members.filter((m) => m.id === entry.memberId))
                  return (
                    <li key={thread.id}>
                      <button
                        type="button"
                        onClick={() => setCoworkRoute({ kind: 'thread', threadId: thread.id })}
                        className={LINE}
                      >
                        <span className="tabular-nums w-12 shrink-0 truncate text-[11px] text-fg-subtle">
                          {project?.key}
                        </span>
                        <span className="min-w-0 truncate font-medium text-fg">{thread.title}</span>
                        <span className="ml-auto flex shrink-0 items-center gap-2 text-[12.5px] text-fg-subtle">
                          {viewers.length > 0 ? (
                            <AvatarStack members={viewers} size={16} limit={3} />
                          ) : null}
                          {author ? <span>{author.name}</span> : null}
                          <span className="w-8 text-right">{ago(thread.updatedAt, now)}</span>
                        </span>
                      </button>
                    </li>
                  )
                })}
              </ul>
            )}
          </Section>
        </div>
      </div>
      {dialog === 'project' ? (
        <NewProjectDialog teamId={connection.teamId} onClose={() => setDialog(null)} />
      ) : null}
      {dialog === 'invite' ? (
        <InviteDialog connection={connection} onClose={() => setDialog(null)} />
      ) : null}
    </section>
  )
}
