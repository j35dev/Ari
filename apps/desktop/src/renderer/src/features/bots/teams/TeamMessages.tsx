import { Fragment, useLayoutEffect, useRef } from 'react'
import type { Bot, BotLook, TeamMessage } from '@ari/contracts/bots'
import { mentionSpans } from '../../../../../shared/team-mentions'
import { cx } from '../../../lib/recipes'
import { MarkdownBlock } from '../../transcript/MarkdownBlock'
import { BotAvatar, botHue, botTint } from '../BotAvatar'

const BUBBLE = 'bot-bubble max-w-[86%] rounded-[18px] bg-surface-1 px-3.5 py-[9px] text-fg'
const MENTION = 'bot-tint bot-name-ink font-medium'
/** The face of a member whose bot has since been deleted. */
const GONE: BotLook = { shape: 'round', style: 'flat', colour: 0 }

/** One stretch of the thread: the user's bubble, a system line, or one bot's run of bubbles. */
export type TeamItem =
  | { kind: 'me'; key: string; message: TeamMessage }
  | { kind: 'system'; key: string; message: TeamMessage; botId: string | null }
  | { kind: 'bot'; key: string; botId: string; messages: TeamMessage[] }

/** Groups a bot's consecutive messages, so its name and face show once per run. */
export function teamItems(messages: readonly TeamMessage[]): TeamItem[] {
  const items: TeamItem[] = []
  for (const message of messages) {
    const { from } = message
    if (from.kind === 'user') items.push({ kind: 'me', key: message.id, message })
    else if (from.kind === 'system')
      items.push({ kind: 'system', key: message.id, message, botId: from.botId ?? null })
    else {
      const last = items.at(-1)
      if (last?.kind === 'bot' && last.botId === from.botId) last.messages.push(message)
      else items.push({ kind: 'bot', key: message.id, botId: from.botId, messages: [message] })
    }
  }
  return items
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

function BotBubble({
  message,
  bots,
  corners,
}: {
  message: TeamMessage
  bots: ReadonlyMap<string, Bot>
  corners: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  const mentioned = named(message, bots)
  // Names and colours, so a renamed or recoloured bot is picked up, and
  // nothing reruns while the roster poll returns the same bots.
  const signature = mentioned.map((bot) => `${bot.id}:${bot.name}:${bot.look.colour}`).join('|')
  useLayoutEffect(() => {
    if (ref.current && mentioned.length > 0) tintMentions(ref.current, mentioned)
    // `mentioned` is rebuilt every render; `signature` is what it depends on.
  }, [message.text, signature])
  return (
    <div ref={ref} data-message={message.id} className={cx(BUBBLE, corners)}>
      <MarkdownBlock text={message.text} />
    </div>
  )
}

/**
 * A team's conversation as a messaging thread: the user on the right, each
 * bot's run of bubbles on the left under its name in its colour, small
 * centred lines for handoffs and other events, and a typing row for every
 * bot that is answering.
 */
export function TeamMessages({
  messages,
  bots,
  workingBotIds,
  colour,
}: {
  messages: readonly TeamMessage[]
  /** Every bot by id: members, and anyone a message still names. */
  bots: ReadonlyMap<string, Bot>
  workingBotIds: readonly string[]
  /** The team's colour, worn by the user's bubbles. */
  colour: number
}) {
  const items = teamItems(messages)
  return (
    <div className="bot-tint flex flex-col gap-2.5 pb-4 pt-6" style={botTint(colour)}>
      {items.map((item) => {
        if (item.kind === 'system') {
          const bot = item.botId ? bots.get(item.botId) : undefined
          return (
            <p
              key={item.key}
              data-from="system"
              className="flex items-center gap-1.5 self-center py-1.5 text-center text-[12.5px] text-fg-subtle"
            >
              {bot ? <BotAvatar look={bot.look} size={16} /> : null}
              {item.message.text}
            </p>
          )
        }
        if (item.kind === 'me')
          return (
            <div
              key={item.key}
              data-from="me"
              className="bot-me bot-bubble max-w-[74%] self-end whitespace-pre-wrap rounded-[18px] rounded-br-md px-3.5 py-[9px] text-fg"
            >
              <MentionText text={item.message.text} bots={named(item.message, bots)} />
            </div>
          )
        const bot = bots.get(item.botId)
        return (
          <div
            key={item.key}
            data-from="bot"
            data-bot={item.botId}
            className="grid grid-cols-[30px_minmax(0,1fr)] items-end gap-x-2.5"
          >
            <BotAvatar look={bot?.look ?? GONE} size={30} />
            <div className="flex min-w-0 flex-col items-start gap-1">
              <span
                className="bot-tint bot-name-ink mb-px ml-1 text-[12.5px] font-medium"
                style={botTint(bot?.look.colour ?? 0)}
              >
                {bot?.name ?? 'A bot'}
              </span>
              {item.messages.map((message, index) => (
                <BotBubble
                  key={message.id}
                  message={message}
                  bots={bots}
                  // Bubbles in a run share a flattened left edge, like the bot's own chat.
                  corners={cx(
                    index > 0 && 'rounded-tl-md',
                    index < item.messages.length - 1 && 'rounded-bl-md',
                  )}
                />
              ))}
            </div>
          </div>
        )
      })}
      {workingBotIds.map((id) => {
        const bot = bots.get(id)
        if (!bot) return null
        return (
          <div
            key={id}
            role="status"
            data-typing={id}
            className="ml-1 mt-0.5 flex items-center gap-2 text-[12.5px] text-fg-subtle"
          >
            <BotAvatar look={bot.look} size={22} mood="work" />
            <span
              className="bot-typing inline-flex gap-[3px] rounded-xl bg-surface-1 px-2.5 py-2"
              aria-hidden
            >
              <i />
              <i />
              <i />
            </span>
            {bot.name} is working
          </div>
        )
      })}
    </div>
  )
}
