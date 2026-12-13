/**
 * Cards: finished things a bot hands the user to act on, drawn as cards in
 * its chat and collected in its Inbox. A bot writes one as an `ari-card`
 * fence holding a small JSON object with a `type`:
 *
 * - `post`: a post for a social platform (`platform`, `text`)
 * - `email`: an email to send (`to`, `subject`, `body`)
 * - `message`: a message to send somewhere (`to` or `channel`, `text`)
 * - `text`: any other piece of writing to copy (`title`, `text`)
 * - `doc`: a report, brief or plan (`title`, `body` in markdown)
 * - `checklist`: steps for the user (`title`, `items`)
 * - `links`: things the bot found (`title`, `items` of `{title, url, note}`)
 *
 * Every card may carry a `label` and `sources`. `ari-post` is the same as an
 * `ari-card` of type `post`. A reply written before cards existed that put a
 * piece of writing in a plain ```text fence, with its links in the paragraph
 * under it, reads as a `text` card (or a `post` for a bot that writes posts),
 * so an older chat still reads as handed-over work rather than as code.
 */

export const CARD_TYPES = [
  'post',
  'email',
  'message',
  'text',
  'doc',
  'checklist',
  'links',
  'decision',
  'metric',
] as const
export type CardType = (typeof CARD_TYPES)[number]

export const POST_PLATFORMS = ['x', 'threads', 'bluesky', 'linkedin', 'mastodon'] as const
export type PostPlatform = (typeof POST_PLATFORMS)[number]

interface PlatformInfo {
  name: string
  /** Characters a post may hold, counted the platform's way. */
  limit: number
  /** Opens the platform's composer with the text filled in; null when it has none. */
  compose: ((text: string) => string) | null
}

const enc = encodeURIComponent

export const PLATFORM: Record<PostPlatform, PlatformInfo> = {
  x: { name: 'X', limit: 280, compose: (text) => `https://x.com/intent/post?text=${enc(text)}` },
  threads: {
    name: 'Threads',
    limit: 500,
    compose: (text) => `https://www.threads.net/intent/post?text=${enc(text)}`,
  },
  bluesky: {
    name: 'Bluesky',
    limit: 300,
    compose: (text) => `https://bsky.app/intent/compose?text=${enc(text)}`,
  },
  linkedin: {
    name: 'LinkedIn',
    limit: 3000,
    compose: (text) => `https://www.linkedin.com/feed/?shareActive=true&text=${enc(text)}`,
  },
  mastodon: { name: 'Mastodon', limit: 500, compose: null },
}

const PLATFORM_ALIASES: Record<string, PostPlatform> = {
  x: 'x',
  twitter: 'x',
  tweet: 'x',
  threads: 'threads',
  bluesky: 'bluesky',
  bsky: 'bluesky',
  linkedin: 'linkedin',
  mastodon: 'mastodon',
}

export interface CardSource {
  title: string | null
  url: string
}

export interface CardLink {
  title: string
  url: string | null
  note: string | null
}

export interface CardOption {
  label: string
  value: string
  description: string | null
}

export interface CardMetric {
  value: string
  unit: string | null
  delta: string | null
  trend: 'up' | 'down' | 'flat' | null
}

export interface Card {
  /** Stable across renders and chats: what the card's state is saved under. */
  id: string
  type: CardType
  /** False while its fence is still being written. */
  complete: boolean
  /** A short tag the bot gave it, such as the section of a batch it belongs to. */
  label: string | null
  sources: CardSource[]
  /** Heading for doc, checklist, links, decision, metric and text cards; the subject of an email. */
  title: string | null
  /** The editable writing: a post, message, text or email body, a doc's markdown, or context for a decision/metric. */
  text: string
  /** post */
  platform: PostPlatform | null
  /** email and message: who it goes to; message: the channel or app. */
  to: string | null
  channel: string | null
  /** checklist: the steps; links: what was found. */
  items: CardLink[]
  /** decision: choices the user can pick from. */
  options: CardOption[]
  /** metric: a compact readout with optional delta and trend. */
  metric: CardMetric | null
}

export type CardSegment = { kind: 'text'; text: string } | { kind: 'card'; card: Card }

/** FNV-1a over a card's content, enough to key its saved state. */
export function cardId(
  card: Pick<Card, 'type' | 'platform' | 'title' | 'text' | 'items'> &
    Partial<Pick<Card, 'options' | 'metric'>>,
): string {
  let hash = 0x811c9dc5
  const parts = [
    card.type,
    card.platform ?? '',
    card.title ?? '',
    card.text.trim(),
    card.items.map((item) => `${item.title}|${item.url ?? ''}`).join('\n'),
  ]
  if (card.options && card.options.length > 0) {
    parts.push(card.options.map((opt) => `${opt.value}|${opt.label}`).join('\n'))
  }
  if (card.metric) {
    parts.push(`${card.metric.value}|${card.metric.unit ?? ''}|${card.metric.delta ?? ''}`)
  }
  const input = parts.join('\u0000')
  for (let i = 0; i < input.length; i++) {
    hash ^= input.charCodeAt(i)
    hash = Math.imul(hash, 0x01000193)
  }
  return `d${(hash >>> 0).toString(36)}`
}

const URL_PATTERN = /https?:\/\/[^\s<>()]+[^\s<>().,;:!?'"]/g

/** X's weighting: most Latin text counts 1, CJK and emoji count 2, every link 23. */
function xWeight(text: string): number {
  let total = 0
  const withoutUrls = text.replace(URL_PATTERN, () => {
    total += 23
    return ''
  })
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  for (const { segment } of segmenter.segment(withoutUrls)) {
    if (/\p{Extended_Pictographic}/u.test(segment)) {
      total += 2
      continue
    }
    const code = segment.codePointAt(0) ?? 0
    const light =
      code <= 0x10ff ||
      (code >= 0x2000 && code <= 0x200d) ||
      (code >= 0x2010 && code <= 0x201f) ||
      (code >= 0x2032 && code <= 0x2037)
    total += light ? 1 : 2
  }
  return total
}

/** How long a post is, counted the way its platform counts it. */
export function postLength(platform: PostPlatform | null, text: string): number {
  if (platform === 'x') return xWeight(text)
  const segmenter = new Intl.Segmenter(undefined, { granularity: 'grapheme' })
  let count = 0
  for (const _ of segmenter.segment(text)) count++
  return count
}

function str(value: unknown): string | null {
  return typeof value === 'string' && value.trim() ? value.trim() : null
}

function readSources(record: Record<string, unknown>): CardSource[] {
  const out: CardSource[] = []
  const push = (entry: unknown): void => {
    if (typeof entry === 'string' && /^https?:\/\//.test(entry))
      out.push({ title: null, url: entry })
    else if (entry && typeof entry === 'object') {
      const value = entry as Record<string, unknown>
      const url = str(value['url']) ?? str(value['href']) ?? str(value['link'])
      if (url && /^https?:\/\//.test(url))
        out.push({ title: str(value['title']) ?? str(value['name']), url })
    }
  }
  for (const key of ['source', 'sources', 'verify', 'verification']) {
    const entry = record[key]
    if (Array.isArray(entry)) entry.forEach(push)
    else push(entry)
  }
  return out.slice(0, 8)
}

function readItems(value: unknown): CardLink[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 60).flatMap((entry): CardLink[] => {
    if (typeof entry === 'string' && entry.trim())
      return [{ title: entry.trim(), url: null, note: null }]
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const url = str(record['url']) ?? str(record['href']) ?? str(record['link'])
    const title = str(record['title']) ?? str(record['name']) ?? str(record['text']) ?? url
    if (!title) return []
    return [
      {
        title,
        url: url && /^https?:\/\//.test(url) ? url : null,
        note: str(record['note']) ?? str(record['summary']) ?? str(record['detail']),
      },
    ]
  })
}

function readOptions(value: unknown): CardOption[] {
  if (!Array.isArray(value)) return []
  return value.slice(0, 8).flatMap((entry): CardOption[] => {
    if (typeof entry === 'string' && entry.trim()) {
      const label = entry.trim()
      return [{ label, value: label, description: null }]
    }
    if (!entry || typeof entry !== 'object') return []
    const record = entry as Record<string, unknown>
    const label = str(record['label']) ?? str(record['title']) ?? str(record['text'])
    if (!label) return []
    return [
      {
        label,
        value: str(record['value']) ?? label,
        description: str(record['description']) ?? str(record['note']) ?? str(record['detail']),
      },
    ]
  })
}

function readMetric(record: Record<string, unknown>): CardMetric | null {
  const raw = record['value']
  const value = typeof raw === 'number' && Number.isFinite(raw) ? String(raw) : str(raw)
  if (!value) return null
  const trendRaw = str(record['trend'])?.toLowerCase()
  const trend = trendRaw === 'up' || trendRaw === 'down' || trendRaw === 'flat' ? trendRaw : null
  return {
    value,
    unit: str(record['unit']),
    delta: str(record['delta']) ?? str(record['change']),
    trend,
  }
}

const BLANK: Omit<Card, 'id' | 'type' | 'complete'> = {
  label: null,
  sources: [],
  title: null,
  text: '',
  platform: null,
  to: null,
  channel: null,
  items: [],
  options: [],
  metric: null,
}

function finish(card: Omit<Card, 'id'>): Card {
  return { ...card, id: cardId(card) }
}

/**
 * Reads an `ari-card` (or `ari-post`) body. Null when it is not a card a person
 * could use; a body still streaming in is a pending card of its type.
 */
export function parseCard(
  body: string,
  complete: boolean,
  fallbackType: CardType = 'text',
): Card | null {
  let value: unknown
  try {
    value = JSON.parse(body)
  } catch {
    if (complete) return null
    const type = /"type"\s*:\s*"(\w+)"/.exec(body)?.[1]
    return finish({
      ...BLANK,
      type: (CARD_TYPES as readonly string[]).includes(type ?? '')
        ? (type as CardType)
        : fallbackType,
      complete: false,
    })
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null
  const record = value as Record<string, unknown>
  const named = str(record['type'])?.toLowerCase()
  const type: CardType = (CARD_TYPES as readonly string[]).includes(named ?? '')
    ? (named as CardType)
    : named === 'tweet' || named === 'social'
      ? 'post'
      : named === 'report' || named === 'brief' || named === 'note'
        ? 'doc'
        : named === 'tasks' || named === 'todo' || named === 'steps'
          ? 'checklist'
          : named === 'finds' || named === 'results' || named === 'list'
            ? 'links'
            : named === 'choice' || named === 'approval' || named === 'poll'
              ? 'decision'
              : named === 'stat' || named === 'kpi' || named === 'watch'
                ? 'metric'
                : fallbackType
  const card: Omit<Card, 'id'> = {
    ...BLANK,
    type,
    complete,
    label: str(record['label']) ?? str(record['topic']) ?? str(record['section']),
    sources: readSources(record),
    title: str(record['title']) ?? str(record['subject']) ?? str(record['question']),
    text:
      str(record['text']) ??
      str(record['body']) ??
      str(record['post']) ??
      str(record['content']) ??
      str(record['note']) ??
      '',
    to: str(record['to']),
    channel: str(record['channel']) ?? str(record['app']),
    items: readItems(record['items'] ?? record['links'] ?? record['results'] ?? record['steps']),
    options: type === 'decision' ? readOptions(record['options'] ?? record['choices']) : [],
    metric: type === 'metric' ? readMetric(record) : null,
  }
  if (type === 'post') {
    card.platform = PLATFORM_ALIASES[(str(record['platform']) ?? 'x').toLowerCase()] ?? null
  }
  const usable =
    type === 'checklist' || type === 'links'
      ? card.items.length > 0
      : type === 'decision'
        ? card.options.length > 0
        : type === 'metric'
          ? card.metric !== null
          : card.text.length > 0
  return usable ? finish(card) : null
}

const PLAIN_LANGS = new Set(['', 'text', 'txt', 'plain', 'plaintext', 'tweet', 'post'])

/**
 * A plain fence that reads as writing for people rather than code or output:
 * several words, mostly letters, no shell prompt or code punctuation at line ends.
 */
function looksLikeProse(body: string): boolean {
  const text = body.trim()
  if (text.length < 20 || text.length > 4000) return false
  if ((text.match(/[A-Za-zÀ-￿]+/g) ?? []).length < 5) return false
  const lines = text.split('\n').filter((line) => line.trim())
  const codey = lines.filter((line) =>
    /^\s*([$>#]\s|\/\/|<\/?[a-z]|[{}[\]]|import |const |let |def |function )|[;{}]\s*$/.test(line),
  )
  return codey.length === 0
}

const LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g

/** A paragraph that is nothing but links, such as "[Notes](…) · [Docs](…)". */
export function linksOnly(paragraph: string): CardSource[] | null {
  const sources: CardSource[] = []
  const rest = paragraph
    .replace(LINK, (_, title: string, url: string) => {
      sources.push({ title: title.trim(), url })
      return ''
    })
    .replace(/https?:\/\/\S+/g, (url) => {
      sources.push({ title: null, url })
      return ''
    })
  if (sources.length === 0) return null
  return /^[\s·•|,;\-–—]*(?:(?:sources?|verify|verification|link)s?:?)?[\s·•|,;\-–—]*$/i.test(rest)
    ? sources
    : null
}

const FENCE_OPEN = /^ {0,3}(`{3,}|~{3,})\s*([\w+-]*)/

/**
 * Splits a reply's text into prose and cards. While the reply streams, a card
 * fence that has not closed yet is a pending card; a plain fence only becomes
 * one once it closes, so code never flashes by as a card.
 */
export function splitCards(text: string, streaming = false): CardSegment[] {
  if (!text.includes('```') && !text.includes('~~~')) return [{ kind: 'text', text }]
  const lines = text.split('\n')
  const segments: CardSegment[] = []
  let prose: string[] = []
  const flush = (): void => {
    const joined = prose.join('\n')
    if (joined.trim()) segments.push({ kind: 'text', text: joined.trim() })
    prose = []
  }

  for (let i = 0; i < lines.length; i++) {
    const open = FENCE_OPEN.exec(lines[i] ?? '')
    if (!open) {
      prose.push(lines[i] ?? '')
      continue
    }
    const marker = open[1]!
    const lang = (open[2] ?? '').toLowerCase()
    const body: string[] = []
    let j = i + 1
    let closed = false
    for (; j < lines.length; j++) {
      const line = lines[j] ?? ''
      const close = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)
      if (close?.[1] && close[1][0] === marker[0] && close[1].length >= marker.length) {
        closed = true
        break
      }
      body.push(line)
    }
    const source = body.join('\n')
    let card: Card | null = null
    if (lang === 'ari-card' || lang === 'ari-post')
      card = parseCard(source, closed || !streaming, lang === 'ari-post' ? 'post' : 'text')
    else if (PLAIN_LANGS.has(lang) && closed && looksLikeProse(source))
      card = finish({ ...BLANK, type: 'text', complete: true, text: source.trim() })

    if (card === null) {
      // Not a card: the fence stays markdown, exactly as written.
      prose.push(...lines.slice(i, closed ? j + 1 : j))
      i = closed ? j : j - 1
      continue
    }
    flush()
    let next = closed ? j + 1 : j
    // An older draft's links sat in the paragraph right under it.
    if (lang !== 'ari-card' && lang !== 'ari-post') {
      let k = next
      while (k < lines.length && !(lines[k] ?? '').trim()) k++
      let end = k
      while (end < lines.length && (lines[end] ?? '').trim()) end++
      const links = k < lines.length ? linksOnly(lines.slice(k, end).join(' ')) : null
      if (links) {
        card.sources = links
        next = end
      }
    }
    segments.push({ kind: 'card', card })
    i = next - 1
  }
  flush()
  return segments
}

/** A plain draft from an older reply, read as a post for a bot that writes for one platform. */
export function asPost(card: Card, platform: PostPlatform): Card {
  return finish({ ...card, type: 'post', platform })
}

/** The site a link points at, for a compact source chip. */
export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, '')
  } catch {
    return url
  }
}

/**
 * Where a bot's plain drafts are meant to go, read off how the user described
 * it: a bot "for X" or one that writes tweets drafts X posts. Only a single
 * platform counts; a bot for several, or for none, gets plain text cards.
 */
export function platformHint(bot: {
  name: string
  role: string
  instructions: string
}): PostPlatform | null {
  const about = `${bot.name}\n${bot.role}\n${bot.instructions.slice(0, 2000)}`
  const found = new Set<PostPlatform>()
  if (/\b(X|Twitter)\b/.test(about) || /\btweets?\b/i.test(about)) found.add('x')
  if (/\bThreads\b/.test(about)) found.add('threads')
  if (/\bBluesky\b|\bbsky\b/i.test(about)) found.add('bluesky')
  if (/\bLinkedIn\b/i.test(about)) found.add('linkedin')
  if (/\bMastodon\b/i.test(about)) found.add('mastodon')
  return found.size === 1 ? [...found][0]! : null
}

/** What finishing a card is called for its type: you post a post, send an email. */
export function doneVerb(card: Pick<Card, 'type'>): { mark: string; done: string } {
  switch (card.type) {
    case 'post':
      return { mark: 'Mark posted', done: 'Posted' }
    case 'email':
    case 'message':
      return { mark: 'Mark sent', done: 'Sent' }
    case 'links':
      return { mark: 'Mark reviewed', done: 'Reviewed' }
    case 'decision':
      return { mark: 'Mark decided', done: 'Decided' }
    case 'metric':
      return { mark: 'Mark noted', done: 'Noted' }
    default:
      return { mark: 'Mark done', done: 'Done' }
  }
}

/** The card's kind as a person would name it. */
export function cardKind(card: Pick<Card, 'type' | 'platform' | 'channel'>): string {
  switch (card.type) {
    case 'post':
      return card.platform ? `${PLATFORM[card.platform].name} post` : 'Post'
    case 'email':
      return 'Email'
    case 'message':
      return card.channel ? `Message · ${card.channel}` : 'Message'
    case 'doc':
      return 'Document'
    case 'checklist':
      return 'Checklist'
    case 'links':
      return 'Found'
    case 'decision':
      return 'Decision'
    case 'metric':
      return 'Metric'
    default:
      return 'Draft'
  }
}

/** The text Copy puts on the clipboard. */
export function copyText(card: Card, text: string): string {
  switch (card.type) {
    case 'email':
      return [
        card.to ? `To: ${card.to}` : null,
        card.title ? `Subject: ${card.title}` : null,
        '',
        text,
      ]
        .filter((line) => line !== null)
        .join('\n')
        .trim()
    case 'checklist':
      return [card.title, ...card.items.map((item) => `- [ ] ${item.title}`)]
        .filter(Boolean)
        .join('\n')
    case 'links':
      return [
        card.title,
        ...card.items.map((item) =>
          [
            `- ${item.title}`,
            item.url ? ` ${item.url}` : '',
            item.note ? ` — ${item.note}` : '',
          ].join(''),
        ),
      ]
        .filter(Boolean)
        .join('\n')
    case 'doc':
      return card.title ? `# ${card.title}\n\n${text}` : text
    case 'decision':
      return [
        card.title,
        text,
        ...card.options.map(
          (opt) => `- ${opt.label}${opt.description ? `: ${opt.description}` : ''}`,
        ),
      ]
        .filter(Boolean)
        .join('\n')
    case 'metric':
      return [
        card.title,
        card.metric
          ? `${card.metric.value}${card.metric.unit ? ` ${card.metric.unit}` : ''}${card.metric.delta ? ` (${card.metric.delta})` : ''}`
          : null,
        text,
      ]
        .filter(Boolean)
        .join('\n')
    default:
      return text
  }
}
