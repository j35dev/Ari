import { useState, type FormEvent } from 'react'
import { ArrowUp } from 'lucide-react'
import {
  BOT_INSTRUCTIONS_MAX,
  BOT_NAME_MAX,
  BOT_ROLE_MAX,
  type BotLook,
  type BotView,
} from '@ari/contracts/bots'
import { DEFAULT_PERMISSION_MODE } from '@ari/contracts/common'
import { rpc } from '../../lib/rpc'
import { card } from '../../lib/recipes'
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
}

/** Four bots worth having, as a starting point. Everything can be changed after. */
export const BOT_STARTERS: readonly BotStarter[] = [
  {
    name: 'Reviewer',
    role: 'Reads every new pull request each morning',
    instructions:
      'You review pull requests. Read the diff and the failing checks before you say anything.\n\nBe blunt and short. Lead with what blocks the merge, then what is ready. Never push to a branch you were not asked to change.',
    look: { shape: 'pebble', style: 'flat', colour: 0 },
  },
  {
    name: 'Release hand',
    role: 'Bumps the version, drafts notes, runs the dry run',
    instructions:
      'You prepare releases. Bump the version, draft the release notes from the merged changes, and run the dry run.\n\nStop and ask before you tag or publish anything. Report what is left in a short list.',
    look: { shape: 'hex', style: 'flat', colour: 1 },
  },
  {
    name: 'Researcher',
    role: 'Digs into a question and returns a cited summary',
    instructions:
      'You research questions. Read primary sources first, and say where each claim comes from.\n\nAnswer with a short summary, then the evidence. Say plainly what you could not find out.',
    look: { shape: 'ghost', style: 'flat', colour: 6 },
  },
  {
    name: 'Watcher',
    role: 'Checks CI and speaks up only when it breaks',
    instructions:
      'You watch continuous integration. Check the latest runs on the main branch.\n\nSay nothing when everything is green. When a run fails, name the job, the first error and the commit that caused it.',
    look: { shape: 'dome', style: 'flat', colour: 3 },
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
export function NewBot({ onCreated }: { onCreated: (view: BotView) => void }) {
  const [name, setName] = useState('')
  const [description, setDescription] = useState('')
  // A starter's role is kept until the description it came with is rewritten.
  const [starter, setStarter] = useState<BotStarter | null>(null)
  const [look, setLook] = useState<BotLook>(DEFAULT_LOOK)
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
      const view = await rpc.invoke('bots.create', {
        bot: {
          name: name.trim(),
          role: starter?.instructions === instructions ? starter.role : roleFrom(instructions),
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
              placeholder="A reviewer that reads every new pull request each morning and tells me what blocks a merge"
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

          <h2 className="mb-2.5 mt-[30px] text-[13px] font-medium text-fg-subtle">
            Or start from one
          </h2>
          <div className="grid gap-2 sm:grid-cols-2">
            {BOT_STARTERS.map((entry) => (
              <button
                key={entry.name}
                type="button"
                onClick={() => {
                  setStarter(entry)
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
