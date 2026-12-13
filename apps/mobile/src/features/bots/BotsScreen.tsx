import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { ChevronDown, ChevronLeft, Plus } from 'lucide-react'
import type { BotCardState, GlobalInboxItem } from '@ari/contracts/bots'
import type { RemoteBot } from '@ari/contracts/remote'
import { moodOf } from '@ari/contracts/bot-format'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BottomSheet } from '../../components/ui'
import { EmptyState } from '../../components/EmptyState'
import { ModelPicker, modelChipLabel } from '../../components/ModelPicker'
import { ConnectionStrip } from '../../components/ConnectionStrip'
import { useApp } from '../../lib/app-state'
import { answerField, botStatusText, sortBots } from '../../lib/bots'
import { relativeTime } from '../../lib/format'
import { BotCard, type BotCards, type CardChange } from './BotCard'

/** The user's bots on this computer: who needs them, who is working, and a way to make one. */
export function BotsScreen({
  onBack,
  onOpen,
}: {
  onBack: () => void
  onOpen: (botId: string) => void
}): ReactNode {
  const app = useApp()
  const [creating, setCreating] = useState(false)
  const [tab, setTab] = useState<'bots' | 'inbox'>('bots')
  const [inbox, setInbox] = useState<GlobalInboxItem[]>([])
  const connected = app.connection === 'connected'
  const canCreate = connected && app.session?.supports('bots.create') === true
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

  return (
    <div className="mobile-shell">
      <header className="flex shrink-0 items-center gap-1 px-2 pb-1 pt-[max(0.5rem,env(safe-area-inset-top))]">
        <button type="button" className="icon-button" aria-label="Back" onClick={onBack}>
          <ChevronLeft size={24} />
        </button>
        <h1 className="flex-1 text-[16px] font-semibold tracking-tight">Bots</h1>
        {canCreate && bots.length > 0 && (
          <button
            type="button"
            className="icon-button"
            aria-label="New bot"
            onClick={() => setCreating(true)}
          >
            <Plus size={21} />
          </button>
        )}
      </header>
      {canInbox && (bots.length > 0 || inbox.length > 0) && (
        <div className="flex shrink-0 gap-1 px-4 pb-2" role="tablist" aria-label="Bots view">
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'bots'}
            onClick={() => setTab('bots')}
            className={`rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab === 'bots' ? 'bg-surface-2 text-fg' : 'text-fg-muted'}`}
          >
            Bots
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={tab === 'inbox'}
            onClick={() => {
              setTab('inbox')
              void loadInbox()
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-[13px] font-medium ${tab === 'inbox' ? 'bg-surface-2 text-fg' : 'text-fg-muted'}`}
          >
            Inbox
            {inbox.length > 0 && (
              <span className="rounded-full bg-accent/15 px-1.5 text-[11px] tabular-nums text-accent">
                {inbox.length}
              </span>
            )}
          </button>
        </div>
      )}
      <ConnectionStrip detail="Your bots keep working on your computer." />
      <main className="min-h-0 flex-1 overflow-y-auto">
        {tab === 'inbox' ? (
          inbox.length === 0 ? (
            <EmptyState
              title="All caught up"
              detail="Cards your bots hand over will appear here so you can act on them in one place."
            />
          ) : (
            <div className="px-4 pb-6">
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
            </div>
          )
        ) : bots.length === 0 ? (
          <EmptyState
            title={connected ? 'No bots yet' : 'Computer unavailable'}
            detail={
              connected
                ? 'A bot has a job, its own memory and a schedule. It works on your computer and hands you what it made.'
                : 'Reconnect to reach your bots.'
            }
            {...(canCreate
              ? {
                  action: (
                    <button
                      type="button"
                      className="primary-button"
                      onClick={() => setCreating(true)}
                    >
                      <Plus size={16} aria-hidden />
                      New bot
                    </button>
                  ),
                }
              : {})}
          />
        ) : (
          <ul className="border-t border-border">
            {bots.map((bot) => (
              <li key={bot.id} className="border-b border-border">
                <BotRow bot={bot} onOpen={() => onOpen(bot.id)} />
              </li>
            ))}
          </ul>
        )}
      </main>
      {creating && <NewBotSheet onClose={() => setCreating(false)} onCreated={onOpen} />}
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
      className="flex min-h-16 w-full items-center gap-3 px-5 py-2.5 text-left"
    >
      <BotAvatar look={bot.look} size={34} mood={moodOf(bot)} className="shrink-0" />
      <span className="min-w-0 flex-1">
        <span className="flex items-center gap-2">
          <span className="truncate text-[15px] font-medium leading-5 tracking-tight">
            {bot.name}
          </span>
          {bot.status !== 'idle' && (
            <span
              className={`shrink-0 text-[12px] ${bot.status === 'needs-you' ? 'text-warning' : bot.status === 'error' ? 'text-danger' : 'text-fg-muted'}`}
            >
              {status}
            </span>
          )}
        </span>
        <span
          className={`mt-0.5 block truncate text-[13px] leading-[18px] ${bot.unread ? 'text-fg' : 'text-fg-muted'}`}
        >
          {line}
        </span>
      </span>
      <span className="flex shrink-0 flex-col items-end gap-1">
        {bot.lineAt !== null && (
          <span className="text-[12px] tabular-nums text-fg-subtle">
            {relativeTime(bot.lineAt)}
          </span>
        )}
        {bot.unread && <span aria-label="New" className="size-2 rounded-full bg-accent" />}
      </span>
    </button>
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
            setPicking(false)
          }}
        />
      )}
    </div>
  )
}

function NewBotSheet({
  onClose,
  onCreated,
}: {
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
