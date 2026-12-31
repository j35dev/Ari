import {
  memo,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from 'react'
import { ArrowUp, LoaderCircle, Mic, Square } from 'lucide-react'
import type { AttachmentRef } from '@ari/contracts/attachments'
import { useApp } from '../../lib/app-state'
import { pickedPicture } from '../../lib/chat-pictures'
import { readDraft, writeDraft } from '../../lib/draft'
import { returnToDraft, type Before, type Outbox } from '../../lib/outbox'
import { AttachButton, AttachedPictures } from '../../components/Attach'
import { GrowingField } from '../../components/GrowingField'
import { heldPictures, holdPictures } from '../../lib/new-pictures'
import { fitPicture, MOST_PICTURES, stagePicture } from '../../lib/stage-picture'
import { useDictation } from '../../lib/use-dictation'
import { tapFeedback } from '../../lib/attention-signals'

/**
 * One draft, and what goes with it. Where a message is once it has left is the
 * outbox's business. Drawn again only when its own props change: a reply being
 * written behind it must not compete with typing.
 */
export const Composer = memo(function Composer({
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
}: {
  sessionId: string
  status: string
  /** The model, effort and permission chips for this session. */
  controls: ReactNode
  disabled: boolean
  placeholder?: string
  /**
   * Words to put in the field for the user to send; a new `nonce` applies them
   * again. `add` keeps what is already typed, below them.
   */
  prefill?: { text: string; nonce: number; add?: boolean }
  onSent: () => Promise<void>
  onError: (error: string) => void
  outbox: Outbox
  /** What the chat holds as a message leaves. */
  before: () => Before
}): ReactNode {
  const app = useApp()
  const deviceId = app.session?.deviceId ?? null
  const [text, setText] = useState(() => readDraft(app.origin, sessionId, deviceId))
  const travelling = useSyncExternalStore(outbox.watch, outbox.travelling)
  const [attachments, setAttachments] = useState<AttachmentRef[]>([])
  const [busy, setBusy] = useState(false)
  const [uploading, setUploading] = useState(false)
  const dictation = useDictation({ text, onText: setText, onError })
  const { listening } = dictation
  const area = useRef<HTMLTextAreaElement>(null)
  useEffect(() => {
    if (prefill === undefined) return
    const { text: words, add } = prefill
    setText((typed) => (add && typed.trim() ? `${words}\n${typed}` : words))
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
  async function submit(): Promise<void> {
    const { session } = app
    if (session === null || !canSend) return
    const letter = {
      text: text.trim(),
      mode: running ? ('queue' as const) : ('send' as const),
      attachmentIds: attachments.map((item) => item.id),
    }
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
    setAttachments((added) => [...kept.attachments, ...added].slice(0, MOST_PICTURES))
    onError(
      sent.is === 'unkept'
        ? 'This phone is out of space, so your message was not sent. Free some, then send it again.'
        : sent.reason,
    )
  }
  async function upload(files: readonly File[]): Promise<void> {
    const session = app.session
    if (session === null || disabled) return
    setUploading(true)
    try {
      for (const file of files) {
        const staged = await stagePicture(session, sessionId, await fitPicture(file))
        if (!alive.current) return
        setAttachments((current) => [...current, ...staged].slice(0, MOST_PICTURES))
      }
    } catch (error) {
      if (alive.current)
        onError(error instanceof Error ? error.message : 'Could not upload this image.')
    } finally {
      if (alive.current) setUploading(false)
    }
  }
  // Pictures that could not go with a new chat's first words wait here with them.
  const takeHeld = useEffectEvent((): void => {
    const files = heldPictures(app.origin, deviceId, sessionId)
    if (files.length === 0) return
    holdPictures(app.origin, deviceId, sessionId, [])
    void upload(files)
  })
  useEffect(() => {
    if (!disabled) takeHeld()
  }, [disabled])
  const canSend =
    !disabled &&
    !busy &&
    !uploading &&
    !travelling &&
    (text.trim().length > 0 || attachments.length > 0)
  const canStop = running && app.session?.supports('session.interrupt') === true
  const drafted = text.trim() !== '' || attachments.length > 0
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
          void submit()
        }}
      >
        <AttachedPictures
          items={attachments.map(({ id, name }) => ({ key: id, name, file: pickedPicture(id) }))}
          onRemove={(id) => setAttachments((current) => current.filter((item) => item.id !== id))}
        />
        <GrowingField
          ref={area}
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder={listening ? 'Listening…' : placeholder}
          aria-label="Message the agent"
          className="max-h-[168px]"
        />
        <div className="flex items-center gap-1 px-2 pb-2">
          {app.session?.supports('attachments.stage') && (
            <AttachButton
              busy={uploading}
              disabled={disabled || busy || attachments.length >= MOST_PICTURES}
              onFiles={(files) => void upload(files.slice(0, MOST_PICTURES - attachments.length))}
            />
          )}
          <div className="flex min-w-0 flex-1">{controls}</div>
          {/* Beside Stop and Send there is no room left, and the words are already typed. */}
          {dictation.supported && (listening || !running || !drafted) && (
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
          {canStop && (
            <button
              type="button"
              className={`composer-button composer-stop ${drafted ? '' : 'composer-send'}`}
              disabled={disabled || busy || uploading}
              onClick={stop}
              aria-label="Stop"
            >
              {busy ? (
                <LoaderCircle size={18} className="animate-spin" />
              ) : (
                <Square size={13} fill="currentColor" />
              )}
            </button>
          )}
          {(!canStop || drafted) && (
            <button
              type="submit"
              className="composer-button composer-send"
              disabled={!canSend}
              aria-label="Send message"
            >
              <ArrowUp size={20} strokeWidth={2.3} />
            </button>
          )}
        </div>
      </form>
    </div>
  )
})
