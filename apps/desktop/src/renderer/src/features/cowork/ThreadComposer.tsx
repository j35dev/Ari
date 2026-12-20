import { useEffect, useRef, useState } from 'react'
import type { CoworkRun, CoworkSnapshot, CoworkThread } from '@ari/contracts/cowork'
import { cx, quietButton } from '../../lib/recipes'
import { MentionField } from './MentionField'
import { AttachFiles, DraftFileList, useDraftFiles } from './cowork-files'
import { readMentions } from './cowork-mentions'
import { memberById, nameList } from './cowork-parts'
import { sendMessage } from './cowork-send'
import { coworkOp, errorText } from './cowork-store'

/** Typing is re-announced at most this often, and expires after the second. */
const TYPING_EVERY_MS = 3000
const TYPING_IDLE_MS = 4000

/** What sending will set off, said before it happens. */
export function askWords(
  ask: readonly { ownerId: string; kind: CoworkRun['kind'] }[],
  snapshot: CoworkSnapshot,
): string {
  const starts: string[] = []
  const asks: string[] = []
  for (const entry of ask) {
    if (entry.kind === 'lead') starts.push('Aria')
    else if (entry.ownerId === snapshot.me) starts.push('your agent')
    else asks.push(`${memberById(snapshot, entry.ownerId)?.name ?? 'someone'}’s agent`)
  }
  return [
    starts.length > 0 ? `Starts ${nameList(starts)}` : null,
    asks.length > 0 ? `Asks ${nameList(asks)}` : null,
  ]
    .filter(Boolean)
    .join(' · ')
}

/** Writes to a thread; `@` calls on people, agents and Aria. */
export function ThreadComposer({
  teamId,
  snapshot,
  thread,
}: {
  teamId: string
  snapshot: CoworkSnapshot
  thread: CoworkThread
}) {
  const [text, setText] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const draft = useDraftFiles(thread.archived)
  const ready = (text.trim() !== '' || draft.files.length > 0) && !sending
  const ref = useRef<HTMLTextAreaElement>(null)
  const [picked] = useState(() => new Map<string, string>())
  const typing = useRef<{ sentAt: number; idle: ReturnType<typeof setTimeout> | null }>({
    sentAt: 0,
    idle: null,
  })

  const announce = (on: boolean) => {
    void coworkOp(teamId, { op: 'presence', threadId: thread.id, typing: on }).catch(
      () => undefined,
    )
  }

  useEffect(() => {
    const state = typing.current
    return () => {
      if (state.idle) clearTimeout(state.idle)
    }
  }, [])

  const onChange = (value: string) => {
    setText(value)
    const state = typing.current
    const now = Date.now()
    if (value.trim() && now - state.sentAt > TYPING_EVERY_MS) {
      state.sentAt = now
      announce(true)
    }
    if (state.idle) clearTimeout(state.idle)
    state.idle = setTimeout(() => {
      state.sentAt = 0
      announce(false)
    }, TYPING_IDLE_MS)
  }

  async function send(): Promise<void> {
    const body = text.trim()
    if (!ready) return
    setSending(true)
    setError(null)
    try {
      const sent = await sendMessage({
        teamId,
        snapshot,
        projectId: thread.projectId,
        threadId: thread.id,
        text: body,
        picked,
        files: draft.files,
      })
      if (sent !== false) {
        setText('')
        draft.clear()
        picked.clear()
        typing.current.sentAt = 0
        if (typing.current.idle) clearTimeout(typing.current.idle)
      }
    } catch (reason) {
      setError(errorText(reason))
    } finally {
      setSending(false)
      ref.current?.focus()
    }
  }

  const { ask } = readMentions(text, snapshot.members, snapshot.me, picked)
  return (
    <div className="mx-auto w-full max-w-[var(--ari-col,736px)] px-6 pb-4">
      {error ? <p className="mb-1.5 text-[12.5px] text-danger">{error}</p> : null}
      <div
        {...draft.events}
        className={cx(
          'ari-theme-panel rounded-2xl border border-border-strong bg-surface-0 px-3.5 pb-2 pt-3 focus-within:border-fg/25',
          draft.dragging && 'border-dashed border-accent',
        )}
      >
        <DraftFileList draft={draft} />
        <MentionField
          fieldRef={ref}
          snapshot={snapshot}
          value={text}
          onChange={onChange}
          onSubmit={() => void send()}
          picked={picked}
          disabled={thread.archived}
          label="Message the thread"
          placeholder={
            thread.archived
              ? 'This thread is archived'
              : 'Message the thread, or type @ to put an agent to work'
          }
        />
        <div className="flex h-8 items-center gap-2 pt-1 text-[12px] text-fg-subtle">
          <AttachFiles draft={draft} disabled={thread.archived || sending} />
          <span className="truncate">
            {(sending && draft.files.length > 0 ? 'Sending files…' : askWords(ask, snapshot)) ||
              'Enter to send · Shift+Enter for a new line'}
          </span>
          <span className="flex-1" />
          <button
            type="button"
            disabled={!ready}
            onClick={() => void send()}
            className={cx(quietButton, 'h-7 bg-fg/[0.06] text-fg')}
          >
            Send
          </button>
        </div>
      </div>
    </div>
  )
}
