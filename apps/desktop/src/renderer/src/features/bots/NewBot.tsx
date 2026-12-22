import { useState, type FormEvent } from 'react'
import {
  BOT_INSTRUCTIONS_MAX,
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  botBlueprintSchema,
  type BotBlueprint,
  type BotLook,
  type BotView,
} from '@ari/contracts/bots'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import { rpc } from '../../lib/rpc'
import { card, cx, primaryButton, quietButton } from '../../lib/recipes'
import { loadLastPick } from '../composer/last-pick'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BrainPickers, type Brain } from './BotBrain'
import { errorText } from './bots-store'
import { BotWash } from './BotWash'
import { LookPicker } from './LookPicker'
import { BOT_STARTERS, type BotStarter } from './starters'

const DEFAULT_LOOK: BotLook = { shape: 'cloud', style: 'soft', colour: 2 }

function roleFrom(description: string): string {
  const line = description.trim().split('\n')[0]?.trim() ?? ''
  return line.length <= BOT_ROLE_MAX ? line : `${line.slice(0, BOT_ROLE_MAX - 1).trimEnd()}…`
}

/** Reads a pasted bot, saying what to do instead of what the parser thought of it. */
function readBlueprint(text: string): BotBlueprint {
  try {
    return botBlueprintSchema.parse(JSON.parse(text))
  } catch {
    throw new Error(
      'That is not a copied bot. Paste the whole text, from the first { to the last }.',
    )
  }
}

/**
 * Makes a bot: a name, a description that becomes its instructions, its
 * brain and its look. The starters fill all of that in at once.
 */
export function NewBot({
  onCreated,
  initialStarter,
}: {
  onCreated: (view: BotView) => void
  /** Begins from the starter of this name. */
  initialStarter?: string
}) {
  const from = BOT_STARTERS.find((entry) => entry.name === initialStarter) ?? null
  const [name, setName] = useState(from?.name ?? '')
  const [description, setDescription] = useState(from?.instructions ?? '')
  // A starter's role is kept until the description it came with is rewritten.
  const [starter, setStarter] = useState<BotStarter | null>(from)
  const [imported, setImported] = useState<BotBlueprint | null>(null)
  const [importing, setImporting] = useState(false)
  const [importJson, setImportJson] = useState('')
  const [look, setLook] = useState<BotLook>(from?.look ?? DEFAULT_LOOK)
  const [brain, setBrain] = useState<Brain>(() => {
    const last = loadLastPick()
    return {
      driverKind: last?.driverKind ?? 'claude',
      modelId: last?.modelId ?? null,
      effort: last?.effort ?? null,
      permissionMode: DEFAULT_PERMISSION_MODE,
    }
  })
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const ready = name.trim() !== '' && description.trim() !== '' && !busy

  async function create(event: FormEvent): Promise<void> {
    event.preventDefault()
    if (!ready) return
    setBusy(true)
    setError(null)
    try {
      const instructions = description.trim()
      const role =
        imported?.instructions === instructions
          ? imported.role
          : starter?.instructions === instructions
            ? starter.role
            : roleFrom(instructions)
      const extensions = imported
        ? imported.extensions
        : starter?.instructions === instructions
          ? [...(starter.extensions ?? [])]
          : []
      const routines = imported ? imported.routines : []
      const view =
        extensions.length > 0 || routines.length > 0
          ? await rpc.invoke('bots.blueprint.create', {
              blueprint: {
                version: 1,
                name: name.trim(),
                role,
                instructions,
                look,
                extensions,
                routines,
              },
              ...brain,
            })
          : await rpc.invoke('bots.create', {
              bot: {
                name: name.trim(),
                role,
                instructions,
                look,
                ...brain,
              },
            })
      onCreated(view)
    } catch (reason) {
      setError(errorText(reason))
      setBusy(false)
    }
  }

  function applyBlueprintJson(): void {
    setError(null)
    try {
      const parsed = readBlueprint(importJson)
      setImported(parsed)
      setStarter(null)
      setName(parsed.name)
      setDescription(parsed.instructions)
      if (parsed.look) setLook(parsed.look)
      setImporting(false)
      setImportJson('')
    } catch (reason) {
      setError(errorText(reason))
    }
  }

  function start(entry: BotStarter): void {
    setStarter(entry)
    setImported(null)
    setName(entry.name)
    setDescription(entry.instructions)
    setLook(entry.look)
  }

  // Only while the starter's own instructions stand does it bring anything along.
  const brings = starter?.instructions === description.trim() ? starter.reaches : undefined

  return (
    <section aria-label="New bot" className="ari-stage flex min-w-0 flex-1 flex-col">
      <BotWash colour={look.colour} tall />
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-[72px]">
        <form
          className="mx-auto flex w-full max-w-[700px] flex-col"
          onSubmit={(event) => void create(event)}
        >
          <header className="mb-6 flex items-center gap-5">
            <BotAvatar look={look} size={76} mood="idle" />
            <div>
              <h1 className="text-[28px] font-semibold leading-tight tracking-tight text-fg">
                New bot
              </h1>
              <p className="mt-1 text-sm text-fg-muted">
                Say who you need, or begin with one of these. You can change anything after.
              </p>
            </div>
          </header>

          <div role="group" aria-label="Begin with" className="mb-3 flex flex-wrap gap-1">
            {BOT_STARTERS.map((entry) => (
              <button
                key={entry.name}
                type="button"
                title={entry.role}
                aria-pressed={starter?.name === entry.name}
                onClick={() => start(entry)}
                className="inline-flex h-9 items-center gap-2 rounded-lg pl-1.5 pr-3 text-[13px] font-medium text-fg-muted transition-colors hover:bg-fg/5 hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring aria-pressed:bg-fg/9 aria-pressed:text-fg"
              >
                <BotAvatar look={entry.look} size={24} />
                {entry.name}
              </button>
            ))}
          </div>

          <div className="ari-theme-panel rounded-2xl border border-border-strong bg-surface-1 focus-within:border-fg-subtle">
            <input
              aria-label="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={BOT_NAME_MAX}
              placeholder="Name"
              autoFocus
              className="w-full bg-transparent px-[18px] pt-4 text-[19px] font-semibold leading-tight tracking-tight text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <textarea
              aria-label="Describe the bot"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={BOT_INSTRUCTIONS_MAX}
              rows={3}
              placeholder="What it does and how you like it done. For example: draft an X and a LinkedIn post each morning from what I worked on, short and without buzzwords."
              className="ari-scroll block max-h-[38vh] min-h-[92px] w-full resize-none bg-transparent px-[18px] pb-3 pt-2 text-[15px] leading-6 text-fg [field-sizing:content] placeholder:text-fg-subtle focus:outline-none"
            />
            {brings ? (
              <p className="px-[18px] pb-3 text-[13px] text-fg-subtle">
                Knows its way around {brings}. You sign in yourself, in its own browser.
              </p>
            ) : null}
            <div className="flex flex-wrap items-center gap-1 border-t border-border px-2.5 py-2">
              <BrainPickers
                brain={brain}
                onChange={(patch) => setBrain((b) => ({ ...b, ...patch }))}
              />
              <span className="flex-1" />
              <button type="submit" disabled={!ready} className={cx(primaryButton, 'h-8 px-3')}>
                {busy ? 'Creating…' : 'Create bot'}
              </button>
            </div>
          </div>
          {error ? (
            <p role="alert" className="mt-2 px-1 text-[13px] text-danger">
              {error}
            </p>
          ) : null}

          <h2 className="mb-2.5 mt-[30px] text-[13px] font-medium text-fg-subtle">Look</h2>
          <div className={card}>
            <LookPicker look={look} onChange={setLook} />
          </div>

          <div className="mt-6 flex items-center justify-between gap-3">
            <p className="text-[13px] text-fg-subtle">Did someone send you one of their bots?</p>
            <button
              type="button"
              aria-expanded={importing}
              onClick={() => setImporting((prev) => !prev)}
              className={quietButton}
            >
              Paste a bot
            </button>
          </div>
          {importing ? (
            <div className={cx(card, 'mt-2 flex flex-col gap-2 p-3')}>
              <textarea
                aria-label="Paste a copied bot"
                autoFocus
                value={importJson}
                onChange={(event) => setImportJson(event.target.value)}
                rows={4}
                placeholder="Paste what “Copy as text” on their bot’s profile gave them."
                className="ari-scroll w-full resize-none rounded-lg border border-border bg-bg p-2.5 font-mono text-xs leading-5 text-fg placeholder:font-sans placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => setImporting(false)} className={quietButton}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!importJson.trim()}
                  onClick={applyBlueprintJson}
                  className={primaryButton}
                >
                  Use this bot
                </button>
              </div>
            </div>
          ) : null}
        </form>
      </div>
    </section>
  )
}
