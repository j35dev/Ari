import { useState, type FormEvent } from 'react'
import {
  BOT_NAME_MAX,
  TEAM_MAX_BOTS,
  TEAM_MIN_BOTS,
  type BotView,
  type Team,
} from '@ari/contracts/bots'
import { Dialog } from '@ari/ui/dialog'
import { cx, primaryButton, quietButton } from '../../../lib/recipes'
import { SETTINGS_FIELD_CLASS } from '../../settings/SettingsSection'
import { BotAvatar } from '@ari/ui/bot-avatar'

const LABEL = 'text-[13px] font-medium text-fg'
const ERROR = 'mt-1 text-xs text-danger'

export interface TeamFormValue {
  name: string
  botIds: string[]
  leadBotId: string | null
}

export interface TeamFormErrors {
  name?: string
  bots?: string
}

/** Checks a team before it is sent: a name, and two to six bots. */
export function validateTeam(
  value: TeamFormValue,
): { ok: true; team: TeamFormValue } | { ok: false; errors: TeamFormErrors } {
  const errors: TeamFormErrors = {}
  const name = value.name.trim()
  if (!name) errors.name = 'Give the team a name.'
  if (value.botIds.length < TEAM_MIN_BOTS) errors.bots = 'Pick at least two bots.'
  else if (value.botIds.length > TEAM_MAX_BOTS)
    errors.bots = `A team has at most ${String(TEAM_MAX_BOTS)} bots.`
  if (errors.name || errors.bots) return { ok: false, errors }
  return {
    ok: true,
    team: {
      name,
      botIds: value.botIds,
      // A lead that was unpicked afterwards is no lead.
      leadBotId:
        value.leadBotId !== null && value.botIds.includes(value.leadBotId) ? value.leadBotId : null,
    },
  }
}

/**
 * The one dialog behind a new team and each edit of an existing one. `fields`
 * picks what it asks for, so renaming is one input and choosing a lead is one
 * select, while the rules stay in one place.
 */
export function TeamFormDialog({
  title,
  description,
  submitLabel,
  fields,
  bots,
  team,
  onSubmit,
  onClose,
}: {
  title: string
  description: string
  submitLabel: string
  fields: readonly ('name' | 'bots' | 'lead')[]
  bots: readonly BotView[]
  /** The team being edited; absent for a new one. */
  team?: Team
  /** Rejects with the reason when the team could not be saved; the dialog then stays open. */
  onSubmit: (value: TeamFormValue) => Promise<void>
  onClose: () => void
}) {
  const [value, setValue] = useState<TeamFormValue>({
    name: team?.name ?? '',
    botIds: team?.botIds ?? [],
    leadBotId: team?.leadBotId ?? null,
  })
  const [errors, setErrors] = useState<TeamFormErrors>({})
  const [failure, setFailure] = useState<string | null>(null)
  const [saving, setSaving] = useState(false)
  const full = value.botIds.length >= TEAM_MAX_BOTS
  const picked = value.botIds.flatMap((id) => bots.find((view) => view.bot.id === id) ?? [])

  const toggle = (botId: string): void =>
    setValue((current) => {
      const botIds = current.botIds.includes(botId)
        ? current.botIds.filter((id) => id !== botId)
        : [...current.botIds, botId]
      return {
        ...current,
        botIds,
        leadBotId:
          current.leadBotId !== null && botIds.includes(current.leadBotId)
            ? current.leadBotId
            : null,
      }
    })

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const result = validateTeam(value)
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setFailure(null)
    setSaving(true)
    try {
      await onSubmit(result.team)
      onClose()
    } catch (reason) {
      setFailure(
        reason instanceof Error && reason.message ? reason.message : 'The team could not be saved.',
      )
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>{title}</Dialog.Title>
        <Dialog.Description>{description}</Dialog.Description>
        <form className="mt-4 flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
          {fields.includes('name') ? (
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Name</span>
              <input
                value={value.name}
                onChange={(e) => setValue((current) => ({ ...current, name: e.target.value }))}
                placeholder="Launch crew"
                maxLength={BOT_NAME_MAX}
                autoFocus
                aria-invalid={errors.name !== undefined}
                className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
              />
              {errors.name ? <span className={ERROR}>{errors.name}</span> : null}
            </label>
          ) : null}

          {fields.includes('bots') ? (
            <div className="flex flex-col gap-2">
              <span id="team-bots" className={LABEL}>
                Bots
                <span className="ml-2 font-normal tabular-nums text-fg-subtle">
                  {value.botIds.length} of {TEAM_MAX_BOTS}
                </span>
              </span>
              {bots.length < TEAM_MIN_BOTS ? (
                <p className="text-[13px] text-fg-subtle">
                  A team needs at least two bots. Make another bot first.
                </p>
              ) : (
                <div role="group" aria-labelledby="team-bots" className="grid grid-cols-2 gap-1.5">
                  {bots.map(({ bot }) => {
                    const on = value.botIds.includes(bot.id)
                    return (
                      <button
                        key={bot.id}
                        type="button"
                        aria-pressed={on}
                        // A full team takes no more; picked bots can still be dropped.
                        disabled={!on && full}
                        onClick={() => toggle(bot.id)}
                        className="flex min-w-0 items-center gap-2.5 rounded-lg border border-border px-2.5 py-2 text-left transition-colors hover:bg-fg/5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring disabled:pointer-events-none disabled:opacity-40 aria-pressed:border-border-strong aria-pressed:bg-fg/9"
                      >
                        <BotAvatar look={bot.look} size={26} />
                        <span className="flex min-w-0 flex-col">
                          <span className="truncate text-[13px] font-medium text-fg">
                            {bot.name}
                          </span>
                          {bot.role ? (
                            <span className="truncate text-xs text-fg-subtle">{bot.role}</span>
                          ) : null}
                        </span>
                      </button>
                    )
                  })}
                </div>
              )}
              {errors.bots ? <p className={ERROR}>{errors.bots}</p> : null}
            </div>
          ) : null}

          {fields.includes('lead') ? (
            <label className="flex flex-col gap-1.5">
              <span className={LABEL}>Lead</span>
              <select
                value={value.leadBotId ?? ''}
                onChange={(e) =>
                  setValue((current) => ({ ...current, leadBotId: e.target.value || null }))
                }
                className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
              >
                <option value="">No lead</option>
                {picked.map(({ bot }) => (
                  <option key={bot.id} value={bot.id}>
                    {bot.name}
                  </option>
                ))}
              </select>
              <span className="text-xs text-fg-subtle">
                The lead answers a message that names nobody. Without one, the first bot does.
              </span>
            </label>
          ) : null}

          {failure ? (
            <p role="alert" className="text-[13px] text-danger">
              {failure}
            </p>
          ) : null}

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className={primaryButton}>
              {saving ? 'Saving…' : submitLabel}
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}
