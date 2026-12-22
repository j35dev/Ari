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
import {
  card,
  cx,
  outlineButton,
  primaryButton,
  quietButton,
  tab,
  tabSelected,
} from '../../lib/recipes'
import { destructiveButton } from '../approvals/buttons'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BrainPickers, PERMISSION_OPTIONS } from './BotBrain'
import { moodOf } from '@ari/contracts/bot-format'
import { useBotDetails } from './bot-details'
import { errorText, refreshBots, upsertBot } from './bots-store'
import { BotKnowledgeCard } from './BotKnowledge'
import { FactList, RoutineDialog, RoutineList, RunList } from './BotRoutines'
import { ComputerSettings } from './computer/ComputerSettings'
import { BotWash } from './BotWash'
import { BotExtensionsCard } from './extensions/BotExtensionsCard'
import { LookPicker } from './LookPicker'

const CAPTION =
  'mb-2 mt-[18px] flex min-h-6 items-center text-[13px] font-medium text-fg-subtle first:mt-0'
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
  const [section, setSection] = useState<'general' | 'routines' | 'memory' | 'tools'>('general')
  const [exported, setExported] = useState(false)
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
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-11 pb-10 pt-[68px]">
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
              className={cx(
                QUIET_FIELD,
                'text-[28px] font-semibold leading-tight tracking-tight text-fg',
              )}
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
              className={cx(QUIET_FIELD, 'mt-1 text-sm text-fg-muted placeholder:text-fg-subtle')}
            />
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <button
              type="button"
              title="Copies this bot as text to send to someone, without its memory, files or sign-ins"
              onClick={() =>
                act(async () => {
                  const blueprint = await rpc.invoke('bots.blueprint.export', { botId: bot.id })
                  await navigator.clipboard.writeText(JSON.stringify(blueprint, null, 2))
                  setExported(true)
                  setTimeout(() => setExported(false), 1800)
                })
              }
              className={cx(outlineButton, 'h-[30px] px-3')}
            >
              {exported ? 'Copied' : 'Copy as text'}
            </button>
            <button
              type="button"
              onClick={onMessage}
              className={cx(primaryButton, 'h-[30px] px-3')}
            >
              Message
            </button>
          </div>
        </header>

        <nav
          aria-label="Bot settings sections"
          className="mb-6 flex flex-wrap items-center gap-1 border-b border-border pb-2.5"
        >
          {(
            [
              ['general', 'General', undefined],
              ['routines', 'Routines', details.routines.length || undefined],
              ['memory', 'Memory and knowledge', details.facts.length || undefined],
              ['tools', 'Tools and computer', undefined],
            ] as const
          ).map(([id, label, count]) => (
            <button
              key={id}
              type="button"
              aria-pressed={section === id}
              onClick={() => setSection(id)}
              className={cx(tab, 'h-8 px-3', section === id && tabSelected)}
            >
              {label}
              {count ? <span className="text-xs tabular-nums text-fg-subtle">{count}</span> : null}
            </button>
          ))}
        </nav>

        {error || details.error ? (
          <p role="status" className="mb-4 text-[13px] text-fg-subtle">
            {error ?? details.error}
          </p>
        ) : null}

        {section === 'general' ? (
          <div className="flex flex-col gap-6">
            <div className="grid gap-x-8 gap-y-5 xl:grid-cols-2">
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
              </div>

              <div>
                <h2 className={CAPTION}>Instructions</h2>
                <div className={card}>
                  <textarea
                    aria-label="Instructions"
                    value={instructions}
                    maxLength={BOT_INSTRUCTIONS_MAX}
                    rows={8}
                    onChange={(event) => setInstructions(event.target.value)}
                    placeholder="How this bot should work, in your words."
                    className="ari-scroll block max-h-[60vh] min-h-[180px] w-full resize-none rounded-xl bg-transparent px-4 py-3.5 text-[13.5px] leading-[1.6] text-fg [field-sizing:content] placeholder:text-fg-subtle focus:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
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
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-border px-4 py-3">
              <div>
                <p className="text-sm font-medium text-fg">Reset or remove</p>
                <p className="text-xs text-fg-subtle">
                  Starting over archives the current chat while keeping memory, knowledge and
                  routines.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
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
                  onConfirm={() =>
                    act(() => rpc.invoke('bots.delete', { botId: bot.id }), onDeleted)
                  }
                />
              </div>
            </div>
          </div>
        ) : section === 'routines' ? (
          <div className="grid gap-x-8 gap-y-5 xl:grid-cols-2">
            <div>
              <h2 className={CAPTION}>
                Routines
                <span className="flex-1" />
                <button
                  type="button"
                  onClick={() => setEditing('new')}
                  className={cx(quietButton, 'h-[24px] px-2')}
                >
                  New routine
                </button>
              </h2>
              <div className={card}>
                <RoutineList
                  routines={details.routines}
                  onToggle={(routine, enabled) =>
                    void details.setRoutineEnabled(routine.id, enabled)
                  }
                  onRun={(routine) => void details.runRoutine(routine.id)}
                  onEdit={setEditing}
                  onRemove={(routine) => void details.removeRoutine(routine.id)}
                />
              </div>
            </div>
            <div>
              <h2 className={CAPTION}>Recent runs</h2>
              <div className={card}>
                <RunList runs={details.runs} />
              </div>
            </div>
          </div>
        ) : section === 'memory' ? (
          <div className="grid gap-x-8 gap-y-5 xl:grid-cols-2">
            <div>
              <h2 className={CAPTION}>Memory</h2>
              <div className={cx(card, 'py-1.5')}>
                <FactList
                  facts={details.facts}
                  onAdd={details.addFact}
                  onRemove={(fact) => void details.removeFact(fact.id)}
                />
              </div>
            </div>
            <div>
              <h2 className={CAPTION}>Knowledge</h2>
              <div className={card}>
                <BotKnowledgeCard botId={bot.id} />
              </div>
            </div>
          </div>
        ) : (
          <div className="grid gap-x-8 gap-y-5 xl:grid-cols-2">
            <div>
              <ComputerSettings botId={bot.id} />
            </div>
            <div>
              <BotExtensionsCard botId={bot.id} />
            </div>
          </div>
        )}
      </div>
      {editing !== null ? (
        <RoutineDialog
          botId={bot.id}
          routine={editing === 'new' ? undefined : editing}
          onSave={(input) => details.saveRoutine(input, editing === 'new' ? undefined : editing.id)}
          onClose={() => setEditing(null)}
        />
      ) : null}
    </section>
  )
}
