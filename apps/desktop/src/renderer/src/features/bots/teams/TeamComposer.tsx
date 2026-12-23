import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react'
import { AtSign } from 'lucide-react'
import type { Bot } from '@ari/contracts/bots'
import { cx, iconButton, menu, menuItem } from '../../../lib/recipes'
import { SpeechButton } from '../../composer/SpeechButton'
import { captureTextTarget } from '../../speech/target'
import { BotAvatar } from '@ari/ui/bot-avatar'
import {
  ChatAttachButton,
  ChatAttachmentPreview,
  useChatAttachments,
  type ChatFiles,
} from '../chat/chat-attachments'
import { ChatComposerAction } from '../chat/chat-parts'

const key = (name: string): string => name.replace(/\s+/g, '').toLowerCase()

/** The `@word` being typed at the caret, if there is one. */
export function mentionDraft(text: string, caret: number): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
  if (!match) return null
  const query = match[1] ?? ''
  return { start: caret - query.length - 1, query }
}

export function TeamComposer({
  placeholder,
  members,
  working,
  draft: given = null,
  onSend,
  onStop,
}: {
  placeholder: string
  members: readonly Bot[]
  /** Bots are answering: an empty composer offers Stop instead of Send. */
  working: boolean
  /** Text to put in the box, ready to finish or send; a new object puts it in again. */
  draft?: { text: string } | null
  /** Resolves false when the message was not sent; the draft then stays. */
  onSend: (text: string, files: ChatFiles) => Promise<boolean>
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [sending, setSending] = useState(false)
  const [speechStatus, setSpeechStatus] = useState<HTMLDivElement | null>(null)
  const [active, setActive] = useState(0)
  /** The draft position the picker was dismissed at; typing on reopens it. */
  const [dismissed, setDismissed] = useState<number | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const pendingCaret = useRef<number | null>(null)
  const listId = useId()
  const files = useChatAttachments()
  const ready = (text.trim() !== '' || files.count > 0) && !sending

  const draft = mentionDraft(text, caret)
  const matches =
    draft === null || dismissed === draft.start
      ? []
      : members.filter((bot) => key(bot.name).startsWith(key(draft.query)))
  const picking = draft !== null && matches.length > 0
  const chosen = Math.min(active, Math.max(0, matches.length - 1))

  useLayoutEffect(() => {
    const position = pendingCaret.current
    if (position === null) return
    pendingCaret.current = null
    input.current?.focus()
    input.current?.setSelectionRange(position, position)
  }, [text])

  useEffect(() => {
    if (given === null) return
    pendingCaret.current = given.text.length
    setText(given.text)
    setCaret(given.text.length)
    input.current?.focus()
  }, [given])

  const moveCaret = (next: string, position: number): void => {
    if (next === text) {
      input.current?.focus()
      input.current?.setSelectionRange(position, position)
    } else {
      // Set the selection after React updates the value, before typing resumes.
      pendingCaret.current = position
      setText(next)
    }
    setCaret(position)
    setActive(0)
    setDismissed(null)
  }

  const pick = (bot: Bot): void => {
    if (!draft) return
    const before = text.slice(0, draft.start)
    const after = text.slice(caret).replace(/^\s/, '')
    const inserted = `@${bot.name} `
    moveCaret(`${before}${inserted}${after}`, before.length + inserted.length)
  }

  const mention = (): void => {
    const element = input.current
    if (!element) return
    const position = element.selectionStart
    if (mentionDraft(text, position)) {
      moveCaret(text, position)
      return
    }
    const before = text.slice(0, position)
    const inserted = before && !/\s$/.test(before) ? ' @' : '@'
    moveCaret(`${before}${inserted}${text.slice(element.selectionEnd)}`, position + inserted.length)
  }

  const submit = (): void => {
    if (!ready) return
    const draft = { text: text.trim(), files: files.draft }
    setSending(true)
    setText('')
    input.current?.focus()
    setCaret(0)
    const finish = (sent: boolean): void => {
      setSending(false)
      if (sent) files.removeSent(draft.files)
      else setText((current) => current || draft.text)
    }
    void onSend(draft.text, draft.files).then(finish, () => finish(false))
  }

  const stopping = working && !ready
  return (
    <div
      className="bot-chat-composer"
      data-file-drop={files.dragging ? '' : undefined}
      {...files.events}
    >
      <ChatAttachmentPreview files={files} />
      <div className="bot-chat-dictation" ref={setSpeechStatus} />
      {picking ? (
        <ul
          role="listbox"
          id={listId}
          aria-label="Mention a bot"
          className={cx(menu, 'bot-chat-mentions')}
        >
          {matches.map((bot, index) => (
            <li key={bot.id} role="presentation">
              <button
                type="button"
                role="option"
                id={`${listId}-${index}`}
                aria-selected={index === chosen}
                // The textarea keeps focus, so typing carries on after a pick.
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => pick(bot)}
                onMouseEnter={() => setActive(index)}
                className={cx(menuItem, index === chosen && 'bg-fg/6 text-fg')}
              >
                <BotAvatar look={bot.look} size={18} />
                <span className="truncate">{bot.name}</span>
                {bot.role ? (
                  <span className="ml-auto max-w-28 truncate text-xs text-fg-subtle">
                    {bot.role}
                  </span>
                ) : null}
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      <div className="bot-chat-composer-row">
        <div className="bot-chat-composer-tools">
          <ChatAttachButton files={files} />
          <button
            type="button"
            aria-label="Mention a bot"
            title="Mention a bot"
            aria-expanded={picking}
            aria-haspopup="listbox"
            disabled={members.length === 0}
            onClick={mention}
            className={iconButton}
          >
            <AtSign size={16} strokeWidth={1.7} aria-hidden />
          </button>
        </div>
        <textarea
          ref={input}
          rows={1}
          value={text}
          aria-label={placeholder}
          aria-autocomplete="list"
          aria-controls={picking ? listId : undefined}
          aria-activedescendant={picking ? `${listId}-${chosen}` : undefined}
          placeholder={placeholder}
          onChange={(event) => {
            setText(event.target.value)
            setCaret(event.target.selectionStart)
            setActive(0)
            setDismissed(null)
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            if (event.nativeEvent.isComposing) return
            if (picking) {
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                event.preventDefault()
                const step = event.key === 'ArrowDown' ? 1 : -1
                setActive((chosen + step + matches.length) % matches.length)
                return
              }
              if (event.key === 'Enter' || event.key === 'Tab') {
                event.preventDefault()
                const bot = matches[chosen]
                if (bot) pick(bot)
                return
              }
              if (event.key === 'Escape') {
                event.preventDefault()
                setDismissed(draft.start)
                return
              }
            }
            if (event.key === 'Enter' && !event.shiftKey) {
              event.preventDefault()
              submit()
            }
          }}
          className="ari-scroll bot-chat-input"
        />
        <div className="bot-chat-composer-tools">
          <SpeechButton
            statusSlot={speechStatus}
            captureTarget={(onLost) => {
              input.current?.focus()
              return captureTextTarget(input.current, onLost)
            }}
          />
          <ChatComposerAction stopping={stopping} ready={ready} onSend={submit} onStop={onStop} />
        </div>
      </div>
    </div>
  )
}
