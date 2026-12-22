import { useState } from 'react'
import { ChevronDown, Folder } from 'lucide-react'
import { Popover } from '@ari/ui/popover'
import { PickerOption } from '../session/TextPicker'

/** The project's name in a new session's heading, which is also its picker. */
export function HeadingProject({
  current,
  choices,
  disabled,
  onSwitch,
}: {
  current: { id: string; name: string }
  choices: readonly { id: string; name: string }[]
  disabled: boolean
  onSwitch: (id: string) => void
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title="Change project"
        onClick={() => setOpen((shown) => !shown)}
        className="ari-heading-pick"
      >
        <span className="min-w-0 truncate">{current.name}?</span>
        <ChevronDown size={18} strokeWidth={2} aria-hidden className="shrink-0 text-fg-subtle" />
      </button>
      <Popover open={open && !disabled} onOpenChange={setOpen} anchor={anchor}>
        <Popover.Content
          side="bottom"
          align="center"
          role="listbox"
          aria-label="Project"
          className="ari-scroll max-h-[min(22rem,60vh)] w-64 overflow-y-auto text-left"
        >
          {choices.map((project) => (
            <PickerOption
              key={project.id}
              label={project.name}
              mark={<Folder size={15} strokeWidth={1.7} aria-hidden />}
              selected={project.id === current.id}
              onSelect={() => {
                setOpen(false)
                if (project.id !== current.id) onSwitch(project.id)
              }}
            />
          ))}
        </Popover.Content>
      </Popover>
    </>
  )
}
