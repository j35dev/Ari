import { useEffect, useRef, useState } from 'react'
import { rpc } from '../../lib/rpc'
import { primaryButton } from '../../lib/recipes'
import { EmojiPanel, nameOf, namingOf, ProjectNameField } from './ProjectNameField'
import { ProjectPopup, PopupRule } from './ProjectPopup'

export interface RenamedProject {
  id: string
  name: string
}

/** Changes a project's name and emoji. Its folder keeps the name it has. */
export function RenameProjectPopup({
  project,
  onClose,
  onRenamed,
}: {
  /** The project being renamed; null closes the popup. */
  project: RenamedProject | null
  onClose: () => void
  onRenamed: () => void
}) {
  return (
    <ProjectPopup open={project !== null} label="Rename project" onClose={onClose}>
      {project ? (
        <RenameProject key={project.id} project={project} onClose={onClose} onRenamed={onRenamed} />
      ) : null}
    </ProjectPopup>
  )
}

function RenameProject({
  project,
  onClose,
  onRenamed,
}: {
  project: RenamedProject
  onClose: () => void
  onRenamed: () => void
}) {
  const [naming, setNaming] = useState(() => namingOf(project.name))
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const inputRef = useRef<HTMLInputElement>(null)
  const name = nameOf(naming)

  useEffect(() => inputRef.current?.select(), [])

  const save = async (): Promise<void> => {
    if (name === null || busy) return
    if (name === project.name) {
      onClose()
      return
    }
    setBusy(true)
    try {
      await rpc.invoke('project.rename', { id: project.id, name })
      onRenamed()
      onClose()
    } catch {
      setError('The new name was not saved. Try again.')
      setBusy(false)
    }
  }

  return (
    <div
      className="flex min-h-0 flex-col"
      onKeyDown={(event) => {
        if (event.key === 'Escape') {
          event.preventDefault()
          event.stopPropagation()
          onClose()
        } else if (
          event.key === 'Enter' &&
          event.target === inputRef.current &&
          !event.nativeEvent.isComposing
        ) {
          event.preventDefault()
          void save()
        }
      }}
    >
      <ProjectNameField
        value={naming}
        onChange={(next) => {
          setNaming(next)
          setError(null)
        }}
        inputRef={inputRef}
        picking={picking}
        onPicking={setPicking}
        invalid={error !== null}
        trailing={<kbd className="shrink-0 font-ui text-xs text-fg-subtle">esc</kbd>}
      />
      <PopupRule />
      {picking ? (
        <EmojiPanel
          current={naming.emoji}
          onPick={(emoji) => {
            setNaming({ ...naming, emoji })
            inputRef.current?.focus()
          }}
          onClose={() => inputRef.current?.focus()}
        />
      ) : (
        <div className="flex h-9 items-center gap-3 pl-2.5 pr-1">
          {error !== null ? (
            <p role="alert" className="min-w-0 flex-1 text-xs text-danger">
              {error}
            </p>
          ) : (
            <p className="min-w-0 flex-1 text-xs text-fg-subtle">The folder keeps its name.</p>
          )}
          <button
            type="button"
            disabled={name === null || busy}
            onClick={() => void save()}
            className={primaryButton}
          >
            Save
          </button>
        </div>
      )}
    </div>
  )
}
