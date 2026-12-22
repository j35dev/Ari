import { useRef, useState } from 'react'
import { AtSign, Bookmark, Paperclip, Plus, SquareSlash } from 'lucide-react'
import { Popover } from '@ari/ui/popover'
import { cx, iconButton, iconButtonActive } from '../../lib/recipes'
import { PickerOption } from '../session/TextPicker'

/**
 * Everything that can go into a message, behind one button at the start of the
 * control row. The keys that do the same are named beside each entry, so the
 * menu also teaches the way around it.
 */
export function ComposerAdd({
  disabled,
  onFiles,
  onMention,
  onCommand,
  onStash,
}: {
  disabled: boolean
  onFiles: (files: File[]) => void
  onMention: () => void
  /** Commands start a message; undefined once there is text before them. */
  onCommand: (() => void) | undefined
  /** Undefined while there is nothing written to put aside. */
  onStash: (() => void) | undefined
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLDivElement | null>(null)
  const files = useRef<HTMLInputElement>(null)
  const pick = (action: (() => void) | undefined) => () => {
    setOpen(false)
    action?.()
  }
  return (
    <div ref={setAnchor} className="relative shrink-0">
      <button
        type="button"
        aria-label="Add to message"
        title="Add files, mentions and commands"
        aria-haspopup="menu"
        aria-expanded={open}
        disabled={disabled}
        onClick={() => setOpen((next) => !next)}
        className={cx(iconButton, open && iconButtonActive)}
      >
        <Plus size={17} strokeWidth={1.75} aria-hidden />
      </button>
      <input
        ref={files}
        type="file"
        multiple
        hidden
        aria-label="Attach files"
        onChange={(event) => {
          const chosen = Array.from(event.currentTarget.files ?? [])
          // The same file can be chosen again after it was removed.
          event.currentTarget.value = ''
          if (chosen.length > 0) onFiles(chosen)
        }}
      />
      <Popover open={open && !disabled} onOpenChange={setOpen} anchor={anchor}>
        <Popover.Content
          side="top"
          align="start"
          role="menu"
          aria-label="Add to message"
          className="w-60"
        >
          <PickerOption
            role="menuitem"
            label="Photos and files"
            mark={<Paperclip size={15} strokeWidth={1.75} />}
            shortcut="Drop or paste"
            selected={false}
            onSelect={pick(() => files.current?.click())}
          />
          <PickerOption
            role="menuitem"
            label="Mention a file"
            mark={<AtSign size={15} strokeWidth={1.75} />}
            shortcut="@"
            selected={false}
            onSelect={pick(onMention)}
          />
          <PickerOption
            role="menuitem"
            label="Run a command"
            mark={<SquareSlash size={15} strokeWidth={1.75} />}
            shortcut="/"
            selected={false}
            disabled={onCommand === undefined}
            title={onCommand ? undefined : 'Commands go at the start of a message'}
            onSelect={pick(onCommand)}
          />
          <div className="mx-2.5 my-1 h-px bg-border" aria-hidden />
          <PickerOption
            role="menuitem"
            label="Save prompt for later"
            mark={<Bookmark size={15} strokeWidth={1.75} />}
            shortcut="Ctrl S"
            selected={false}
            disabled={onStash === undefined}
            onSelect={pick(onStash)}
          />
        </Popover.Content>
      </Popover>
    </div>
  )
}
