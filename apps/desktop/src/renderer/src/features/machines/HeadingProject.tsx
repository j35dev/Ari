import { useEffect, useRef, useState } from 'react'
import { ChevronDown, Folder, FolderPlus, MessageCircle } from 'lucide-react'
import { projectLabel } from '@ari/contracts/project'
import { Popover } from '@ari/ui/popover'
import { ProjectEmoji } from '../projects/ProjectEmoji'
import { PickerOption } from '../session/TextPicker'
import { isLooseGroup, NO_PROJECT_LABEL } from './loose-group'

function Mark({ project }: { project: { id: string; name: string } }) {
  if (isLooseGroup(project.id)) return <MessageCircle size={15} strokeWidth={1.7} aria-hidden />
  const { emoji } = projectLabel(project.name)
  return emoji ? (
    <ProjectEmoji emoji={emoji} size={15} />
  ) : (
    <Folder size={15} strokeWidth={1.7} aria-hidden />
  )
}

/**
 * Where a new session goes, which is also its picker: a project's name, or the
 * end of the question when there is none. "No project" leads the list, and the
 * last row makes a new one.
 */
export function HeadingProject({
  current,
  choices,
  disabled,
  onSwitch,
  onNewProject,
}: {
  current: { id: string; name: string }
  choices: readonly { id: string; name: string }[]
  disabled: boolean
  onSwitch: (id: string) => void
  onNewProject?: () => void
}) {
  const [open, setOpen] = useState(false)
  const [anchor, setAnchor] = useState<HTMLButtonElement | null>(null)
  const listRef = useRef<HTMLDivElement>(null)
  const loose = isLooseGroup(current.id)
  const { emoji, label } = projectLabel(current.name)
  const rows = [
    ...choices.filter((choice) => isLooseGroup(choice.id)),
    ...choices.filter((choice) => !isLooseGroup(choice.id)),
  ]
  // Opening moves the focus into the list, where the arrow keys are read.
  useEffect(() => {
    if (!open) return
    const frame = requestAnimationFrame(() => {
      const list = listRef.current
      const at = list?.querySelector<HTMLElement>('[aria-selected="true"]')
      ;(at ?? list?.querySelector('button'))?.focus({ preventScroll: true })
    })
    return () => cancelAnimationFrame(frame)
  }, [open])
  const onKeyDown = (event: React.KeyboardEvent): void => {
    const step = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0
    if (step === 0) return
    event.preventDefault()
    const buttons = [...(listRef.current?.querySelectorAll('button') ?? [])]
    const at = buttons.indexOf(document.activeElement as HTMLButtonElement)
    const next = at === -1 ? (step === 1 ? 0 : -1) : (at + step) % buttons.length
    buttons.at(next)?.focus()
  }
  return (
    <>
      <button
        ref={setAnchor}
        type="button"
        aria-haspopup="listbox"
        aria-expanded={open}
        disabled={disabled}
        title={loose ? 'Choose a project' : 'Change project'}
        onClick={() => setOpen((shown) => !shown)}
        className="ari-heading-pick"
      >
        {!loose && emoji ? <ProjectEmoji emoji={emoji} size={30} className="me-0.5" /> : null}
        <span className="min-w-0 truncate">{loose ? 'build?' : `${label}?`}</span>
        <ChevronDown size={18} strokeWidth={2} aria-hidden className="shrink-0 text-fg-subtle" />
      </button>
      <Popover
        open={open && !disabled}
        onOpenChange={(next) => {
          setOpen(next)
          if (!next) anchor?.focus({ preventScroll: true })
        }}
        anchor={anchor}
      >
        <Popover.Content
          side="bottom"
          align="center"
          aria-label="Project"
          onKeyDown={onKeyDown}
          className="flex w-64 flex-col text-left"
        >
          <div ref={listRef} className="flex min-h-0 flex-col">
            <div
              role="listbox"
              aria-label="Project"
              className="ari-scroll max-h-80 min-h-0 overflow-y-auto"
            >
              {rows.map((project, index) => (
                <div key={project.id}>
                  <PickerOption
                    label={
                      isLooseGroup(project.id) ? NO_PROJECT_LABEL : projectLabel(project.name).label
                    }
                    mark={<Mark project={project} />}
                    selected={project.id === current.id}
                    onSelect={() => {
                      setOpen(false)
                      if (project.id !== current.id) onSwitch(project.id)
                    }}
                  />
                  {index === 0 && isLooseGroup(project.id) && rows.length > 1 ? (
                    <div aria-hidden className="mx-1.5 my-1 h-px bg-border" />
                  ) : null}
                </div>
              ))}
            </div>
            {onNewProject ? (
              <>
                <div aria-hidden className="mx-1.5 my-1 h-px shrink-0 bg-border" />
                <PickerOption
                  role="menuitem"
                  label="New project…"
                  mark={<FolderPlus size={15} strokeWidth={1.7} aria-hidden />}
                  selected={false}
                  onSelect={() => {
                    setOpen(false)
                    onNewProject()
                  }}
                />
              </>
            ) : null}
          </div>
        </Popover.Content>
      </Popover>
    </>
  )
}
