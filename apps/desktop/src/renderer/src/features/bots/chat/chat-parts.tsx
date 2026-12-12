import type { ReactNode } from 'react'
import { ArrowUp, CircleAlert, Info, MessageSquare, Square, type LucideIcon } from 'lucide-react'
import type { Bot } from '@ari/contracts/bots'
import { roundButton } from '../../composer/round-button'
import { BotAvatar } from '@ari/ui/bot-avatar'
import { BotWash } from '../BotWash'
import { dayClock } from '@ari/contracts/bot-format'

export function ChatHeader({
  name,
  subtitle,
  mark,
  details,
  children,
}: {
  name: string
  subtitle?: string
  mark: ReactNode
  details?: ReactNode
  children: ReactNode
}) {
  return (
    <header className="bot-chat-header">
      <div className="bot-chat-header-mark">{mark}</div>
      <div className="bot-chat-heading">
        <h1 title={name}>{name}</h1>
        {subtitle ? <p title={subtitle}>{subtitle}</p> : null}
      </div>
      {details ? <div className="bot-chat-header-meta">{details}</div> : null}
      <div className="bot-chat-header-action">{children}</div>
    </header>
  )
}

export function ChatIntro({
  colour,
  mark,
  title,
  children,
}: {
  colour: number
  mark: ReactNode
  title: string
  children?: ReactNode
}) {
  return (
    <div className="bot-chat-intro">
      <div className="bot-chat-intro-mark">
        <BotWash colour={colour} />
        {mark}
      </div>
      <div>
        <h2>{title}</h2>
        {children ? <p>{children}</p> : null}
      </div>
    </div>
  )
}

export function ChatPresence({
  bot,
  mood,
  activity,
  detail = null,
  showName = false,
}: {
  bot: Bot
  mood: 'think' | 'work'
  /** What the bot is doing: its own words about the work, or a plain tool status. */
  activity?: string | null
  /** A second, quieter line: pages read so far, elapsed time. */
  detail?: string | null
  showName?: boolean
}) {
  const state = activity ?? (mood === 'work' ? 'Working' : 'Thinking')
  // "Scout is reading a web page", or the bot's own words as they are.
  const label = /^[A-Z][a-z]+ing\b/.test(state)
    ? `${bot.name} is ${state.toLowerCase()}`
    : `${bot.name}: ${state}`
  return (
    <div
      className="bot-chat-presence"
      data-typing={showName ? bot.id : undefined}
      data-detail={detail ? '' : undefined}
      role="status"
      aria-live="polite"
      aria-label={label}
    >
      <BotAvatar look={bot.look} size={26} mood={mood} />
      <span className={showName ? undefined : 'sr-only'}>{label}</span>
      {showName ? null : (
        <span aria-hidden className="bot-chat-presence-text">
          <span className="bot-chat-presence-state">{state}</span>
          {detail ? <span className="bot-chat-presence-detail">{detail}</span> : null}
        </span>
      )}
    </div>
  )
}

export function ChatEvent({
  icon: Icon,
  detail,
  children,
}: {
  icon: LucideIcon
  detail?: string
  children: ReactNode
}) {
  return (
    <p data-from="system" title={detail} className="bot-chat-event">
      <Icon size={13} strokeWidth={1.7} aria-hidden />
      <span>{children}</span>
    </p>
  )
}

export function ChatTime({ at }: { at: number }) {
  const date = new Date(at)
  return (
    <time className="bot-chat-time" dateTime={date.toISOString()} title={date.toLocaleString()}>
      {dayClock(at, Date.now()).replace(/^today /, '')}
    </time>
  )
}

export function ChatNotice({
  tone,
  alert,
  children,
}: {
  tone: 'error' | 'notice' | 'stopped'
  alert?: boolean
  children: ReactNode
}) {
  const Icon = tone === 'error' ? CircleAlert : tone === 'stopped' ? Square : Info
  return (
    <p className="bot-chat-notice" data-tone={tone} role={alert ? 'alert' : undefined}>
      <Icon size={14} strokeWidth={1.7} aria-hidden />
      <span>{children}</span>
    </p>
  )
}

export function ChatRequestHeading({ children }: { children: ReactNode }) {
  return (
    <h2 className="bot-chat-request-heading">
      <MessageSquare size={14} strokeWidth={1.7} aria-hidden />
      {children}
    </h2>
  )
}

export function ChatComposerAction({
  stopping,
  ready,
  onSend,
  onStop,
}: {
  stopping: boolean
  ready: boolean
  onSend: () => void
  onStop: () => void
}) {
  return (
    <button
      type="button"
      aria-label={stopping ? 'Stop' : 'Send'}
      title={stopping ? 'Stop' : 'Send'}
      disabled={!stopping && !ready}
      onClick={stopping ? onStop : onSend}
      className={roundButton(stopping || ready ? 'ink' : 'idle')}
    >
      {stopping ? (
        <Square size={10} fill="currentColor" strokeWidth={0} aria-hidden />
      ) : (
        <ArrowUp size={17} strokeWidth={2} aria-hidden />
      )}
    </button>
  )
}
