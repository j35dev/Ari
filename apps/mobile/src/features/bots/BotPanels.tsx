import { useMemo, useState, type ReactNode } from 'react'
import { Play, Plus, X } from 'lucide-react'
import type { Message } from '@ari/contracts/message'
import type { RemoteBotDetails } from '@ari/contracts/remote'
import type { BotRoutine } from '@ari/contracts/bots'
import type { Card } from '@ari/contracts/bot-cards'
import { dayClock, routineLine, runDetail } from '@ari/contracts/bot-format'
import {
  emptyRoutineForm,
  routineFormOf,
  validateRoutine,
  type RoutineErrors,
  type RoutineForm,
} from '@ari/contracts/bot-routine-form'
import { FoldMark } from '@ari/ui/fold-mark'
import { BottomSheet } from '../../components/ui'
import { BotCard, cardSegments, type BotCards } from './BotCard'

/** A bot command without its bot: the screen adds which bot, sends it, and reloads. */
export type BotSend = (command: { op: string } & Record<string, unknown>) => Promise<unknown>

interface DatedCard {
  card: Card
  at: number
}

/** Every finished card in the loaded chat, newest first, each once. */
export function chatCards(messages: readonly Message[], cards: BotCards): DatedCard[] {
  const seen = new Set<string>()
  const out: DatedCard[] = []
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]!
    if (message.role !== 'assistant') continue
    const found: Card[] = []
    for (const part of message.parts)
      if (part.type === 'text')
        for (const segment of cardSegments(part.text, cards.platform))
          if (segment.kind === 'card' && segment.card.complete) found.push(segment.card)
    for (const card of found.reverse()) {
      if (seen.has(card.id)) continue
      seen.add(card.id)
      out.push({ card, at: message.createdAt })
    }
  }
  return out
}

function dayLabel(at: number, now = Date.now()): string {
  const start = (time: number): number => new Date(time).setHours(0, 0, 0, 0)
  const days = Math.round((start(now) - start(at)) / 86_400_000)
  if (days === 0) return 'Today'
  if (days === 1) return 'Yesterday'
  return new Date(at).toLocaleDateString(undefined, {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
  })
}

/** Everything the bot handed over, what still needs the user first. */
export function BotInbox({
  messages,
  cards,
  earlier,
}: {
  messages: readonly Message[]
  cards: BotCards
  /** Older messages the phone has not loaded; their cards are not shown here. */
  earlier: number
}): ReactNode {
  const [view, setView] = useState<'open' | 'done'>('open')
  const handed = useMemo(() => chatCards(messages, cards), [messages, cards])
  const open = handed.filter((entry) => !cards.get(entry.card.id)?.status)
  const done = handed.filter((entry) => cards.get(entry.card.id)?.status)
  const shown = view === 'open' ? open : done
  const days: { label: string; entries: DatedCard[] }[] = []
  for (const entry of shown) {
    const label = dayLabel(entry.at)
    const last = days.at(-1)
    if (last?.label === label) last.entries.push(entry)
    else days.push({ label, entries: [entry] })
  }
  return (
    <div>
      <div role="group" aria-label="Inbox" className="flex gap-1.5">
        {(
          [
            ['open', 'Open', open.length],
            ['done', 'Done', done.length],
          ] as const
        ).map(([id, label, count]) => (
          <button
            key={id}
            type="button"
            aria-pressed={view === id}
            onClick={() => setView(id)}
            className="control-chip rounded-[11px] px-3 aria-pressed:bg-surface-2 aria-pressed:font-medium aria-pressed:text-fg"
          >
            {label} <span className="tabular-nums opacity-70">{count}</span>
          </button>
        ))}
      </div>
      {shown.length === 0 ? (
        <p className="py-8 text-center text-sm text-fg-muted">
          {view === 'open'
            ? handed.length === 0
              ? 'Drafts, emails, checklists and finds the bot hands you collect here.'
              : 'All caught up.'
            : 'Nothing finished or dismissed yet.'}
        </p>
      ) : (
        days.map((day) => (
          <section key={day.label} aria-label={day.label}>
            <h3 className="pt-4 text-xs text-fg-subtle">{day.label}</h3>
            {day.entries.map((entry) => (
              <BotCard key={entry.card.id} card={entry.card} cards={cards} />
            ))}
          </section>
        ))
      )}
      {earlier > 0 && (
        <p className="pt-2 text-center text-xs text-fg-subtle">
          Show earlier messages in Chat to include older cards.
        </p>
      )}
    </div>
  )
}

function Toggle({
  on,
  label,
  disabled,
  onChange,
}: {
  on: boolean
  label: string
  disabled?: boolean
  onChange: (next: boolean) => void
}): ReactNode {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={on}
      aria-label={label}
      disabled={disabled}
      onClick={() => onChange(!on)}
      className="flex min-h-11 shrink-0 items-center disabled:opacity-40"
    >
      <span
        className={`flex h-7 w-12 items-center rounded-full border px-0.5 transition-colors ${on ? 'border-accent bg-accent' : 'border-border bg-surface-2'}`}
      >
        <span
          className={`size-5 rounded-full transition-transform ${on ? 'translate-x-5 bg-fg-on-accent' : 'bg-fg-subtle'}`}
        />
      </span>
    </button>
  )
}

/** The bot's schedule: what runs when, switches, and the last few runs. */
export function BotRoutines({
  details,
  send,
  disabled,
}: {
  details: RemoteBotDetails
  send: BotSend
  disabled: boolean
}): ReactNode {
  const [editing, setEditing] = useState<BotRoutine | 'new' | null>(null)
  const now = Date.now()
  return (
    <div>
      <ul className="divide-y divide-border">
        {details.routines.map((routine) => (
          <li key={routine.id} className="flex items-center gap-3 py-2">
            <button
              type="button"
              className="min-h-12 min-w-0 flex-1 text-left"
              onClick={() => setEditing(routine)}
            >
              <span className="block truncate text-[15px] font-medium">{routine.name}</span>
              <span className="block text-[13px] leading-snug text-fg-muted [overflow-wrap:anywhere]">
                {routineLine(routine, now)}
              </span>
            </button>
            <Toggle
              on={routine.enabled}
              label={`${routine.name} on`}
              disabled={disabled}
              onChange={(enabled) =>
                void send({ op: 'bots.routine.update', routineId: routine.id, patch: { enabled } })
              }
            />
          </li>
        ))}
      </ul>
      {details.routines.length === 0 && (
        <p className="py-6 text-center text-sm leading-relaxed text-fg-muted">
          Routines run the bot on a schedule: a morning brief, a check every hour, a reminder once.
        </p>
      )}
      <button
        type="button"
        className="secondary-button mt-3 w-full"
        disabled={disabled}
        onClick={() => setEditing('new')}
      >
        <Plus size={16} aria-hidden />
        New routine
      </button>
      {details.runs.length > 0 && (
        <section aria-label="Recent runs" className="mt-6">
          <h3 className="pb-1 text-xs text-fg-subtle">Recent runs</h3>
          <ul>
            {details.runs.map((run) => {
              const result = run.outcome === 'running' ? null : run.detail
              return (
                <li key={run.id} className="flex gap-3 py-2.5 text-[13px] leading-5">
                  <span aria-hidden className="flex h-5 w-3.5 shrink-0 items-center justify-center">
                    {run.outcome === 'running' ? (
                      <FoldMark width={14} />
                    ) : (
                      <span
                        className={`size-1.5 rounded-full ${run.outcome === 'failed' ? 'bg-danger' : run.outcome === 'skipped' ? 'bg-fg-subtle' : 'bg-success'}`}
                      />
                    )}
                  </span>
                  <div className="min-w-0 flex-1">
                    <div className="flex gap-3">
                      <span className="min-w-0 flex-1 truncate">{run.name}</span>
                      <span className="shrink-0 text-fg-muted">
                        {dayClock(run.startedAt, now)}
                        {!result && ` · ${runDetail(run, now)}`}
                      </span>
                    </div>
                    {result && (
                      <p className="line-clamp-2 text-fg-muted [overflow-wrap:anywhere]">
                        {result}
                      </p>
                    )}
                  </div>
                </li>
              )
            })}
          </ul>
        </section>
      )}
      {editing !== null && (
        <RoutineSheet
          routine={editing === 'new' ? null : editing}
          send={send}
          onClose={() => setEditing(null)}
        />
      )}
    </div>
  )
}

const DAYS = ['S', 'M', 'T', 'W', 'T', 'F', 'S']
const DAY_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

function RoutineSheet({
  routine,
  send,
  onClose,
}: {
  routine: BotRoutine | null
  send: BotSend
  onClose: () => void
}): ReactNode {
  const [form, setForm] = useState<RoutineForm>(() =>
    routine === null ? emptyRoutineForm(Date.now()) : routineFormOf(routine, Date.now()),
  )
  const [errors, setErrors] = useState<RoutineErrors>({})
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const change = (patch: Partial<RoutineForm>): void =>
    setForm((current) => ({ ...current, ...patch }))
  const act = async (command: Parameters<BotSend>[0]): Promise<void> => {
    setBusy(true)
    setFailure(null)
    try {
      await send(command)
      onClose()
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
    } finally {
      setBusy(false)
    }
  }
  const save = (): void => {
    const checked = validateRoutine(form, Date.now())
    if (!checked.ok) {
      setErrors(checked.errors)
      return
    }
    setErrors({})
    void act(
      routine === null
        ? { op: 'bots.routine.add', routine: checked.routine }
        : { op: 'bots.routine.update', routineId: routine.id, patch: checked.routine },
    )
  }
  const error = (field: keyof RoutineErrors): ReactNode =>
    errors[field] === undefined ? null : <p className="mt-1 text-xs text-danger">{errors[field]}</p>
  return (
    <BottomSheet title={routine === null ? 'New routine' : routine.name} onClose={onClose}>
      <div className="max-h-[70dvh] space-y-3 overflow-y-auto pb-2">
        <label className="block">
          <span className="mb-1 block text-xs text-fg-muted">Name</span>
          <input
            value={form.name}
            maxLength={60}
            onChange={(event) => change({ name: event.target.value })}
            placeholder="Morning brief"
            className="computer-field"
          />
          {error('name')}
        </label>
        <label className="block">
          <span className="mb-1 block text-xs text-fg-muted">What it should do</span>
          <textarea
            value={form.prompt}
            rows={4}
            onChange={(event) => change({ prompt: event.target.value })}
            placeholder="Find what changed overnight and hand me the three things worth reading."
            className="computer-field resize-none py-2.5 leading-relaxed"
          />
          {error('prompt')}
        </label>
        <div role="group" aria-label="When" className="flex gap-1.5">
          {(
            [
              ['daily', 'Daily'],
              ['every', 'Repeat'],
              ['once', 'Once'],
            ] as const
          ).map(([kind, label]) => (
            <button
              key={kind}
              type="button"
              aria-pressed={form.kind === kind}
              onClick={() => change({ kind })}
              className="control-chip rounded-[11px] px-3 aria-pressed:bg-surface-2 aria-pressed:font-medium aria-pressed:text-fg"
            >
              {label}
            </button>
          ))}
        </div>
        {form.kind === 'daily' && (
          <div className="space-y-2">
            <input
              type="time"
              aria-label="Time"
              value={form.time}
              onChange={(event) => change({ time: event.target.value })}
              className="computer-field"
            />
            <div role="group" aria-label="Days" className="grid grid-cols-7 gap-1">
              {DAYS.map((label, day) => (
                <button
                  key={day}
                  type="button"
                  aria-pressed={form.days.includes(day)}
                  aria-label={DAY_NAMES[day]}
                  onClick={() =>
                    change({
                      days: form.days.includes(day)
                        ? form.days.filter((entry) => entry !== day)
                        : [...form.days, day],
                    })
                  }
                  className="h-10 rounded-full bg-surface-2 text-xs aria-pressed:bg-fg aria-pressed:text-bg"
                >
                  {label}
                </button>
              ))}
            </div>
            {error('time')}
          </div>
        )}
        {form.kind === 'every' && (
          <div>
            <div className="flex items-center gap-2">
              <span className="text-sm text-fg-muted">Every</span>
              <input
                inputMode="numeric"
                aria-label="Interval"
                value={form.everyValue}
                onChange={(event) => change({ everyValue: event.target.value })}
                className="computer-field w-20"
              />
              <select
                aria-label="Unit"
                value={form.everyUnit}
                onChange={(event) =>
                  change({ everyUnit: event.target.value as RoutineForm['everyUnit'] })
                }
                className="computer-field w-32"
              >
                <option value="minutes">minutes</option>
                <option value="hours">hours</option>
                <option value="days">days</option>
              </select>
            </div>
            {error('every')}
          </div>
        )}
        {form.kind === 'once' && (
          <div>
            <div className="flex gap-2">
              <input
                type="date"
                aria-label="Date"
                value={form.date}
                onChange={(event) => change({ date: event.target.value })}
                className="computer-field min-w-0"
              />
              <input
                type="time"
                aria-label="Time"
                value={form.onceTime}
                onChange={(event) => change({ onceTime: event.target.value })}
                className="computer-field w-32"
              />
            </div>
            {error('once')}
          </div>
        )}
        <div className="flex items-center gap-3">
          <span className="min-w-0 flex-1 text-sm">
            Quiet
            <span className="block text-xs text-fg-muted">
              No notification when there is nothing new.
            </span>
          </span>
          <Toggle on={form.quiet} label="Quiet" onChange={(quiet) => change({ quiet })} />
        </div>
        {failure !== null && (
          <p role="alert" className="error-banner">
            {failure}
          </p>
        )}
        <button type="button" className="primary-button w-full" disabled={busy} onClick={save}>
          {routine === null ? 'Add routine' : 'Save'}
        </button>
        {routine !== null && (
          <div className="flex gap-2">
            <button
              type="button"
              className="secondary-button flex-1"
              disabled={busy || !routine.enabled}
              onClick={() => void act({ op: 'bots.routine.run', routineId: routine.id })}
            >
              <Play size={15} aria-hidden />
              Run now
            </button>
            <button
              type="button"
              className="secondary-button flex-1 text-danger"
              disabled={busy}
              onClick={() => void act({ op: 'bots.routine.remove', routineId: routine.id })}
            >
              Remove
            </button>
          </div>
        )}
      </div>
    </BottomSheet>
  )
}

/** What the bot keeps between chats; the user can add a fact or take one away. */
export function BotMemory({
  details,
  send,
  disabled,
}: {
  details: RemoteBotDetails
  send: BotSend
  disabled: boolean
}): ReactNode {
  const [text, setText] = useState('')
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const add = async (): Promise<void> => {
    if (!text.trim()) return
    setBusy(true)
    setFailure(null)
    try {
      await send({ op: 'bots.memory.add', text: text.trim() })
      setText('')
    } catch (error) {
      setFailure(error instanceof Error ? error.message : 'Your computer refused that.')
    } finally {
      setBusy(false)
    }
  }
  return (
    <div>
      <form
        className="flex gap-2"
        onSubmit={(event) => {
          event.preventDefault()
          void add()
        }}
      >
        <input
          value={text}
          onChange={(event) => setText(event.target.value)}
          placeholder="Something it should remember"
          aria-label="New memory"
          maxLength={500}
          disabled={disabled}
          className="computer-field min-w-0 flex-1"
        />
        <button
          type="submit"
          className="secondary-button shrink-0"
          disabled={disabled || busy || !text.trim()}
        >
          Add
        </button>
      </form>
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      {details.facts.length === 0 ? (
        <p className="py-6 text-center text-sm leading-relaxed text-fg-muted">
          Nothing yet. The bot saves what it learns about you and its work here.
        </p>
      ) : (
        <ul className="mt-2 divide-y divide-border">
          {details.facts.map((fact) => (
            <li key={fact.id} className="flex items-start gap-2 py-2.5">
              <span className="min-w-0 flex-1 text-[15px] leading-snug [overflow-wrap:anywhere]">
                {fact.text}
                <span className="mt-0.5 block text-xs text-fg-subtle">
                  {fact.by === 'user' ? 'You' : 'Learned'} · {dayClock(fact.at, Date.now())}
                </span>
              </span>
              <button
                type="button"
                aria-label={`Forget: ${fact.text}`}
                disabled={disabled}
                className="icon-button shrink-0 text-fg-muted"
                onClick={() => void send({ op: 'bots.memory.remove', factId: fact.id })}
              >
                <X size={16} />
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  )
}
