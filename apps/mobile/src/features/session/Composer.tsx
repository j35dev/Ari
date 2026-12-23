import { useEffect, useRef, useState, type ReactNode } from 'react'
import { ArrowUp, Camera, Images, LoaderCircle, Mic, Plus, Square, X } from 'lucide-react'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { useApp } from '../../lib/app-state'
import {
  readDraft,
  writeDraft,
  readPending,
  writePending,
  type PendingSubmission,
} from '../../lib/draft'
import { RemoteError } from '../../lib/gateway-client'
import { checkCommandReceipt } from '../../lib/command-receipt'
import { BottomSheet } from '../../components/ui'
import { fitImage, toBase64 } from '../../lib/image-fit'
import { useDictation } from '../../lib/use-dictation'
import { tapFeedback } from '../../lib/attention-signals'

/**
 * A message on its way to the computer, shown in the conversation at once so
 * a slow link never leaves the user wondering whether the tap registered.
 * `uncertain` means the answer was lost: it may or may not have arrived, and
 * only its receipt can say.
 */
export interface OutboxEntry {
  key: string
  text: string
  mode: PendingSubmission['mode']
  state: 'sending' | 'accepted' | 'uncertain'
}

/** One draft and one receipt key per submission, retained through an uncertain response. */
export function Composer({
  sessionId,
  status,
  controls,
  disabled,
  placeholder = 'Message',
  prefill,
  onSent,
  onError,
  onOutbox,
}: {
  sessionId: string
  status: string
  /** The model, effort and permission chips for this session. */
  controls: ReactNode
  disabled: boolean
  placeholder?: string
  /** Words to put in the field for the user to send; a new `nonce` applies them again. */
  prefill?: { text: string; nonce: number }
  onSent: () => Promise<void>
  onError: (error: string) => void
  /** Where the optimistic copy of a submission is shown; absent, it stays in the field. */
  onOutbox?: (entry: OutboxEntry | null) => void
}): ReactNode {
  const app = useApp()
  const deviceId = app.session?.deviceId ?? null
  const [restored] = useState(() => readPending(app.origin, deviceId, sessionId))
  const optimistic = onOutbox !== undefined
  const [text, setText] = useState(() =>
    restored !== null && !optimistic ? restored.text : readDraft(app.origin, sessionId, deviceId),
  )
  const outbox = useRef(onOutbox)
  useEffect(() => {
    outbox.current = onOutbox
  })
  useEffect(() => {
    // An unconfirmed submission from before a reload is shown where it was sent.
    if (restored !== null) outbox.current?.({ ...restored, state: 'uncertain' })
  }, [restored])
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [busy, setBusy] = useState(false)
  const [checking, setChecking] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [receipt, setReceipt] = useState<string | null>(
    restored === null ? null : 'Unconfirmed submission restored. Check its receipt.',
  )
  const [pending, setPending] = useState<PendingSubmission | null>(restored)
  const [attaching, setAttaching] = useState(false)
  const dictation = useDictation({ text, onText: setText, onError })
  const { listening } = dictation
  const area = useRef<HTMLTextAreaElement>(null)
  const input = useRef<HTMLInputElement>(null)
  const camera = useRef<HTMLInputElement>(null)
  useEffect(() => {
    if (prefill === undefined) return
    setText(prefill.text)
    area.current?.focus()
  }, [prefill])
  const alive = useRef(true)
  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  const running = status === 'running'
  useEffect(() => {
    writeDraft(app.origin, sessionId, text, deviceId)
  }, [app.origin, deviceId, sessionId, text])
  useEffect(() => {
    if (area.current !== null) {
      area.current.style.height = 'auto'
      area.current.style.height = `${Math.min(168, area.current.scrollHeight)}px`
    }
  }, [text])
  async function submit(mode: 'send' | 'queue' | 'steer'): Promise<void> {
    const session = app.session
    if (
      session === null ||
      busy ||
      uploading ||
      disabled ||
      (pending === null && !text.trim() && attachments.length === 0)
    )
      return
    const command = pending ?? {
      key: crypto.randomUUID(),
      text: text.trim(),
      mode,
      attachmentIds: attachments.map((item) => item.id),
    }
    if (!writePending(app.origin, deviceId, sessionId, command)) {
      onError(
        'This browser cannot preserve a submission receipt. Free browser storage before sending. Your draft has not been sent.',
      )
      return
    }
    const fresh = pending === null
    const sentAttachments = attachments
    dictation.finish()
    setBusy(true)
    setChecking(!fresh)
    setPending(command)
    setReceipt(null)
    if (optimistic) {
      // The words move into the conversation now, not after the round trip.
      if (fresh) {
        setText('')
        setAttachments([])
      }
      outbox.current?.({ ...command, state: 'sending' })
    }
    try {
      if (pending !== null)
        await checkCommandReceipt(
          session,
          command.key,
          (result) =>
            typeof result === 'object' &&
            result !== null &&
            'accepted' in result &&
            result.accepted === true,
        )
      else
        await session.send(
          {
            op:
              command.mode === 'queue'
                ? 'session.queue'
                : command.mode === 'steer'
                  ? 'session.steer'
                  : 'session.prompt',
            sessionId,
            text: command.text,
            ...(command.attachmentIds.length === 0 ? {} : { attachmentIds: command.attachmentIds }),
          },
          command.key,
        )
      if (!alive.current) return
      if (!optimistic) {
        setText('')
        setAttachments([])
      }
      setPending(null)
      writePending(app.origin, deviceId, sessionId, null)
      // A queued message waits behind the running turn rather than joining the chat.
      outbox.current?.(command.mode === 'queue' ? null : { ...command, state: 'accepted' })
      setReceipt(
        command.mode === 'queue'
          ? 'Queued on your computer'
          : optimistic
            ? null
            : 'Accepted by your computer',
      )
      await onSent().catch((error: unknown) =>
        onError(
          error instanceof Error
            ? `Accepted, but the conversation could not refresh: ${error.message}`
            : 'Accepted. Refresh the conversation to see the update.',
        ),
      )
    } catch (error) {
      if (!alive.current) return
      onError(
        error instanceof Error
          ? error.message
          : 'The response was lost. Check the original submission receipt.',
      )
      if (
        error instanceof RemoteError &&
        !['unreachable', 'internal_error', 'conflict'].includes(error.code)
      ) {
        setPending(null)
        writePending(app.origin, deviceId, sessionId, null)
        if (optimistic) {
          // Refused outright: the words go back where the user can edit and resend them.
          outbox.current?.(null)
          if (fresh) {
            setText((typed) => (typed.trim() ? `${command.text}\n${typed}` : command.text))
            setAttachments(sentAttachments)
          }
        }
        setReceipt('Not accepted. Your draft is still here.')
      } else {
        outbox.current?.({ ...command, state: 'uncertain' })
        setReceipt('Response uncertain. Check the original submission receipt.')
      }
    } finally {
      if (alive.current) {
        setBusy(false)
        setChecking(false)
      }
    }
  }
  async function upload(file: File): Promise<void> {
    const session = app.session
    if (session === null || disabled) return
    setUploading(true)
    try {
      // A phone photo is several megabytes; it is redrawn to fit what the desktop takes.
      const image = await fitImage(file)
      if (!alive.current) return
      const outcome = await session.send({
        op: 'attachments.stage',
        sessionId,
        files: [{ name: image.name, mimeType: image.mimeType, dataBase64: toBase64(image.bytes) }],
      })
      if (!alive.current) return
      const envelope = outcome as {
        result?: { attachments?: AttachmentRef[] }
        attachments?: AttachmentRef[]
      }
      const staged = envelope.result?.attachments ?? envelope.attachments
      if (staged === undefined) throw new Error('The computer did not confirm this attachment.')
      setAttachments((current) => [...current, ...staged].slice(0, 4))
    } catch (error) {
      if (alive.current)
        onError(error instanceof Error ? error.message : 'Could not upload this image.')
    } finally {
      if (alive.current) setUploading(false)
      if (input.current !== null) input.current.value = ''
      if (camera.current !== null) camera.current.value = ''
    }
  }
  const canSend =
    !disabled &&
    !busy &&
    !uploading &&
    (pending !== null || text.trim().length > 0 || attachments.length > 0)
  const stopInstead =
    running &&
    pending === null &&
    !text.trim() &&
    attachments.length === 0 &&
    app.session?.supports('session.interrupt') === true
  function stop(): void {
    setBusy(true)
    void app.session
      ?.send({ op: 'session.interrupt', sessionId })
      .then(onSent)
      .catch((error: unknown) =>
        onError(error instanceof Error ? error.message : 'Could not interrupt.'),
      )
      .finally(() => setBusy(false))
  }
  return (
    <div className="mobile-composer relative z-10 shrink-0 px-3 pt-1">
      {!disabled && checking && (
        <p role="status" className="mb-2 text-center text-xs text-fg-muted">
          Checking receipt…
        </p>
      )}
      <form
        className="dock-card shadow-[var(--ari-shadow-2)]"
        onSubmit={(event) => {
          event.preventDefault()
          tapFeedback()
          void submit(running ? 'queue' : 'send')
        }}
      >
        {attachments.length > 0 && (
          <div className="flex flex-wrap gap-1.5 px-2.5 pt-2.5">
            {attachments.map((item) => (
              <span
                key={item.id}
                className="flex min-h-9 max-w-full items-center gap-1 rounded-[12px] bg-surface-2 pl-3 text-[13px]"
              >
                <span className="truncate">{item.name}</span>
                <button
                  type="button"
                  className="flex size-9 items-center justify-center"
                  aria-label={`Remove ${item.name}`}
                  disabled={busy || pending !== null}
                  onClick={() =>
                    setAttachments((current) => current.filter((entry) => entry.id !== item.id))
                  }
                >
                  <X size={14} />
                </button>
              </span>
            ))}
          </div>
        )}
        <textarea
          ref={area}
          value={text}
          onChange={(event) => setText(event.target.value)}
          rows={1}
          // While an optimistic send is in flight the next message can be typed;
          // an unconfirmed one locks the field until its receipt is checked.
          disabled={optimistic ? pending !== null && !busy : busy || pending !== null}
          placeholder={listening ? 'Listening…' : placeholder}
          aria-label="Message the agent"
          className="block max-h-[168px] w-full resize-none bg-transparent px-4 pb-1 pt-3 text-[16px] leading-6 outline-none placeholder:text-fg-subtle"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          {app.session?.supports('attachments.stage') && (
            <>
              <input
                ref={input}
                type="file"
                accept="image/*"
                className="hidden"
                aria-label="Attach image"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file !== undefined) void upload(file)
                }}
              />
              <input
                ref={camera}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                aria-label="Take a photo"
                onChange={(event) => {
                  const file = event.target.files?.[0]
                  if (file !== undefined) void upload(file)
                }}
              />
              <button
                type="button"
                className="composer-button text-fg-muted"
                aria-label="Attach"
                aria-haspopup="dialog"
                disabled={
                  disabled || uploading || busy || pending !== null || attachments.length >= 4
                }
                onClick={() => setAttaching(true)}
              >
                {uploading ? (
                  <LoaderCircle size={18} className="animate-spin" />
                ) : (
                  <Plus size={21} strokeWidth={1.9} />
                )}
              </button>
            </>
          )}
          <div className="flex min-w-0 flex-1">{controls}</div>
          {running && text.trim() !== '' && app.session?.supports('session.steer') && (
            <button
              type="button"
              className="relative h-9 shrink-0 px-2 text-[14px] font-medium text-fg-muted after:absolute after:-inset-y-1 after:inset-x-0 disabled:opacity-40"
              disabled={!canSend || attachments.length > 0 || pending !== null}
              onClick={() => void submit('steer')}
            >
              Steer
            </button>
          )}
          {/* Beside Steer there is no room left, and the words are already typed. */}
          {dictation.supported && (listening || !running || text.trim() === '') && (
            <button
              type="button"
              className={`composer-button ${listening ? 'text-accent' : 'text-fg-muted'}`}
              aria-label={listening ? 'Stop dictating' : 'Dictate'}
              aria-pressed={listening}
              disabled={disabled || (busy && !optimistic) || pending !== null}
              onClick={dictation.toggle}
            >
              <Mic size={19} strokeWidth={1.9} className={listening ? 'status-pulse' : ''} />
            </button>
          )}
          <button
            type={stopInstead ? 'button' : 'submit'}
            className={
              pending !== null && !stopInstead
                ? 'ml-1 inline-flex h-10 shrink-0 items-center justify-center gap-2 rounded-full bg-accent px-3.5 text-[13px] font-medium text-fg-on-accent disabled:opacity-50'
                : `composer-button composer-send ${stopInstead ? 'composer-stop' : ''}`
            }
            disabled={stopInstead ? disabled || busy || uploading : !canSend}
            onClick={stopInstead ? stop : undefined}
            aria-label={
              stopInstead
                ? 'Stop'
                : pending !== null
                  ? 'Check submission receipt'
                  : running
                    ? 'Queue message'
                    : 'Send message'
            }
          >
            {busy ? (
              <LoaderCircle size={18} className="animate-spin" />
            ) : stopInstead ? (
              <Square size={13} fill="currentColor" />
            ) : pending === null ? (
              <ArrowUp size={20} strokeWidth={2.3} />
            ) : null}
            {pending !== null &&
              !stopInstead &&
              (busy ? (checking ? 'Checking…' : 'Submitting…') : 'Check receipt')}
          </button>
        </div>
      </form>
      {attaching && (
        <BottomSheet title="Attach" onClose={() => setAttaching(false)}>
          <ul className="pb-2">
            <li>
              <button
                type="button"
                className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                onClick={() => {
                  setAttaching(false)
                  camera.current?.click()
                }}
              >
                <Camera size={18} className="text-fg-muted" />
                Take a photo
              </button>
            </li>
            <li>
              <button
                type="button"
                className="flex min-h-14 w-full items-center gap-3 text-left text-[15px]"
                onClick={() => {
                  setAttaching(false)
                  input.current?.click()
                }}
              >
                <Images size={18} className="text-fg-muted" />
                Photo library
              </button>
            </li>
          </ul>
          <p className="pb-2 text-xs leading-relaxed text-fg-subtle">
            Large photos are resized on this phone before they are sent to your computer.
          </p>
        </BottomSheet>
      )}
      {receipt !== null && (
        <p role="status" className="mt-2 text-center text-[11px] text-fg-muted">
          {receipt}
        </p>
      )}
      {pending !== null && pending.attachmentIds.length > 0 && (
        <p className="mt-1 text-center text-[11px] text-fg-subtle">
          This receipt includes {pending.attachmentIds.length} staged images from this submission.
        </p>
      )}
    </div>
  )
}
