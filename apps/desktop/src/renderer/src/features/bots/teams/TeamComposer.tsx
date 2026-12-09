import { useLayoutEffect, useRef, useState } from 'react'
import { ArrowUp, Square } from 'lucide-react'
import type { Bot } from '@ari/contracts/bots'
import { cx, menu, menuItem } from '../../../lib/recipes'
import { roundButton } from '../../composer/round-button'
import { SpeechButton } from '../../composer/SpeechButton'
import { captureTextTarget } from '../../speech/target'
import { BotAvatar } from '../BotAvatar'

const MAX_HEIGHT = 132

const key = (name: string): string => name.replace(/\s+/g, '').toLowerCase()

/** The `@word` being typed at the caret, if there is one. */
export function mentionDraft(text: string, caret: number): { start: number; query: string } | null {
  const match = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))
  if (!match) return null
  const query = match[1] ?? ''
  return { start: caret - query.length - 1, query }
}

/**
 * The team's composer: the bot chat's one-line pill, plus a picker that opens
 * on `@` to name a member. A message that names nobody goes to the lead.
 */
export function TeamComposer({
  placeholder,
  members,
  working,
  onSend,
  onStop,
}: {
  placeholder: string
  members: readonly Bot[]
  /** Bots are answering: an empty composer offers Stop instead of Send. */
  working: boolean
  /** Resolves false when the message was not sent; the draft then stays. */
  onSend: (text: string) => Promise<boolean>
  onStop: () => void
}) {
  const [text, setText] = useState('')
  const [caret, setCaret] = useState(0)
  const [sending, setSending] = useState(false)
  const [active, setActive] = useState(0)
  /** The draft position the picker was dismissed at; typing on reopens it. */
  const [dismissed, setDismissed] = useState<number | null>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const ready = text.trim() !== '' && !sending

  // One line until the message needs more; then it grows to a few.
  useLayoutEffect(() => {
    const element = input.current
    if (!element) return
    element.style.height = 'auto'
    element.style.height = `${Math.min(element.scrollHeight, MAX_HEIGHT)}px`
  }, [text])

  const draft = mentionDraft(text, caret)
  const matches =
    draft === null || dismissed === draft.start
      ? []
      : members.filter((bot) => key(bot.name).startsWith(key(draft.query)))
  const picking = draft !== null && matches.length > 0
  const chosen = Math.min(active, Math.max(0, matches.length - 1))

  const pick = (bot: Bot): void => {
    if (!draft) return
    const before = text.slice(0, draft.start)
    const after = text.slice(caret).replace(/^\s/, '')
    const inserted = `@${bot.name} `
    const next = `${before}${inserted}${after}`
    const position = before.length + inserted.length
    setText(next)
    setCaret(position)
    setActive(0)
    // The caret is placed once React has written the new value.
    requestAnimationFrame(() => {
      input.current?.focus()
      input.current?.setSelectionRange(position, position)
    })
  }

  const submit = (): void => {
    if (!ready) return
    const sent = text.trim()
    setSending(true)
    setText('')
    setCaret(0)
    void onSend(sent).then((ok) => {
      setSending(false)
      if (!ok) setText((current) => current || sent)
    })
  }

  const stopping = working && !ready
  return (
    <div className="relative flex flex-col gap-2">
      {picking ? (
        <ul
          role="listbox"
          aria-label="Mention a bot"
          className={cx(menu, 'absolute bottom-full left-2 z-10 mb-2 w-60')}
        >
          {matches.map((bot, index) => (
            <li key={bot.id} role="presentation">
              <button
                type="button"
                role="option"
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
      <div className="flex min-h-[52px] items-end gap-1 rounded-[26px] border border-border-strong bg-surface-1 py-2 pl-4 pr-2.5 shadow-2 focus-within:ring-2 focus-within:ring-accent-ring">
        <textarea
          ref={input}
          rows={1}
          value={text}
          aria-label={placeholder}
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
          className="ari-scroll my-1 min-w-0 flex-1 resize-none bg-transparent text-[15px] leading-6 text-fg placeholder:text-fg-subtle focus:outline-none"
        />
        <span className="mb-0.5 flex items-center">
          <SpeechButton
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
            title="Stop the bots"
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
