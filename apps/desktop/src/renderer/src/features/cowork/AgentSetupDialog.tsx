import { useEffect, useState } from 'react'
import { Dialog } from '@ari/ui/dialog'
import type { CoworkAgentOptions, CoworkAgentSetup, CoworkProject } from '@ari/contracts/cowork'
import { rpc } from '../../lib/rpc'
import { primaryButton, quietButton } from '../../lib/recipes'
import { BrainPickers, PERMISSION_OPTIONS } from '../bots/BotBrain'
import { TextPicker } from '../session/TextPicker'
import { LABEL } from './cowork-parts'
import { errorText, useCowork, type SetupRequest } from './cowork-store'

const FALLBACK: Omit<CoworkAgentSetup, 'localProjectId'> = {
  driverKind: 'claude',
  modelId: null,
  effort: null,
  permissionMode: 'ask',
}

/** The setup dialog, whenever something on this machine needs an agent chosen. */
export function AgentSetup() {
  const { setup, snapshots } = useCowork()
  if (!setup) return null
  const project = snapshots[setup.teamId]?.projects.find((entry) => entry.id === setup.projectId)
  return (
    <AgentSetupDialog
      key={`${setup.teamId}:${setup.projectId}`}
      request={setup}
      project={project}
    />
  )
}

function AgentSetupDialog({
  request,
  project,
}: {
  request: SetupRequest
  project: CoworkProject | undefined
}) {
  const { teamId, projectId, done } = request
  const [options, setOptions] = useState<CoworkAgentOptions | null>(null)
  const [draft, setDraft] = useState<CoworkAgentSetup | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [busy, setBusy] = useState(false)
  const name = project?.name ?? 'this project'

  useEffect(() => {
    let live = true
    rpc
      .invoke('cowork.agent.options', { teamId, projectId })
      .then((next) => {
        if (!live) return
        setOptions(next)
        setDraft(next.setup ?? next.suggested)
      })
      .catch((reason: unknown) => {
        if (live) setError(errorText(reason))
      })
    return () => {
      live = false
    }
  }, [teamId, projectId])

  async function save(): Promise<void> {
    if (!draft) return
    setBusy(true)
    setError(null)
    try {
      done(await rpc.invoke('cowork.agent.save', { teamId, projectId, setup: draft }))
    } catch (reason) {
      setError(errorText(reason, 'That could not be saved.'))
      setBusy(false)
    }
  }

  const folder = options?.projects.find((entry) => entry.id === draft?.localProjectId)
  return (
    <Dialog open onOpenChange={(open) => !open && done(null)}>
      <Dialog.Content>
        <Dialog.Title>Your agent for {name}</Dialog.Title>
        <Dialog.Description>
          It runs on this computer, with your account. Teammates see its answers and how far it is,
          not your files. You can change this any time.
        </Dialog.Description>
        {options === null && !error ? (
          <p role="status" className="mt-4 text-[13px] text-fg-subtle">
            Looking for {name} on this computer…
          </p>
        ) : null}
        {options && options.projects.length === 0 ? (
          <p className="mt-4 text-[13px] text-fg-muted">
            Ari has no projects yet. Add the folder with {name}’s code to Ari first, then come back.
          </p>
        ) : null}
        {options && options.projects.length > 0 ? (
          <div className="mt-4 flex flex-col gap-3">
            <div className="flex flex-col gap-1">
              <span className={LABEL}>Folder</span>
              <div className="-ml-2">
                <TextPicker
                  label="Folder"
                  value={draft?.localProjectId ?? ''}
                  placeholder="Choose where the code is"
                  menuClassName="w-96"
                  options={options.projects.map((entry) => ({
                    value: entry.id,
                    label: entry.name,
                    hint: entry.path,
                  }))}
                  onChange={(localProjectId) =>
                    setDraft((current) => ({ ...(current ?? FALLBACK), localProjectId }))
                  }
                />
              </div>
              {folder ? (
                <span className="truncate font-mono text-[11.5px] text-fg-subtle">
                  {folder.path}
                </span>
              ) : null}
            </div>
            {draft ? (
              <div className="flex flex-col gap-1">
                <span className={LABEL}>Agent</span>
                <div className="-ml-2 flex flex-wrap items-center gap-1">
                  <BrainPickers
                    brain={draft}
                    onChange={(patch) =>
                      setDraft((current) => (current ? { ...current, ...patch } : current))
                    }
                  />
                </div>
                <span className="text-[12px] text-fg-subtle">
                  {PERMISSION_OPTIONS.find((option) => option.value === draft.permissionMode)?.hint}
                  . It works in its own copy of the repository, so your open files stay as they are.
                </span>
              </div>
            ) : null}
          </div>
        ) : null}
        {error ? <p className="mt-3 text-[12.5px] text-danger">{error}</p> : null}
        <div className="mt-5 flex justify-end gap-2">
          <button type="button" onClick={() => done(null)} className={quietButton}>
            Cancel
          </button>
          <button
            type="button"
            disabled={!draft || busy}
            onClick={() => void save()}
            className={primaryButton}
          >
            Use this agent
          </button>
        </div>
      </Dialog.Content>
    </Dialog>
  )
}
