import { useState } from 'react'
import { FolderOpen, Trash2 } from 'lucide-react'
import type { CustomFrontend } from '@ari/contracts/frontends'
import { rpc } from '../../lib/rpc'
import { iconButton, outlineButton } from '../../lib/recipes'
import { adoptFrontends, useFrontends } from '../frontends'
import { SettingsRow } from './SettingsRow'
import { SETTINGS_HINT_CLASS, SettingsSection } from './SettingsSection'

function about(frontend: CustomFrontend, ariVersion: string): string {
  if (frontend.problem) return `Taken out of the window. ${frontend.problem}`
  if (frontend.ariVersion && frontend.ariVersion !== ariVersion)
    return `Made for Ari ${frontend.ariVersion}; you have ${ariVersion}. Ask an agent to update it with /ari customize.`
  return `Changed ${new Date(frontend.updatedAt).toLocaleDateString()}.`
}

export function FrontendLibrary() {
  const library = useFrontends()
  const [notice, setNotice] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  /** Removing also deletes the edited source, so it takes a second press. */
  const [removing, setRemoving] = useState<string | null>(null)
  const change = (request: Promise<unknown>) => {
    setNotice(null)
    setBusy(true)
    void request
      .then(adoptFrontends, (error: unknown) =>
        setNotice(error instanceof Error ? error.message : 'Could not change the frontend.'),
      )
      .finally(() => setBusy(false))
  }
  const frontends = library?.frontends ?? []
  return (
    <SettingsSection
      title="Your frontends"
      description="Whole new versions of this window, built by your agent from Ari’s source. They run with everything Ari can do, so only use ones you asked for."
      bare={frontends.length === 0}
      action={
        library?.active ? (
          <button
            type="button"
            className={outlineButton}
            disabled={busy}
            title="Ctrl/⌘+Alt+Shift+T"
            onClick={() => change(rpc.invoke('frontend.select', { id: null }))}
          >
            Use Ari’s own window
          </button>
        ) : null
      }
    >
      {library === null || frontends.length === 0 ? (
        <p className={SETTINGS_HINT_CLASS}>None yet. Ask for a new layout or a full redesign.</p>
      ) : (
        frontends.map((frontend) => (
          <SettingsRow
            key={frontend.id}
            label={frontend.name}
            hint={
              removing === frontend.id
                ? 'This deletes the frontend and its source from this computer.'
                : about(frontend, library.ariVersion)
            }
          >
            {removing === frontend.id ? (
              <>
                <button type="button" className={outlineButton} onClick={() => setRemoving(null)}>
                  Keep
                </button>
                <button
                  type="button"
                  className={outlineButton}
                  disabled={busy}
                  onClick={() => {
                    setRemoving(null)
                    change(rpc.invoke('frontend.remove', { id: frontend.id }))
                  }}
                >
                  Delete
                </button>
              </>
            ) : (
              <>
                {library.active === frontend.id ? (
                  <span className="text-xs text-accent">Active</span>
                ) : (
                  <button
                    type="button"
                    className={outlineButton}
                    disabled={busy}
                    onClick={() => change(rpc.invoke('frontend.select', { id: frontend.id }))}
                  >
                    Use
                  </button>
                )}
                <button
                  type="button"
                  className={iconButton}
                  aria-label={`Open the source of ${frontend.name}`}
                  onClick={() =>
                    void rpc.invoke('frontend.openFolder', { id: frontend.id }).then(
                      ({ opened }) => {
                        if (!opened) setNotice('Its source folder is not on this computer.')
                      },
                      () => setNotice('Could not open the folder.'),
                    )
                  }
                >
                  <FolderOpen size={14} />
                </button>
                <button
                  type="button"
                  className={iconButton}
                  aria-label={`Remove ${frontend.name}`}
                  onClick={() => setRemoving(frontend.id)}
                >
                  <Trash2 size={14} />
                </button>
              </>
            )}
          </SettingsRow>
        ))
      )}
      {notice && (
        <p role="status" className="my-3 whitespace-pre-line break-words text-[13px] text-fg-muted">
          {notice}
        </p>
      )}
    </SettingsSection>
  )
}
