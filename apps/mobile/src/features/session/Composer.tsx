import { useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from 'react'
import { ArrowUp, Camera, Images, LoaderCircle, Mic, Plus, Square, X } from 'lucide-react'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { useApp } from '../../lib/app-state'
import { keepPicked } from '../../lib/chat-pictures'
import { readDraft, writeDraft } from '../../lib/draft'
import { returnToDraft, type Before, type Outbox } from '../../lib/outbox'
import { BottomSheet } from '../../components/ui'
import { fitImage, toBase64 } from '../../lib/image-fit'
import { useDictation } from '../../lib/use-dictation'
import { tapFeedback } from '../../lib/attention-signals'

/** One draft, and what goes with it. Where a message is once it has left is the outbox's business. */
export function Composer({
  sessionId,
  status,
  controls,
  disabled,
  placeholder = 'Message',
  prefill,
  onSent,
  onError,
  outbox,
  before,
  above,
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
  outbox: Outbox
  /** What the chat holds as a message leaves. */
  before: () => Before
  /** Drawn on the card, over the field. */
  above?: ReactNode
}): ReactNode {
  const app = useApp()
  const deviceId = app.session?.deviceId ?? null
  const [text, setText] = useState(() => readDraft(app.origin, sessionId, deviceId))
  const travelling = useSyncExternalStore(outbox.watch, outbox.travelling)
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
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
    const { session } = app
    if (session === null || !canSend) return
    const letter = { text: text.trim(), mode, attachmentIds: attachments.map((item) => item.id) }
    const kept = { text, attachments }
    dictation.finish()
    // The words move into the conversation now, not after the round trip.
    setText('')
    setAttachments([])
    const sent = await outbox.send(session, letter, before())
    if (sent.is === 'open') return
    if (sent.is === 'accepted') {
      if (alive.current)
        await onSent().catch((error: unknown) =>
          console.warn('Sent, but the conversation could not refresh', error),
        )
      return
    }
    // Turned away: the words go back where they can be changed and sent again.
    if (!alive.current) {
      returnToDraft(app.origin, deviceId, sessionId, kept.text)
      return
    }
    setText((typed) => (typed.trim() ? `${kept.text}\n${typed}` : kept.text))
    setAttachments((added) => [...kept.attachments, ...added].slice(0, 4))
    onError(
      sent.is === 'unkept'
        ? 'This phone is out of space, so your message was not sent. Free some, then send it again.'
        : sent.reason,
    )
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
      const picture = new File([new Uint8Array(image.bytes)], image.name, { type: image.mimeType })
      for (const item of staged) keepPicked(item.id, picture)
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
    !travelling &&
    (text.trim().length > 0 || attachments.length > 0)
  const stopInstead =
    running &&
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
      <form
        className="dock-card shadow-[var(--ari-shadow-2)]"
        onSubmit={(event) => {
          event.preventDefault()
          tapFeedback()
          void submit(running ? 'queue' : 'send')
        }}
      >
        {above}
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
                disabled={disabled || uploading || busy || attachments.length >= 4}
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
              className="relative h-9 shrink-0 px-2 max-[359px]:px-1 text-[14px] font-medium text-fg-muted after:absolute after:-inset-y-1 after:inset-x-0 disabled:opacity-40"
              disabled={!canSend || attachments.length > 0}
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
              disabled={disabled}
              onClick={dictation.toggle}
            >
              <Mic size={19} strokeWidth={1.9} className={listening ? 'status-pulse' : ''} />
            </button>
          )}
          <button
            type={stopInstead ? 'button' : 'submit'}
            className={`composer-button composer-send ${stopInstead ? 'composer-stop' : ''}`}
            disabled={stopInstead ? disabled || busy || uploading : !canSend}
            onClick={stopInstead ? stop : undefined}
            aria-label={
              stopInstead ? 'Stop' : running ? 'Queue message' : 'Send message'
            }
          >
            {busy ? (
              <LoaderCircle size={18} className="animate-spin" />
            ) : stopInstead ? (
              <Square size={13} fill="currentColor" />
            ) : (
              <ArrowUp size={20} strokeWidth={2.3} />
            )}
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
    </div>
  )
}
