import { useState, type ReactNode } from 'react'
import { ChevronDown, Trash2 } from 'lucide-react'
import { BOT_HUES, BOT_SHAPES } from '@ari/contracts/bots'
import type { DriverKind } from '@ari/contracts/common'
import {
  CHIEF_INSTRUCTIONS_MAX,
  CHIEF_NAME_MAX,
  type ChiefBrain,
  type ChiefLook,
} from '@ari/contracts/chiefs'
import type { RemoteChief, RemoteChiefDetails } from '@ari/contracts/remote'
import { botTint } from '@ari/ui/bot-avatar'
import { BOT_COLOUR_NAMES } from '@ari/ui/bot-look'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { chiefOf, chiefRemovalText, unusedChiefLook } from '@ari/ui/chief-status'
import { ModelPicker, modelChipLabel } from '../../components/ModelPicker'
import { OptionSheet } from '../../components/OptionSheet'
import { BottomSheet } from '../../components/ui'
import { useApp } from '../../lib/app-state'
import { answerField } from '../../lib/bots'
import { effortChoices, effortLabel } from '../../lib/session-controls'
import { useEffortLevels } from '../../lib/use-effort-levels'

const LABEL = 'mb-1 block text-xs text-fg-muted'
const SWATCH =
  'grid aspect-square w-full max-w-12 place-items-center rounded-[14px] border-2 border-transparent aria-pressed:border-fg'

const messageOf = (error: unknown): string =>
  error instanceof Error ? error.message : 'Your computer refused that.'

const sameBrain = (a: ChiefBrain | null, b: ChiefBrain | null): boolean =>
  a?.driverKind === b?.driverKind && a?.modelId === b?.modelId && a?.effort === b?.effort

const brainOf = ({ driverKind, modelId, effort }: RemoteChief): ChiefBrain => ({
  driverKind,
  modelId,
  effort,
})

/**
 * Sets up a Chief, or changes one. No model is filled in for a new Chief: it
 * runs on what the user picks here, never on a default nobody chose.
 */
export function ChiefSheet({
  details,
  onClose,
  onSaved,
  onRemoved,
  onOpenChief,
}: {
  /** The Chief being changed; without one, a new one is set up. */
  details?: RemoteChiefDetails
  onClose: () => void
  onSaved: (chief: RemoteChief) => void
  onRemoved?: () => void
  /** Opens the Chief a chosen project already has. */
  onOpenChief?: (chiefId: string) => void
}): ReactNode {
  const app = useApp()
  const { session } = app
  // What the sheet opened with: a change made on the computer meanwhile is not one made here.
  const [start] = useState(() => details)
  const editing = start?.chief ?? null
  const [look, setLook] = useState<ChiefLook>(
    () => editing?.look ?? unusedChiefLook(app.chiefs.map((chief) => chief.look)),
  )
  const [name, setName] = useState(editing?.name ?? '')
  const [projectId, setProjectId] = useState('')
  const [brain, setBrain] = useState<ChiefBrain | null>(editing === null ? null : brainOf(editing))
  const [agents, setAgents] = useState<ChiefBrain | null>(editing?.agents ?? null)
  const [instructions, setInstructions] = useState(start?.instructions ?? '')
  const [choosingProject, setChoosingProject] = useState(false)
  const [removing, setRemoving] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const connected = app.connection === 'connected'
  const project = app.projects.find((entry) => entry.id === projectId) ?? null
  const projectName = editing === null ? (project?.name ?? null) : editing.projectName
  const taken =
    editing === null ? (app.chiefs.find((chief) => chief.projectId === projectId) ?? null) : null
  const shownName = name.trim()
  const missing = [
    ...(shownName === '' ? ['a name'] : []),
    ...(editing === null && project === null ? ['a project'] : []),
    ...(brain === null ? ['a model'] : []),
  ]

  async function save(): Promise<void> {
    if (session === null || brain === null || missing.length > 0 || taken !== null) return
    setBusy(true)
    setFailure(null)
    try {
      const answer = await session.send(
        editing === null
          ? {
              op: 'chiefs.create',
              projectId,
              chief: { name: shownName, look, ...brain, agents, instructions: instructions.trim() },
            }
          : {
              op: 'chiefs.update',
              chiefId: editing.id,
              patch: {
                ...(shownName === editing.name ? {} : { name: shownName }),
                ...(look.shape === editing.look.shape && look.colour === editing.look.colour
                  ? {}
                  : { look }),
                ...(sameBrain(brain, brainOf(editing)) ? {} : { brain }),
                ...(sameBrain(agents, editing.agents) ? {} : { agents }),
                ...(instructions.trim() === start?.instructions
                  ? {}
                  : { instructions: instructions.trim() }),
              },
            },
      )
      const saved = answerField<RemoteChief>(answer, 'chief')
      await app.refresh()
      if (saved === null) onClose()
      else onSaved(saved)
    } catch (error) {
      setFailure(messageOf(error))
      setBusy(false)
      // The answer may have been lost after the work was done: the list says which.
      void app.refresh().catch(() => undefined)
    }
  }

  async function remove(): Promise<void> {
    if (session === null || editing === null) return
    setBusy(true)
    setFailure(null)
    try {
      await session.send({ op: 'chiefs.remove', chiefId: editing.id })
      await app.refresh()
      onRemoved?.()
    } catch (error) {
      setFailure(messageOf(error))
      setBusy(false)
    }
  }

  const alert =
    failure === null ? null : (
      <p role="alert" className="error-banner">
        {failure}
      </p>
    )

  if (removing && editing !== null)
    return (
      <BottomSheet title={`Remove ${editing.name}?`} onClose={() => setRemoving(false)}>
        <p className="py-3 text-sm leading-relaxed text-fg-muted">
          {chiefRemovalText(editing.projectName)}
        </p>
        {alert}
        <div className="mt-2 flex gap-3">
          <button
            type="button"
            className="secondary-button min-w-0 flex-1"
            disabled={busy}
            onClick={() => setRemoving(false)}
          >
            <span className="truncate">Keep {editing.name}</span>
          </button>
          <button
            type="button"
            className="primary-button flex-1 !bg-danger"
            disabled={busy || !connected}
            onClick={() => void remove()}
          >
            {busy ? 'Removing…' : 'Remove'}
          </button>
        </div>
      </BottomSheet>
    )

  return (
    <BottomSheet title={editing === null ? 'New Chief' : `Edit ${editing.name}`} onClose={onClose}>
      <form
        className="space-y-4 pb-2"
        onSubmit={(event) => {
          event.preventDefault()
          if (!busy) void save()
        }}
      >
        <div className="flex items-center gap-4 pt-1">
          <ChiefAvatar look={look} size={76} className="shrink-0" />
          <div className="min-w-0">
            <p className="truncate text-[19px] font-semibold tracking-[-0.03em]">
              {shownName || 'Unnamed'}
            </p>
            <p className="truncate text-[14px] text-fg-muted">{chiefOf(projectName)}</p>
          </div>
        </div>
        <div>
          <span className={LABEL}>Shape</span>
          <div role="group" aria-label="Shape" className="grid grid-cols-5 gap-1">
            {BOT_SHAPES.map((shape) => (
              <button
                key={shape}
                type="button"
                aria-label={shape}
                aria-pressed={look.shape === shape}
                className={`${SWATCH} justify-self-center`}
                onClick={() => setLook({ ...look, shape })}
              >
                <ChiefAvatar look={{ shape, colour: look.colour }} size={36} />
              </button>
            ))}
          </div>
        </div>
        <div>
          <span className={LABEL}>Colour</span>
          <div role="group" aria-label="Colour" className="grid grid-cols-8 gap-0.5">
            {BOT_HUES.map((hue, colour) => (
              <button
                key={hue}
                type="button"
                aria-label={BOT_COLOUR_NAMES[colour] ?? `Colour ${colour + 1}`}
                aria-pressed={look.colour === colour}
                className={`${SWATCH} justify-self-center`}
                onClick={() => setLook({ ...look, colour })}
              >
                <span
                  aria-hidden
                  style={botTint(colour)}
                  className="bot-tint size-6 rounded-full bg-[var(--bot-tint)]"
                />
              </button>
            ))}
          </div>
        </div>
        <label className="block">
          <span className={LABEL}>Name</span>
          <input
            value={name}
            maxLength={CHIEF_NAME_MAX}
            enterKeyHint="done"
            onChange={(event) => setName(event.target.value)}
            placeholder="Atlas"
            className="computer-field"
          />
        </label>
        {editing === null &&
          (app.projects.length === 0 ? (
            <p className="text-[14px] leading-relaxed text-fg-muted">
              A Chief needs a project. Add one in Ari on your computer and it shows up here.
            </p>
          ) : (
            <Field
              label="Project"
              value={project?.name ?? null}
              placeholder="Choose a project"
              onPress={() => setChoosingProject(true)}
            />
          ))}
        {taken !== null ? (
          <div className="flex items-center gap-3 rounded-[16px] bg-surface-1 p-3.5">
            <ChiefAvatar look={taken.look} size={38} className="shrink-0" />
            <p className="min-w-0 flex-1 text-[15px] leading-snug">
              {taken.name} is already the Chief of {taken.projectName ?? 'this project'}.
            </p>
            {onOpenChief !== undefined && (
              <button
                type="button"
                className="secondary-button shrink-0"
                onClick={() => onOpenChief(taken.id)}
              >
                Open
              </button>
            )}
          </div>
        ) : (
          <>
            <BrainField
              label="Chief runs on"
              brain={brain}
              unchosen="Choose a model"
              onChange={setBrain}
            />
            <div>
              <BrainField
                label="Its agents run on"
                brain={agents}
                unchosen="Same as the Chief"
                onChange={setAgents}
              />
              {agents !== null && (
                <button
                  type="button"
                  className="min-h-11 px-3 text-[14px] text-fg-muted"
                  onClick={() => setAgents(null)}
                >
                  Use the Chief’s model
                </button>
              )}
            </div>
            <label className="block">
              <span className={LABEL}>Always do this</span>
              <textarea
                value={instructions}
                rows={3}
                maxLength={CHIEF_INSTRUCTIONS_MAX}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder="Run the tests before calling anything done"
                className="computer-field block resize-none py-2.5 leading-relaxed"
              />
            </label>
            {alert}
            {missing.length > 0 && (
              <p className="text-[14px] text-fg-subtle">Still needs {spoken(missing)}.</p>
            )}
            <button
              type="submit"
              className="primary-button w-full"
              disabled={busy || !connected || missing.length > 0}
            >
              {editing === null ? (busy ? 'Creating…' : 'Create Chief') : busy ? 'Saving…' : 'Save'}
            </button>
          </>
        )}
        {editing !== null && session?.supports('chiefs.remove') === true && (
          <button
            type="button"
            className="secondary-button w-full text-danger"
            disabled={busy || !connected}
            onClick={() => {
              setFailure(null)
              setRemoving(true)
            }}
          >
            <Trash2 size={15} aria-hidden />
            Remove Chief
          </button>
        )}
      </form>
      {choosingProject && (
        <OptionSheet
          title="Project"
          options={app.projects.map((entry) => {
            const chief = app.chiefs.find((other) => other.projectId === entry.id)
            return {
              value: entry.id,
              label: entry.name,
              ...(chief === undefined ? {} : { description: `${chief.name} is its Chief` }),
            }
          })}
          selected={projectId || null}
          onSelect={setProjectId}
          onClose={() => setChoosingProject(false)}
        />
      )}
    </BottomSheet>
  )
}

/** "a name, a project and a model". */
function spoken(parts: readonly string[]): string {
  return parts.length < 2
    ? (parts[0] ?? '')
    : `${parts.slice(0, -1).join(', ')} and ${parts.at(-1)}`
}

/** A choice that opens a sheet; without one yet, it reads like a placeholder. */
function Field({
  label,
  value,
  placeholder,
  onPress,
}: {
  label: string
  value: string | null
  placeholder: string
  onPress: () => void
}): ReactNode {
  return (
    <button
      type="button"
      className="computer-field flex items-center justify-between gap-3 py-2 text-left"
      onClick={onPress}
    >
      <span className="min-w-0">
        <span className="block text-xs text-fg-muted">{label}</span>
        <span className={`block truncate text-[15px] ${value === null ? 'text-fg-subtle' : ''}`}>
          {value ?? placeholder}
        </span>
      </span>
      <ChevronDown size={16} className="shrink-0 text-fg-muted" aria-hidden />
    </button>
  )
}

function BrainField({
  label,
  brain,
  unchosen,
  onChange,
}: {
  label: string
  brain: ChiefBrain | null
  /** What the field says while there is no choice. */
  unchosen: string
  onChange: (brain: ChiefBrain) => void
}): ReactNode {
  const app = useApp()
  const [picking, setPicking] = useState(false)
  const driverKind = brain?.driverKind ?? ''
  const modelId = brain?.modelId ?? ''
  const efforts = useEffortLevels(driverKind, modelId, picking && brain !== null)
  const effort = brain?.effort ?? null
  const value =
    brain === null
      ? null
      : [
          modelChipLabel(app.catalog, driverKind, modelId),
          ...(effort === null ? [] : [effortLabel(efforts, effort)]),
        ].join(', ')
  return (
    <>
      <Field label={label} value={value} placeholder={unchosen} onPress={() => setPicking(true)} />
      {picking && (
        <ModelPicker
          driverKind={driverKind}
          modelId={modelId}
          unchosen={brain === null}
          {...(brain === null
            ? {}
            : {
                efforts: {
                  options: efforts,
                  selected:
                    (
                      efforts.find((option) => option.id === effort) ??
                      efforts.find((option) => option.current === true) ??
                      efforts[0]
                    )?.id ?? null,
                  onSelect: (next: string) => onChange({ ...brain, effort: next }),
                },
              })}
          onClose={() => setPicking(false)}
          onSelect={(driver, model) => {
            // Looking at another agent is not a choice yet: a Chief needs a model that was picked.
            if (driver === '' || model === '') return
            const offered = effortChoices(app.catalog, driver, model) ?? []
            onChange({
              driverKind: driver as DriverKind,
              modelId: model,
              // A level carries over only to a model that has it.
              effort:
                driver === driverKind && offered.some((option) => option.id === effort)
                  ? effort
                  : null,
            })
          }}
        />
      )}
    </>
  )
}
