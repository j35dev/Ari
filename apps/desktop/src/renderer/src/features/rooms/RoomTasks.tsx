import { useEffect, useState } from 'react'
import {
  ArrowUpRight,
  ChevronRight,
  Circle,
  CircleCheck,
  Clock3,
  GitPullRequest,
  ListTodo,
  Plus,
  Search,
} from 'lucide-react'
import { driverKindSchema, type DriverKind } from '@ari/contracts/common'
import type { RoomLink, RoomSnapshot, RoomTask, RoomView } from '@ari/contracts/rooms'
import type { RpcResults } from '@ari/contracts/rpc'
import { rpc } from '../../lib/rpc'
import type { RoomCommand } from './RoomContent'
import { memberName, providerNames, taskStatus } from './room-presentation'

export type AgentStart = { taskId: string; draftId?: string; fresh?: boolean }
interface Props {
  room: RoomSnapshot
  link: RoomLink
  agents: RoomView['agents']
  command: RoomCommand
  disabled: boolean
  start: AgentStart | null
  onStart: (start: AgentStart | null) => void
  onOpenSession: (id: string) => void
  onTalk: (taskId: string) => void
  onLaunch: (
    input: AgentStart & { driverKind: DriverKind; modelId: string | null },
  ) => Promise<boolean>
  onAdvance: (taskId: string) => Promise<boolean>
  onPrepare: (taskId: string, title: string) => Promise<boolean>
}
const statusIcons = { open: Circle, claimed: Clock3, review: GitPullRequest, accepted: CircleCheck }
const groups: RoomTask['status'][] = ['claimed', 'review', 'open', 'accepted']

export function RoomTasks({
  room,
  link,
  agents,
  command,
  disabled,
  start,
  onStart,
  onOpenSession,
  onTalk,
  onLaunch,
  onAdvance,
  onPrepare,
}: Props) {
  const [filter, setFilter] = useState<'all' | 'mine'>('all')
  const [query, setQuery] = useState('')
  const [details, setDetails] = useState<string | null>(null)
  const [edit, setEdit] = useState<{ id?: string; title: string; brief: string } | null>(null)
  const own = (task: RoomTask) => task.memberId === link.memberId && task.status !== 'accepted'
  const visible = room.tasks.filter(
    (task) =>
      (filter === 'all' || task.memberId === link.memberId) &&
      (!query.trim() ||
        `${task.title} ${task.brief}`.toLowerCase().includes(query.trim().toLowerCase())),
  )
  const host = link.role === 'host'

  return (
    <div className="room-section">
      <div className="room-section-tools">
        <label className="room-search">
          <Search size={15} />
          <input
            aria-label="Filter tasks"
            placeholder="Filter tasks"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <select
          aria-label="Task ownership"
          value={filter}
          onChange={(e) => setFilter(e.target.value === 'mine' ? 'mine' : 'all')}
        >
          <option value="all">All tasks</option>
          <option value="mine">Assigned to me</option>
        </select>
        <button
          type="button"
          className="room-button room-primary"
          disabled={disabled}
          onClick={() => {
            setEdit({ title: '', brief: '' })
            onStart(null)
          }}
        >
          <Plus size={15} /> New task
        </button>
      </div>
      {edit && (
        <form
          className="room-form room-inline"
          onSubmit={(e) => {
            e.preventDefault()
            if (disabled || !edit.title.trim()) return
            const action = edit.id
              ? { op: 'task.edit' as const, taskId: edit.id }
              : { op: 'task.create' as const }
            void command({ ...action, title: edit.title, brief: edit.brief }).then((done) => {
              if (done) setEdit(null)
            })
          }}
        >
          <h2>{edit.id ? 'Edit task' : 'New task'}</h2>
          <label>
            Task name
            <input
              autoFocus
              maxLength={100}
              required
              value={edit.title}
              onChange={(e) => setEdit({ ...edit, title: e.target.value })}
            />
          </label>
          <label>
            Details
            <textarea
              maxLength={6000}
              value={edit.brief}
              onChange={(e) => setEdit({ ...edit, brief: e.target.value })}
            />
          </label>
          <div className="room-actions">
            <button
              type="submit"
              className="room-button room-primary"
              disabled={disabled || !edit.title.trim()}
            >
              {edit.id ? 'Save changes' : 'Add task'}
            </button>
            <button className="room-button room-quiet" type="button" onClick={() => setEdit(null)}>
              Cancel
            </button>
          </div>
        </form>
      )}
      {start && (
        <AgentPicker
          key={`${start.taskId}:${start.draftId ?? ''}:${String(start.fresh)}`}
          start={start}
          tasks={room.tasks.filter(own)}
          disabled={disabled}
          onLaunch={onLaunch}
          close={() => onStart(null)}
        />
      )}
      {!visible.length && (
        <div className="room-empty">
          <ListTodo size={24} />
          <h2>{room.tasks.length ? 'No matching tasks' : 'No tasks yet'}</h2>
          <p>
            {room.tasks.length
              ? 'Try a different search or ownership filter.'
              : 'Add a task for a teammate or agent to pick up.'}
          </p>
        </div>
      )}
      {groups.map((status) => {
        const rows = visible.filter((task) => task.status === status)
        if (!rows.length) return null
        const Icon = statusIcons[status]
        return (
          <div className="room-task-group" key={status}>
            <h2>
              <Icon size={14} />
              {taskStatus[status]} <small>{rows.length}</small>
            </h2>
            {rows.map((task) => {
              const agent = agents.find((entry) => entry.taskId === task.id)
              const mine = own(task)
              const expanded = details === task.id
              return (
                <article key={task.id} className="room-list-item">
                  <div className="room-list-row">
                    <button
                      type="button"
                      className="room-row-title"
                      aria-expanded={expanded}
                      onClick={() => setDetails(expanded ? null : task.id)}
                    >
                      <ChevronRight size={15} />{' '}
                      <span>
                        <strong>{task.title}</strong>
                        <small>
                          {memberName(room, task.memberId)}
                          {task.driver ? ` · ${providerNames[task.driver] ?? task.driver}` : ''}
                          {task.activity === 'working'
                            ? ' · Running'
                            : task.activity === 'waiting'
                              ? ' · Waiting for input'
                              : ''}
                        </small>
                      </span>
                    </button>
                    <div className="room-actions">
                      {task.status === 'open' && (
                        <button
                          type="button"
                          className="room-button"
                          disabled={disabled}
                          onClick={() => {
                            void command({ op: 'task.claim', taskId: task.id })
                          }}
                        >
                          Claim
                        </button>
                      )}
                      {mine && !agent && (
                        <button
                          type="button"
                          className="room-button"
                          disabled={disabled}
                          onClick={() => {
                            setEdit(null)
                            onStart({ taskId: task.id })
                          }}
                        >
                          Choose agent
                        </button>
                      )}
                      {task.memberId === link.memberId && agent && (
                        <button
                          type="button"
                          className="room-button room-quiet"
                          onClick={() => onOpenSession(agent.sessionId)}
                        >
                          Open agent <ArrowUpRight size={13} />
                        </button>
                      )}
                    </div>
                  </div>
                  {expanded && (
                    <div className="room-task-details">
                      {task.brief && <p>{task.brief}</p>}
                      {host && task.status !== 'accepted' && (
                        <label>
                          Assignee
                          <select
                            aria-label={`Assignee for ${task.title}`}
                            value={task.memberId ?? ''}
                            disabled={disabled}
                            onChange={(e) => {
                              void command({
                                op: 'task.assign',
                                taskId: task.id,
                                memberId: e.target.value || null,
                              })
                            }}
                          >
                            <option value="">Unassigned</option>
                            {room.members
                              .filter((member) => !member.left)
                              .map((member) => (
                                <option key={member.id} value={member.id}>
                                  {member.name}
                                </option>
                              ))}
                          </select>
                        </label>
                      )}
                      <div className="room-actions">
                        {task.status !== 'accepted' && (host || mine) && (
                          <button
                            type="button"
                            className="room-button room-quiet"
                            disabled={disabled}
                            onClick={() => {
                              onStart(null)
                              setEdit({ id: task.id, title: task.title, brief: task.brief })
                            }}
                          >
                            Edit task
                          </button>
                        )}
                        <button
                          type="button"
                          className="room-button room-quiet"
                          onClick={() => onTalk(task.id)}
                        >
                          Message task
                        </button>
                        {mine && task.status === 'claimed' && (
                          <button
                            type="button"
                            className="room-button room-quiet"
                            disabled={disabled}
                            onClick={() => {
                              void command({ op: 'task.release', taskId: task.id })
                            }}
                          >
                            Release
                          </button>
                        )}
                        {mine && agent && (
                          <button
                            type="button"
                            className="room-button"
                            disabled={
                              disabled || task.activity === 'working' || task.activity === 'waiting'
                            }
                            onClick={() => {
                              void onPrepare(task.id, task.title)
                            }}
                          >
                            Preview draft
                          </button>
                        )}
                        {task.memberId === link.memberId && agent && agent.base !== room.head && (
                          <>
                            <button
                              type="button"
                              className="room-button"
                              disabled={disabled}
                              onClick={() => {
                                void onAdvance(task.id)
                              }}
                            >
                              Update worktree
                            </button>
                            {mine && (
                              <button
                                type="button"
                                className="room-button room-quiet"
                                disabled={disabled}
                                onClick={() => {
                                  setEdit(null)
                                  onStart({ taskId: task.id, fresh: true })
                                }}
                              >
                                New worktree
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  )}
                </article>
              )
            })}
          </div>
        )
      })}
    </div>
  )
}

function AgentPicker({
  start,
  tasks,
  disabled,
  onLaunch,
  close,
}: {
  start: AgentStart
  tasks: RoomTask[]
  disabled: boolean
  onLaunch: Props['onLaunch']
  close: () => void
}) {
  const [providers, setProviders] = useState<DriverKind[]>([])
  const [loading, setLoading] = useState(true)
  const [taskId, setTaskId] = useState(start.taskId)
  const [provider, setProvider] = useState<DriverKind | ''>('')
  const [model, setModel] = useState('')
  const [catalog, setCatalog] = useState<RpcResults['providers.models']>([])
  useEffect(() => {
    let alive = true
    void rpc
      .invoke('providers.detect')
      .then((rows) => {
        if (!alive) return
        const available = rows.flatMap((entry) => {
          const kind = driverKindSchema.safeParse(entry.kind)
          return entry.enabled !== false && entry.installed && kind.success ? [kind.data] : []
        })
        setProviders(available)
        setProvider(available[0] ?? '')
      })
      .catch(() => undefined)
      .finally(() => {
        if (alive) setLoading(false)
      })
    void rpc
      .invoke('providers.models')
      .then((rows) => {
        if (alive) setCatalog(rows)
      })
      .catch(() => undefined)
    return () => {
      alive = false
    }
  }, [])
  const models = catalog.find((row) => row.kind === provider)?.models ?? []
  const actionTask = tasks.some((task) => task.id === taskId)
    ? taskId
    : tasks.length === 1
      ? (tasks[0]?.id ?? '')
      : ''
  return (
    <form
      className="room-form room-inline"
      onSubmit={(e) => {
        e.preventDefault()
        if (provider && actionTask && !disabled)
          void onLaunch({
            ...start,
            taskId: actionTask,
            driverKind: provider,
            modelId: model || null,
          })
      }}
    >
      <h2>
        {start.draftId
          ? 'Build on this draft'
          : start.fresh
            ? 'Start from the room revision'
            : 'Start a room agent'}
      </h2>
      <label>
        Task
        <select value={actionTask} onChange={(e) => setTaskId(e.target.value)} required>
          <option value="">{tasks.length ? 'Choose a task' : 'Claim a task to continue'}</option>
          {tasks.map((task) => (
            <option key={task.id} value={task.id}>
              {task.title}
            </option>
          ))}
        </select>
      </label>
      <label>
        Provider
        <select
          value={provider}
          onChange={(e) => {
            const parsed = driverKindSchema.safeParse(e.target.value)
            if (parsed.success) {
              setProvider(parsed.data)
              setModel('')
            }
          }}
        >
          {!providers.length && (
            <option value="">
              {loading ? 'Finding providers…' : 'No installed provider found'}
            </option>
          )}
          {providers.map((kind) => (
            <option key={kind} value={kind}>
              {providerNames[kind] ?? kind}
            </option>
          ))}
        </select>
      </label>
      {!!models.length && (
        <label>
          Model
          <select value={model} onChange={(e) => setModel(e.target.value)}>
            <option value="">Provider default</option>
            {models.map((item) => (
              <option key={item.id} value={item.id}>
                {item.label}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="room-actions">
        <button
          type="submit"
          className="room-button room-primary"
          disabled={disabled || !provider || !actionTask}
        >
          Start agent
        </button>
        <button type="button" className="room-button room-quiet" onClick={close}>
          Cancel
        </button>
      </div>
    </form>
  )
}
