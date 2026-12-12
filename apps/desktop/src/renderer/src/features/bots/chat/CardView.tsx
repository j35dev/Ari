import { useEffect, useRef, useState, type ReactNode } from 'react'
import {
  ArrowUpRight,
  Check,
  CheckSquare,
  Copy,
  FileText,
  Link2,
  Mail,
  MessageSquare,
  PenLine,
  RotateCcw,
  Square,
  X as Close,
} from 'lucide-react'
import { rpc } from '../../../lib/rpc'
import { cx } from '../../../lib/recipes'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { dayClock } from '@ari/contracts/bot-format'
import { cardKind, copyText, doneVerb, PLATFORM, postLength, siteOf, type Card } from '@ari/contracts/bot-cards'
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
}: {
  card: Card
  cards: BotCards
  /** The Inbox's denser card: no sources row. */
  compact?: boolean
}) {
  const state = cards.get(card.id)
  const text = state?.text ?? card.text
  const [editing, setEditing] = useState(false)
  const [value, setValue] = useState(text)
  const [copied, setCopied] = useState(false)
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
  const writable = card.type !== 'checklist' && card.type !== 'links'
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
    cards.set(card.id, { text: next && next !== card.text.trim() ? next : null })
    setEditing(false)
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
                  <Action
                    onClick={() => cards.set(card.id, { status: 'dismissed' })}
                    quiet
                    title="Dismiss"
                    label="Dismiss"
                  >
                    <Close size={13} strokeWidth={2} aria-hidden />
                  </Action>
                </>
              )}
            </span>
          </>
        )}
      </footer>
    </article>
  )
}
