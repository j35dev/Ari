import { useEffect, useRef } from 'react'
import { ChevronDown, ChevronUp, Search, X } from 'lucide-react'
import { cx, rowAction } from '../../lib/recipes'

/** The find field shared by the transcript and the terminal. */
export function FindBar({
  label,
  query,
  /** "2 of 9", or "No matches"; empty while nothing has been searched. */
  status,
  matched,
  /** Bumped each time the shortcut fires, so an open bar refocuses. */
  focusRequest,
  onQueryChange,
  onStep,
  onClose,
}: {
  label: string
  query: string
  status: string
  matched: boolean
  focusRequest: number
  onQueryChange: (query: string) => void
  onStep: (direction: 1 | -1) => void
  onClose: () => void
}) {
  const inputRef = useRef<HTMLInputElement>(null)
  useEffect(() => {
    inputRef.current?.focus()
    inputRef.current?.select()
  }, [focusRequest])

  return (
    <div
      role="search"
      aria-label={label}
      onKeyDown={(event) => {
        if (event.nativeEvent.isComposing) return
        if (event.key === 'Escape') onClose()
        else if (event.key === 'Enter' && event.target === inputRef.current)
          onStep(event.shiftKey ? -1 : 1)
        else return
        // Escape also stops a running turn, and Enter must not reach the terminal.
        event.preventDefault()
        event.stopPropagation()
      }}
      className="absolute right-4 top-2 z-pane-chrome flex h-9 w-72 max-w-[calc(100%-2rem)] items-center gap-1 rounded-lg border border-border-strong bg-surface-1 pl-2.5 pr-1.5 shadow-2"
    >
      <Search size={13} aria-hidden className="shrink-0 text-fg-subtle" />
      <input
        ref={inputRef}
        value={query}
        aria-label={label}
        placeholder={label}
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
        onChange={(event) => onQueryChange(event.target.value)}
        className="h-full min-w-0 flex-1 bg-transparent px-1 text-[13px] text-fg outline-none placeholder:text-fg-subtle"
      />
      <span
        role="status"
        className="shrink-0 whitespace-nowrap px-1 text-xs tabular-nums text-fg-subtle"
      >
        {status}
      </span>
      <button
        type="button"
        aria-label="Previous match"
        disabled={!matched}
        onClick={() => onStep(-1)}
        className={cx(rowAction, 'disabled:opacity-40')}
      >
        <ChevronUp size={14} aria-hidden />
      </button>
      <button
        type="button"
        aria-label="Next match"
        disabled={!matched}
        onClick={() => onStep(1)}
        className={cx(rowAction, 'disabled:opacity-40')}
      >
        <ChevronDown size={14} aria-hidden />
      </button>
      <button type="button" aria-label="Close find" onClick={onClose} className={rowAction}>
        <X size={14} aria-hidden />
      </button>
    </div>
  )
}
