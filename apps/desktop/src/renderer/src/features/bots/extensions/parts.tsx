import type { BotView, SecretField } from '@ari/contracts/bots'
import { cx } from '../../../lib/recipes'
import { SETTINGS_FIELD_CLASS } from '../../settings/SettingsSection'
import { entryIcon } from './entry-icons'
import { SERVER_STATE_LABEL, type BotScope, type ServerState } from './extensions-data'

export const LABEL = 'text-[13px] font-medium text-fg'
export const HINT = 'text-[12.5px] leading-5 text-fg-subtle'
export const ERROR = 'text-[12.5px] leading-5 text-danger'
export const FIELD = cx(SETTINGS_FIELD_CLASS, 'w-full')
export const AREA = cx(
  SETTINGS_FIELD_CLASS,
  'h-auto w-full resize-none py-2 font-mono text-xs leading-5',
)

/**
 * A neutral tile with the entry's icon. A server the user added by hand has no
 * icon, so it shows its initial.
 */
export function EntryTile({ name, size = 32 }: { name: string; size?: number }) {
  return (
    <span
      aria-hidden
      style={{ width: size, height: size, fontSize: Math.round(size * 0.42) }}
      className="inline-grid shrink-0 place-items-center rounded-lg border border-border bg-fg/5 font-medium text-fg-muted"
    >
      {entryIcon(name, Math.round(size * 0.5)) ?? name.trim().charAt(0).toUpperCase()}
    </span>
  )
}

/** A server's state as quiet text with a dot; only "needs setup" takes a colour. */
export function StateText({ state }: { state: ServerState }) {
  return (
    <span
      data-state={state}
      className={cx(
        'inline-flex shrink-0 items-center gap-1.5 text-[12.5px]',
        state === 'needs-setup' ? 'text-warning' : 'text-fg-subtle',
      )}
    >
      <span
        aria-hidden
        className={cx(
          'size-1.5 rounded-full',
          state === 'connected'
            ? 'bg-success'
            : state === 'needs-setup'
              ? 'bg-warning'
              : 'bg-fg/25',
        )}
      />
      {SERVER_STATE_LABEL[state]}
    </span>
  )
}

/** "All bots" or a set of specific ones. */
export function BotPicker({
  bots,
  scope,
  onChange,
  allHint,
}: {
  bots: readonly BotView[]
  scope: BotScope
  onChange: (scope: BotScope) => void
  /** What "All bots" means for this kind of thing. */
  allHint: string
}) {
  const ids = scope.all ? [] : scope.ids
  return (
    <fieldset className="flex flex-col gap-1.5">
      <legend className={cx(LABEL, 'mb-1.5')}>Which bots</legend>
      <label className="flex items-center gap-2 text-[13px] text-fg">
        <input
          type="radio"
          name="bot-scope"
          checked={scope.all}
          onChange={() => onChange({ all: true })}
          className="accent-fg"
        />
        All bots
        <span className="text-fg-subtle">{allHint}</span>
      </label>
      <label className="flex items-center gap-2 text-[13px] text-fg">
        <input
          type="radio"
          name="bot-scope"
          checked={!scope.all}
          onChange={() => onChange({ all: false, ids })}
          className="accent-fg"
        />
        Only these
      </label>
      {!scope.all ? (
        bots.length === 0 ? (
          <p className={cx(HINT, 'pl-6')}>There are no bots yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-x-4 gap-y-1 pl-6">
            {bots.map(({ bot }) => (
              <li key={bot.id}>
                <label className="flex items-center gap-2 text-[13px] text-fg-muted">
                  <input
                    type="checkbox"
                    checked={ids.includes(bot.id)}
                    onChange={(event) =>
                      onChange({
                        all: false,
                        ids: event.target.checked
                          ? [...ids, bot.id]
                          : ids.filter((id) => id !== bot.id),
                      })
                    }
                    className="accent-fg"
                  />
                  {bot.name}
                </label>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </fieldset>
  )
}

/**
 * Password inputs for a server's secrets. A stored value is never sent to the
 * renderer, so a field that has one shows "Saved" and stays empty; typing
 * replaces it, and leaving it empty keeps what is stored.
 */
export function SecretFields({
  fields,
  saved,
  values,
  onChange,
}: {
  fields: readonly SecretField[]
  /** Keys that already have a stored value. */
  saved: readonly string[]
  values: Readonly<Record<string, string>>
  onChange: (key: string, value: string) => void
}) {
  if (fields.length === 0) return null
  return (
    <div className="flex flex-col gap-3">
      {fields.map((field) => {
        const isSaved = saved.includes(field.key)
        return (
          <label key={field.key} className="flex flex-col gap-1.5">
            <span className={cx(LABEL, 'flex items-center gap-2')}>
              {field.label}
              {field.optional === true ? (
                <span className="font-normal text-fg-subtle">Optional</span>
              ) : null}
              {isSaved ? <span className="font-normal text-success">Saved</span> : null}
            </span>
            <input
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={values[field.key] ?? ''}
              onChange={(event) => onChange(field.key, event.target.value)}
              placeholder={isSaved ? 'Saved. Type to replace it.' : field.key}
              className={FIELD}
            />
            {field.help ? <span className={HINT}>{field.help}</span> : null}
          </label>
        )
      })}
    </div>
  )
}
