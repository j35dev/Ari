/**
 * Session title generation. A session is named by the first prompt that
 * actually asks for something: greetings and one-word nudges ("hi", "ok",
 * "continue") leave it as "New session" until a real request arrives. The
 * decider stamps an immediate slice of that prompt (`deriveSliceTitle`) when
 * its turn starts; once the turn settles, the engine upgrades the title
 * through a {@link TitleStrategy}. The desktop wires a small model through
 * {@link modelTitleStrategy}; the bundled {@link deterministicTitleStrategy}
 * tidies the prompt itself and is the fallback whenever the model cannot
 * answer.
 */

import type { Message, MessagePart } from '@ari/contracts/message'

/** Hard sidebar-title cap, shared by every strategy. */
export const MAX_TITLE_LENGTH = 48

/** Title the UI assigns to pristine sessions until something names them. */
export const DEFAULT_SESSION_TITLE = 'New session'

/** Input to a title strategy. */
export interface TitleRequest {
  /** The first prompt that asks for something: what the session is about. */
  prompt: string
  /**
   * Reply of the turn that first answered the session. Absent when that turn
   * was interrupted or the session had been answered before.
   */
  response?: string
  /** Current sidebar title — the automatic slice while untouched. */
  currentTitle: string
}

/**
 * Extension point for session titling. Implementations must stay cheap,
 * run off the turn hot path, and return `null` (keep current title) instead
 * of throwing on any input.
 */
export interface TitleStrategy {
  generate(request: TitleRequest): Promise<string | null>
}

/**
 * Shortens text to {@link MAX_TITLE_LENGTH} at a word boundary, with an
 * ellipsis. A single word longer than the cap is cut where it must be.
 */
export function capTitle(text: string): string {
  if (text.length <= MAX_TITLE_LENGTH) return text
  const head = text.slice(0, MAX_TITLE_LENGTH - 1)
  const space = head.lastIndexOf(' ')
  const cut = space >= MAX_TITLE_LENGTH / 2 ? head.slice(0, space) : head
  return `${cut.replace(/[\s.,;:!?—–-]+$/, '')}…`
}

/** The default slice: first line, capped at {@link MAX_TITLE_LENGTH}. */
export function deriveSliceTitle(prompt: string): string {
  const trimmed = prompt.trim()
  const firstLine = trimmed.split('\n')[0] ?? trimmed
  return capTitle(firstLine)
}

/**
 * True while the session title is still automatic — i.e. safe to upgrade:
 * empty, the default, the slice of one of the session's prompts, or a
 * greeting that earlier versions tidied into a title ("Hi"). A manual rename
 * never matches and is respected forever, and so does a title a strategy
 * wrote from a real request.
 */
export function isAutoTitle(title: string, prompts: string | readonly string[]): boolean {
  if (title.length === 0 || title === DEFAULT_SESSION_TITLE) return true
  const list = typeof prompts === 'string' ? [prompts] : prompts
  return list.some(
    (prompt) =>
      title === deriveSliceTitle(prompt) ||
      (isThinPrompt(prompt) && title === generateQualityTitle(prompt)),
  )
}

/** Greetings, acknowledgements and nudges: they never name a session. */
const THIN_PROMPTS = new Set([
  'hi',
  'hey',
  'hello',
  'yo',
  'sup',
  'hola',
  'ok',
  'okay',
  'k',
  'yes',
  'yep',
  'yeah',
  'no',
  'nope',
  'sure',
  'thanks',
  'thank you',
  'thx',
  'ty',
  'cool',
  'nice',
  'great',
  'go',
  'go on',
  'go ahead',
  'continue',
  'proceed',
  'next',
  'done',
  'test',
  'testing',
  'ping',
  'help',
  'good morning',
  'good evening',
  'how are you',
])

/**
 * True for a prompt with nothing in it to name a session after: empty, a
 * greeting or nudge from {@link THIN_PROMPTS}, or a single short word.
 * Slash commands never name a session either.
 */
export function isThinPrompt(prompt: string): boolean {
  const trimmed = prompt.trim()
  if (trimmed.startsWith('/')) return true
  const plain = trimmed
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s']/gu, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  if (plain.length === 0) return true
  if (THIN_PROMPTS.has(plain)) return true
  return !plain.includes(' ') && plain.length < 12
}

/** Courtesy/filler tokens dropped from the head of a candidate title. */
const LEADING_FILLER = new Set([
  'hey',
  'hi',
  'hello',
  'yo',
  'ok',
  'okay',
  'thanks',
  'thank',
  'please',
  'pls',
  'kindly',
  'can',
  'could',
  'would',
  'will',
  'shall',
  'you',
  'u',
  'we',
  'i',
  'me',
  'my',
  'us',
  'help',
  'let',
  'lets',
  'just',
  'so',
])

function normalizeToken(word: string): string {
  return word.toLowerCase().replace(/[^a-z']/g, '')
}

/** Removes markdown decoration so prose survives as a plain title. */
function stripMarkdown(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}#{1,6}\s+/gm, '')
    .replace(/^\s{0,3}>\s?/gm, '')
    .replace(/^\s{0,3}[-*+]\s+/gm, '')
    .replace(/^\s{0,3}\d+[.)]\s+/gm, '')
    .replace(/(\*\*\*|\*\*|__)(.*?)\1/g, '$2')
    .replace(/(\*|_)(.*?)\1/g, '$2')
}

/** Deterministic quality title from text; null when nothing usable remains. */
export function generateQualityTitle(text: string): string | null {
  const flattened = stripMarkdown(text.replace(/\r/g, '')).replace(/\s+/g, ' ').trim()
  if (flattened.length === 0) return null
  const firstSentence = flattened.split(/(?<=[.!?])\s+/)[0] ?? flattened
  const words = firstSentence.split(' ').filter((w) => w.length > 0)
  const kept: string[] = []
  for (let i = 0; i < words.length; i++) {
    if (kept.length === 0 && LEADING_FILLER.has(normalizeToken(words[i] ?? ''))) continue
    kept.push(words[i] ?? '')
  }
  const body = (kept.length > 0 ? kept.join(' ') : firstSentence)
    .replace(/[.!?:;,—–]+$/, '')
    .trim()
  if (body.length === 0) return null
  return capTitle(body.charAt(0).toUpperCase() + body.slice(1))
}

/** Opens the error and notice banners the engine stores as assistant text. */
const BANNER_MARKER = /^\s*[⚠ℹ]/

/**
 * An assistant message's own prose, read the way the transcript renders it:
 * consecutive text parts are streamed deltas and concatenate verbatim, any
 * other part ends the paragraph, and engine banners are left out.
 */
export function replyText(parts: readonly MessagePart[]): string {
  const paragraphs: string[] = []
  let open: string | null = null
  for (const part of parts) {
    if (part.type === 'text' && !BANNER_MARKER.test(part.text)) {
      open = (open ?? '') + part.text
      continue
    }
    if (open !== null) paragraphs.push(open)
    open = null
  }
  if (open !== null) paragraphs.push(open)
  return paragraphs.join('\n\n')
}

/**
 * The reply that may name a session once `turnId` completes: that turn's
 * prose, unless an earlier turn was already answered — a session with history
 * keeps the title it has.
 */
export function firstReply(messages: readonly Message[], turnId: string): string | undefined {
  for (const message of messages) {
    if (message.role !== 'assistant') continue
    const reply = replyText(message.parts)
    if (message.turnId === turnId) return reply
    if (reply.trim().length > 0) return undefined
  }
  return undefined
}

/**
 * Bundled no-network strategy: the request, tidied. The agent's reply is not
 * used — it narrates ("I'll start by reading the repo…") rather than naming
 * the work.
 */
export const deterministicTitleStrategy: TitleStrategy = {
  generate: (request) => Promise.resolve(generateQualityTitle(request.prompt)),
}

/** Longest stretch of the request or reply handed to the titling model. */
const MODEL_INPUT_CHARS = 2_000
const MODEL_REPLY_CHARS = 600

/** What the titling model is told; it answers with the title alone. */
export const TITLE_SYSTEM_PROMPT =
  'You name chat sessions between a developer and a coding agent. Reply with a title of 2 to 6 words ' +
  'that says what the developer wants done, like "Fix login redirect loop" or "CSV export for reports". ' +
  'Sentence case, no quotes, no trailing punctuation, no emoji. Reply with the title only.'

/** The user message the titling model reads: the request, and the start of the reply. */
export function titleModelInput(request: TitleRequest): string {
  const prompt = request.prompt.trim().slice(0, MODEL_INPUT_CHARS)
  const reply = (request.response ?? '').trim().slice(0, MODEL_REPLY_CHARS)
  return reply.length > 0
    ? `Developer's request:\n${prompt}\n\nStart of the agent's reply:\n${reply}`
    : `Developer's request:\n${prompt}`
}

/**
 * The model's answer as a sidebar title: first line, without the quotes,
 * labels and decoration models like to add. Null when nothing usable is left
 * or the answer is plainly not a title.
 */
export function cleanModelTitle(raw: string): string | null {
  const line = stripMarkdown(raw.trim().split('\n')[0] ?? '')
    .replace(/^\s*title\s*:\s*/i, '')
    .replace(/^["'“‘`]+|["'”’`]+$/g, '')
    .replace(/[.!?:;,—–]+$/, '')
    .replace(/\s+/g, ' ')
    .trim()
  if (line.length === 0 || line.split(' ').length > 12) return null
  return capTitle(line.charAt(0).toUpperCase() + line.slice(1))
}

/**
 * Titles with a model: `complete` sends {@link TITLE_SYSTEM_PROMPT} and the
 * request to a small model and resolves its answer. Any failure, or an answer
 * that is not a title, falls back to {@link deterministicTitleStrategy}.
 */
export function modelTitleStrategy(
  complete: (system: string, input: string) => Promise<string>,
): TitleStrategy {
  return {
    generate: async (request) => {
      try {
        const title = cleanModelTitle(await complete(TITLE_SYSTEM_PROMPT, titleModelInput(request)))
        if (title !== null) return title
      } catch {
        // No model to ask, or it failed: the request still names the session.
      }
      return deterministicTitleStrategy.generate(request)
    },
  }
}
