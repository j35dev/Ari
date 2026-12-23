import { createContext, useContext, useEffect, useRef, useState, type ReactNode } from 'react'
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
  Square,
  X,
} from 'lucide-react'
import type { BotCardState, BotLook } from '@ari/contracts/bots'
import { BotAvatar } from '@ari/ui/bot-avatar'
import {
  asPost,
  cardKind,
  copyText,
  doneVerb,
  PLATFORM,
  postLength,
  siteOf,
  splitCards,
  type Card,
  type CardSegment,
  type PostPlatform,
} from '@ari/contracts/bot-cards'
import { Markdown } from '../../components/Markdown'

export type CardChange = Partial<Pick<BotCardState, 'status' | 'text' | 'checked' | 'choice'>>

/** A bot's card states and where its plain drafts are meant to go. */
export interface BotCards {
  get: (id: string) => BotCardState | undefined
  set: (id: string, change: CardChange) => void
  /** A bot that writes for one platform has its plain drafts read as posts there. */
  platform: PostPlatform | null
}

const BotCardsContext = createContext<BotCards | null>(null)
export const BotCardsProvider = BotCardsContext.Provider

/** Inside a bot's chat, the cards it handed over; elsewhere, null. */
export function useBotCards(): BotCards | null {
  return useContext(BotCardsContext)
}

/** A reply's text with its cards picked out, plain drafts read for the bot's platform. */
export function cardSegments(
  text: string,
  platform: PostPlatform | null,
  streaming = false,
): CardSegment[] {
  return splitCards(text, streaming).map((segment) =>
    segment.kind === 'card' && segment.card.type === 'text' && platform !== null
      ? { kind: 'card', card: asPost(segment.card, platform) }
      : segment,
  )
}

function open(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer')
}

function Mark({ card }: { card: Card }): ReactNode {
  const icon = { size: 14, strokeWidth: 1.8, 'aria-hidden': true } as const
  switch (card.type) {
    case 'post':
      return card.platform ? (
        <span aria-hidden className="text-[12px] font-semibold leading-none">
          {card.platform === 'x' ? '𝕏' : PLATFORM[card.platform].name[0]}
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

const action =
  'inline-flex min-h-10 items-center gap-1.5 rounded-lg px-2.5 text-[13px] font-medium text-fg-muted active:bg-surface-2'

/**
 * One thing a bot handed the user, drawn for what it is. Every card copies,
 * and can be marked finished or dismissed; writing edits in place. What the
 * user does is kept on the computer, so the desktop shows it too.
 */
export function BotCard({
  card,
  cards,
  botBadge,
}: {
  card: Card
  cards: BotCards
  botBadge?: { name: string; look: BotLook; onOpen: () => void }
}): ReactNode {
  const state = cards.get(card.id)
  const text = state?.text ?? card.text
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(text)
  const [copied, setCopied] = useState(false)
  const [more, setMore] = useState(false)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  useEffect(() => () => clearTimeout(timer.current), [])
  const kind = cardKind(card)
  if (!card.complete)
    return (
      <div
        aria-busy="true"
        className="my-3 flex items-center gap-2 rounded-xl bg-surface-1 px-3.5 py-3 text-[13px] text-fg-muted"
      >
        <Mark card={card} />
        Preparing {kind.toLowerCase()}…
      </div>
    )
  const status = state?.status ?? null
  const verbs = doneVerb(card)
  const checked = new Set(state?.checked ?? [])
  const info = card.type === 'post' && card.platform ? PLATFORM[card.platform] : null
  const used = info === null ? 0 : postLength(card.platform, editing ? value : text)
  const long = card.type === 'doc' && (text.length > 600 || text.split('\n').length > 12)
  const copy = (): void => {
    void navigator.clipboard?.writeText(copyText(card, text)).then(() => {
      setCopied(true)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => setCopied(false), 1400)
    })
  }
  const save = (): void => {
    const next = value.trim()
    cards.set(card.id, { text: next && next !== card.text.trim() ? next : null })
    setEditing(false)
  }
  const primary =
    info?.compose != null
      ? {
          label: `Post on ${info.name}`,
          run: () => {
            open(info.compose!(text))
            if (status === null) cards.set(card.id, { status: 'done' })
          },
        }
      : card.type === 'email'
        ? {
            label: 'Open in mail',
            run: () =>
              open(
                `mailto:${encodeURIComponent(card.to ?? '')}?${[
                  card.title ? `subject=${encodeURIComponent(card.title)}` : null,
                  `body=${encodeURIComponent(text)}`,
                ]
                  .filter(Boolean)
                  .join('&')}`,
              ),
          }
        : null
  return (
    <article
      aria-label={card.label ? `${kind}: ${card.label}` : kind}
      data-status={status ?? undefined}
      className={`my-3 rounded-xl border border-border bg-surface-1 [--reply-ground:var(--ari-surface-1)] ${status !== null ? 'opacity-70' : ''}`}
    >
      <header className="flex min-h-10 items-center gap-2 px-3.5 pt-1 text-[12px] text-fg-muted">
        {botBadge ? (
          <button
            type="button"
            onClick={botBadge.onOpen}
            className="inline-flex items-center gap-1.5 pr-1 text-fg"
          >
            <BotAvatar look={botBadge.look} size={18} />
            <span className="max-w-[100px] truncate font-medium">{botBadge.name}</span>
          </button>
        ) : null}
        <Mark card={card} />
        <span className="font-medium text-fg">{kind}</span>
        {card.label && <span className="truncate">{card.label}</span>}
        {state?.text != null && <span>edited</span>}
        <span className="ml-auto flex shrink-0 items-center gap-1 tabular-nums">
          {status !== null ? (
            <>
              {status === 'done' ? <Check size={12} aria-hidden /> : <X size={12} aria-hidden />}
              {status === 'done' ? verbs.done : 'Dismissed'}
            </>
          ) : card.type === 'decision' ? (
            <div className="space-y-2 pb-1">
              {text ? <p className="text-[14px] leading-relaxed text-fg-muted">{text}</p> : null}
              <div role="radiogroup" aria-label={card.title ?? 'Options'} className="space-y-1.5">
                {card.options.map((option) => {
                  const selected = (state?.choice ?? null) === option.value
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
                      className={`flex min-h-11 w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left ${
                        selected ? 'border-accent bg-accent/10' : 'border-border bg-bg/60'
                      }`}
                    >
                      <span
                        className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${
                          selected ? 'border-accent bg-accent text-bg' : 'border-border-strong'
                        }`}
                        aria-hidden
                      >
                        {selected ? <Check size={10} strokeWidth={2.5} /> : null}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-[14px] font-medium text-fg">
                          {option.label}
                        </span>
                        {option.description ? (
                          <span className="mt-0.5 block text-[12px] text-fg-muted">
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
            <div className="space-y-1.5 pb-1">
              <div className="flex flex-wrap items-baseline gap-2">
                <span className="text-[28px] font-semibold leading-none tracking-tight tabular-nums text-fg">
                  {card.metric.value}
                </span>
                {card.metric.unit ? (
                  <span className="text-[14px] text-fg-muted">{card.metric.unit}</span>
                ) : null}
                {card.metric.delta ? (
                  <span
                    className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[12px] font-medium tabular-nums ${
                      card.metric.trend === 'up'
                        ? 'bg-accent/15 text-accent'
                        : card.metric.trend === 'down'
                          ? 'bg-danger/15 text-danger'
                          : 'bg-surface-2 text-fg-muted'
                    }`}
                  >
                    {card.metric.trend === 'up' ? (
                      <ArrowUpRight size={12} aria-hidden />
                    ) : card.metric.trend === 'down' ? (
                      <ArrowDownRight size={12} aria-hidden />
                    ) : (
                      <Minus size={12} aria-hidden />
                    )}
                    {card.metric.delta}
                  </span>
                ) : null}
              </div>
              {text ? <p className="text-[14px] leading-relaxed text-fg-muted">{text}</p> : null}
            </div>
          ) : card.type === 'checklist' ? (
            `${checked.size} of ${card.items.length}`
          ) : info !== null ? (
            <span className={used > info.limit ? 'text-danger' : ''}>
              {used}/{info.limit}
            </span>
          ) : null}
        </span>
      </header>
      <div className="px-3.5 pb-1">
        {card.type === 'email' && (card.to || card.title) ? (
          <dl className="mb-2 grid grid-cols-[auto_1fr] gap-x-3 text-[13px]">
            {card.to && (
              <>
                <dt className="text-fg-muted">To</dt>
                <dd className="truncate">{card.to}</dd>
              </>
            )}
            {card.title && (
              <>
                <dt className="text-fg-muted">Subject</dt>
                <dd>{card.title}</dd>
              </>
            )}
          </dl>
        ) : card.title ? (
          <h4 className="mb-1.5 text-[15px] font-semibold leading-snug">{card.title}</h4>
        ) : card.type === 'message' && card.to ? (
          <p className="mb-1.5 text-[13px] text-fg-muted">To {card.to}</p>
        ) : null}
        {editing ? (
          <textarea
            aria-label="Edit"
            value={value}
            autoFocus
            rows={Math.min(14, Math.max(4, Math.ceil(value.length / 38)))}
            onChange={(event) => setValue(event.target.value)}
            className="w-full resize-none rounded-lg border border-border bg-bg p-2.5 text-[15px] leading-relaxed"
          />
        ) : card.type === 'decision' ? (
          <div className="space-y-2 pb-1">
            {text ? <p className="text-[14px] leading-relaxed text-fg-muted">{text}</p> : null}
            <div role="radiogroup" aria-label={card.title ?? 'Options'} className="space-y-1.5">
              {card.options.map((option) => {
                const selected = (state?.choice ?? null) === option.value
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
                    className={`flex min-h-11 w-full items-start gap-2.5 rounded-lg border px-3 py-2 text-left ${
                      selected ? 'border-accent bg-accent/10' : 'border-border bg-bg/60'
                    }`}
                  >
                    <span
                      className={`mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border ${
                        selected ? 'border-accent bg-accent text-bg' : 'border-border-strong'
                      }`}
                      aria-hidden
                    >
                      {selected ? <Check size={10} strokeWidth={2.5} /> : null}
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block text-[14px] font-medium text-fg">{option.label}</span>
                      {option.description ? (
                        <span className="mt-0.5 block text-[12px] text-fg-muted">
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
          <div className="space-y-1.5 pb-1">
            <div className="flex flex-wrap items-baseline gap-2">
              <span className="text-[28px] font-semibold leading-none tracking-tight tabular-nums text-fg">
                {card.metric.value}
              </span>
              {card.metric.unit ? (
                <span className="text-[14px] text-fg-muted">{card.metric.unit}</span>
              ) : null}
              {card.metric.delta ? (
                <span
                  className={`inline-flex items-center gap-0.5 rounded-md px-1.5 py-0.5 text-[12px] font-medium tabular-nums ${
                    card.metric.trend === 'up'
                      ? 'bg-accent/15 text-accent'
                      : card.metric.trend === 'down'
                        ? 'bg-danger/15 text-danger'
                        : 'bg-surface-2 text-fg-muted'
                  }`}
                >
                  {card.metric.trend === 'up' ? (
                    <ArrowUpRight size={12} aria-hidden />
                  ) : card.metric.trend === 'down' ? (
                    <ArrowDownRight size={12} aria-hidden />
                  ) : (
                    <Minus size={12} aria-hidden />
                  )}
                  {card.metric.delta}
                </span>
              ) : null}
            </div>
            {text ? <p className="text-[14px] leading-relaxed text-fg-muted">{text}</p> : null}
          </div>
        ) : card.type === 'checklist' ? (
          <ul>
            {card.items.map((item, index) => {
              const done = checked.has(index)
              return (
                <li key={index}>
                  <button
                    type="button"
                    role="checkbox"
                    aria-checked={done}
                    className="flex min-h-10 w-full items-start gap-2.5 py-2 text-left text-[15px]"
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
                  >
                    {done ? (
                      <CheckSquare size={17} className="mt-0.5 shrink-0 text-accent" aria-hidden />
                    ) : (
                      <Square size={17} className="mt-0.5 shrink-0 text-fg-subtle" aria-hidden />
                    )}
                    <span className={done ? 'text-fg-muted line-through' : ''}>{item.title}</span>
                  </button>
                  {item.note && <p className="pb-1 pl-7 text-[13px] text-fg-muted">{item.note}</p>}
                </li>
              )
            })}
          </ul>
        ) : card.type === 'links' ? (
          <ul className="divide-y divide-border">
            {card.items.map((item, index) => (
              <li key={index} className="py-2">
                {item.url ? (
                  <button
                    type="button"
                    className="block w-full text-left"
                    onClick={() => open(item.url!)}
                  >
                    <span className="block text-[15px] font-medium leading-snug">{item.title}</span>
                    <span className="text-[12px] text-fg-muted">{siteOf(item.url)}</span>
                  </button>
                ) : (
                  <span className="text-[15px] font-medium">{item.title}</span>
                )}
                {item.note && <p className="mt-0.5 text-[13px] text-fg-muted">{item.note}</p>}
              </li>
            ))}
          </ul>
        ) : card.type === 'doc' ? (
          <div className={long && !more ? 'max-h-64 overflow-hidden' : ''}>
            <Markdown text={text} streaming={false} />
          </div>
        ) : (
          <p className="whitespace-pre-wrap break-words text-[15px] leading-relaxed">{text}</p>
        )}
        {long && !editing && (
          <button
            type="button"
            className="min-h-9 text-[13px] font-medium text-accent"
            onClick={() => setMore((next) => !next)}
          >
            {more ? 'Show less' : 'Show all'}
          </button>
        )}
        {card.sources.length > 0 && !editing && (
          <div className="no-scrollbar mt-2 flex gap-1.5 overflow-x-auto">
            {card.sources.map((source) => (
              <button
                key={source.url}
                type="button"
                onClick={() => open(source.url)}
                className="inline-flex h-7 max-w-[60vw] shrink-0 items-center gap-1 rounded-full bg-surface-2 px-2.5 text-[12px] text-fg-muted"
              >
                <span className="truncate">{source.title ?? siteOf(source.url)}</span>
                <ArrowUpRight size={12} aria-hidden className="shrink-0" />
              </button>
            ))}
          </div>
        )}
      </div>
      <footer className="flex items-center gap-0.5 border-t border-border px-1.5 py-1">
        {editing ? (
          <>
            <button type="button" className={`${action} text-fg`} onClick={save}>
              <Check size={14} aria-hidden />
              Save
            </button>
            <button
              type="button"
              className={action}
              onClick={() => {
                setValue(text)
                setEditing(false)
              }}
            >
              Cancel
            </button>
            {state?.text != null && (
              <button
                type="button"
                className={`${action} ml-auto`}
                onClick={() => {
                  cards.set(card.id, { text: null })
                  setValue(card.text)
                  setEditing(false)
                }}
              >
                <RotateCcw size={14} aria-hidden />
                Bot’s version
              </button>
            )}
          </>
        ) : (
          <>
            {primary !== null && status === null && (
              <button type="button" className={`${action} text-accent`} onClick={primary.run}>
                <ArrowUpRight size={14} aria-hidden />
                {primary.label}
              </button>
            )}
            <button
              type="button"
              aria-label={copied ? 'Copied' : 'Copy'}
              className={action}
              onClick={copy}
            >
              {copied ? <Check size={15} aria-hidden /> : <Copy size={15} aria-hidden />}
            </button>
            {card.type !== 'checklist' && card.type !== 'links' && status === null && (
              <button
                type="button"
                aria-label="Edit"
                className={action}
                onClick={() => {
                  setValue(text)
                  setEditing(true)
                }}
              >
                <PenLine size={15} aria-hidden />
              </button>
            )}
            <span className="ml-auto flex">
              {status === null ? (
                <>
                  <button
                    type="button"
                    className={action}
                    onClick={() => cards.set(card.id, { status: 'done' })}
                  >
                    {verbs.mark}
                  </button>
                  <button
                    type="button"
                    aria-label="Dismiss"
                    className={action}
                    onClick={() => cards.set(card.id, { status: 'dismissed' })}
                  >
                    <X size={14} aria-hidden />
                  </button>
                </>
              ) : (
                <button
                  type="button"
                  className={action}
                  onClick={() => cards.set(card.id, { status: null })}
                >
                  <RotateCcw size={14} aria-hidden />
                  Undo
                </button>
              )}
            </span>
          </>
        )}
      </footer>
    </article>
  )
}
