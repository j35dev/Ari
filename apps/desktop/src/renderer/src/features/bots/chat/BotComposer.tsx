import { useEffect, useRef, useState } from 'react'
import { SpeechButton } from '../../composer/SpeechButton'
import { captureTextTarget } from '../../speech/target'
import {
  ChatAttachButton,
  ChatAttachmentPreview,
  useChatAttachments,
  type ChatFiles,
} from './chat-attachments'
import { ChatComposerAction } from './chat-parts'

export function BotComposer({
  placeholder,
  running,
  disabled = false,
  draft = null,
  onSend,
  onStop,
}: {
  placeholder: string
  running: boolean
  disabled?: boolean
  /**
   * Text to put in the box, ready to finish or send; a new object puts it in
   * again. `add` keeps what is already typed, below it.
   */
  draft?: { text: string; add?: boolean } | null
  /** Resolves false when the message was not sent; the draft then stays. */
  onSend: (text: string, files: ChatFiles) => Promise<boolean>
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [speechStatus, setSpeechStatus] = useState<HTMLDivElement | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const files = useChatAttachments(disabled)
  useEffect(() => {
    if (draft === null) return
    setText((typed) => (draft.add && typed.trim() ? `${draft.text}\n\n${typed}` : draft.text))
    const node = input.current
    if (node === null) return
    node.focus()
    requestAnimationFrame(() => node.setSelectionRange(node.value.length, node.value.length))
  }, [draft])
  const ready = (text.trim() !== '' || files.count > 0) && !sending && !disabled

  const submit = (): void => {
    if (!ready) return
    const outgoing = { text: text.trim(), files: files.draft }
    setSending(true)
    setText('')
    input.current?.focus()
    const finish = (sent: boolean): void => {
      setSending(false)
      if (sent) files.removeSent(outgoing.files)
      else setText((current) => current || outgoing.text)
    }
    void onSend(outgoing.text, outgoing.files).then(finish, () => finish(false))
  }

  return (
    <div
      className="bot-chat-composer"
      data-file-drop={files.dragging ? '' : undefined}
      {...files.events}
    >
      <ChatAttachmentPreview files={files} />
      <div className="bot-chat-dictation" ref={setSpeechStatus} />
      <div className="bot-chat-composer-row">
        <div className="bot-chat-composer-tools">
          <ChatAttachButton files={files} disabled={disabled} />
        </div>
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
          className="ari-scroll bot-chat-input"
        />
        <div className="bot-chat-composer-tools">
          <SpeechButton
            statusSlot={speechStatus}
            disabled={disabled}
            captureTarget={(onLost) => {
              input.current?.focus()
              return captureTextTarget(input.current, onLost)
            }}
          />
          <ChatComposerAction
            stopping={running && !ready}
            ready={ready}
            onSend={submit}
            onStop={onStop}
          />
          {/* Sending never takes the place of stopping. */}
          {running && ready ? (
            <ChatComposerAction stopping secondary ready={false} onSend={submit} onStop={onStop} />
          ) : null}
        </div>
      </div>
    </div>
  )
}
