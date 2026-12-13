import { Check } from 'lucide-react'
import type { BotView, SecretField } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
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

/** "All bots" or a set of specific ones, using a modern segmented control and bot pills. */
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
  const toggleBot = (botId: string): void => {
    const has = ids.includes(botId)
    onChange({
      all: false,
      ids: has ? ids.filter((id) => id !== botId) : [...ids, botId],
    })
  }
  return (
    <fieldset className="flex flex-col gap-2.5">
      <legend className={cx(LABEL, 'mb-1')}>Which bots</legend>
      <div className="flex flex-wrap items-center gap-3">
        <div
          role="radiogroup"
          aria-label="Which bots"
          className="inline-flex rounded-lg bg-surface-2 p-[3px]"
        >
          <button
            type="button"
            role="radio"
            aria-checked={scope.all}
            onClick={() => onChange({ all: true })}
            className={cx(
              'inline-flex h-7 items-center rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
              scope.all ? 'bg-bg text-fg shadow-1' : 'text-fg-subtle hover:text-fg',
            )}
          >
            All bots
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={!scope.all}
            onClick={() => onChange({ all: false, ids })}
            className={cx(
              'inline-flex h-7 items-center rounded-md px-3 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
              !scope.all ? 'bg-bg text-fg shadow-1' : 'text-fg-subtle hover:text-fg',
            )}
          >
            Only these
          </button>
        </div>
        {scope.all ? <span className={HINT}>{allHint}</span> : null}
      </div>

      {!scope.all ? (
        bots.length === 0 ? (
          <p className={HINT}>There are no bots yet.</p>
        ) : (
          <ul className="flex flex-wrap gap-2 pt-0.5">
            {bots.map(({ bot }) => {
              const selected = ids.includes(bot.id)
              return (
                <li key={bot.id}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={selected}
                    onClick={() => toggleBot(bot.id)}
                    className={cx(
                      'inline-flex h-9 items-center gap-2 rounded-xl border px-2.5 text-[13px] font-medium transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
                      selected
                        ? 'border-accent bg-accent/10 text-fg'
                        : 'border-border bg-surface-0/50 text-fg-muted hover:border-border-strong hover:text-fg',
                    )}
                  >
                    <BotAvatar look={bot.look} size={20} />
                    <span className="max-w-[140px] truncate">{bot.name}</span>
                    <span
                      aria-hidden
                      className={cx(
                        'flex size-4 items-center justify-center rounded-full border transition-colors',
                        selected
                          ? 'border-accent bg-accent text-bg'
                          : 'border-border-strong bg-transparent',
                      )}
                    >
                      {selected ? <Check size={10} strokeWidth={2.5} /> : null}
                    </span>
                  </button>
                </li>
              )
            })}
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
