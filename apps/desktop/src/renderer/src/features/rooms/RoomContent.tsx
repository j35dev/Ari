import { useEffect, useRef, useState } from 'react'
import {
  ArrowUpRight,
  Check,
  Copy,
  Ellipsis,
  GitBranch,
  Link2,
  UserPlus,
  UsersRound,
} from 'lucide-react'
import type { RoomLink, RoomView } from '@ari/contracts/rooms'
import { rpc } from '../../lib/rpc'
import { RoomConversation, type RoomTarget } from './RoomConversation'
import { RoomTasks, type AgentStart } from './RoomTasks'
import { RoomDrafts } from './RoomDrafts'
import { awaitingReview, roomError, type RoomMutation } from './room-presentation'

type Tab = 'Conversation' | 'Tasks' | 'Review'
export type RoomCommand = (action: RoomMutation) => Promise<boolean>
interface Props {
  link: RoomLink
  seed: RoomView | null
  onLeave: () => void
  onOpenSession: (id: string) => void
  onOpenSettings: () => void
  onOpenCheckout?: ((path: string, name: string) => Promise<void>) | undefined
}
export function RoomContent({
  link,
  seed,
  onLeave,
  onOpenSession,
  onOpenSettings,
  onOpenCheckout,
}: Props) {
  const { id } = link
  const [view, setView] = useState(seed)
  const [tab, setTab] = useState<Tab>('Conversation')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [invite, setInvite] = useState<{ invite: string; expiresAt: number } | null>(null)
  const [copied, setCopied] = useState(false)
  const [manage, setManage] = useState(false)
  const [confirming, setConfirming] = useState(false)
  const [target, setTarget] = useState<RoomTarget>({})
  const [draftId, setDraftId] = useState<string | null>(null)
  const [start, setStart] = useState<AgentStart | null>(null)
  const [preview, setPreview] = useState<Awaited<ReturnType<typeof prepare>> | null>(null)
  const pending = useRef(false)
  const requests = useRef(new Map<string, string>())
  const refresh = useRef<() => void>(() => undefined)

  function replace(next: RoomView) {
    setView((current) =>
      current?.room && next.room && current.room.sequence > next.room.sequence ? current : next,
    )
  }

  useEffect(() => {
    let alive = true
    let timer: ReturnType<typeof setTimeout> | undefined
    let loading = false
    async function update() {
      if (loading) return
      loading = true
      clearTimeout(timer)
      try {
        const next = await rpc.invoke('rooms.view', { roomId: id })
        if (alive) replace(next)
      } catch (reason) {
        if (alive) setError(roomError(reason))
      } finally {
        loading = false
        if (alive)
          timer = setTimeout(() => {
            void update()
          }, 1800)
      }
    }
    refresh.current = () => {
      void update()
    }
    void update()
    return () => {
      alive = false
      clearTimeout(timer)
    }
  }, [id])

  async function run<T>(operation: () => Promise<T>, apply: (result: T) => void): Promise<boolean> {
    if (pending.current) return false
    pending.current = true
    setBusy(true)
    setError('')
    try {
      apply(await operation())
      return true
    } catch (reason) {
      setError(roomError(reason))
      return false
    } finally {
      pending.current = false
      setBusy(false)
    }
  }
  const command: RoomCommand = async (action) => {
    const key = JSON.stringify(action)
    const requestId = requests.current.get(key) ?? crypto.randomUUID()
    if (requests.current.size >= 24) requests.current.clear()
    requests.current.set(key, requestId)
    const done = await run(
      () => rpc.invoke('rooms.command', { roomId: id, action: { ...action, requestId } }),
      replace,
    )
    if (done) requests.current.delete(key)
    return done
  }

  const host = link.role === 'host'
  const room = view?.room
  const connected = view?.connected ?? view?.error === null
  const members = room?.members.filter((member) => !member.left) ?? []
  const ready = room?.drafts.filter(awaitingReview).length ?? 0
  const roomTasks = room?.tasks.filter((task) => task.status !== 'accepted').length ?? 0
  const canMutate = !busy && connected
  const networkError = error || view?.error

  function prepare(taskId: string, title: string) {
    return rpc.invoke('rooms.draft.prepare', { roomId: id, taskId, title })
  }
  function openDraft(next: string) {
    setPreview(null)
    setDraftId(next)
    setTab('Review')
  }
  function talk(next: RoomTarget) {
    setTarget(next)
    setTab('Conversation')
  }

  return (
    <div className="room-scroll">
      <div className="room-frame">
        <header className="room-header">
          <div>
            <h1>{link.title}</h1>
            <div className="room-meta">
              {room && (
                <>
                  <span>
                    <GitBranch size={14} /> {room.project}
                  </span>
                  <code title={room.head}>{room.head.slice(0, 8)}</code>
                </>
              )}
              <span
                className="room-connection"
                data-state={
                  !view
                    ? 'checking'
                    : !connected
                      ? 'offline'
                      : view.localHead === room?.head
                        ? 'synced'
                        : 'checking'
                }
              >
                <i />
                {!view
                  ? 'Connecting'
                  : !connected
                    ? 'Offline'
                    : view.localHead === room?.head
                      ? 'Synced'
                      : view.error
                        ? 'Sync paused'
                        : 'Syncing'}
              </span>
            </div>
          </div>
          <div className="room-actions">
            {room && onOpenCheckout && (
              <button
                type="button"
                className="room-button room-quiet"
                disabled={!canMutate}
                onClick={() => {
                  void run(
                    async () => {
                      const result = await rpc.invoke('rooms.checkout', { roomId: id })
                      await onOpenCheckout(result.path, result.name)
                    },
                    () => undefined,
                  )
                }}
              >
                Open checkout <ArrowUpRight size={14} />
              </button>
            )}
            {host && (
              <button
                className="room-button room-primary"
                type="button"
                disabled={!canMutate}
                onClick={() => {
                  void run(
                    () => rpc.invoke('rooms.invite', { roomId: id }),
                    (result) => {
                      setInvite(result)
                      setCopied(false)
                    },
                  )
                }}
              >
                <UserPlus size={15} /> Invite
              </button>
            )}
            <button
              className="room-icon"
              type="button"
              aria-label="Room settings"
              aria-expanded={manage}
              title="Room settings"
              onClick={() => {
                setManage(!manage)
                setConfirming(false)
              }}
            >
              <Ellipsis size={19} />
            </button>
          </div>
        </header>
        {invite && (
          <div className="room-invite">
            <div className="room-invite-label">
              <Link2 size={16} />
              <div>
                <strong>Invite a teammate</strong>
                <p>
                  Single use · expires at{' '}
                  {new Date(invite.expiresAt).toLocaleTimeString([], {
                    hour: 'numeric',
                    minute: '2-digit',
                  })}
                </p>
              </div>
            </div>
            <input
              aria-label="Room invite link"
              readOnly
              value={invite.invite}
              onFocus={(e) => e.target.select()}
            />
            <button
              type="button"
              className="room-button"
              onClick={() => {
                void run(
                  () => navigator.clipboard.writeText(invite.invite),
                  () => setCopied(true),
                )
              }}
            >
              {copied ? <Check size={14} /> : <Copy size={14} />}
              {copied ? 'Copied' : 'Copy link'}
            </button>
            <button
              type="button"
              className="room-button room-quiet"
              onClick={() => setInvite(null)}
            >
              Done
            </button>
          </div>
        )}
        {manage && (
          <section className="room-settings" aria-label="Manage room">
            {host && members.some((member) => member.role === 'member') && (
              <div className="room-settings-members">
                {members
                  .filter((member) => member.role !== 'host')
                  .map((member) => (
                    <div key={member.id}>
                      <span>{member.name}</span>
                      <button
                        type="button"
                        className="room-button room-quiet"
                        disabled={!canMutate}
                        onClick={() => {
                          void command({ op: 'member.revoke', memberId: member.id })
                        }}
                        aria-label={`Remove ${member.name}`}
                      >
                        Remove
                      </button>
                    </div>
                  ))}
              </div>
            )}
            {!confirming ? (
              <button
                type="button"
                className="room-button room-danger"
                onClick={() => setConfirming(true)}
              >
                {host ? 'Close room' : 'Leave room'}
              </button>
            ) : (
              <div className="room-actions">
                <span>{host ? 'Close this room for everyone?' : 'Leave this room?'}</span>
                <button
                  type="button"
                  className="room-button room-danger"
                  disabled={busy}
                  onClick={() => {
                    void run(
                      () =>
                        host
                          ? rpc.invoke('rooms.close', { roomId: id }).then(() => undefined)
                          : rpc.invoke('rooms.leave', { roomId: id }).then(() => undefined),
                      onLeave,
                    )
                  }}
                >
                  Confirm
                </button>
                <button
                  type="button"
                  className="room-button room-quiet"
                  onClick={() => setConfirming(false)}
                >
                  Cancel
                </button>
              </div>
            )}
          </section>
        )}
        {networkError && (
          <div className="room-notice" role="alert">
            {networkError}
            {host && /Tailscale|Remote settings/.test(networkError) ? (
              <button type="button" className="room-button room-quiet" onClick={onOpenSettings}>
                Connection settings
              </button>
            ) : (
              view?.error && (
                <button
                  type="button"
                  className="room-button room-quiet"
                  onClick={() => refresh.current()}
                >
                  Retry
                </button>
              )
            )}
          </div>
        )}
        {!room && !networkError && (
          <div className="room-loading" role="status">
            <span />
            <span />
            <span />
            <p>Connecting to the room…</p>
          </div>
        )}
        {room && (
          <>
            <nav className="room-tabs" aria-label="Room sections">
              <button
                type="button"
                aria-pressed={tab === 'Conversation'}
                onClick={() => setTab('Conversation')}
              >
                Conversation
              </button>
              <button type="button" aria-pressed={tab === 'Tasks'} onClick={() => setTab('Tasks')}>
                Tasks {roomTasks > 0 && <small>{roomTasks}</small>}
              </button>
              <button
                type="button"
                aria-pressed={tab === 'Review'}
                onClick={() => setTab('Review')}
              >
                Review {ready > 0 && <small>{ready}</small>}
              </button>
            </nav>
            <div className="room-layout">
              <section className="room-pane" aria-label={tab}>
                {tab === 'Conversation' && (
                  <RoomConversation
                    room={room}
                    target={target}
                    onTarget={setTarget}
                    openDraft={openDraft}
                    command={command}
                    disabled={!canMutate}
                  />
                )}
                {tab === 'Tasks' && (
                  <RoomTasks
                    room={room}
                    link={link}
                    agents={view.agents}
                    command={command}
                    disabled={!canMutate}
                    start={start}
                    onStart={setStart}
                    onOpenSession={onOpenSession}
                    onTalk={(taskId) => talk({ taskId })}
                    onLaunch={(next) =>
                      run(
                        () => rpc.invoke('rooms.agent.start', { roomId: id, ...next }),
                        ({ sessionId }) => {
                          setStart(null)
                          onOpenSession(sessionId)
                        },
                      )
                    }
                    onAdvance={(taskId) =>
                      run(() => rpc.invoke('rooms.agent.update', { roomId: id, taskId }), replace)
                    }
                    onPrepare={(taskId, title) =>
                      run(
                        () => prepare(taskId, title),
                        (next) => {
                          setPreview(next)
                          setDraftId(null)
                          setTab('Review')
                        },
                      )
                    }
                  />
                )}
                {tab === 'Review' && (
                  <RoomDrafts
                    room={room}
                    link={link}
                    disabled={!canMutate}
                    command={command}
                    draftId={draftId}
                    onDraft={setDraftId}
                    preview={preview}
                    onClearPreview={() => setPreview(null)}
                    onPublish={(previewId) =>
                      run(
                        () => rpc.invoke('rooms.draft.publish', { roomId: id, previewId }),
                        (next) => {
                          replace(next)
                          setPreview(null)
                          setDraftId(next.room?.drafts.at(-1)?.id ?? null)
                        },
                      )
                    }
                    onTalk={(draft, taskId) => talk({ draftId: draft, taskId })}
                    onBuild={(draft) => {
                      setStart({ taskId: '', draftId: draft })
                      setTab('Tasks')
                    }}
                  />
                )}
              </section>
              <aside className="room-people" aria-label="Room members">
                <header>
                  <span>
                    <UsersRound size={15} /> Members
                  </span>
                  <small>{members.length}</small>
                </header>
                <ul>
                  {members.map((member) => (
                    <li key={member.id}>
                      <span className="room-avatar" aria-hidden>
                        {member.name.slice(0, 1).toUpperCase()}
                      </span>
                      <div>
                        <strong>{member.name}</strong>
                        <small>
                          {member.role === 'host'
                            ? 'Host'
                            : member.id === link.memberId
                              ? 'You'
                              : member.online
                                ? 'Active'
                                : 'Member'}
                        </small>
                      </div>
                      {member.online && connected && (
                        <i className="room-online-dot" role="img" aria-label="Online" />
                      )}
                    </li>
                  ))}
                </ul>
              </aside>
            </div>
          </>
        )}
      </div>
    </div>
  )
}
