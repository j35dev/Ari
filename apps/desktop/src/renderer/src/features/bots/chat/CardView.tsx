import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowDownRight,
  ArrowUpRight,
  BarChart3,
  Check,
  CheckSquare,
  Copy,
  FileText,
  GitBranch,
  Link2,
  Mail,
  MessageSquare,
  Minus,
  PenLine,
  RotateCcw,
  Sparkles,
  Square,
  X as Close,
} from 'lucide-react'
import type { BotLook } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { rpc } from '../../../lib/rpc'
import { cx } from '../../../lib/recipes'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { dayClock } from '@ari/contracts/bot-format'
import {
  cardKind,
  copyText,
  doneVerb,
  PLATFORM,
  postLength,
  siteOf,
  type Card,
} from '@ari/contracts/bot-cards'
import type { BotCards } from './use-bot-cards'

const COPIED_RESET_MS = 1400

function openUrl(url: string): void {
  void rpc.invoke('shell.openUrl', { url }).catch(() => undefined)
}

function XGlyph() {
  return (
    <svg viewBox="0 0 24 24" width="13" height="13" aria-hidden className="bot-card-mark">
      <path
        fill="currentColor"
        d="M17.75 3h3.07l-6.7 7.66L22 21h-6.17l-4.83-6.32L5.47 21H2.4l7.17-8.2L2 3h6.33l4.37 5.77L17.75 3Zm-1.08 16.17h1.7L7.4 4.74H5.58l11.09 14.43Z"
      />
    </svg>
  )
}

/** The card's mark: the platform's for a post, an icon for everything else. */
export function CardMark({ card }: { card: Pick<Card, 'type' | 'platform'> }) {
  const icon = { size: 13, strokeWidth: 1.8, 'aria-hidden': true } as const
  switch (card.type) {
    case 'post':
      if (card.platform === 'x') return <XGlyph />
      return card.platform ? (
        <span className="bot-card-monogram" aria-hidden>
          {PLATFORM[card.platform].name[0]}
        </span>
      ) : (
        <PenLine {...icon} />
      )
    case 'email':
      return <Mail {...icon} />
    case 'message':
      return <MessageSquare {...icon} />
    case 'doc':
      return <FileText {...icon} />
    case 'checklist':
      return <CheckSquare {...icon} />
    case 'links':
      return <Link2 {...icon} />
    case 'decision':
      return <GitBranch {...icon} />
    case 'metric':
      return <BarChart3 {...icon} />
    default:
      return <PenLine {...icon} />
  }
}

/** How full a post is, as a small ring that turns to the warning colour near the limit. */
function LengthMeter({ used, limit }: { used: number; limit: number }) {
  const ratio = Math.min(used / limit, 1)
  const left = limit - used
  const state = left < 0 ? 'over' : left <= 20 ? 'near' : 'ok'
  const r = 7
  const c = 2 * Math.PI * r
  return (
    <span
      className="bot-card-meter"
      data-state={state}
      title={`${String(used)} of ${String(limit)} characters`}
    >
      <svg viewBox="0 0 18 18" width="16" height="16" aria-hidden>
        <circle cx="9" cy="9" r={r} className="bot-card-meter-track" />
        <circle
          cx="9"
          cy="9"
          r={r}
          className="bot-card-meter-fill"
          strokeDasharray={`${String(c * ratio)} ${String(c)}`}
          transform="rotate(-90 9 9)"
        />
      </svg>
      <span className="tabular-nums">{state === 'ok' ? used : left}</span>
    </span>
  )
}

function Sources({ card }: { card: Card }) {
  if (card.sources.length === 0) return null
  return (
    <div className="bot-card-sources">
      {card.sources.map((source) => (
        <button
          key={source.url}
          type="button"
          title={source.url}
          onClick={() => openUrl(source.url)}
          className="bot-card-source"
        >
          <span className="truncate">{source.title ?? siteOf(source.url)}</span>
          <ArrowUpRight size={12} strokeWidth={1.8} aria-hidden className="shrink-0" />
        </button>
      ))}
    </div>
  )
}

function Action({
  onClick,
  children,
  primary,
  quiet,
  title,
  label,
  className,
}: {
  onClick: () => void
  children: ReactNode
  primary?: boolean
  quiet?: boolean
  title?: string
  label?: string
  className?: string
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      title={title}
      aria-label={label}
      data-primary={primary ? '' : undefined}
      className={cx('bot-card-action', quiet && 'bot-card-quiet', className)}
    >
      {children}
    </button>
  )
}

/** The text of a card that has writing in it, editable in place. */
function Writing({
  card,
  text,
  editing,
  value,
  setValue,
  onSave,
  onCancel,
}: {
  card: Card
  text: string
  editing: boolean
  value: string
  setValue: (value: string) => void
  onSave: () => void
  onCancel: () => void
}) {
  const area = useRef<HTMLTextAreaElement>(null)
  const [open, setOpen] = useState(false)
  useEffect(() => {
    if (!editing) return
    const node = area.current
    if (!node) return
    node.focus()
    node.setSelectionRange(node.value.length, node.value.length)
  }, [editing])
  if (editing)
    return (
      <textarea
        ref={area}
        value={value}
        aria-label="Edit"
        rows={Math.min(card.type === 'doc' ? 18 : 12, Math.max(3, Math.ceil(value.length / 64)))}
        onChange={(event) => setValue(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Escape') onCancel()
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) onSave()
        }}
        className="bot-card-text bot-card-editor"
      />
    )
  if (card.type === 'doc') {
    const long = text.length > 700 || text.split('\n').length > 14
    return (
      <div className="bot-card-doc" data-clamped={long && !open ? '' : undefined}>
        <MarkdownBlock text={text} />
        {long ? (
          <button type="button" onClick={() => setOpen((next) => !next)} className="bot-card-more">
            {open ? 'Show less' : 'Show all'}
          </button>
        ) : null}
      </div>
    )
  }
  return <p className="bot-card-text">{text}</p>
}

/**
 * One thing a bot handed the user, drawn for what it is: a post with its
 * length against the platform's limit, an email with who it is to, a doc, a
 * checklist to tick, or the links it found. Every card can be copied, and
 * finished or dismissed; writing can be edited in place. What the user does
 * is kept per bot, so it survives a restart and shows in the bot's Inbox.
 */
export function CardView({
  card,
  cards,
  compact = false,
  botId,
  botBadge,
}: {
  card: Card
  cards: BotCards
  /** The Inbox's denser card: no sources row. */
  compact?: boolean
  /** When set, editing or dismissing a card offers a quick "Teach bot" memory save. */
  botId?: string
  /** Shown in the cross-bot Inbox so each card identifies which bot handed it over. */
  botBadge?: { name: string; look: BotLook; onOpen: () => void }
}) {
  const state = cards.get(card.id)
  const text = state?.text ?? card.text
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(text)
  const [copied, setCopied] = useState(false)
  const [learnPrompt, setLearnPrompt] = useState<string | null>(null)
  const [learnText, setLearnText] = useState('')
  const [learnState, setLearnState] = useState<'idle' | 'saving' | 'saved'>('idle')
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])

  const kind = cardKind(card)
  if (!card.complete)
    return (
      <article className="bot-card" data-pending aria-busy="true">
        <header className="bot-card-head">
          <CardMark card={card} />
          <span>Preparing {kind.toLowerCase()}…</span>
        </header>
        <div className="bot-card-skeleton" aria-hidden>
          <span />
          <span />
          <span />
        </div>
      </article>
    )

  const status = state?.status ?? null
  const verbs = doneVerb(card)
  const checked = new Set(state?.checked ?? [])
  const chosen = state?.choice ?? null
  const writable =
    card.type !== 'checklist' &&
    card.type !== 'links' &&
    card.type !== 'decision' &&
    card.type !== 'metric'
  const platform = card.type === 'post' ? card.platform : null
  const info = platform ? PLATFORM[platform] : null

  const copy = (): void => {
    void navigator.clipboard.writeText(copyText(card, text)).then(() => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), COPIED_RESET_MS)
    })
  }
  const save = (): void => {
    const next = value.trim()
    const changed = Boolean(next && next !== card.text.trim())
    cards.set(card.id, { text: changed ? next : null })
    setEditing(false)
    if (changed && botId) {
      setLearnPrompt('Teach this preference to memory?')
      setLearnText('')
      setLearnState('idle')
    }
  }
  const dismissCard = (): void => {
    cards.set(card.id, { status: 'dismissed' })
    if (botId) {
      setLearnPrompt('Tell the bot what to skip next time?')
      setLearnText('')
      setLearnState('idle')
    }
  }
  const saveLesson = (): void => {
    const fact = learnText.trim()
    if (!botId || !fact || learnState === 'saving') return
    setLearnState('saving')
    void rpc
      .invoke('bots.memory.add', { botId, text: fact })
      .then(() => {
        setLearnState('saved')
        setTimeout(() => setLearnPrompt(null), 1600)
      })
      .catch(() => setLearnState('idle'))
  }
  const cancel = (): void => {
    setValue(text)
    setEditing(false)
  }
  const primary: { label: string; run: () => void } | null =
    card.type === 'post' && info?.compose
      ? {
          label: `Post on ${info.name}`,
          run: () => {
            openUrl(info.compose!(text))
            if (!status) cards.set(card.id, { status: 'done' })
          },
        }
      : card.type === 'email'
        ? {
            label: 'Open in mail',
            run: () => {
              const query = [
                card.title ? `subject=${encodeURIComponent(card.title)}` : null,
                `body=${encodeURIComponent(text)}`,
              ]
                .filter(Boolean)
                .join('&')
              openUrl(`mailto:${encodeURIComponent(card.to ?? '')}?${query}`)
            },
          }
        : null

  return (
    <article
      className="bot-card"
      data-type={card.type}
      data-status={status ?? undefined}
      data-compact={compact ? '' : undefined}
      aria-label={card.label ? `${kind}: ${card.label}` : kind}
    >
      <header className="bot-card-head">
        {botBadge ? (
          <button
            type="button"
            onClick={botBadge.onOpen}
            className="inline-flex items-center gap-1.5 rounded-md pr-1 text-fg transition-colors hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring"
          >
            <BotAvatar look={botBadge.look} size={18} />
            <span className="max-w-[110px] truncate text-xs font-medium">{botBadge.name}</span>
          </button>
        ) : null}
        <CardMark card={card} />
        <span className="bot-card-kind">{kind}</span>
        {card.label ? <span className="bot-card-label truncate">{card.label}</span> : null}
        {state?.text ? <span className="bot-card-label">edited</span> : null}
        <span className="ml-auto flex items-center gap-2">
          {status ? (
            <span className="bot-card-status">
              {status === 'done' ? (
                <Check size={12} strokeWidth={2} aria-hidden />
              ) : (
                <Close size={12} strokeWidth={2} aria-hidden />
              )}
              {status === 'done' ? verbs.done : 'Dismissed'}{' '}
              {dayClock(state?.at ?? Date.now(), Date.now()).replace(/^today /, '')}
            </span>
          ) : card.type === 'checklist' ? (
            <span className="tabular-nums">
              {checked.size} of {card.items.length}
            </span>
          ) : null}
          {info && !status ? (
            <LengthMeter used={postLength(platform, editing ? value : text)} limit={info.limit} />
          ) : null}
        </span>
      </header>

      {card.type === 'email' && (card.to || card.title) ? (
        <dl className="bot-card-fields">
          {card.to ? (
            <>
              <dt>To</dt>
              <dd>{card.to}</dd>
            </>
          ) : null}
          {card.title ? (
            <>
              <dt>Subject</dt>
              <dd>{card.title}</dd>
            </>
          ) : null}
        </dl>
      ) : card.title && card.type !== 'email' ? (
        <h4 className="bot-card-title">{card.title}</h4>
      ) : card.type === 'message' && card.to ? (
        <p className="bot-card-to">To {card.to}</p>
      ) : null}

      {writable ? (
        <Writing
          card={card}
          text={text}
          editing={editing}
          value={value}
          setValue={setValue}
          onSave={save}
          onCancel={cancel}
        />
      ) : card.type === 'decision' ? (
        <div className="flex flex-col gap-2">
          {text ? <p className="bot-card-text">{text}</p> : null}
          <div role="radiogroup" aria-label={card.title ?? 'Options'} className="grid gap-1.5">
            {card.options.map((option) => {
              const selected = chosen === option.value
              return (
                <button
                  key={option.value}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  onClick={() =>
                    cards.set(card.id, {
                      choice: selected ? null : option.value,
                      status: selected ? null : 'done',
                    })
                  }
                  className={cx(
                    'flex w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring',
                    selected
                      ? 'border-accent bg-accent/10 text-fg'
                      : 'border-border bg-surface-0/50 text-fg-muted hover:border-border-strong hover:text-fg',
                  )}
                >
                  <span
                    className={cx(
                      'mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                      selected ? 'border-accent bg-accent text-bg' : 'border-border-strong',
                    )}
                    aria-hidden
                  >
                    {selected ? <Check size={10} strokeWidth={2.5} /> : null}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block text-[13.5px] font-medium leading-5 text-fg">
                      {option.label}
                    </span>
                    {option.description ? (
                      <span className="mt-0.5 block text-xs leading-4 text-fg-subtle">
                        {option.description}
                      </span>
                    ) : null}
                  </span>
                </button>
              )
            })}
          </div>
        </div>
      ) : card.type === 'metric' && card.metric ? (
        <div className="flex flex-col gap-1.5">
          <div className="flex flex-wrap items-baseline gap-2.5">
            <span className="text-[28px] font-semibold leading-none tracking-tight tabular-nums text-fg">
              {card.metric.value}
            </span>
            {card.metric.unit ? (
              <span className="text-sm text-fg-subtle">{card.metric.unit}</span>
            ) : null}
            {card.metric.delta ? (
              <span
                className={cx(
                  'inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-xs font-medium tabular-nums',
                  card.metric.trend === 'up'
                    ? 'bg-accent/12 text-accent'
                    : card.metric.trend === 'down'
                      ? 'bg-danger/12 text-danger'
                      : 'bg-fg/8 text-fg-muted',
                )}
              >
                {card.metric.trend === 'up' ? (
                  <ArrowUpRight size={12} strokeWidth={2} aria-hidden />
                ) : card.metric.trend === 'down' ? (
                  <ArrowDownRight size={12} strokeWidth={2} aria-hidden />
                ) : (
                  <Minus size={12} strokeWidth={2} aria-hidden />
                )}
                {card.metric.delta}
              </span>
            ) : null}
          </div>
          {text ? <p className="bot-card-text text-[13px] text-fg-muted">{text}</p> : null}
        </div>
      ) : card.type === 'checklist' ? (
        <ul className="bot-card-checklist">
          {card.items.map((item, index) => {
            const done = checked.has(index)
            return (
              <li key={index}>
                <button
                  type="button"
                  role="checkbox"
                  aria-checked={done}
                  onClick={() => {
                    const next = new Set(checked)
                    if (done) next.delete(index)
                    else next.add(index)
                    const all = next.size === card.items.length
                    cards.set(card.id, {
                      checked: [...next].sort((a, b) => a - b),
                      ...(all
                        ? { status: 'done' as const }
                        : status === 'done'
                          ? { status: null }
                          : {}),
                    })
                  }}
                  data-done={done ? '' : undefined}
                >
                  {done ? (
                    <CheckSquare size={15} strokeWidth={1.8} aria-hidden />
                  ) : (
                    <Square size={15} strokeWidth={1.8} aria-hidden />
                  )}
                  <span>{item.title}</span>
                </button>
                {item.note ? <p className="bot-card-note">{item.note}</p> : null}
              </li>
            )
          })}
        </ul>
      ) : (
        <ul className="bot-card-links">
          {card.items.map((item, index) => (
            <li key={index}>
              {item.url ? (
                <button type="button" title={item.url} onClick={() => openUrl(item.url!)}>
                  <span className="bot-card-link-title">{item.title}</span>
                  <span className="bot-card-link-site">{siteOf(item.url)}</span>
                </button>
              ) : (
                <span className="bot-card-link-title">{item.title}</span>
              )}
              {item.note ? <p className="bot-card-note">{item.note}</p> : null}
            </li>
          ))}
        </ul>
      )}

      {compact ? null : <Sources card={card} />}

      <footer className="bot-card-actions">
        {editing ? (
          <>
            <Action onClick={save} primary>
              <Check size={13} strokeWidth={2} aria-hidden />
              Save
            </Action>
            <Action onClick={cancel}>Cancel</Action>
            {state?.text ? (
              <Action
                onClick={() => {
                  cards.set(card.id, { text: null })
                  setValue(card.text)
                  setEditing(false)
                }}
                className="ml-auto"
              >
                <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
                Bot’s version
              </Action>
            ) : null}
          </>
        ) : (
          <>
            <Action onClick={copy}>
              {copied ? (
                <Check size={13} strokeWidth={2} aria-hidden />
              ) : (
                <Copy size={13} strokeWidth={1.8} aria-hidden />
              )}
              {copied ? 'Copied' : 'Copy'}
            </Action>
            {primary ? (
              <Action onClick={primary.run} primary={!status}>
                {primary.label}
                <ArrowUpRight size={13} strokeWidth={1.8} aria-hidden />
              </Action>
            ) : null}
            {writable ? (
              <Action
                onClick={() => {
                  setValue(text)
                  setEditing(true)
                }}
              >
                <PenLine size={13} strokeWidth={1.8} aria-hidden />
                Edit
              </Action>
            ) : null}
            <span className="ml-auto flex items-center gap-0.5">
              {status ? (
                <Action onClick={() => cards.set(card.id, { status: null })}>
                  <RotateCcw size={13} strokeWidth={1.8} aria-hidden />
                  Undo
                </Action>
              ) : (
                <>
                  {card.type === 'checklist' ? null : (
                    <Action
                      onClick={() => cards.set(card.id, { status: 'done' })}
                      quiet
                      title={verbs.mark}
                    >
                      <Check size={13} strokeWidth={2} aria-hidden />
                      {verbs.mark}
                    </Action>
                  )}
                  <Action onClick={dismissCard} quiet title="Dismiss" label="Dismiss">
                    <Close size={13} strokeWidth={2} aria-hidden />
                  </Action>
                </>
              )}
            </span>
          </>
        )}
      </footer>

      {learnPrompt ? (
        <div className="mt-2 flex flex-wrap items-center gap-1.5 border-t border-border pt-2">
          <Sparkles size={12} strokeWidth={1.8} aria-hidden className="shrink-0 text-accent" />
          {learnState === 'saved' ? (
            <span className="text-xs text-fg-muted">Saved to memory.</span>
          ) : (
            <>
              <input
                aria-label={learnPrompt}
                value={learnText}
                onChange={(event) => setLearnText(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') saveLesson()
                  if (event.key === 'Escape') setLearnPrompt(null)
                }}
                placeholder={learnPrompt}
                maxLength={280}
                className="min-w-0 flex-1 rounded-md border border-border bg-bg px-2 py-1 text-xs text-fg placeholder:text-fg-subtle focus:border-border-strong focus:outline-none"
              />
              <button
                type="button"
                disabled={!learnText.trim() || learnState === 'saving'}
                onClick={saveLesson}
                className="inline-flex h-6 items-center rounded-md bg-fg/10 px-2 text-xs font-medium text-fg transition-colors hover:bg-fg/15 disabled:opacity-40"
              >
                Remember
              </button>
              <button
                type="button"
                aria-label="Skip"
                onClick={() => setLearnPrompt(null)}
                className="inline-flex size-6 items-center justify-center rounded-md text-fg-subtle hover:text-fg"
              >
                <Close size={12} strokeWidth={1.8} aria-hidden />
              </button>
            </>
          )}
        </div>
      ) : null}
    </article>
  )
}
