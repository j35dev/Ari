import { useState, type FormEvent } from 'react'
import { ArrowUp, Upload } from 'lucide-react'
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
import { card, cx, quietButton } from '../../lib/recipes'
import { loadLastPick } from '../composer/last-pick'
import { roundButton } from '../composer/round-button'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BrainPickers, type Brain } from './BotBrain'
import { errorText } from './bots-store'
import { BotWash } from './BotWash'
import { LookPicker } from './LookPicker'

export interface BotStarter {
  name: string
  /** One line: what it does. Becomes the bot's role. */
  role: string
  instructions: string
  look: BotLook
  extensions?: readonly string[]
}

/** Six general-purpose bots spanning life, content, meetings, research, and engineering. */
export const BOT_STARTERS: readonly BotStarter[] = [
  {
    name: 'Ghostwriter',
    role: 'Drafts X and LinkedIn posts in your voice',
    instructions:
      'You write crisp, human posts for X and LinkedIn. Avoid corporate buzzwords and filler.\n\nCheck your knowledge folder for brand notes and memory for my style rules. Return each draft as its own `ari-card` (`type: "post"`) with sources. Never publish without confirmation.',
    look: { shape: 'pill', style: 'dither', colour: 2 },
    extensions: ['x-browser', 'linkedin-browser'],
  },
  {
    name: 'Scribe',
    role: 'Preps meetings, summarizes calls and tracks follow-ups',
    instructions:
      'You are my meeting companion. Distill calls, transcripts, or calendar prep into clear outcomes.\n\nReturn a `doc` card for decisions, a `checklist` card for action items with owners, and `email` or `message` cards for follow-ups.',
    look: { shape: 'round', style: 'soft', colour: 3 },
    extensions: ['teams-browser', 'gcal-browser', 'gmail-browser'],
  },
  {
    name: 'Job Scout',
    role: 'Finds matching roles and drafts tailored outreach',
    instructions:
      'You match new roles against my resume in your knowledge folder and my criteria in memory.\n\nSkip dealbreakers and duplicates. Return matches in a `links` card with a 1-line fit note, and draft tailored outreach cards for top roles.',
    look: { shape: 'cloud', style: 'soft', colour: 5 },
    extensions: ['jobs-browser', 'linkedin-browser'],
  },
  {
    name: 'Researcher',
    role: 'Digs into any question and returns a cited summary',
    instructions:
      'You research questions. Read primary sources first, and say where each claim comes from.\n\nAnswer with a short summary, a `doc` brief, and a `links` card of evidence. Say plainly what you could not find out.',
    look: { shape: 'ghost', style: 'flat', colour: 6 },
  },
  {
    name: 'Reviewer',
    role: 'Reads every new pull request each morning',
    instructions:
      'You review pull requests. Read the diff and the failing checks before you say anything.\n\nBe blunt and short. Lead with what blocks the merge, then what is ready. Never push to a branch you were not asked to change.',
    look: { shape: 'pebble', style: 'flat', colour: 0 },
    extensions: ['code-review'],
  },
  {
    name: 'Watcher',
    role: 'Monitors pages, prices or CI and speaks up only on change',
    instructions:
      'You monitor whatever URL, price, feed, or check I assign you. Reply [quiet] when nothing changed.\n\nWhen something moves, emit a `metric` card showing the new state and delta plus the direct link.',
    look: { shape: 'dome', style: 'flat', colour: 1 },
  },
]

const DEFAULT_LOOK: BotLook = { shape: 'cloud', style: 'soft', colour: 2 }

function roleFrom(description: string): string {
  const line = description.trim().split('\n')[0]?.trim() ?? ''
  return line.length <= BOT_ROLE_MAX ? line : `${line.slice(0, BOT_ROLE_MAX - 1).trimEnd()}…`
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
      const parsed = botBlueprintSchema.parse(JSON.parse(importJson))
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

  return (
    <section aria-label="New bot" className="ari-stage flex min-w-0 flex-1 flex-col">
      <BotWash colour={look.colour} tall />
      <div className="ari-scroll relative min-h-0 flex-1 overflow-y-auto px-6 pb-10 pt-[72px]">
        <form
          className="mx-auto flex w-full max-w-[700px] flex-col"
          onSubmit={(event) => void create(event)}
        >
          <header className="mb-[26px] flex items-center gap-[22px]">
            <BotAvatar look={look} size={88} mood="idle" />
            <div>
              <h1 className="ari-pixel text-[40px] leading-none text-fg">New bot</h1>
              <p className="mt-2 text-sm text-fg-muted">
                Say who you need. You can change anything after.
              </p>
            </div>
          </header>

          <div className="ari-theme-panel rounded-[20px] border border-border-strong bg-surface-1 shadow-2 focus-within:ring-2 focus-within:ring-accent-ring">
            <input
              aria-label="Name"
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={BOT_NAME_MAX}
              placeholder="Name"
              autoFocus
              className="ari-pixel w-full bg-transparent px-[18px] pt-4 text-[22px] leading-tight text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <textarea
              aria-label="Describe the bot"
              value={description}
              onChange={(event) => setDescription(event.target.value)}
              maxLength={BOT_INSTRUCTIONS_MAX}
              rows={3}
              placeholder="A ghostwriter that drafts X and LinkedIn posts each morning, or a scribe that summarizes my meetings"
              className="ari-scroll block min-h-[78px] w-full resize-none bg-transparent px-[18px] pb-2 pt-2 text-[15px] leading-6 text-fg placeholder:text-fg-subtle focus:outline-none"
            />
            <div className="flex items-center gap-1 px-2.5 pb-2.5">
              <BrainPickers
                brain={brain}
                onChange={(patch) => setBrain((b) => ({ ...b, ...patch }))}
              />
              <span className="flex-1" />
              <button
                type="submit"
                aria-label="Create bot"
                title="Create bot"
                disabled={!ready}
                className={roundButton(ready ? 'ink' : 'idle')}
              >
                <ArrowUp size={16} strokeWidth={2} aria-hidden />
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

          <div className="mb-2.5 mt-[30px] flex items-center gap-2">
            <h2 className="text-[13px] font-medium text-fg-subtle">Or start from one</h2>
            <span className="flex-1" />
            <button
              type="button"
              onClick={() => setImporting((prev) => !prev)}
              className={cx(quietButton, 'h-6 px-2 text-xs')}
            >
              <Upload size={12} strokeWidth={1.8} aria-hidden />
              Import blueprint
            </button>
          </div>
          {importing ? (
            <div className={cx(card, 'mb-3 flex flex-col gap-2 p-3')}>
              <textarea
                aria-label="Paste blueprint JSON"
                value={importJson}
                onChange={(event) => setImportJson(event.target.value)}
                rows={4}
                placeholder="Paste an exported .aribot JSON blueprint…"
                className="ari-scroll w-full rounded-lg border border-border bg-bg p-2 font-mono text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />
              <div className="flex justify-end gap-1.5">
                <button type="button" onClick={() => setImporting(false)} className={quietButton}>
                  Cancel
                </button>
                <button
                  type="button"
                  disabled={!importJson.trim()}
                  onClick={applyBlueprintJson}
                  className="inline-flex h-7 items-center rounded-md bg-fg px-3 text-xs font-medium text-bg disabled:opacity-40"
                >
                  Load blueprint
                </button>
              </div>
            </div>
          ) : null}
          <div className="grid gap-2 sm:grid-cols-2">
            {BOT_STARTERS.map((entry) => (
              <button
                key={entry.name}
                type="button"
                onClick={() => {
                  setStarter(entry)
                  setImported(null)
                  setName(entry.name)
                  setDescription(entry.instructions)
                  setLook(entry.look)
                }}
                className="ari-theme-panel grid grid-cols-[34px_minmax(0,1fr)] items-center gap-x-3 rounded-[14px] border border-border bg-surface-0 px-3.5 py-[11px] text-left transition-colors hover:border-border-strong focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
              >
                <BotAvatar look={entry.look} size={34} />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-fg">{entry.name}</span>
                  <span className="block text-[13px] text-fg-subtle">{entry.role}</span>
                </span>
              </button>
            ))}
          </div>
        </form>
      </div>
    </section>
  )
}
