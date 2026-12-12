import { useEffect, useState, type ReactNode } from 'react'
import {
  BOT_INSTRUCTIONS_MAX,
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  type BotPatch,
  type BotRoutine,
  type BotView,
} from '@ari/contracts/bots'
import { rpc } from '../../lib/rpc'
import { card, cx, primaryButton, quietButton } from '../../lib/recipes'
import { destructiveButton } from '../approvals/buttons'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BrainPickers, PERMISSION_OPTIONS } from './BotBrain'
import { moodOf } from '@ari/contracts/bot-format'
import { useBotDetails } from './bot-details'
import { errorText, refreshBots, upsertBot } from './bots-store'
import { FactList, RoutineDialog, RoutineList, RunList } from './BotRoutines'
import { ComputerSettings } from './computer/ComputerSettings'
import { BotWash } from './BotWash'
import { BotExtensionsCard } from './extensions/BotExtensionsCard'
import { LookPicker } from './LookPicker'

const CAPTION = 'mb-2 mt-[18px] flex items-center text-[13px] font-medium text-fg-subtle first:mt-0'
const SEGMENT =
  'inline-flex h-7 items-center rounded-md px-2.5 text-[13px] text-fg-subtle transition-colors hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-bg aria-pressed:text-fg aria-pressed:shadow-1'
const QUIET_FIELD =
  'w-full rounded-md bg-transparent px-1.5 -mx-1.5 hover:bg-fg/5 focus:bg-fg/5 focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring'

function Row({ label, hint, children }: { label: string; hint?: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-2.5">
      <div className="min-w-0">
        <p className="text-sm font-medium text-fg">{label}</p>
        {hint ? <p className="mt-0.5 text-[13px] text-fg-subtle">{hint}</p> : null}
      </div>
      {children}
    </div>
  )
}

/** A button that asks once more before it does something that cannot be undone. */
function ConfirmButton({
  label,
  confirm,
  onConfirm,
}: {
  label: string
  confirm: string
  onConfirm: () => void
}) {
  const [armed, setArmed] = useState(false)
  if (!armed)
    return (
      <button type="button" onClick={() => setArmed(true)} className={quietButton}>
        {label}
      </button>
    )
  return (
    <span className="inline-flex items-center gap-1">
      <button
        type="button"
        onClick={() => {
          setArmed(false)
          onConfirm()
        }}
        className={destructiveButton}
      >
        {confirm}
      </button>
      <button type="button" onClick={() => setArmed(false)} className={quietButton}>
        Cancel
      </button>
    </span>
  )
}

/**
 * Everything about one bot, all of it editable: its look, its brain, the
 * instructions it always runs under, its routines, what it remembers and what
 * it can use.
 */
export function BotProfile({
  view,
  onMessage,
  onDeleted,
}: {
  view: BotView
  onMessage: () => void
  onDeleted: () => void
}) {
  const { bot } = view
  const details = useBotDetails(bot.id)
  const [name, setName] = useState(bot.name)
  const [role, setRole] = useState(bot.role)
  const [instructions, setInstructions] = useState(bot.instructions)
  const [editing, setEditing] = useState<BotRoutine | 'new' | null>(null)
  const [error, setError] = useState<string | null>(null)

  // Another window, or the bot itself, may change these underneath.
  useEffect(() => setName(bot.name), [bot.name])
  useEffect(() => setRole(bot.role), [bot.role])
  useEffect(() => setInstructions(bot.instructions), [bot.instructions])

  const act = (call: () => Promise<unknown>, then?: () => void): void => {
    setError(null)
    void call().then(
      () => {
        then?.()
        void refreshBots()
      },
      (reason: unknown) => setError(errorText(reason)),
    )
  }
  const update = (patch: BotPatch): void =>
    act(async () => upsertBot(await rpc.invoke('bots.update', { botId: bot.id, patch })))

  const dirty = instructions !== bot.instructions

  return (
    <section
      aria-label={`${bot.name}'s profile`}
      className="ari-stage flex min-w-0 flex-1 flex-col"
    >
      <BotWash colour={bot.look.colour} tall />
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-11 pb-10 pt-[30px]">
        <header className="mb-[22px] flex items-center gap-[18px]">
          <BotAvatar look={bot.look} size={72} mood={moodOf(view)} />
          <div className="min-w-0 flex-1">
            <input
              aria-label="Name"
              value={name}
              maxLength={BOT_NAME_MAX}
              onChange={(event) => setName(event.target.value)}
              onBlur={() => {
                const next = name.trim()
                if (next === '') setName(bot.name)
                else if (next !== bot.name) update({ name: next })
              }}
              className={cx(QUIET_FIELD, 'ari-pixel text-4xl leading-none text-fg')}
            />
            <input
              aria-label="Role"
              value={role}
              maxLength={BOT_ROLE_MAX}
              placeholder="What this bot does, in one line"
              onChange={(event) => setRole(event.target.value)}
              onBlur={() => {
                if (role.trim() !== bot.role) update({ role: role.trim() })
              }}
              className={cx(
                QUIET_FIELD,
                'mt-1.5 text-sm text-fg-subtle placeholder:text-fg-subtle',
              )}
            />
          </div>
          <button type="button" onClick={onMessage} className={cx(primaryButton, 'h-[30px] px-3')}>
            Message
          </button>
        </header>
        {error || details.error ? (
          <p role="status" className="mb-3 text-[13px] text-fg-subtle">
            {error ?? details.error}
          </p>
        ) : null}

        <div className="grid gap-x-9 gap-y-[18px] xl:grid-cols-2">
          <div>
            <h2 className={CAPTION}>Look</h2>
            <div className={card}>
              <LookPicker look={bot.look} onChange={(look) => update({ look })} />
            </div>

            <h2 className={CAPTION}>Brain</h2>
            <div className={cx(card, 'divide-y divide-border')}>
              <Row label="Model and effort">
                <span className="flex items-center gap-1">
                  <BrainPickers
                    brain={bot}
                    permissions={false}
                    onChange={(patch) => update(patch)}
                  />
                </span>
              </Row>
              <Row label="Permissions" hint="Bots get full access unless you tighten it.">
                <div
                  role="group"
                  aria-label="Permissions"
                  className="inline-flex rounded-lg bg-surface-2 p-[3px]"
                >
                  {PERMISSION_OPTIONS.map((option) => (
                    <button
                      key={option.value}
                      type="button"
                      title={option.hint}
                      aria-pressed={bot.permissionMode === option.value}
                      onClick={() => update({ permissionMode: option.value })}
                      className={SEGMENT}
                    >
                      {option.label}
                    </button>
                  ))}
                </div>
              </Row>
            </div>

            <h2 className={CAPTION}>Instructions</h2>
            <div className={card}>
              <textarea
                aria-label="Instructions"
                value={instructions}
                maxLength={BOT_INSTRUCTIONS_MAX}
                rows={7}
                onChange={(event) => setInstructions(event.target.value)}
                placeholder="How this bot should work, in your words."
                className="ari-scroll block w-full resize-y rounded-xl bg-transparent px-4 py-3.5 text-[13.5px] leading-[1.6] text-fg-muted placeholder:text-fg-subtle focus:text-fg focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              />
              {dirty ? (
                <div className="flex justify-end gap-2 border-t border-border px-3 py-2">
                  <button
                    type="button"
                    onClick={() => setInstructions(bot.instructions)}
                    className={quietButton}
                  >
                    Discard
                  </button>
                  <button
                    type="button"
                    onClick={() => update({ instructions })}
                    className={primaryButton}
                  >
                    Save instructions
                  </button>
                </div>
              ) : null}
            </div>
          </div>

          <div>
            <h2 className={CAPTION}>
              Routines
              <span className="flex-1" />
              <button
                type="button"
                onClick={() => setEditing('new')}
                className={cx(quietButton, 'h-[22px] px-1.5')}
              >
                New routine
              </button>
            </h2>
            <div className={card}>
              <RoutineList
                routines={details.routines}
                onToggle={(routine, enabled) => void details.setRoutineEnabled(routine.id, enabled)}
                onRun={(routine) => void details.runRoutine(routine.id)}
                onEdit={setEditing}
                onRemove={(routine) => void details.removeRoutine(routine.id)}
              />
            </div>

            <h2 className={CAPTION}>Recent runs</h2>
            <div className={card}>
              <RunList runs={details.runs} />
            </div>

            <h2 className={CAPTION}>Memory</h2>
            <div className={cx(card, 'py-1.5')}>
              <FactList
                facts={details.facts}
                onAdd={details.addFact}
                onRemove={(fact) => void details.removeFact(fact.id)}
              />
            </div>

            <ComputerSettings botId={bot.id} />

            <div className="mt-[18px]">
              <BotExtensionsCard botId={bot.id} />
            </div>

            <div className="mt-6 flex flex-wrap items-center gap-2">
              <ConfirmButton
                label="Start chat over"
                confirm="Start over"
                onConfirm={() =>
                  act(
                    async () => upsertBot(await rpc.invoke('bots.resetChat', { botId: bot.id })),
                    onMessage,
                  )
                }
              />
              <ConfirmButton
                label="Delete bot"
                confirm={`Delete ${bot.name}`}
                onConfirm={() => act(() => rpc.invoke('bots.delete', { botId: bot.id }), onDeleted)}
              />
            </div>
          </div>
        </div>
      </div>
      {editing !== null ? (
        <RoutineDialog
          routine={editing === 'new' ? undefined : editing}
          onSave={(input) => details.saveRoutine(input, editing === 'new' ? undefined : editing.id)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  )
}
