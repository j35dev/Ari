import { useEffect, useRef, useState, type ReactNode, type Ref } from 'react'
import { Search, SmilePlus } from 'lucide-react'
import { projectLabel, projectNameWith } from '@ari/contracts/project'
import { cx, quietButton } from '../../lib/recipes'
import { EMOJI, searchEmoji } from './emoji-set'
import { PopupRule } from './ProjectPopup'

export interface ProjectNaming {
  emoji: string | null
  /** The name without its emoji, exactly as typed. */
  text: string
}

export function namingOf(name: string): ProjectNaming {
  const { emoji, label } = projectLabel(name)
  return { emoji, text: label }
}

/** The name to save, or null while there is only an emoji or nothing at all. */
export function nameOf({ emoji, text }: ProjectNaming): string | null {
  return text.trim() === '' ? null : projectNameWith(emoji, text)
}

/** An emoji typed or pasted at the front of the name becomes the project's. */
function takeEmoji(naming: ProjectNaming, text: string): ProjectNaming {
  if (naming.emoji !== null) return { ...naming, text }
  // The mark stands in for a name not typed yet, so a lone emoji still counts.
  const { emoji, label } = projectLabel(`${text.trimStart()}·`)
  return emoji ? { emoji, text: label.slice(0, -1).trimEnd() } : { ...naming, text }
}

/** A project's name, with the button that gives it an emoji in front. */
export function ProjectNameField({
  value,
  onChange,
  inputRef,
  picking,
  onPicking,
  invalid = false,
  maxLength = 100,
  placeholder = 'Name your project',
  trailing,
}: {
  value: ProjectNaming
  onChange: (value: ProjectNaming) => void
  inputRef: Ref<HTMLInputElement>
  /** Whether the emoji list is open under the field. */
  picking: boolean
  onPicking: (open: boolean) => void
  invalid?: boolean
  maxLength?: number
  placeholder?: string
  trailing?: ReactNode
}) {
  return (
    <div className="flex h-10 items-center gap-1.5 pe-2.5 ps-1">
      <button
        type="button"
        aria-label={value.emoji ? 'Change the emoji' : 'Add an emoji'}
        aria-expanded={picking}
        title={value.emoji ? 'Change the emoji' : 'Add an emoji'}
        onClick={() => onPicking(!picking)}
        className={cx(
          'grid size-8 shrink-0 place-items-center rounded-lg text-fg-subtle transition-colors hover:bg-fg/6 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
          picking && 'bg-fg/9 text-fg',
        )}
      >
        {value.emoji ? (
          <span aria-hidden className="text-[18px] leading-none">
            {value.emoji}
          </span>
        ) : (
          <SmilePlus size={17} strokeWidth={1.7} aria-hidden />
        )}
      </button>
      <input
        ref={inputRef}
        type="text"
        aria-label="Project name"
        aria-invalid={invalid || undefined}
        value={value.text}
        maxLength={maxLength}
        placeholder={placeholder}
        spellCheck={false}
        autoComplete="off"
        onFocus={() => onPicking(false)}
        onChange={(event) => onChange(takeEmoji(value, event.target.value))}
        onKeyDown={(event) => {
          // Backspace at the very front takes the emoji off, as it would in text.
          const field = event.currentTarget
          if (event.key !== 'Backspace' || value.emoji === null) return
          if (field.selectionStart !== 0 || field.selectionEnd !== 0) return
          event.preventDefault()
          onChange({ ...value, emoji: null })
        }}
        className="h-full min-w-0 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-fg-subtle"
      />
      {trailing}
    </div>
  )
}

const COLUMNS = 10

/**
 * The emoji to choose from. It takes the place of what is under the name rather
 * than opening on top of it, so there is only ever one popup.
 */
export function EmojiPanel({
  current,
  onPick,
  onClose,
}: {
  current: string | null
  /** Null takes the emoji off. */
  onPick: (emoji: string | null) => void
  onClose: () => void
}) {
  const [query, setQuery] = useState('')
  const [active, setActive] = useState(() =>
    Math.max(
      0,
      EMOJI.findIndex((choice) => choice.emoji === current),
    ),
  )
  const inputRef = useRef<HTMLInputElement>(null)
  const gridRef = useRef<HTMLDivElement>(null)
  const choices = searchEmoji(query)

  useEffect(() => inputRef.current?.focus(), [])
  useEffect(() => {
    gridRef.current?.children[active]?.scrollIntoView?.({ block: 'nearest' })
  }, [active])

  const move = (step: number): void =>
    setActive((index) => {
      const next = index + step
      return next < 0 || next >= choices.length ? index : next
    })

  return (
    <div
      className="flex min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        }
      }}
    >
      <div className="flex h-9 shrink-0 items-center gap-2.5 px-2.5">
        <Search size={14} strokeWidth={1.75} aria-hidden className="shrink-0 text-fg-subtle" />
        <input
          ref={inputRef}
          type="text"
          role="combobox"
          aria-label="Search emoji"
          aria-expanded
          aria-controls="ari-emoji-grid"
          aria-activedescendant={choices[active] ? `ari-emoji-${String(active)}` : undefined}
          value={query}
          placeholder="Search emoji"
          spellCheck={false}
          autoComplete="off"
          onChange={(event) => {
            setQuery(event.target.value)
            setActive(0)
          }}
          onKeyDown={(event) => {
            const step = {
              ArrowRight: 1,
              ArrowLeft: -1,
              ArrowDown: COLUMNS,
              ArrowUp: -COLUMNS,
            }[event.key]
            if (step !== undefined) {
              event.preventDefault()
              move(step)
            } else if (event.key === 'Enter') {
              event.preventDefault()
              const choice = choices[active]
              if (choice) onPick(choice.emoji)
            }
          }}
          className="h-full min-w-0 flex-1 bg-transparent text-[13px] text-fg outline-none placeholder:text-fg-subtle"
        />
        {current ? (
          <button type="button" onClick={() => onPick(null)} className={quietButton}>
            Remove
          </button>
        ) : null}
      </div>
      <PopupRule />
      {choices.length === 0 ? (
        <p className="px-6 py-8 text-center text-[13px] text-fg-subtle">
          No emoji for “{query.trim()}”. You can also type one into the name.
        </p>
      ) : (
        <div
          ref={gridRef}
          id="ari-emoji-grid"
          role="listbox"
          aria-label="Emoji"
          className="ari-scroll grid max-h-[252px] min-h-0 auto-rows-[36px] overflow-y-auto"
          style={{ gridTemplateColumns: `repeat(${String(COLUMNS)}, minmax(0, 1fr))` }}
        >
          {choices.map((choice, index) => (
            <button
              key={choice.emoji}
              id={`ari-emoji-${String(index)}`}
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={index === active}
              aria-label={choice.words.split(' ')[0]}
              onMouseMove={(event) => {
                if (event.movementX === 0 && event.movementY === 0) return
                setActive(index)
              }}
              // Keeps the caret in the search field, where the arrow keys are read.
              onMouseDown={(event) => event.preventDefault()}
              onClick={() => onPick(choice.emoji)}
              className={cx(
                'grid place-items-center rounded-lg text-[20px] leading-none',
                index === active && 'bg-fg/9',
              )}
            >
              {choice.emoji}
            </button>
          ))}
        </div>
      )}
    </div>
  )
}
