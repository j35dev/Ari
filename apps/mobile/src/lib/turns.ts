import type { Message, MessagePart } from '@ari/contracts/message'
import {
  conversationBlocks,
  conversationParts,
  type ConversationBlock,
  type ConversationPresentation,
} from './conversation-parts'

/** What Ari or a command reported, marked by the engine with a leading ℹ. */
export const NOTICE_MARKER = /^\s*ℹ\s?/

export interface Presented extends ConversationPresentation {
  blocks: ConversationBlock[]
}

/** Read once per message object; a streamed update brings a new one. */
const presented = new WeakMap<Message, Presented>()
export function presentationOf(message: Message): Presented {
  let found = presented.get(message)
  if (found === undefined) {
    const presentation = conversationParts(message.parts)
    found = { ...presentation, blocks: conversationBlocks(presentation.parts) }
    presented.set(message, found)
  }
  return found
}

/** Joined replies by their first message, so an unchanged one keeps its identity. */
export type Joined = Map<string, { from: readonly Message[]; reply: Message }>

/**
 * One reply per turn. An agent may send each step as a message of its own;
 * read apart, a turn of thirty steps is thirty lines that never fold.
 */
export function joinReplies(messages: readonly Message[], joined: Joined): Message[] {
  const replies: Message[] = []
  let run: Message[] = []
  const close = (): void => {
    const [first] = run
    if (first === undefined) return
    if (run.length === 1) replies.push(first)
    else {
      const held = joined.get(first.id)
      const same =
        held !== undefined &&
        held.from.length === run.length &&
        held.from.every((message, index) => message === run[index])
      const reply = same ? held.reply : { ...first, parts: joinParts(run) }
      if (!same) joined.set(first.id, { from: run, reply })
      replies.push(reply)
    }
    run = []
  }
  for (const message of messages) {
    if (message.role === 'assistant') {
      const turn = run.at(-1)?.turnId ?? null
      if (turn !== null && message.turnId !== null && message.turnId !== turn) close()
      run.push(message)
    } else {
      close()
      replies.push(message)
    }
  }
  close()
  return replies
}

function joinParts(run: readonly Message[]): MessagePart[] {
  const parts: MessagePart[] = []
  for (const message of run) {
    // Two messages are two paragraphs, not one run of streamed words.
    if (parts.at(-1)?.type === 'text' && message.parts[0]?.type === 'text')
      parts.push({ type: 'text', text: '\n\n' })
    for (const part of message.parts) parts.push(part)
  }
  return parts
}

/** Something to look at or act on, which a fold must not hide. */
const HANDED_OVER = /```\s*ari-/

/**
 * Where a finished reply's answer begins: the block after which only the last
 * words follow. Everything before it is how the agent got there. 0 when there
 * is nothing worth folding.
 */
export function answerAt(blocks: readonly ConversationBlock[]): number {
  const at = blocks.findLastIndex(
    (block) =>
      block.kind === 'content' &&
      block.part.type === 'text' &&
      block.part.text.trim() !== '' &&
      !NOTICE_MARKER.test(block.part.text),
  )
  const work = blocks.slice(0, Math.max(0, at))
  const plain = work.every(
    (block) =>
      block.kind === 'activity' ||
      (block.part.type === 'text' &&
        !HANDED_OVER.test(block.part.text) &&
        !NOTICE_MARKER.test(block.part.text)),
  )
  // One line of steps is already as short as the fold would be.
  return plain && work.length > 1 && work.some((block) => block.kind === 'activity') ? at : 0
}
