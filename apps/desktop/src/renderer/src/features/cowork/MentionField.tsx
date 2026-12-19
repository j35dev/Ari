import {
  useEffect,
  useId,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
  type RefObject,
} from 'react'
import { AriaMark } from '@ari/ui/aria-mark'
import { COWORK_TEXT_MAX, type CoworkSnapshot } from '@ari/contracts/cowork'
import { cx, menu } from '../../lib/recipes'
import { matchTargets, mentionQuery, mentionTargets, type MentionTarget } from './cowork-mentions'
import { AgentMark, MemberAvatar, onlineIds } from './cowork-parts'

/** A message field where `@` calls on people, their agents and Aria. */
export function MentionField({
  snapshot,
  value,
  onChange,
  onSubmit,
  picked,
  label,
  placeholder,
  rows = 1,
  disabled = false,
  menuSide = 'above',
  fieldRef,
}: {
  snapshot: CoworkSnapshot
  value: string
  onChange: (value: string) => void
  onSubmit: () => void
  /** Filled with what was chosen from the menu, to tell apart people who share a name. */
  picked: Map<string, string>
  label: string
  placeholder: string
  rows?: number
  disabled?: boolean
  menuSide?: 'above' | 'below'
  fieldRef?: RefObject<HTMLTextAreaElement | null>
}) {
  const own = useRef<HTMLTextAreaElement>(null)
  const ref = fieldRef ?? own
  const listId = useId()
  const [query, setQuery] = useState<{ start: number; query: string } | null>(null)
  const [active, setActive] = useState(0)
  const caret = useRef<number | null>(null)
  const { members, me } = snapshot
  const targets = useMemo(() => mentionTargets(members, me), [members, me])
  const matches = query ? matchTargets(targets, query.query) : []
  const open = matches.length > 0
  const online = onlineIds(snapshot.presence)

  // Grow with the text, up to a third of the window.
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    el.style.height = 'auto'
    el.style.height = `${String(Math.min(el.scrollHeight, window.innerHeight / 3))}px`
    if (caret.current !== null) {
      el.setSelectionRange(caret.current, caret.current)
      caret.current = null
    }
  }, [value, ref])

  useEffect(() => setActive(0), [query?.query])

  const look = (el: HTMLTextAreaElement) =>
    setQuery(
      el.selectionStart === el.selectionEnd ? mentionQuery(el.value, el.selectionStart) : null,
    )

  const pick = (target: MentionTarget) => {
    if (!query) return
    const end = query.start + 1 + query.query.length
    picked.set(target.token, target.id)
    const before = `${value.slice(0, query.start)}@${target.token} `
    caret.current = before.length
    onChange(before + value.slice(end).replace(/^ /, ''))
    setQuery(null)
    ref.current?.focus()
  }

  const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (open) {
      const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
      if (step !== 0) {
        event.preventDefault()
        setActive((index) => (index + step + matches.length) % matches.length)
        return
      }
      if (event.key === 'Enter' || event.key === 'Tab') {
        const target = matches[active]
        // A name already typed in full is done; Enter then sends.
        const complete = target?.token.toLowerCase() === query?.query.trim().toLowerCase()
        if (target && !(event.key === 'Enter' && complete)) {
          event.preventDefault()
          pick(target)
          return
        }
      }
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        setQuery(null)
        return
      }
    }
    if (event.key === 'Enter' && !event.shiftKey) {
      event.preventDefault()
      setQuery(null)
      onSubmit()
    }
  }

  return (
    <div className="relative">
      {open ? (
        <ul
          id={listId}
          role="listbox"
          aria-label="Mention"
          className={cx(
            menu,
            'ari-scroll absolute -left-2 z-popover max-h-64 w-72 overflow-y-auto',
            menuSide === 'above' ? 'bottom-full mb-4' : 'top-full mt-12',
          )}
        >
          {matches.map((target, index) => (
            <li
              key={target.id}
              id={`${listId}-${String(index)}`}
              role="option"
              aria-selected={index === active}
              // Keep the caret in the field.
              onMouseDown={(event) => {
                event.preventDefault()
                pick(target)
              }}
              onMouseMove={() => setActive(index)}
              className={cx(
                'flex h-9 cursor-default items-center gap-2.5 rounded-lg px-2 text-[13px]',
                index === active && 'bg-fg/[0.06]',
              )}
            >
              <span className="grid size-6 shrink-0 place-items-center">
                {target.kind === 'lead' ? (
                  <AriaMark size={18} />
                ) : target.kind === 'agent' ? (
                  <AgentMark owner={target.member ?? undefined} size={20} />
                ) : target.member ? (
                  <MemberAvatar
                    member={target.member}
                    size={20}
                    online={online.has(target.member.id)}
                  />
                ) : null}
              </span>
              <span className="min-w-0 truncate text-fg">{target.label}</span>
              <span className="ml-auto shrink-0 truncate text-[12px] text-fg-subtle">
                {target.hint}
              </span>
            </li>
          ))}
        </ul>
      ) : null}
      <textarea
        ref={ref}
        rows={rows}
        value={value}
        disabled={disabled}
        maxLength={COWORK_TEXT_MAX}
        onChange={(event) => {
          onChange(event.target.value)
          look(event.target)
        }}
        onKeyDown={onKeyDown}
        onClick={(event) => look(event.currentTarget)}
        onBlur={() => setQuery(null)}
        aria-label={label}
        aria-autocomplete="list"
        aria-controls={open ? listId : undefined}
        aria-activedescendant={open ? `${listId}-${String(active)}` : undefined}
        placeholder={placeholder}
        className="block max-h-[33vh] min-h-[40px] w-full resize-none bg-transparent text-[14px] text-fg outline-none placeholder:text-fg-subtle"
      />
    </div>
  )
}
