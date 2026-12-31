import { Fragment, useLayoutEffect, useMemo, useRef } from 'react'
import { FileText, Image as ImageIcon, Workflow } from 'lucide-react'
import type { Bot, BotLook, TeamMessage } from '@ari/contracts/bots'
import { mentionSpans } from '../../../../../shared/team-mentions'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { BotAvatar, botHue, botTint } from '@ari/ui/bot-avatar'
import { asPost, platformHint, splitCards } from '@ari/contracts/bot-cards'
import { CardView } from '../chat/CardView'
import { ChatEvent, ChatPresence, ChatTime } from '../chat/chat-parts'
import { ChatPlaceholder, textHeight, type LazyChat } from '../chat/lazy-chat'
import { useBotCards } from '../chat/use-bot-cards'

const MENTION = 'bot-tint bot-name-ink font-medium'
/** The face of a member whose bot has since been deleted. */
const GONE: BotLook = { shape: 'round', style: 'flat', colour: 0 }

/** One drawable row: the user's bubble, a system line, or one bot's message. */
export type TeamItem =
  | { kind: 'me'; key: string; message: TeamMessage }
  | { kind: 'system'; key: string; message: TeamMessage; botId: string | null }
  | { kind: 'bot'; key: string; botId: string; message: TeamMessage }

/** Flattens a thread into rows, one per message, so every bot message keeps its sender. */
export function teamItems(messages: readonly TeamMessage[]): TeamItem[] {
  return messages.map((message) => {
    const { from } = message
    if (from.kind === 'user') return { kind: 'me', key: message.id, message }
    if (from.kind === 'system')
      return { kind: 'system', key: message.id, message, botId: from.botId ?? null }
    return { kind: 'bot', key: message.id, botId: from.botId, message }
  })
}

/** Roughly how tall a row is, for its place in the thread before it is drawn. */
export function teamItemHeight({ kind, message }: TeamItem): number {
  if (kind === 'system') return 20
  return (kind === 'bot' ? 44 : 20) + textHeight(message.text)
}

/** The bots a message names, as the mention reader wants them. */
function named(message: TeamMessage, bots: ReadonlyMap<string, Bot>): Bot[] {
  return message.mentions.flatMap((id) => bots.get(id) ?? [])
}

/** Plain text with each `@Name` in the named bot's colour. */
function MentionText({ text, bots }: { text: string; bots: readonly Bot[] }) {
  const spans = mentionSpans(text, bots)
  if (spans.length === 0) return <>{text}</>
  let at = 0
  return (
    <>
      {spans.map((span) => {
        const before = text.slice(at, span.start)
        at = span.end
        const colour = bots.find((bot) => bot.id === span.botId)?.look.colour ?? 0
        return (
          <Fragment key={span.start}>
            {before}
            <span data-mention={span.botId} className={MENTION} style={botTint(colour)}>
              {text.slice(span.start, span.end)}
            </span>
          </Fragment>
        )
      })}
      {text.slice(at)}
    </>
  )
}

/**
 * Colours the mentions in rendered markdown. The markdown renderer owns its
 * own DOM and builds it once for a settled message, so the names are wrapped
 * in place afterwards; code and links are left as written.
 */
function tintMentions(root: HTMLElement, bots: readonly Bot[]): void {
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  const nodes: Text[] = []
  while (walker.nextNode()) {
    const node = walker.currentNode as Text
    if (!node.parentElement?.closest('code, pre, a, [data-mention]')) nodes.push(node)
  }
  for (const node of nodes) {
    const text = node.data
    const spans = mentionSpans(text, bots)
    if (spans.length === 0) continue
    const fragment = document.createDocumentFragment()
    let at = 0
    for (const span of spans) {
      fragment.append(text.slice(at, span.start))
      const mark = document.createElement('span')
      mark.className = MENTION
      mark.dataset['mention'] = span.botId
      const colour = bots.find((bot) => bot.id === span.botId)?.look.colour ?? 0
      mark.style.setProperty('--bot-h', String(botHue(colour)))
      mark.textContent = text.slice(span.start, span.end)
      fragment.append(mark)
      at = span.end
    }
    fragment.append(text.slice(at))
    node.replaceWith(fragment)
  }
}

function MessageFiles({ message }: { message: TeamMessage }) {
  const images = message.attachments ?? []
  const documents = message.documents ?? []
  if (images.length === 0 && documents.length === 0) return null
  return (
    <span className={message.text ? 'mt-1.5 flex flex-wrap gap-1.5' : 'flex flex-wrap gap-1.5'}>
      {images.map(({ id, name }) => (
        <span key={id} className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg-muted">
          <ImageIcon size={13} aria-hidden className="shrink-0" />
          {name}
        </span>
      ))}
      {documents.map(({ name, path }, index) => (
        <span
          key={path + ':' + String(index)}
          title={path}
          className="inline-flex min-w-0 items-center gap-1.5 text-xs text-fg-muted"
        >
          <FileText size={13} aria-hidden className="shrink-0" />
          {name}
        </span>
      ))}
    </span>
  )
}

function BotBubble({
  message,
  bot,
  bots,
}: {
  message: TeamMessage
  bot: Bot | undefined
  bots: ReadonlyMap<string, Bot>
}) {
  const ref = useRef<HTMLDivElement>(null)
  const cards = useBotCards(bot?.id ?? '')
  const segments = useMemo(() => {
    const hint = bot ? platformHint(bot) : null
    return splitCards(message.text).map((segment) =>
      segment.kind === 'card' && segment.card.type === 'text' && hint
        ? { ...segment, card: asPost(segment.card, hint) }
        : segment,
    )
  }, [message.text, bot])
  const mentioned = named(message, bots)
  // Names and colours, so a renamed or recoloured bot is picked up, and
  // nothing reruns while the roster poll returns the same bots.
  const signature = mentioned.map((bot) => `${bot.id}:${bot.name}:${bot.look.colour}`).join('|')
  useLayoutEffect(() => {
    if (ref.current && mentioned.length > 0) tintMentions(ref.current, mentioned)
    // `mentioned` is rebuilt every render; `signature` is what it depends on.
  }, [message.text, signature])
  return (
    <div ref={ref} data-message={message.id} className="bot-bubble bot-team-body">
      {segments.map((segment, index) =>
        segment.kind === 'card' && bot ? (
          <CardView
            key={segment.card.id || index}
            card={segment.card}
            cards={cards}
            botId={bot.id}
          />
        ) : segment.kind === 'text' ? (
          <MarkdownBlock key={index} text={segment.text} />
        ) : null,
      )}
    </div>
  )
}

export function TeamMessages({
  items,
  lazy,
  bots,
  workingBotIds,
}: {
  items: readonly TeamItem[]
  /** Draws only the messages near the reader. */
  lazy: LazyChat<TeamItem>
  /** Every bot by id: members, and anyone a message still names. */
  bots: ReadonlyMap<string, Bot>
  workingBotIds: readonly string[]
}) {
  return (
    <>
      {items.map((item, index) => {
        if (!lazy.rows.isMounted(item.key))
          return (
            <ChatPlaceholder
              key={item.key}
              rowKey={item.key}
              height={lazy.heightOf(item)}
              observe={lazy.rows.observe}
            />
          )
        if (item.kind === 'system')
          return (
            <ChatEvent key={item.key} icon={Workflow}>
              {item.message.text}
            </ChatEvent>
          )
        if (item.kind === 'me') {
          const { from } = item.message
          return (
            <Fragment key={item.key}>
              {/* Posted for the user, so it is not passed off as their own words. */}
              {from.kind === 'user' && from.via === 'aria' ? (
                <ChatEvent icon={Workflow}>Aria asked the team</ChatEvent>
              ) : null}
              <div data-from="me" className="bot-me bot-bubble">
                <MentionText text={item.message.text} bots={named(item.message, bots)} />
                <MessageFiles message={item.message} />
              </div>
            </Fragment>
          )
        }
        const bot = bots.get(item.botId)
        const previous = items[index - 1]
        const continued = previous?.kind === 'bot' && previous.botId === item.botId
        return (
          <article
            key={item.key}
            data-from="bot"
            data-bot={item.botId}
            data-continuation={continued ? '' : undefined}
            className="bot-team-message bot-tint"
            style={botTint(bot?.look.colour ?? 0)}
          >
            <div className="bot-team-face">
              <BotAvatar look={bot?.look ?? GONE} size={20} />
            </div>
            <header className="bot-team-sender">
              <span className="bot-name-ink">{bot?.name ?? 'A bot'}</span>
              <ChatTime at={item.message.at} />
            </header>
            <BotBubble message={item.message} bot={bot} bots={bots} />
          </article>
        )
      })}
      {workingBotIds.length > 0 ? (
        <div className="bot-team-presence">
          {workingBotIds.map((id) => {
            const bot = bots.get(id)
            return bot ? <ChatPresence key={id} bot={bot} mood="work" showName /> : null
          })}
        </div>
      ) : null}
    </>
  )
}
