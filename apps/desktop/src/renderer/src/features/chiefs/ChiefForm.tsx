import { useEffect, useMemo, useState, type FormEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import {
  CHIEF_INSTRUCTIONS_MAX,
  CHIEF_NAME_MAX,
  type ChiefBrain,
  type ChiefLook,
  type ChiefPatch,
  type ChiefView,
} from '@ari/contracts/chiefs'
import { BOT_HUES, BOT_SHAPES, type BotMood } from '@ari/contracts/bots'
import { ChiefAvatar } from '@ari/ui/chief-avatar'
import { Dialog } from '@ari/ui/dialog'
import { rpc } from '../../lib/rpc'
import { card, cx, iconButton, outlineButton, primaryButton, quietButton } from '../../lib/recipes'
import { destructiveButton } from '../approvals/buttons'
import { ShapeAndColour } from '../bots/LookPicker'
import { SessionModelPicker } from '../session/SessionView'
import { TextPicker } from '../session/TextPicker'
import { chiefOf } from './chief-status'
import { dropChief, upsertChief } from './chiefs-store'
import './chiefs.css'

/** A project a Chief can be put on: open in Ari on this computer, its folder in place. */
export interface ChiefProject {
  id: string
  name: string
  /** The model already saved for this project or for Ari, if the user ever chose one. */
  saved: ChiefBrain | null
  /** Lead sessions of the project that could become its Chief. */
  leads: readonly { id: string; title: string; brain: ChiefBrain }[]
}

const MOODS: readonly { mood: BotMood; label: string }[] = [
  { mood: 'idle', label: 'Ready' },
  { mood: 'work', label: 'Working' },
  { mood: 'need', label: 'Needs you' },
  { mood: 'done', label: 'Done' },
]

const INPUT =
  'w-full rounded-[9px] border border-border-strong bg-transparent px-[11px] text-[13.5px] text-fg placeholder:text-fg-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'
const LABEL = 'mb-1.5 block text-[12.5px] text-fg-muted'
const FRESH = ''

function failure(reason: unknown): string {
  return reason instanceof Error && reason.message
    ? reason.message
    : 'That did not work. Try again.'
}

function sameBrain(a: ChiefBrain | null, b: ChiefBrain | null): boolean {
  return a?.driverKind === b?.driverKind && a?.modelId === b?.modelId && a?.effort === b?.effort
}

/** A look no other Chief is wearing, so two are told apart from the start. */
function unusedLook(chiefs: readonly ChiefView[]): ChiefLook {
  const roll = (length: number): number => Math.floor(Math.random() * length)
  const shapes = BOT_SHAPES.filter(
    (shape) => !chiefs.some(({ chief }) => chief.look.shape === shape),
  )
  const colours = BOT_HUES.map((_, colour) => colour).filter(
    (colour) => !chiefs.some(({ chief }) => chief.look.colour === colour),
  )
  return {
    shape: shapes[roll(shapes.length)] ?? BOT_SHAPES[roll(BOT_SHAPES.length)] ?? 'round',
    colour: colours[roll(colours.length)] ?? roll(BOT_HUES.length),
  }
}

/** A labelled choice that opens a menu, drawn as a form field. */
function Choice({
  label,
  chosen = true,
  children,
}: {
  label: string
  /** An empty choice reads like a placeholder. */
  chosen?: boolean
  children: ReactNode
}) {
  return (
    <div
      role="group"
      aria-label={label}
      data-unchosen={chosen ? undefined : ''}
      className="min-w-0"
    >
      <span className={LABEL}>{label}</span>
      <div className="chief-field relative">{children}</div>
    </div>
  )
}

function BrainField({
  label,
  brain,
  unchosen,
  onChange,
  onClear,
}: {
  label: string
  brain: ChiefBrain | null
  /** What the field says while there is no choice. */
  unchosen: string
  onChange: (brain: ChiefBrain) => void
  /** Goes back to no choice, where that is a choice of its own. */
  onClear?: () => void
}) {
  return (
    <Choice label={label}>
      <SessionModelPicker
        driverKind={brain?.driverKind ?? 'claude'}
        modelId={brain?.modelId ?? null}
        unchosen={brain === null ? unchosen : undefined}
        onChange={(next) =>
          onChange({
            ...next,
            // One provider's effort levels mean nothing to another.
            effort: brain?.driverKind === next.driverKind ? brain.effort : null,
          })
        }
        effort={brain?.effort ?? null}
        onEffortChange={(effort) => {
          if (brain !== null) onChange({ ...brain, effort })
        }}
        disabledReason={null}
      />
      {brain !== null && onClear ? (
        <button
          type="button"
          aria-label="Use the Chief’s model"
          title="Use the Chief’s model"
          onClick={onClear}
          className={cx(iconButton, 'chief-field-clear')}
        >
          <X size={14} strokeWidth={1.7} aria-hidden />
        </button>
      ) : null}
    </Choice>
  )
}

/**
 * Sets up a Chief, or changes one. A model is only filled in when the user has
 * already chosen it somewhere: for this project, for the Chief, or for Ari.
 */
export function ChiefForm({
  chiefs,
  view,
  projects,
  initialProjectId,
  onOpenProject,
  onOpenChief,
  onSaved,
  onRemoved,
  onCancel,
}: {
  chiefs: readonly ChiefView[]
  /** The Chief being changed; null sets up a new one. */
  view: ChiefView | null
  projects: readonly ChiefProject[]
  initialProjectId: string | null
  /** Opens the way to add a project, for when there is none to choose. */
  onOpenProject: () => void
  onOpenChief: (view: ChiefView) => void
  onSaved: (view: ChiefView) => void
  /** `sessionId` is the chat that stays behind. */
  onRemoved: (view: ChiefView, sessionId: string | null) => void
  onCancel: () => void
}) {
  const [look, setLook] = useState<ChiefLook>(() => view?.chief.look ?? unusedLook(chiefs))
  const [name, setName] = useState(view?.chief.name ?? '')
  const [projectId, setProjectId] = useState(view?.chief.projectId ?? initialProjectId ?? '')
  const project = projects.find((entry) => entry.id === projectId) ?? null
  /** Null until the user picks one here; what is saved for the project shows meanwhile. */
  const [picked, setPicked] = useState<ChiefBrain | null>(null)
  const [agents, setAgents] = useState<ChiefBrain | null>(view?.chief.agents ?? null)
  const [instructions, setInstructions] = useState(view?.chief.instructions ?? '')
  const [adopt, setAdopt] = useState(FRESH)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [removing, setRemoving] = useState(false)

  const lead = project?.leads.find((entry) => entry.id === adopt) ?? null
  const own: ChiefBrain | null = view
    ? { driverKind: view.chief.driverKind, modelId: view.chief.modelId, effort: view.chief.effort }
    : (lead?.brain ?? project?.saved ?? null)
  const brain = picked ?? own
  const taken = view ? null : (chiefs.find((entry) => entry.chief.projectId === projectId) ?? null)
  const projectName = view ? view.projectName : (project?.name ?? null)
  const shownName = name.trim()

  // Projects arrive after the first paint; the one the user was in is filled in then.
  useEffect(() => {
    if (!view && initialProjectId) setProjectId((current) => current || initialProjectId)
  }, [view, initialProjectId])

  const missing = useMemo(() => {
    const parts = [
      ...(shownName === '' ? ['a name'] : []),
      ...(!view && project === null ? ['a project'] : []),
      ...(brain === null ? ['a model'] : []),
    ]
    return parts.length === 0
      ? null
      : `Still needs ${parts.length > 1 ? `${parts.slice(0, -1).join(', ')} and ` : ''}${parts.at(-1)}.`
  }, [shownName, view, project, brain])

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (busy || missing !== null || brain === null || taken !== null) return
    setBusy(true)
    setError(null)
    try {
      let saved: ChiefView
      if (view) {
        const { chief } = view
        const patch: ChiefPatch = {
          ...(shownName !== chief.name ? { name: shownName } : {}),
          ...(look.shape !== chief.look.shape || look.colour !== chief.look.colour ? { look } : {}),
          ...(picked !== null && !sameBrain(picked, own) ? picked : {}),
          ...(sameBrain(agents, chief.agents) ? {} : { agents }),
          ...(instructions.trim() !== chief.instructions
            ? { instructions: instructions.trim() }
            : {}),
        }
        saved = await rpc.invoke('chiefs.update', { chiefId: chief.id, patch })
      } else {
        saved = await rpc.invoke('chiefs.create', {
          chief: {
            projectId,
            name: shownName,
            look,
            ...brain,
            agents,
            instructions: instructions.trim(),
            ...(lead ? { adoptSessionId: lead.id } : {}),
          },
        })
      }
      upsertChief(saved)
      onSaved(saved)
    } catch (reason) {
      setError(failure(reason))
      setBusy(false)
    }
  }

  async function remove(): Promise<void> {
    if (!view || busy) return
    setBusy(true)
    setError(null)
    try {
      const { sessionId } = await rpc.invoke('chiefs.remove', { chiefId: view.chief.id })
      dropChief(view.chief.id)
      onRemoved(view, sessionId)
    } catch (reason) {
      setRemoving(false)
      setError(failure(reason))
      setBusy(false)
    }
  }

  return (
    <section
      aria-label={view ? `Edit ${view.chief.name}` : 'New Chief'}
      className="ari-stage chief-form flex min-w-0 flex-1 flex-col"
    >
      <div className="ari-scroll min-h-0 flex-1 overflow-y-auto">
        <div className="chief-form-body">
          <div className="flex flex-col items-center pt-2 text-center">
            <ChiefAvatar look={look} size={170} className="chief-hero" />
            <p className="mt-4 max-w-full truncate text-[22px] font-semibold leading-tight tracking-tight text-fg">
              {shownName || 'Unnamed'}
            </p>
            <p className="mt-1 max-w-full truncate text-[13.5px] text-fg-muted">
              {chiefOf(projectName)}
            </p>
            <ul aria-label="How it looks" className="mt-[26px] flex justify-center gap-3.5">
              {MOODS.map(({ mood, label }) => (
                <li
                  key={mood}
                  className="grid justify-items-center gap-1.5 text-[12px] text-fg-muted"
                >
                  <ChiefAvatar look={look} size={34} mood={mood} />
                  {label}
                </li>
              ))}
            </ul>
          </div>

          <form className="min-w-0" onSubmit={(event) => void submit(event)}>
            <h1 className="text-[21px] font-semibold leading-tight tracking-tight text-fg">
              {view ? `Edit ${view.chief.name}` : 'Set up a Chief for your project'}
            </h1>
            <p className="mt-1 text-[13.5px] text-fg-muted">
              It hands out the work, checks it and reports to you.
            </p>

            <div className={cx(card, 'mt-4 divide-y divide-border bg-transparent')}>
              <ShapeAndColour
                look={look}
                onChange={setLook}
                face={(shape) => <ChiefAvatar look={{ shape, colour: look.colour }} size={24} />}
              />
            </div>

            <div className="chief-form-fields mt-[18px]">
              <label className="min-w-0">
                <span className={LABEL}>Name</span>
                <input
                  value={name}
                  onChange={(event) => setName(event.target.value)}
                  maxLength={CHIEF_NAME_MAX}
                  placeholder="Atlas"
                  autoFocus
                  className={cx(INPUT, 'h-9')}
                />
              </label>
              {view ? (
                <div className="min-w-0">
                  <span className={LABEL}>Project</span>
                  <p className="flex h-9 items-center truncate px-[11px] text-[13.5px] text-fg-muted">
                    {projectName ?? 'Removed from Ari'}
                  </p>
                </div>
              ) : projects.length === 0 ? (
                <div className="min-w-0">
                  <span className={LABEL}>Project</span>
                  <button
                    type="button"
                    onClick={onOpenProject}
                    className={cx(outlineButton, 'h-9 w-full')}
                  >
                    Add a project
                  </button>
                </div>
              ) : (
                <Choice label="Project" chosen={project !== null}>
                  <TextPicker
                    label="Project"
                    side="bottom"
                    value={projectId}
                    placeholder="Choose a project"
                    options={projects.map((entry) => {
                      const chief = chiefs.find((other) => other.chief.projectId === entry.id)
                      return {
                        value: entry.id,
                        label: entry.name,
                        ...(chief ? { title: `${chief.chief.name} is its Chief` } : {}),
                      }
                    })}
                    onChange={(next) => {
                      setProjectId(next)
                      setAdopt(FRESH)
                    }}
                  />
                </Choice>
              )}
            </div>

            {taken ? (
              <div className={cx(card, 'mt-4 flex items-center gap-3 p-3.5')}>
                <ChiefAvatar look={taken.chief.look} size={34} />
                <p className="min-w-0 flex-1 text-[13.5px] text-fg">
                  {taken.chief.name} is already the Chief of {taken.projectName ?? 'this project'}.
                </p>
                <button
                  type="button"
                  onClick={() => onOpenChief(taken)}
                  className={cx(primaryButton, 'h-8 px-3')}
                >
                  Open {taken.chief.name}
                </button>
              </div>
            ) : (
              <>
                {!view && project !== null && project.leads.length > 0 ? (
                  <div className="mt-4">
                    <Choice label="Chat">
                      <TextPicker
                        label="Chat"
                        side="bottom"
                        value={adopt}
                        options={[
                          { value: FRESH, label: 'Start a new chat' },
                          ...project.leads.map((entry) => ({
                            value: entry.id,
                            label: `Carry on “${entry.title || 'Untitled session'}”`,
                          })),
                        ]}
                        onChange={(next) => {
                          setAdopt(next)
                          // The session's own model shows, not one picked for a new chat.
                          setPicked(null)
                        }}
                        menuClassName="w-80"
                      />
                    </Choice>
                  </div>
                ) : null}
                <div className="chief-form-fields mt-4">
                  <BrainField
                    label="Chief runs on"
                    brain={brain}
                    unchosen="Choose a model"
                    onChange={setPicked}
                  />
                  <BrainField
                    label="Its agents run on"
                    brain={agents}
                    unchosen="Same as the Chief"
                    onChange={setAgents}
                    onClear={() => setAgents(null)}
                  />
                </div>
                <label className="mt-4 block">
                  <span className={LABEL}>Always do this</span>
                  <textarea
                    value={instructions}
                    onChange={(event) => setInstructions(event.target.value)}
                    maxLength={CHIEF_INSTRUCTIONS_MAX}
                    rows={2}
                    placeholder="Run the tests before calling anything done"
                    className={cx(
                      INPUT,
                      'ari-scroll block max-h-[34vh] min-h-16 resize-none py-2 leading-5 [field-sizing:content]',
                    )}
                  />
                </label>
              </>
            )}

            {error ? (
              <p role="alert" className="mt-3 text-[13px] text-danger">
                {error}
              </p>
            ) : null}
            <div className="mt-[18px] flex flex-wrap items-center gap-2">
              {taken ? null : (
                <button
                  type="submit"
                  disabled={busy || missing !== null}
                  className={cx(primaryButton, 'h-8 px-3.5 text-[13px]')}
                >
                  {view ? (busy ? 'Saving…' : 'Save') : busy ? 'Creating…' : 'Create Chief'}
                </button>
              )}
              <button
                type="button"
                onClick={onCancel}
                className={cx(outlineButton, 'h-8 px-3.5 text-[13px]')}
              >
                Cancel
              </button>
              {taken === null && missing !== null ? (
                <span className="text-[12.5px] text-fg-subtle">{missing}</span>
              ) : null}
              {view ? (
                <button
                  type="button"
                  onClick={() => setRemoving(true)}
                  className={cx(destructiveButton, 'ml-auto h-8')}
                >
                  Remove Chief
                </button>
              ) : null}
            </div>
          </form>
        </div>
      </div>
      {view ? (
        <Dialog open={removing} onOpenChange={setRemoving}>
          <Dialog.Content>
            <Dialog.Title>Remove {view.chief.name}?</Dialog.Title>
            <Dialog.Description className="mt-1.5 leading-5">
              {projectName ?? 'The project'} will have no Chief. The chat stays in your sessions,
              and so do the agents, their worktrees and every project file. Work that is running
              carries on.
            </Dialog.Description>
            <div className="mt-5 flex justify-end gap-1.5">
              <button type="button" onClick={() => setRemoving(false)} className={quietButton}>
                Keep {view.chief.name}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={() => void remove()}
                className={destructiveButton}
              >
                Remove
              </button>
            </div>
          </Dialog.Content>
        </Dialog>
      ) : null}
    </section>
  )
}
