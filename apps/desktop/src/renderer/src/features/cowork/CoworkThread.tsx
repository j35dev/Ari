import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { GitBranch, MoreHorizontal, Plus } from 'lucide-react'
import { AriaMark } from '@ari/ui/aria-mark'
import { Popover } from '@ari/ui/popover'
import {
  COWORK_TITLE_MAX,
  coworkRunFinished,
  type CoworkMember,
  type CoworkMessage,
  type CoworkProject,
  type CoworkReceipt,
  type CoworkRun,
  type CoworkSnapshot,
  type CoworkThread as Thread,
} from '@ari/contracts/cowork'
import { cx, iconButton, menuItem, quietButton, row, sectionLabel } from '../../lib/recipes'
import { NameDialog } from './CoworkDialogs'
import { OpenSession, RunCard, agentName, runWords } from './CoworkRuns'
import { PlanCard } from './PlanCard'
import { openMemberCard } from './MemberCard'
import { FileRow, MessageFiles } from './cowork-files'
import { SharedText } from './SharedText'
import { NewTask, TaskDialog } from './TaskDialog'
import { ThreadComposer } from './ThreadComposer'
import {
  addCoworkTab,
  askAgentSetup,
  closeCoworkTab,
  coworkOp,
  loadMessages,
  useCowork,
} from './cowork-store'
import { TaskAssignee, TaskGlyph } from './cowork-tasks'
import {
  AgentMark,
  AvatarStack,
  MemberAvatar,
  clock,
  initial,
  memberById,
  nameList,
  onlineIds,
} from './cowork-parts'

/** Messages from one author this close together read as one block. */
const GROUP_MS = 5 * 60 * 1000

function authorLine(
  message: CoworkMessage,
  snapshot: CoworkSnapshot,
): { name: string; detail: string | null } {
  const { author } = message
  if (author.kind === 'system') return { name: 'Ari', detail: null }
  const member = memberById(snapshot, author.memberId)
  if (author.kind === 'member') {
    return {
      name: member?.name ?? 'Someone who left',
      detail: author.memberId === snapshot.me ? 'you' : null,
    }
  }
  const owner = author.memberId === snapshot.me ? 'yours' : `${member?.name ?? 'someone'}’s`
  const detail = [
    owner,
    author.agent.model,
    author.agent.machine ? `on ${author.agent.machine}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
  return { name: author.agent.name, detail }
}

function sameAuthor(a: CoworkMessage, b: CoworkMessage): boolean {
  if (a.author.kind !== b.author.kind) return false
  if (a.author.kind === 'system' || b.author.kind === 'system') return false
  if (a.author.memberId !== b.author.memberId) return false
  if (a.author.kind === 'agent' && b.author.kind === 'agent')
    return a.author.agent.name === b.author.agent.name
  return true
}

function MessageRow({
  teamId,
  message,
  snapshot,
  project,
  runs,
  grouped,
}: {
  teamId: string
  message: CoworkMessage
  snapshot: CoworkSnapshot
  project: CoworkProject
  /** Agents this message called on. */
  runs: readonly CoworkRun[]
  grouped: boolean
}) {
  if (message.author.kind === 'system') {
    return (
      <div className="flex items-center gap-2.5 py-1 pl-10 text-[12.5px] text-fg-subtle">
        <span>{message.text}</span>
        <span className="h-px flex-1 bg-border" />
      </div>
    )
  }
  const member = memberById(snapshot, message.author.memberId)
  const { name, detail } = authorLine(message, snapshot)
  const answers = message.runId ? snapshot.runs.find((run) => run.id === message.runId) : undefined
  const mine = answers !== undefined && answers.ownerId === snapshot.me
  const lead = answers?.kind === 'lead' || message.plan !== undefined
  return (
    <div className={cx('group flex gap-3', grouped ? 'mt-1' : 'mt-5')}>
      <div className="w-7 shrink-0">
        {grouped ? null : message.author.kind === 'agent' && lead ? (
          <AriaMark size={26} />
        ) : message.author.kind === 'agent' ? (
          <AgentMark owner={member} agent={message.author.agent.name} />
        ) : member ? (
          <button
            type="button"
            aria-label={`${member.name}’s profile`}
            onClick={() => openMemberCard(teamId, member.id)}
            className="rounded-full focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <MemberAvatar member={member} teamId={teamId} size={28} />
          </button>
        ) : (
          <span className="inline-grid size-7 place-items-center rounded-full bg-fg/10 text-[11px]">
            {initial(name)}
          </span>
        )}
      </div>
      <div className="min-w-0 flex-1">
        {grouped ? null : (
          <div className="mb-0.5 flex items-baseline gap-2 text-[13px]">
            <span className="font-semibold text-fg">{name}</span>
            {detail ? <span className="text-[12px] text-fg-subtle">{detail}</span> : null}
            <time
              className="text-[12px] text-fg-subtle"
              dateTime={new Date(message.at).toISOString()}
            >
              {clock(message.at)}
            </time>
          </div>
        )}
        {message.text ? <SharedText text={message.text} /> : null}
        {message.files ? <MessageFiles teamId={teamId} files={message.files} /> : null}
        {message.receipt || mine ? (
          <div className="mt-1.5 flex min-h-7 flex-wrap items-center gap-x-2.5 text-[12.5px] text-fg-subtle">
            {message.receipt ? <Receipt receipt={message.receipt} /> : null}
            {mine ? (
              <OpenSession
                teamId={teamId}
                threadId={message.threadId}
                kind={answers.kind}
                className="-mx-2.5"
              />
            ) : null}
          </div>
        ) : null}
        <PlanCard teamId={teamId} message={message} snapshot={snapshot} projectId={project.id} />
        {runs.map((run) => (
          <RunCard
            key={run.id}
            teamId={teamId}
            run={run}
            snapshot={snapshot}
            project={project}
            shown={message.text}
            files={message.files}
          />
        ))}
      </div>
    </div>
  )
}

function ThreadMenu({ teamId, thread }: { teamId: string; thread: Thread }) {
  const [open, setOpen] = useState(false)
  const [renaming, setRenaming] = useState(false)
  const { tabs } = useCowork()
  const tabbed = tabs.some((tab) => tab.threadId === thread.id)
  const pick = (action: () => void) => () => {
    setOpen(false)
    action()
  }
  const archive = () => {
    void coworkOp(teamId, {
      op: 'thread.archive',
      threadId: thread.id,
      archived: !thread.archived,
    }).catch(() => undefined)
  }
  return (
    <>
      <Popover open={open} onOpenChange={setOpen}>
        <Popover.Trigger aria-label="Thread options" title="Thread options" className={iconButton}>
          <MoreHorizontal size={16} strokeWidth={1.7} aria-hidden />
        </Popover.Trigger>
        <Popover.Content side="bottom" align="end" role="menu" className="w-52">
          <button
            type="button"
            role="menuitem"
            onClick={pick(() =>
              tabbed ? closeCoworkTab(thread.id) : addCoworkTab(teamId, thread.id),
            )}
            className={menuItem}
          >
            {tabbed ? 'Close its tab' : 'Keep as a tab'}
          </button>
          <button
            type="button"
            role="menuitem"
            onClick={pick(() => setRenaming(true))}
            className={menuItem}
          >
            Rename
          </button>
          <button type="button" role="menuitem" onClick={pick(archive)} className={menuItem}>
            {thread.archived ? 'Unarchive' : 'Archive'}
          </button>
        </Popover.Content>
      </Popover>
      {renaming ? (
        <NameDialog
          title="Rename thread"
          label="Title"
          value={thread.title}
          max={COWORK_TITLE_MAX}
          onSave={(title) => coworkOp(teamId, { op: 'thread.rename', threadId: thread.id, title })}
          onClose={() => setRenaming(false)}
        />
      ) : null}
    </>
  )
}

function duration(ms: number): string {
  const seconds = Math.round(ms / 1000)
  if (seconds < 60) return `${String(seconds)}s`
  const minutes = Math.floor(seconds / 60)
  return minutes < 60
    ? `${String(minutes)}m ${String(seconds % 60)}s`
    : `${String(Math.floor(minutes / 60))}h ${String(minutes % 60)}m`
}

/** What an agent did to get to its answer, in one quiet line. */
function Receipt({ receipt }: { receipt: CoworkReceipt }) {
  return (
    <>
      <span>{receipt.summary}</span>
      {receipt.durationMs !== undefined ? <span>{duration(receipt.durationMs)}</span> : null}
      {receipt.additions !== undefined ? (
        <span className="tabular-nums">
          <span className="text-success">+{receipt.additions}</span>{' '}
          <span className="text-danger">−{receipt.deletions ?? 0}</span>
        </span>
      ) : null}
      {receipt.branch ? (
        <span
          title={`On branch ${receipt.branch}, on the agent’s machine until it is pushed`}
          className="flex min-w-0 items-center gap-1"
        >
          <GitBranch size={12} aria-hidden className="shrink-0" />
          <span className="max-w-56 truncate font-mono text-[11.5px]">{receipt.branch}</span>
        </span>
      ) : null}
    </>
  )
}

/** The thread's tasks in its side panel, with a line to add another. */
function ThreadTasks({
  teamId,
  snapshot,
  thread,
}: {
  teamId: string
  snapshot: CoworkSnapshot
  thread: Thread
}) {
  const [adding, setAdding] = useState(false)
  const [openId, setOpenId] = useState<string | null>(null)
  const tasks = snapshot.tasks
    .filter((task) => task.threadId === thread.id)
    .sort((a, b) => a.number - b.number)
  const open = tasks.find((task) => task.id === openId)
  return (
    <div>
      <div className="mb-1 flex items-center">
        <h2 className={sectionLabel}>Tasks</h2>
        <span className="flex-1" />
        <button
          type="button"
          aria-label="New task in this thread"
          title="New task"
          onClick={() => setAdding(true)}
          className={cx(iconButton, '-mr-1 size-6')}
        >
          <Plus size={14} aria-hidden />
        </button>
      </div>
      {tasks.length === 0 && !adding ? (
        <p className="text-[12.5px] text-fg-subtle">None yet. @Aria can split the work up.</p>
      ) : null}
      {tasks.map((task) => (
        <button
          key={task.id}
          type="button"
          onClick={() => setOpenId(task.id)}
          className={cx(row, '-mx-2 w-[calc(100%+16px)] gap-2 px-2')}
        >
          <TaskGlyph status={task.status} />
          <span className="min-w-0 flex-1 truncate">{task.title}</span>
          <TaskAssignee task={task} snapshot={snapshot} size={16} />
        </button>
      ))}
      {adding ? (
        <div className="mt-1">
          <NewTask
            teamId={teamId}
            projectId={thread.projectId}
            threadId={thread.id}
            status="todo"
            onClose={() => setAdding(false)}
          />
        </div>
      ) : null}
      {open ? (
        <TaskDialog
          key={open.id}
          teamId={teamId}
          task={open}
          snapshot={snapshot}
          onClose={() => setOpenId(null)}
        />
      ) : null}
    </div>
  )
}

/** A shared thread: the conversation, who is here, and a composer. */
export function CoworkThreadView({
  teamId,
  snapshot,
  thread,
  panelOpen,
}: {
  teamId: string
  snapshot: CoworkSnapshot
  thread: Thread
  panelOpen: boolean
}) {
  const { messages } = useCowork()
  const page = messages[thread.id]
  const scroller = useRef<HTMLDivElement>(null)
  const pinned = useRef(true)
  const project = snapshot.projects.find((entry) => entry.id === thread.projectId)
  const online = onlineIds(snapshot.presence)
  const here = snapshot.presence.filter((entry) => entry.threadId === thread.id)
  const viewers = here.flatMap((entry) => snapshot.members.filter((m) => m.id === entry.memberId))
  const typers = here
    .filter((entry) => entry.typing && entry.memberId !== snapshot.me)
    .flatMap((entry) => snapshot.members.filter((m) => m.id === entry.memberId).map((m) => m.name))

  useEffect(() => {
    void loadMessages(teamId, thread.id)
    pinned.current = true
  }, [teamId, thread.id])

  // Say where we are, and leave when the thread closes.
  useEffect(() => {
    void coworkOp(teamId, { op: 'presence', threadId: thread.id, typing: false }).catch(
      () => undefined,
    )
    return () => {
      void coworkOp(teamId, { op: 'presence', threadId: null, typing: false }).catch(
        () => undefined,
      )
    }
  }, [teamId, thread.id])

  // Follow new messages while the reader is at the bottom.
  useLayoutEffect(() => {
    const el = scroller.current
    if (el && pinned.current) el.scrollTop = el.scrollHeight
  }, [page?.items.length, snapshot.runs])

  const runs = snapshot.runs.filter((run) => run.threadId === thread.id)
  const atWork = runs.filter((run) => !coworkRunFinished(run))

  const participants = new Map<string, CoworkMember>()
  for (const message of page?.items ?? []) {
    if (message.author.kind === 'system') continue
    const member = memberById(snapshot, message.author.memberId)
    if (member) participants.set(member.id, member)
  }
  for (const viewer of viewers) participants.set(viewer.id, viewer)

  const items = page?.items ?? []
  const files = items.flatMap((message) => message.files ?? []).reverse()
  if (!project) return null
  return (
    <>
      <section aria-label={thread.title} className="ari-stage flex min-w-0 flex-1 flex-col">
        <header className="flex h-[50px] shrink-0 items-center gap-2.5 border-b border-border px-5">
          <h1 className="min-w-0 truncate text-[14.5px] font-semibold text-fg">{thread.title}</h1>
          <span className="tabular-nums text-[11px] text-fg-subtle">{project.name}</span>
          {thread.archived ? (
            <span className="rounded-full border border-border px-2 text-[11.5px] text-fg-subtle">
              Archived
            </span>
          ) : null}
          <span className="flex-1" />
          {viewers.length > 0 ? <AvatarStack members={viewers} size={22} /> : null}
          <ThreadMenu teamId={teamId} thread={thread} />
        </header>
        <div
          ref={scroller}
          onScroll={(e) => {
            const el = e.currentTarget
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80
          }}
          className="ari-scroll min-h-0 flex-1 overflow-y-auto"
        >
          <div className="mx-auto w-full max-w-[var(--ari-col,736px)] px-6 pb-6 pt-4">
            {page?.more ? (
              <div className="mb-2 flex justify-center">
                <button
                  type="button"
                  disabled={page.loading}
                  onClick={() => void loadMessages(teamId, thread.id, true)}
                  className={quietButton}
                >
                  {page.loading ? 'Loading…' : 'Show earlier messages'}
                </button>
              </div>
            ) : null}
            {page?.error ? <p className="py-2 text-[13px] text-danger">{page.error}</p> : null}
            {!page || (page.loading && items.length === 0) ? (
              <p className="py-10 text-center text-[13px] text-fg-subtle">Loading the thread…</p>
            ) : items.length === 0 ? (
              <p className="py-10 text-center text-[13px] text-fg-subtle">
                Nothing here yet. Say what this thread is for.
              </p>
            ) : (
              items.map((message, index) => {
                const previous = items[index - 1]
                const grouped =
                  previous !== undefined &&
                  sameAuthor(previous, message) &&
                  message.at - previous.at < GROUP_MS &&
                  !message.receipt &&
                  !runs.some((run) => run.messageId === previous.id)
                return (
                  <MessageRow
                    key={message.id}
                    teamId={teamId}
                    message={message}
                    snapshot={snapshot}
                    project={project}
                    runs={runs.filter((run) => run.messageId === message.id)}
                    grouped={grouped}
                  />
                )
              })
            )}
          </div>
        </div>
        <div
          className="mx-auto h-5 w-full max-w-[var(--ari-col,736px)] px-6 text-[12px] text-fg-subtle"
          aria-live="polite"
        >
          {typers.length > 0
            ? `${nameList(typers)} ${typers.length === 1 ? 'is' : 'are'} typing…`
            : null}
        </div>
        <ThreadComposer teamId={teamId} snapshot={snapshot} thread={thread} />
      </section>
      {panelOpen ? (
        <aside
          aria-label="Thread details"
          className="ari-stage flex w-[272px] shrink-0 flex-col gap-5 overflow-y-auto p-4"
        >
          {atWork.length > 0 ? (
            <div>
              <h2 className={cx(sectionLabel, 'mb-2')}>At work</h2>
              {atWork.map((run) => (
                <div key={run.id} className="flex items-center gap-2.5 py-1 text-[13px]">
                  {run.kind === 'lead' ? (
                    <AriaMark size={20} />
                  ) : (
                    <AgentMark
                      owner={memberById(snapshot, run.ownerId)}
                      agent={run.agent?.name}
                      size={20}
                    />
                  )}
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-fg">{agentName(run, snapshot)}</span>
                    <span className="block truncate text-[12px] text-fg-subtle">
                      {runWords(run, snapshot)}
                    </span>
                  </span>
                </div>
              ))}
            </div>
          ) : null}
          <ThreadTasks teamId={teamId} snapshot={snapshot} thread={thread} />
          {files.length > 0 ? (
            <div>
              <h2 className={cx(sectionLabel, 'mb-1')}>Files</h2>
              {files.map((file) => (
                <FileRow key={file.id} teamId={teamId} file={file} slim />
              ))}
            </div>
          ) : null}
          <div>
            <h2 className={cx(sectionLabel, 'mb-2')}>In this thread</h2>
            {participants.size === 0 ? (
              <p className="text-[12.5px] text-fg-subtle">Nobody has written yet.</p>
            ) : (
              [...participants.values()].map((member) => {
                const presence = here.find((entry) => entry.memberId === member.id)
                return (
                  <div key={member.id} className="flex items-center gap-2.5 py-1 text-[13px]">
                    <MemberAvatar member={member} size={20} online={online.has(member.id)} />
                    <span className="min-w-0 flex-1 truncate text-fg">{member.name}</span>
                    <span className="text-[12px] text-fg-subtle">
                      {presence?.typing ? 'typing' : presence ? 'viewing' : ''}
                    </span>
                  </div>
                )
              })
            )}
          </div>
          <div>
            <h2 className={cx(sectionLabel, 'mb-2')}>Project</h2>
            <div className="grid grid-cols-[64px_1fr] gap-y-1.5 text-[12.5px]">
              <span className="text-fg-subtle">Name</span>
              <span className="truncate text-fg">{project.name}</span>
              {project.repo ? (
                <>
                  <span className="text-fg-subtle">Repo</span>
                  <span className="truncate text-fg" title={project.repo}>
                    {project.repo.replace(/^https?:\/\//, '')}
                  </span>
                </>
              ) : null}
            </div>
            <button
              type="button"
              onClick={() => void askAgentSetup(teamId, project.id)}
              className={cx(quietButton, '-ml-2.5 mt-1.5')}
            >
              Your agent’s setup
            </button>
          </div>
        </aside>
      ) : null}
    </>
  )
}
