import { useState, type FormEvent } from 'react'
import { Clock, Play, Trash2 } from 'lucide-react'
import type { BotFact, BotRoutine, BotRoutineInput, BotRun } from '@ari/contracts/bots'
import { BOT_MEMORY_FACT_MAX, BOT_MEMORY_MAX_FACTS } from '@ari/contracts/bots'
import { Dialog } from '@ari/ui/dialog'
import { Switch } from '@ari/ui/switch'
import { cx, outlineButton, primaryButton, quietButton, rowAction } from '../../lib/recipes'
import { SETTINGS_FIELD_CLASS } from '../settings/SettingsSection'
import { dayClock, routineLine, runDetail, runDot } from '@ari/contracts/bot-format'
import {
  emptyRoutineForm,
  routineFormOf,
  validateRoutine,
  type EveryUnit,
  type RoutineErrors,
  type RoutineForm,
  type WatchKind,
} from '@ari/contracts/bot-routine-form'
import { useBotsState } from './bots-store'

const DAYS = [
  [1, 'Mon'],
  [2, 'Tue'],
  [3, 'Wed'],
  [4, 'Thu'],
  [5, 'Fri'],
  [6, 'Sat'],
  [0, 'Sun'],
] as const

const KINDS = [
  ['daily', 'Daily'],
  ['every', 'Every'],
  ['once', 'Once'],
  ['after', 'After another bot'],
] as const

const WATCH_KINDS: readonly (readonly [WatchKind, string])[] = [
  ['none', 'No, run every time'],
  ['url', 'A web page or feed changed'],
  ['file', 'A file or folder changed'],
  ['command', 'A command printed something new'],
]

const SEGMENT =
  'inline-flex h-7 items-center rounded-md px-2.5 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-fg/9 aria-pressed:text-fg'
const LABEL = 'text-[13px] font-medium text-fg'
const ERROR = 'mt-1 text-xs text-danger'

/** Adds a routine, or edits one: what to do, when, and whether quiet runs stay quiet. */
export function RoutineDialog({
  routine,
  botId,
  onSave,
  onClose,
}: {
  /** The routine being edited; absent to add one. */
  routine?: BotRoutine
  /** The current bot id, excluded from the upstream chain list. */
  botId?: string
  /** Resolves false when the save was rejected; the dialog then stays open. */
  onSave: (input: BotRoutineInput) => Promise<boolean>
  onClose: () => void
}) {
  const { bots } = useBotsState()
  const otherBots = (bots ?? []).filter((entry) => entry.bot.id !== (botId ?? routine?.botId))
  const [form, setForm] = useState<RoutineForm>(() =>
    routine ? routineFormOf(routine, Date.now()) : emptyRoutineForm(Date.now()),
  )
  const [errors, setErrors] = useState<RoutineErrors>({})
  const [saving, setSaving] = useState(false)
  const patch = (next: Partial<RoutineForm>): void =>
    setForm((current) => ({ ...current, ...next }))

  async function submit(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (saving) return
    const result = validateRoutine(form, Date.now())
    if (!result.ok) {
      setErrors(result.errors)
      return
    }
    setErrors({})
    setSaving(true)
    const saved = await onSave(result.routine)
    setSaving(false)
    if (saved) onClose()
  }

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <Dialog.Content>
        <Dialog.Title>{routine ? 'Edit routine' : 'New routine'}</Dialog.Title>
        <Dialog.Description>
          The bot runs this on its own and reports in its chat.
        </Dialog.Description>
        <form className="mt-4 flex flex-col gap-4" noValidate onSubmit={(e) => void submit(e)}>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>Name</span>
            <input
              value={form.name}
              onChange={(e) => patch({ name: e.target.value })}
              placeholder="Morning PR sweep"
              maxLength={60}
              aria-invalid={errors.name !== undefined}
              className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
            />
            {errors.name ? <span className={ERROR}>{errors.name}</span> : null}
          </label>
          <label className="flex flex-col gap-1.5">
            <span className={LABEL}>What to do</span>
            <textarea
              value={form.prompt}
              onChange={(e) => patch({ prompt: e.target.value })}
              placeholder="Check every open pull request and tell me what blocks a merge."
              rows={4}
              aria-invalid={errors.prompt !== undefined}
              className={cx(SETTINGS_FIELD_CLASS, 'h-auto w-full resize-none py-2 leading-5')}
            />
            {errors.prompt ? <span className={ERROR}>{errors.prompt}</span> : null}
          </label>

          <div className="flex flex-col gap-2">
            <span className={LABEL}>When</span>
            <div role="group" aria-label="Schedule" className="flex gap-0.5">
              {KINDS.map(([kind, label]) => (
                <button
                  key={kind}
                  type="button"
                  aria-pressed={form.kind === kind}
                  onClick={() => patch({ kind })}
                  className={SEGMENT}
                >
                  {label}
                </button>
              ))}
            </div>
            {form.kind === 'every' ? (
              <div>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="Interval"
                    inputMode="numeric"
                    value={form.everyValue}
                    onChange={(e) => patch({ everyValue: e.target.value })}
                    aria-invalid={errors.every !== undefined}
                    className={cx(SETTINGS_FIELD_CLASS, 'w-20')}
                  />
                  <select
                    aria-label="Interval unit"
                    value={form.everyUnit}
                    onChange={(e) => patch({ everyUnit: e.target.value as EveryUnit })}
                    className={SETTINGS_FIELD_CLASS}
                  >
                    <option value="minutes">minutes</option>
                    <option value="hours">hours</option>
                    <option value="days">days</option>
                  </select>
                </div>
                {errors.every ? <p className={ERROR}>{errors.every}</p> : null}
              </div>
            ) : form.kind === 'daily' ? (
              <div className="flex flex-col gap-2">
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    aria-label="Time"
                    type="time"
                    value={form.time}
                    onChange={(e) => patch({ time: e.target.value })}
                    aria-invalid={errors.time !== undefined}
                    className={SETTINGS_FIELD_CLASS}
                  />
                  <div role="group" aria-label="Days" className="flex gap-0.5">
                    {DAYS.map(([day, label]) => (
                      <button
                        key={day}
                        type="button"
                        aria-pressed={form.days.includes(day)}
                        onClick={() =>
                          patch({
                            days: form.days.includes(day)
                              ? form.days.filter((entry) => entry !== day)
                              : [...form.days, day],
                          })
                        }
                        className={cx(SEGMENT, 'px-2')}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>
                <p className="text-xs text-fg-subtle">No days picked means every day.</p>
                {errors.time ? <p className={ERROR}>{errors.time}</p> : null}
              </div>
            ) : form.kind === 'after' ? (
              <div className="flex flex-col gap-1.5">
                {otherBots.length === 0 ? (
                  <p className="text-xs text-fg-subtle">
                    You need a second bot for this. It runs when that bot finishes.
                  </p>
                ) : (
                  <select
                    aria-label="Trigger after bot"
                    value={form.sourceBotId}
                    onChange={(e) => patch({ sourceBotId: e.target.value, sourceRoutineId: '' })}
                    aria-invalid={errors.after !== undefined}
                    className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
                  >
                    <option value="">Choose a bot…</option>
                    {otherBots.map((entry) => (
                      <option key={entry.bot.id} value={entry.bot.id}>
                        {entry.bot.name}
                        {entry.bot.role ? `, ${entry.bot.role}` : ''}
                      </option>
                    ))}
                  </select>
                )}
                <p className="text-xs text-fg-subtle">
                  Starts when that bot finishes a routine, with its result in hand.
                </p>
                {errors.after ? <p className={ERROR}>{errors.after}</p> : null}
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-2">
                  <input
                    aria-label="Date"
                    type="date"
                    value={form.date}
                    onChange={(e) => patch({ date: e.target.value })}
                    aria-invalid={errors.once !== undefined}
                    className={SETTINGS_FIELD_CLASS}
                  />
                  <input
                    aria-label="Time"
                    type="time"
                    value={form.onceTime}
                    onChange={(e) => patch({ onceTime: e.target.value })}
                    aria-invalid={errors.once !== undefined}
                    className={SETTINGS_FIELD_CLASS}
                  />
                </div>
                {errors.once ? <p className={ERROR}>{errors.once}</p> : null}
              </div>
            )}
          </div>

          {form.kind === 'every' || form.kind === 'daily' ? (
            <div className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-2">
                <span className={LABEL}>Only run when something changed</span>
              </div>
              <select
                aria-label="Only run when something changed"
                value={form.watchKind}
                onChange={(e) => patch({ watchKind: e.target.value as WatchKind })}
                className={cx(SETTINGS_FIELD_CLASS, 'w-full')}
              >
                {WATCH_KINDS.map(([kind, label]) => (
                  <option key={kind} value={kind}>
                    {label}
                  </option>
                ))}
              </select>
              {form.watchKind !== 'none' ? (
                <>
                  <input
                    aria-label="Watch target"
                    value={form.watchTarget}
                    onChange={(e) => patch({ watchTarget: e.target.value })}
                    placeholder={
                      form.watchKind === 'url'
                        ? 'https://example.com/feed.xml'
                        : form.watchKind === 'file'
                          ? 'D:\\notes\\inbox.md'
                          : 'git status --porcelain'
                    }
                    aria-invalid={errors.watch !== undefined}
                    className={cx(SETTINGS_FIELD_CLASS, 'w-full font-mono text-xs')}
                  />
                  <p className="text-xs text-fg-subtle">
                    Ari checks on this PC first. When nothing changed, the bot is not started and
                    nothing is spent.
                  </p>
                  {errors.watch ? <p className={ERROR}>{errors.watch}</p> : null}
                </>
              ) : null}
            </div>
          ) : null}

          <div className="flex items-center justify-between gap-4">
            <div>
              <p id="routine-quiet" className={LABEL}>
                Quiet
              </p>
              <p className="text-[13px] text-fg-subtle">
                A run with nothing new leaves no unread mark and no notification.
              </p>
            </div>
            <Switch
              aria-labelledby="routine-quiet"
              checked={form.quiet}
              onCheckedChange={(quiet) => patch({ quiet })}
            />
          </div>

          <div className="flex justify-end gap-2">
            <button type="button" onClick={onClose} className={quietButton}>
              Cancel
            </button>
            <button type="submit" disabled={saving} className={primaryButton}>
              {saving ? 'Saving…' : routine ? 'Save' : 'Add routine'}
            </button>
          </div>
        </form>
      </Dialog.Content>
    </Dialog>
  )
}

/** A bot's routines: name, schedule, a switch, and on hover run now, edit, remove. */
export function RoutineList({
  routines,
  compact = false,
  onToggle,
  onRun,
  onEdit,
  onRemove,
}: {
  routines: readonly BotRoutine[]
  /** The panel's narrow form: a clock, the name, the schedule and a small switch. */
  compact?: boolean
  onToggle: (routine: BotRoutine, enabled: boolean) => void
  onRun?: (routine: BotRoutine) => void
  onEdit?: (routine: BotRoutine) => void
  onRemove?: (routine: BotRoutine) => void
}) {
  const { bots } = useBotsState()
  const botNameOf = (id: string) => bots?.find((entry) => entry.bot.id === id)?.bot.name
  const now = Date.now()
  if (routines.length === 0)
    return <p className="px-4 py-3 text-[13px] text-fg-subtle">No routines yet.</p>
  return (
    <ul className={compact ? undefined : 'divide-y divide-border'}>
      {routines.map((routine) => {
        const sourceName =
          routine.schedule.kind === 'after' ? botNameOf(routine.schedule.sourceBotId) : undefined
        return (
          <li
            key={routine.id}
            className={cx(
              'group/routine flex items-center gap-3 px-4',
              compact ? 'py-2' : 'py-2.5',
            )}
          >
            {compact ? (
              <Clock size={14} strokeWidth={1.7} aria-hidden className="shrink-0 text-fg-subtle" />
            ) : null}
            <div className="min-w-0 flex-1">
              {onEdit ? (
                <button
                  type="button"
                  onClick={() => onEdit(routine)}
                  className="block max-w-full truncate rounded-sm text-left text-sm font-medium text-fg hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
                >
                  {routine.name}
                </button>
              ) : (
                <p className="truncate text-sm font-medium text-fg">{routine.name}</p>
              )}
              <p
                className={cx(
                  'text-[13px] text-fg-subtle',
                  compact ? 'line-clamp-2 leading-[1.4]' : 'truncate',
                )}
              >
                {routineLine(routine, now, sourceName)}
              </p>
            </div>
            {onRun ? (
              <button
                type="button"
                aria-label={`Run ${routine.name} now`}
                title="Run now"
                onClick={() => onRun(routine)}
                className={cx(
                  rowAction,
                  'opacity-0 focus-visible:opacity-100 group-hover/routine:opacity-100',
                )}
              >
                <Play size={12} strokeWidth={1.8} aria-hidden />
              </button>
            ) : null}
            {onRemove ? (
              <button
                type="button"
                aria-label={`Remove ${routine.name}`}
                title="Remove"
                onClick={() => onRemove(routine)}
                className={cx(
                  rowAction,
                  'opacity-0 focus-visible:opacity-100 group-hover/routine:opacity-100',
                )}
              >
                <Trash2 size={12} strokeWidth={1.8} aria-hidden />
              </button>
            ) : null}
            <Switch
              aria-label={`${routine.name} enabled`}
              checked={routine.enabled}
              onCheckedChange={(enabled) => onToggle(routine, enabled)}
              className={compact ? 'scale-[0.85]' : undefined}
            />
          </li>
        )
      })}
    </ul>
  )
}

/** The newest runs: what ran, when, and how it went. */
export function RunList({ runs }: { runs: readonly BotRun[] }) {
  const now = Date.now()
  if (runs.length === 0)
    return <p className="px-4 py-3 text-[13px] text-fg-subtle">Nothing has run yet.</p>
  return (
    <ul className="divide-y divide-border">
      {runs.map((run) => (
        <li
          key={run.id}
          className="grid grid-cols-[14px_minmax(0,1fr)_auto] items-center gap-x-3 px-4 py-2.5 text-sm"
        >
          <span className="ari-status" data-status={runDot(run)} aria-hidden />
          <span className="truncate text-fg">{run.name}</span>
          <span className="max-w-64 truncate text-[12.5px] text-fg-subtle">
            {dayClock(run.startedAt, now)}, {runDetail(run, now)}
          </span>
        </li>
      ))}
    </ul>
  )
}

/** What the bot carries into every chat. Both the bot and the user can edit it. */
export function FactList({
  facts,
  onAdd,
  onRemove,
}: {
  facts: readonly BotFact[]
  /** Absent hides the add box: the overview only reads them. */
  onAdd?: (text: string) => Promise<boolean>
  onRemove?: (fact: BotFact) => void
}) {
  const [draft, setDraft] = useState('')
  const full = facts.length >= BOT_MEMORY_MAX_FACTS
  return (
    <div>
      {facts.length === 0 ? (
        <p className="px-4 py-2 text-[13px] text-fg-subtle">Nothing remembered yet.</p>
      ) : (
        <ul>
          {facts.map((fact) => (
            <li
              key={fact.id}
              className="group/fact flex items-start gap-2 px-4 py-1.5 text-[13.5px] leading-normal text-fg-muted"
            >
              <span className="min-w-0 flex-1">{fact.text}</span>
              {onRemove ? (
                <button
                  type="button"
                  aria-label={`Forget: ${fact.text}`}
                  title="Forget"
                  onClick={() => onRemove(fact)}
                  className={cx(
                    rowAction,
                    'opacity-0 focus-visible:opacity-100 group-hover/fact:opacity-100',
                  )}
                >
                  <Trash2 size={12} strokeWidth={1.8} aria-hidden />
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {onAdd ? (
        <form
          className="flex gap-2 px-4 pb-3 pt-2"
          onSubmit={(event) => {
            event.preventDefault()
            const text = draft.trim()
            if (text === '' || full) return
            void onAdd(text).then((added) => {
              if (added) setDraft('')
            })
          }}
        >
          <input
            aria-label="Something to remember"
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            maxLength={BOT_MEMORY_FACT_MAX}
            disabled={full}
            placeholder={full ? 'Memory is full' : 'Add something to remember'}
            className={cx(SETTINGS_FIELD_CLASS, 'min-w-0 flex-1')}
          />
          <button type="submit" disabled={draft.trim() === '' || full} className={outlineButton}>
            Add
          </button>
        </form>
      ) : null}
    </div>
  )
}
