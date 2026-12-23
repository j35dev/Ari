import { lazy, Suspense, useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronRight, Plus } from 'lucide-react'
import type { BotCardState, BotLook, GlobalInboxItem } from '@ari/contracts/bots'
import type { RemoteBot } from '@ari/contracts/remote'
import { moodOf } from '@ari/contracts/bot-format'
import { BotAvatar, botTint } from '@ari/ui/bot-avatar'
import { BottomSheet } from '../../components/ui'
import { ModelPicker, modelChipLabel } from '../../components/ModelPicker'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { Unreachable } from '../../components/Unreachable'
import { useApp } from '../../lib/app-state'
import { answerField, botStatusText, sortBots } from '../../lib/bots'
import { shortAge } from '../../lib/days'
import type { DeckCard } from '../../lib/requests'
import { useAttention } from '../../lib/use-attention'
import { RequestCard } from '../home/NeedsYouDeck'
import type { BotCards, CardChange } from './bot-cards'

const BotCard = lazy(async () => {
  const module = await import('./BotCard')
  return { default: module.BotCard }
})

const BLANK: Partial<BotFields> = {}

/** The user's bots on this computer: who needs them, who is working, and a way to make one. */
export function BotsScreen({ onOpen }: { onOpen: (botId: string) => void }): ReactNode {
  const app = useApp()
  const { cards, answer, settle } = useAttention()
  /** What the new bot's form opens with; null while it is shut. */
  const [creating, setCreating] = useState<Partial<BotFields> | null>(null)
  const [tab, setTab] = useState<'bots' | 'inbox'>('bots')
  const [inbox, setInbox] = useState<GlobalInboxItem[]>([])
  const connected = app.connection === 'connected'
  const canCreate = connected && app.session?.supports('bots.create') === true
  const canAnswer = connected && app.session?.supports('approval.respond') === true
  const canInbox = connected && app.session?.supports('bots.inbox.list') === true
  const bots = sortBots(app.bots)

  const loadInbox = useCallback(async () => {
    if (!app.session || !app.session.supports('bots.inbox.list')) return
    try {
      const items = await app.session.query<GlobalInboxItem[]>('bots.inbox.list', {
        includeDone: false,
        limit: 60,
      })
      if (Array.isArray(items)) setInbox(items)
    } catch {
      // Keep last known inbox.
    }
  }, [app.session])

  useEffect(() => {
    if (canInbox) void loadInbox()
  }, [canInbox, loadInbox])

  const cardsFor = (botId: string): BotCards => ({
    platform: null,
    get: (id) =>
      inbox.find((item) => item.botId === botId && item.card.id === id)?.state ?? undefined,
    set: (id: string, change: CardChange) => {
      setInbox((current) =>
        current
          .map((item) => {
            if (item.botId !== botId || item.card.id !== id) return item
            const before = item.state
            const next: BotCardState = {
              id,
              status: change.status === undefined ? (before?.status ?? null) : change.status,
              text: change.text === undefined ? (before?.text ?? null) : change.text,
              checked: change.checked ?? before?.checked ?? [],
              choice: change.choice === undefined ? (before?.choice ?? null) : change.choice,
              at: Date.now(),
            }
            return { ...item, state: next }
          })
          .filter((item) => !item.state?.status),
      )
      void app.session
        ?.send({ op: 'bots.cards.set', botId, id, ...change })
        .catch(() => void loadInbox())
    },
  })

  const views = canInbox && (bots.length > 0 || inbox.length > 0)
  return (
    <div className="flex h-full flex-col">
      <header className="flex shrink-0 items-center gap-5 pl-4 pr-1.5 pt-[max(0.25rem,env(safe-area-inset-top))]">
        <div
          className="flex h-12 min-w-0 flex-1 items-center gap-5"
          {...(views ? { role: 'tablist', 'aria-label': 'Bots view' } : {})}
        >
          {views ? (
            <>
              <ViewTitle current={tab === 'bots'} onPress={() => setTab('bots')}>
                Bots
              </ViewTitle>
              <ViewTitle
                current={tab === 'inbox'}
                onPress={() => {
                  setTab('inbox')
                  void loadInbox()
                }}
              >
                Inbox
                {inbox.length > 0 && (
                  <span className="ml-1.5 text-[14px] font-medium tabular-nums tracking-normal text-fg-subtle">
                    {inbox.length}
                  </span>
                )}
              </ViewTitle>
            </>
          ) : (
            <h1 className="text-[22px] font-semibold tracking-[-0.035em]">Bots</h1>
          )}
        </div>
        {canCreate && bots.length > 0 && (
          <button
            type="button"
            className="icon-button text-fg-muted"
            aria-label="New bot"
            onClick={() => setCreating(BLANK)}
          >
            <Plus size={22} strokeWidth={1.9} />
          </button>
        )}
      </header>
      {bots.length > 0 && <ConnectionStrip detail="Your bots keep working" />}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain pb-[calc(var(--dock-bottom)+6.5rem)] pt-2">
        {tab === 'inbox' ? (
          inbox.length === 0 ? (
            <div className="px-4 pt-3">
              <h2 className="state-line text-[28px]">All caught up</h2>
              <p className="mt-2 max-w-[19rem] text-[16px] leading-relaxed text-fg-muted">
                What your bots make for you lands here.
              </p>
            </div>
          ) : (
            <div className="px-4 pb-6">
              <Suspense fallback={null}>
                {inbox.map((item) => (
                  <BotCard
                    key={`${item.botId}:${item.card.id}`}
                    card={item.card}
                    cards={cardsFor(item.botId)}
                    botBadge={{
                      name: item.botName,
                      look: item.botLook,
                      onOpen: () => onOpen(item.botId),
                    }}
                  />
                ))}
              </Suspense>
            </div>
          )
        ) : bots.length > 0 ? (
          <ul aria-label="Your bots">
            {bots.map((bot) => (
              <li key={bot.id}>
                <BotEntry
                  bot={bot}
                  requests={cards.filter((card) => card.sessionId === bot.sessionId)}
                  disabled={!canAnswer}
                  onAnswer={answer}
                  onSettled={settle}
                  onOpen={() => onOpen(bot.id)}
                />
              </li>
            ))}
          </ul>
        ) : connected ? (
          <FirstBot canCreate={canCreate} onStart={setCreating} />
        ) : (
          <div className="px-4 pt-3">
            <h2 className="state-line text-[28px]">Can’t reach your computer</h2>
            <Unreachable className="pt-3" />
          </div>
        )}
      </div>
      {creating !== null && (
        <NewBotSheet start={creating} onClose={() => setCreating(null)} onCreated={onOpen} />
      )}
    </div>
  )
}

function ViewTitle({
  current,
  onPress,
  children,
}: {
  current: boolean
  onPress: () => void
  children: ReactNode
}): ReactNode {
  return (
    <button
      type="button"
      role="tab"
      aria-selected={current}
      onClick={onPress}
      className={`flex h-11 items-center text-[22px] font-semibold tracking-[-0.035em] ${current ? 'text-fg' : 'text-fg-subtle'}`}
    >
      {children}
    </button>
  )
}

/** A bot in the roster: its request when it is waiting on one, otherwise its row. */
function BotEntry({
  bot,
  requests,
  disabled,
  onAnswer,
  onSettled,
  onOpen,
}: {
  bot: RemoteBot
  requests: readonly DeckCard[]
  disabled: boolean
  onAnswer: (card: DeckCard, value: string) => Promise<void>
  onSettled: (cardId: string) => void
  onOpen: () => void
}): ReactNode {
  // The answered request stays until it has folded away, even once the bot has moved on.
  const [held, setHeld] = useState<DeckCard | null>(null)
  const request = held ?? requests[0]
  if (request === undefined) return <BotRow bot={bot} onOpen={onOpen} />
  return (
    <div className="px-3 pb-3 pt-1">
      <RequestCard
        key={request.id}
        card={request}
        disabled={disabled}
        onAnswer={onAnswer}
        onHold={setHeld}
        onSettled={() => {
          onSettled(request.id)
          setHeld(null)
        }}
        onOpen={onOpen}
      />
    </div>
  )
}

function BotRow({ bot, onOpen }: { bot: RemoteBot; onOpen: () => void }): ReactNode {
  const status = botStatusText(bot)
  const line = bot.line ?? (bot.role || 'Say hello')
  return (
    <button
      type="button"
      aria-label={`${bot.name}, ${status}`}
      onClick={onOpen}
      className="row min-h-[72px] gap-3.5 py-2.5"
    >
      <BotAvatar look={bot.look} size={42} mood={moodOf(bot)} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="flex items-baseline gap-2">
          <span className="row-title">{bot.name}</span>
          <span
            className={`shrink-0 text-[13px] tabular-nums ${bot.status === 'needs-you' ? 'text-warning' : bot.status === 'error' ? 'text-danger' : 'text-fg-subtle'}`}
          >
            {bot.status === 'working'
              ? 'Working'
              : bot.status === 'needs-you'
                ? 'Needs you'
                : bot.status === 'error'
                  ? 'Stopped'
                  : bot.lineAt !== null
                    ? shortAge(bot.lineAt)
                    : ''}
          </span>
        </span>
        <span className="mt-0.5 flex items-center gap-2">
          <span
            style={botTint(bot.look.colour)}
            className={`bot-tint min-w-0 flex-1 truncate text-[14px] leading-[19px] ${bot.unread || bot.status === 'working' ? 'bot-line' : 'text-fg-muted'}`}
          >
            {line}
          </span>
          {bot.unread && (
            <span
              role="img"
              aria-label="New"
              style={botTint(bot.look.colour)}
              className="bot-tint size-2 shrink-0 rounded-full bg-[var(--bot-tint)]"
            />
          )}
        </span>
      </span>
    </button>
  )
}

/** A first bot starts from a job, not from an empty form. */
const STARTERS: readonly (Pick<BotFields, 'name' | 'role' | 'instructions'> & {
  short: string
})[] = [
  {
    name: 'Watcher',
    short: 'Keeps an eye on a page or a price',
    role: 'Monitors pages, prices or CI and speaks up only on change',
    instructions:
      'Watch the pages, prices, feeds and checks I give you. Stay quiet when nothing changed.\n\nWhen something moves, show me the new value, how far it moved, and the link.',
  },
  {
    name: 'Researcher',
    short: 'Digs into a question and shows its sources',
    role: 'Digs into any question and returns a cited summary',
    instructions:
      'Research my questions. Read primary sources first, and say where each claim comes from.\n\nStart with a short answer, then a brief with the findings and the links behind them. Say plainly what you could not find out.',
  },
  {
    name: 'Reviewer',
    short: 'Reads new pull requests each morning',
    role: 'Reads every new pull request each morning',
    instructions:
      'Review pull requests. Read the diff and the failing checks before you say anything.\n\nBe blunt and short. Lead with what blocks the merge, then what is ready. Never push to a branch I did not ask you to change.',
  },
]
const FACES: readonly BotLook[] = [
  { shape: 'dome', style: 'flat', colour: 1 },
  { shape: 'ghost', style: 'flat', colour: 6 },
  { shape: 'pebble', style: 'flat', colour: 0 },
]

function FirstBot({
  canCreate,
  onStart,
}: {
  canCreate: boolean
  onStart: (fields: Partial<BotFields>) => void
}): ReactNode {
  return (
    <div className="pt-4">
      <div aria-hidden className="flex gap-2 px-4">
        {FACES.map((look, index) => (
          <BotAvatar
            key={look.shape}
            look={look}
            size={52}
            mood={index === 1 ? 'think' : index === 2 ? 'done' : 'idle'}
          />
        ))}
      </div>
      <h2 className="state-line mt-5 px-4 text-[28px]">Give a job to a bot</h2>
      <p className="mt-2 max-w-[21rem] px-4 text-[16px] leading-relaxed text-fg-muted">
        It remembers, keeps a schedule, and brings you what it made.
      </p>
      <ul className="mt-6">
        {STARTERS.map((starter) => (
          <li key={starter.name}>
            <button
              type="button"
              disabled={!canCreate}
              className="row min-h-[62px] py-2 disabled:opacity-40"
              onClick={() => {
                const { short: _short, ...fields } = starter
                onStart(fields)
              }}
            >
              <span className="min-w-0 flex-1">
                <span className="block text-[16px] font-medium tracking-[-0.015em]">
                  {starter.name}
                </span>
                <span className="mt-0.5 block truncate text-[14px] text-fg-muted">
                  {starter.short}
                </span>
              </span>
              <ChevronRight size={17} aria-hidden className="shrink-0 text-fg-subtle" />
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        disabled={!canCreate}
        className="answer-button ml-4 mt-5 px-5"
        onClick={() => onStart(BLANK)}
      >
        Start from scratch
      </button>
    </div>
  )
}

/** Fields shared by making a bot and changing one. */
export interface BotFields {
  name: string
  role: string
  instructions: string
  driverKind: string
  modelId: string
}

/** Name, job, instructions and brain: the sheet for a new bot and for editing one. */
export function BotForm({
  initial,
  submitLabel,
  onSubmit,
  children,
}: {
  initial: BotFields
  submitLabel: string
  onSubmit: (fields: BotFields) => Promise<void>
  children?: ReactNode
}): ReactNode {
  const app = useApp()
  const [fields, setFields] = useState(initial)
  const [picking, setPicking] = useState(false)
  const [busy, setBusy] = useState(false)
  const [failure, setFailure] = useState<string | null>(null)
  const change = (patch: Partial<BotFields>): void =>
    setFields((current) => ({ ...current, ...patch }))
  const ready = fields.name.trim() !== '' && fields.driverKind !== '' && fields.modelId !== ''
  return (
    <div className="max-h-[75dvh] space-y-3 overflow-y-auto pb-2">
      <label className="block">
        <span className="mb-1 block text-xs text-fg-muted">Name</span>
        <input
          value={fields.name}
          maxLength={40}
          onChange={(event) => change({ name: event.target.value })}
          placeholder="Scout"
          className="computer-field"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-fg-muted">Its job</span>
        <input
          value={fields.role}
          maxLength={120}
          onChange={(event) => change({ role: event.target.value })}
          placeholder="Finds what changed in my field and drafts posts about it"
          className="computer-field"
        />
      </label>
      <label className="block">
        <span className="mb-1 block text-xs text-fg-muted">How it should work</span>
        <textarea
          value={fields.instructions}
          rows={5}
          onChange={(event) => change({ instructions: event.target.value })}
          placeholder="Keep it short. Always link your sources. Ask before anything that costs money."
          className="computer-field resize-none py-2.5 leading-relaxed"
        />
      </label>
      <button
        type="button"
        className="computer-field flex items-center justify-between text-left"
        onClick={() => setPicking(true)}
      >
        <span>
          <span className="block text-xs text-fg-muted">Model</span>
          <span className="text-[15px]">
            {fields.modelId
              ? modelChipLabel(app.catalog, fields.driverKind, fields.modelId)
              : 'Choose a model'}
          </span>
        </span>
        <ChevronDown size={16} className="text-fg-muted" aria-hidden />
      </button>
      {children}
      {failure !== null && (
        <p role="alert" className="error-banner">
          {failure}
        </p>
      )}
      <button
        type="button"
        className="primary-button w-full"
        disabled={!ready || busy || app.connection !== 'connected'}
        onClick={() => {
          setBusy(true)
          setFailure(null)
          onSubmit({ ...fields, name: fields.name.trim(), role: fields.role.trim() })
            .catch((error: unknown) =>
              setFailure(error instanceof Error ? error.message : 'Your computer refused that.'),
            )
            .finally(() => setBusy(false))
        }}
      >
        {busy ? 'Saving…' : submitLabel}
      </button>
      {picking && (
        <ModelPicker
          driverKind={fields.driverKind}
          modelId={fields.modelId}
          onClose={() => setPicking(false)}
          onSelect={(driverKind, modelId) => {
            change({ driverKind, modelId })
            // Opening another agent is not a choice yet: a bot needs a model of its own.
            if (modelId !== '') setPicking(false)
          }}
        />
      )}
    </div>
  )
}

function NewBotSheet({
  start,
  onClose,
  onCreated,
}: {
  start: Partial<BotFields>
  onClose: () => void
  onCreated: (botId: string) => void
}): ReactNode {
  const app = useApp()
  const defaults = app.catalog?.defaults
  return (
    <BottomSheet title="New bot" onClose={onClose}>
      <BotForm
        submitLabel="Make bot"
        initial={{
          name: '',
          role: '',
          instructions: '',
          driverKind: defaults?.driverKind ?? '',
          modelId: defaults?.modelId ?? '',
          ...start,
        }}
        onSubmit={async (fields) => {
          const session = app.session
          if (session === null) throw new Error('Reconnect to your computer first.')
          const answer = await session.send({
            op: 'bots.create',
            bot: {
              name: fields.name,
              role: fields.role,
              instructions: fields.instructions,
              driverKind: fields.driverKind,
              modelId: fields.modelId,
            },
          })
          const bot = answerField<RemoteBot>(answer, 'bot')
          await app.refresh()
          onClose()
          if (bot !== null) onCreated(bot.id)
        }}
      />
    </BottomSheet>
  )
}
