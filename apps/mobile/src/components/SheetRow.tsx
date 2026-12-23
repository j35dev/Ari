import { useState, type ReactNode } from 'react'
import type { LucideIcon } from 'lucide-react'

/** One thing a sheet offers to do. */
export function SheetRow({
  icon: Icon,
  label,
  detail,
  danger = false,
  disabled = false,
  onPress,
}: {
  icon: LucideIcon
  label: string
  detail?: ReactNode
  danger?: boolean
  disabled?: boolean
  onPress: () => void
}): ReactNode {
  return (
    <li>
      <button
        type="button"
        className={`flex min-h-[52px] w-full items-center gap-3.5 text-left text-[16px] disabled:opacity-40 ${danger ? 'text-danger' : ''}`}
        disabled={disabled}
        onClick={onPress}
      >
        <Icon
          size={19}
          strokeWidth={1.8}
          aria-hidden
          className={`shrink-0 ${danger ? '' : 'text-fg-muted'}`}
        />
        <span className="min-w-0 flex-1 truncate">{label}</span>
        {detail !== undefined && (
          <span className="shrink-0 text-[14px] text-fg-subtle">{detail}</span>
        )}
      </button>
    </li>
  )
}

/** A session's name, changed in place; the button appears once there is something to save. */
export function RenameField({
  name,
  disabled,
  onRename,
}: {
  name: string
  disabled: boolean
  onRename: (name: string) => void
}): ReactNode {
  const [value, setValue] = useState(name)
  const next = value.trim()
  const changed = next !== '' && next !== name
  return (
    <form
      className="mb-1 mt-2 flex items-center gap-2 rounded-[16px] bg-surface-2 pl-4 pr-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (changed) onRename(next)
      }}
    >
      <input
        value={value}
        maxLength={200}
        disabled={disabled}
        aria-label="Session name"
        enterKeyHint="done"
        onChange={(event) => setValue(event.target.value)}
        className="h-[52px] min-w-0 flex-1 bg-transparent text-[16px] outline-none"
      />
      {changed && (
        <button
          type="submit"
          className="min-h-11 shrink-0 rounded-[12px] px-3 text-[15px] font-medium text-accent disabled:opacity-40"
          disabled={disabled}
        >
          Rename
        </button>
      )}
    </form>
  )
}
