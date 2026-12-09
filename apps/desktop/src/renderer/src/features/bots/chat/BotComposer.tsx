import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Plus, Square } from 'lucide-react'
import { iconButton } from '../../../lib/recipes'
import { AttachmentStrip } from '../../composer/AttachmentStrip'
import { roundButton } from '../../composer/round-button'
import { SpeechButton } from '../../composer/SpeechButton'
import { MAX_IMAGE_BYTES, MAX_IMAGES } from '../../composer/useImageAttachments'
import { captureTextTarget } from '../../speech/target'

const MAX_HEIGHT = 132

/**
 * The messaging composer: one line in a pill, with attach, dictation and
 * send. There is no model, effort or permission picker here; the brain
 * belongs to the bot and is changed on its profile.
 */
export function BotComposer({
  placeholder,
  running,
  disabled = false,
  onSend,
  onStop,
}: {
  placeholder: string
  running: boolean
  disabled?: boolean
  /** Resolves false when the message was not sent; the draft then stays. */
  onSend: (text: string, images: File[]) => Promise<boolean>
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [images, setImages] = useState<File[]>([])
  const [sending, setSending] = useState(false)
  const input = useRef<HTMLTextAreaElement>(null)
  const picker = useRef<HTMLInputElement>(null)
  const ready = (text.trim() !== '' || images.length > 0) && !sending && !disabled

  // One line until the message needs more; then it grows to a few.
  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  const submit = (): void => {
    if (!ready) return
    const draft = { text: text.trim(), images }
    setSending(true)
    setText('')
    setImages([])
    void onSend(draft.text, draft.images).then((sent) => {
      setSending(false)
      if (sent) return
      setText((current) => current || draft.text)
      setImages((current) => (current.length > 0 ? current : draft.images))
    })
  }

  const stopping = running && !ready
  return (
    <div className="flex flex-col gap-2">
      <AttachmentStrip
        images={images}
        onRemove={(index) => setImages((current) => current.filter((_, at) => at !== index))}
      />
      <div className="flex min-h-[52px] items-end gap-1 rounded-[26px] border border-border-strong bg-surface-1 py-2 pl-2 pr-2.5 shadow-2 focus-within:ring-2 focus-within:ring-accent-ring">
        <input
          ref={picker}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={(event) => {
            const picked = [...(event.target.files ?? [])].filter(
              (file) => file.type.startsWith('image/') && file.size <= MAX_IMAGE_BYTES,
            )
            setImages((current) => [...current, ...picked].slice(0, MAX_IMAGES))
            event.target.value = ''
          }}
        />
        <button
          type="button"
          aria-label="Attach an image"
          title="Attach an image"
          disabled={disabled || images.length >= MAX_IMAGES}
          onClick={() => picker.current?.click()}
          className={`${iconButton} mb-0.5 rounded-full`}
        >
          <Plus size={16} strokeWidth={1.7} aria-hidden />
        </button>
        <textarea
          ref={input}
          rows={1}
          value={text}
          disabled={disabled}
          aria-label={placeholder}
          placeholder={placeholder}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              submit()
            }
          }}
          className="ari-scroll my-1 min-w-0 flex-1 resize-none bg-transparent pl-1 text-[15px] leading-6 text-fg placeholder:text-fg-subtle focus:outline-none"
        />
        <span className="mb-0.5 flex items-center">
          <SpeechButton
            disabled={disabled}
            captureTarget={() => {
              input.current?.focus()
              return captureTextTarget(input.current)
            }}
          />
        </span>
        {stopping ? (
          <button
            type="button"
            aria-label="Stop"
            title="Stop"
            onClick={onStop}
            className={roundButton('ink')}
          >
            <Square size={11} fill="currentColor" strokeWidth={0} aria-hidden />
          </button>
        ) : (
          <button
            type="button"
            aria-label="Send"
            title="Send"
            disabled={!ready}
            onClick={submit}
            className={roundButton(ready ? 'ink' : 'idle')}
          >
            <ArrowUp size={16} strokeWidth={2} aria-hidden />
          </button>
        )}
      </div>
    </div>
  )
}
