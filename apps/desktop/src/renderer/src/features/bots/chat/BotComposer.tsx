import { useRef, useState } from 'react'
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
  onSend,
  onStop,
}: {
  placeholder: string
  running: boolean
  disabled?: boolean
  /** Resolves false when the message was not sent; the draft then stays. */
  onSend: (text: string, files: ChatFiles) => Promise<boolean>
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [speechStatus, setSpeechStatus] = useState<HTMLDivElement | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const files = useChatAttachments(disabled)
  const ready = (text.trim() !== '' || files.count > 0) && !sending && !disabled

  const submit = (): void => {
    if (!ready) return
    const draft = { text: text.trim(), files: files.draft }
    setSending(true)
    setText('')
    input.current?.focus()
    const finish = (sent: boolean): void => {
      setSending(false)
      if (sent) files.removeSent(draft.files)
      else setText((current) => current || draft.text)
    }
    void onSend(draft.text, draft.files).then(finish, () => finish(false))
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
            captureTarget={() => {
              input.current?.focus()
              return captureTextTarget(input.current)
            }}
          />
          <ChatComposerAction
            stopping={running && !ready}
            ready={ready}
            onSend={submit}
            onStop={onStop}
          />
        </div>
      </div>
    </div>
  )
}
