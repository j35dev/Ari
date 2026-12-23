/** Aria's spoken reply travels separately from markdown in a hidden protocol line. */
const marker = /<!--\s*aria:speak\s+(\{[^\n]*\})\s*-->/g
const MAX_SPOKEN_CHARACTERS = 6000

export interface SpokenReply {
  text: string
  tone?: 'warm' | 'cheerful'
}

export function spokenReply(reply: string): SpokenReply | null {
  for (const match of reply.replace(/```[^]*?(?:```|$)|~~~[^]*?(?:~~~|$)/g, '').matchAll(marker)) {
    try {
      const value = JSON.parse(match[1]!) as { text?: unknown; tone?: unknown }
      if (typeof value.text !== 'string' || value.text.length > MAX_SPOKEN_CHARACTERS) continue
      const line = value.text.trim()
      if (!line || /\|.*\||<|>/.test(line)) continue
      const text = withoutOpening(
        line
          .split(/\n+/)
          .flatMap((paragraph) => sentences(sayable(paragraph)).filter(canSay))
          .join(' '),
      )
      if (!text) continue
      const tone = value.tone
      return tone === 'warm' || tone === 'cheerful' ? { text, tone } : { text }
    } catch {
      /* An incomplete streaming marker is not a spoken reply. */
    }
  }
  return null
}

export function spokenLine(reply: string): string | null {
  return spokenReply(reply)?.text ?? null
}

export function writtenReply(reply: string): string {
  return reply
    .replace(marker, '')
    .replace(/<!--\s*aria:speak[\s\S]*$/, '')
    .trim()
}

/** Shortenings that are always followed by more of the same sentence. */
const LEADS_ON =
  /(?:^|[\s("'“‘[])(?:M(?:r|rs|s|t)|Dr|Prof|Sr|St|Gen|Sen|Rep|Gov|Capt|Lt|Col|Rev|Hon|[Vv]s|[Ee]\.g|[Ii]\.e|[Cc]f|[Aa]pprox|[Ii]ncl|[Ee]xcl)$/
/** Shortenings only when a number follows: "No. 5" is one, "The answer is no." is not. */
const NUMBERED = /(?:^|\s)(?:nos?|pp?|figs?|vol|ch|sec|max|min|est|ca)$/i
/** Shortenings that may also close a sentence, so the next word decides. */
const MAY_END = /(?:^|[\s("'“‘[])(?:etc|a\.m|p\.m|inc|ltd|co|corp|jr|u\.s|u\.k|ph\.d)$/i
const TIME_WORD =
  /^(?:mon|tues|wednes|thurs|fri|satur|sun)day\b|^(?:january|february|march|april|may|june|july|august|september|october|november|december)\b/i

/** "J. Smith" and "J. R. Smith", but not "Plan B. Then". */
function isInitial(before: string, after: string): boolean {
  const match = /(?:(\S+)\s+|^\s*|\.)[A-HJ-Z]$/.exec(before)
  if (!match || !/^[A-Z]/.test(after)) return false
  if (
    /^(?:plan|option|part|step|version|team|vitamin|grade|class|type|drive)$/i.test(match[1] ?? '')
  )
    return false
  return !/^(?:The|It|This|That|I|We|You|They|Then|So|But|And|Do|Should|Would|Want)\b/.test(after)
}

/**
 * Sentences in running text. A full stop inside a number, version, address,
 * file name, initial or shortening does not end one.
 */
export function sentences(text: string): string[] {
  const found: string[] = []
  let start = 0
  for (const end of text.matchAll(/([.!?…]+)["'”’)\]]*(?=\s|$)/g)) {
    const after = text.slice(end.index + end[0].length).trimStart()
    if (after) {
      const before = text.slice(start, end.index)
      if (end[1] === '.') {
        if (LEADS_ON.test(before) || (NUMBERED.test(before) && /^\d/.test(after))) continue
        if (MAY_END.test(before) && (!/^["'“‘(]?[A-Z]/.test(after) || TIME_WORD.test(after)))
          continue
        if (isInitial(before, after)) continue
        // The number of a list item: "1. Fix the link".
        if (/^\s*\d{1,2}$/.test(before)) continue
      } else if (/^[a-z]/.test(after)) continue
    }
    const sentence = text.slice(start, end.index + end[0].length).trim()
    if (sentence) found.push(sentence)
    start = end.index + end[0].length
  }
  const rest = text.slice(start).trim()
  if (rest) found.push(rest)
  return found
}

/** Marks something that cannot be said, so its whole sentence can be left out. */
const UNSAYABLE = '\uE000'
const canSay = (sentence: string): boolean =>
  !sentence.includes(UNSAYABLE) && !/[{}<>|\\]|=>|\$[A-Za-z_(]/.test(sentence)

const lastPart = (path: string): string => path.split(/[\\/]/).filter(Boolean).at(-1) ?? path

/** Inline code as people say it: a name, a file or a short command, or nothing. */
function sayableCode(code: string): string {
  // "index.ts:142" is the file; nobody says the line.
  const text = code.trim().replace(/(\.\w+):\d+(?::\d+)?$/, '$1')
  if (/^#?\d+$/.test(text)) return text
  if (isId(text)) return UNSAYABLE
  if (/^@?[\w.-]*(?:[\\/][\w.@-]+)+$/.test(text)) return lastPart(text)
  if (/^[\w.@-]+(?:\(\))?$/.test(text)) return text.replace('()', '')
  if (/^[a-z]+(?: [a-z][a-z:-]*){1,3}$/i.test(text)) return text
  return UNSAYABLE
}

const isId = (word: string): boolean =>
  /^(?=[a-f-]*\d)(?=[\d-]*[a-f])[0-9a-f][0-9a-f-]{6,}$/i.test(word)

/** One paragraph of markdown as words that can be read out. */
function sayable(text: string): string {
  return (
    text
      .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
      .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
      .replace(/<!--[^]*?-->|<\/?[a-z][^>]*>/gi, '')
      // An aside that only holds code, a path, a link or an ID adds nothing out loud.
      .replace(
        /\s*\((?:[^()]*[\s,:])?(?:`[^`()]*`|https?:\/\/[^\s)]+|[\w.~-]*(?:[\\/][\w.@-]+){2,}|(?=[a-f-]*\d)[0-9a-f-]{7,40})[^()]*\)/gi,
        '',
      )
      // "Commit 3f2a9bc" is "the commit".
      .replace(
        /(^|[.!?]\s+|\s)(?:(the|a|this|that)\s+)?(commit|revision|session|id|hash)\s+`?((?=[a-f-]*\d)(?=[\d-]*[a-f])[0-9a-f][0-9a-f-]{6,40})`?/gi,
        (_, lead: string, article: string | undefined, noun: string) =>
          `${lead}${article ?? (!lead || /\S/.test(lead) ? 'The' : 'the')} ${noun.toLowerCase()}`,
      )
      // "It failed in `<something long>`." still makes sense without the last part.
      .replace(
        /\s+(?:in|at|from|via|under|inside|with|using|by running)\s+`+([^`]*)`+(?=\s*(?:[.,;!?]|$))/g,
        (phrase, code: string) => (sayableCode(code) === UNSAYABLE ? '' : phrase),
      )
      .replace(/`+([^`]*)`+/g, (_, code: string) => sayableCode(code))
      // An address after a colon or on its own is there to be clicked.
      .replace(/\s*(?::|\s[-–—])\s*https?:\/\/[^\s)]*[^\s).,;!?]/g, '')
      .replace(/^https?:\/\/\S+$/, UNSAYABLE)
      .replace(/\b[A-Za-z]:[\\/][^\s,;)]+/g, lastPart)
      .replace(
        /(?<![\w/.:])(?:(?:\.{1,2}|~)?\/[\w.@-]+(?:\/[\w.@-]+)+|(?:apps|packages|src|docs|scripts|lib|tests?|node_modules)\/[\w./@-]*[\w@-]|[\w.@-]+(?:\/[\w.@-]+){2,})/g,
        (path) => (/^[\d/]+$/.test(path) ? path : lastPart(path)),
      )
      .replace(/\S+/g, (word) => (isId(word.replace(/^\W+|\W+$/g, '')) ? UNSAYABLE : word))
      .replace(/(^|[^\w*])[*_]{1,3}(?=\S)|(?<=\S)[*_]{1,3}(?=[^\w*]|$)|~~/g, '$1')
      .replace(/(?<=^|\s)\*+(?=\s|$)/g, '')
      .replace(/\s+([,.;:!?])/g, '$1')
      .replace(/\s+/g, ' ')
      .trim()
  )
}

interface Block {
  kind: 'paragraph' | 'item'
  text: string
}

function speechBlocks(reply: string): { blocks: Block[]; structured: boolean } {
  let structured = false
  const lines = writtenReply(reply)
    .replace(/```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)/g, () => {
      structured = true
      return '\n\n'
    })
    .replace(/<!--[^]*?-->/g, '')
    .split(/\r?\n/)
  const blocks: Block[] = []
  let open: Block | null = null
  const flush = () => {
    const text = open && sayable(open.text)
    if (open && text)
      blocks.push({
        kind: open.kind,
        text: /[.!?:…]["'”’)\]]*$/.test(text) ? text : `${text.replace(/[,;]$/, '')}.`,
      })
    open = null
  }
  for (const raw of lines) {
    const line = raw.trim()
    if (/^\||\|.*\||^See \[/.test(line)) {
      structured = true
      flush()
      continue
    }
    if (!line || /^#{1,6}\s|^(?:[-*_]\s*){3,}$/.test(line)) {
      flush()
      continue
    }
    const item = /^(?:[-*+]\s+(?:\[[ x]\]\s+)?|\d+[.)]\s+)(.*)$/i.exec(line)
    const quote = /^>\s*(.*)$/.exec(line)
    if (item || (quote && open === null)) flush()
    const text = item?.[1] ?? quote?.[1] ?? line
    if (open) open.text += ` ${text}`
    else open = { kind: item ? 'item' : 'paragraph', text }
  }
  flush()
  return { blocks, structured }
}

const OPENING =
  /^(?:sure(?: thing)?|certainly|absolutely|of course|great(?: question)?|good question|okay|ok|alright|all right|got it|understood|perfect|no problem|right|yep|sounds good|happy to help)\s*(?:[,!.—–]+|-)\s*(?=\S)/i

/** Drops the words that only warm up to the answer. */
function withoutOpening(text: string): string {
  let rest = text
  while (OPENING.test(rest)) rest = rest.replace(OPENING, '')
  return rest === text ? text : rest.charAt(0).toUpperCase() + rest.slice(1)
}

const CLOSING =
  /^(?:just )?(?:let me know|feel free|happy to|hope this|hope that|here (?:is|are)|here['’]s|see (?:below|above)|see .* for (?:more|details|the rest)|the following|details (?:are )?(?:below|follow))\b/i

const wordCount = (text: string): number => text.split(/\s+/).length

/** Read aloud says the whole useful message: paragraphs apart, one list item to a line. */
export function readableReply(reply: string): string {
  const { blocks, structured } = speechBlocks(reply)
  let text = ''
  let last: Block | undefined
  for (const block of blocks) {
    const said = sentences(block.text).filter(canSay).join(' ')
    if (!said) continue
    const gap = !text ? '' : block.kind === 'item' ? '\n' : '\n\n'
    if (text.length + said.length > MAX_SPOKEN_CHARACTERS)
      return `${text}\n\nThe rest is in the chat.`
    text += gap + said
    last = block
  }
  if (!last && structured) return 'The details are in the chat.'
  return text
}

const SUMMARY_SENTENCES = 3
const SUMMARY_CHARACTERS = 360

const TASK_WORD =
  /^(?:Add|Ask|Build|Check|Clean|Close|Create|Delete|Finish|Fix|Install|Make|Merge|Move|Open|Publish|Remove|Rename|Restart|Review|Run|Send|Ship|Start|Tell|Test|Update|Write|The|A|An|Your|My|Its|One|Two|Three|No)\b/

/** "Three things are left:" and three short items make one sentence. */
function listSentence(lead: string, items: string[]): string | null {
  if (!items.length || items.length > 3) return null
  const parts = items.map((item) => item.replace(/[.;,]+$/, ''))
  if (parts.some((part) => wordCount(part) > 9 || /[.:!?;]/.test(part))) return null
  // Names and initials keep their capitals; an ordinary opening word loses its own.
  const joined = parts.map((part) =>
    TASK_WORD.test(part) || /^[A-Z][a-z]+\s+[a-z]/.test(part)
      ? part.charAt(0).toLowerCase() + part.slice(1)
      : part,
  )
  const list =
    joined.length < 3
      ? joined.join(' and ')
      : `${joined.slice(0, -1).join(', ')}, and ${joined.at(-1)!}`
  return `${lead} ${list}.`
}

/**
 * What Aria says when her reply carries no spoken line: the answer in one to
 * three sentences, then her question if she asks one. The chat has the rest.
 */
export function condenseReply(reply: string): string {
  const authored = spokenLine(reply)
  if (authored) return authored
  const { blocks, structured } = speechBlocks(reply)
  const all: string[] = []
  blocks.forEach((block, at) => {
    if (block.kind === 'item') return
    const said = sentences(at === 0 ? withoutOpening(block.text) : block.text).filter(canSay)
    const lead = said.at(-1)
    if (lead?.endsWith(':')) {
      const next = blocks.slice(at + 1)
      const end = next.findIndex((other) => other.kind !== 'item')
      const items = (end < 0 ? next : next.slice(0, end)).map((item) => item.text)
      const list = items.every(canSay) ? listSentence(lead, items) : null
      said.pop()
      if (list) said.push(list)
      else if (!CLOSING.test(lead)) said.push(`${lead.slice(0, -1)}.`)
    }
    all.push(...said)
  })
  // A reply that is only a list still has something to say: its first items.
  if (!all.length)
    all.push(
      ...blocks
        .flatMap((block) => sentences(block.text))
        .filter(canSay)
        .slice(0, 2),
    )
  const question = all.findLast(
    (sentence) =>
      /\?["'”’)\]]*$/.test(sentence) &&
      sentence.length <= 300 &&
      /\b(?:you|your|want|should|shall|can I|do I|may I|which|would)\b/i.test(sentence),
  )
  const said: string[] = []
  let length = question?.length ?? 0
  for (const sentence of all) {
    if (sentence === question || said.includes(sentence) || CLOSING.test(sentence)) continue
    if (said.length >= SUMMARY_SENTENCES) break
    if (said.length && length + sentence.length > SUMMARY_CHARACTERS) break
    said.push(sentence)
    length += sentence.length
  }
  if (question) said.push(question)
  if (!said.length) return structured ? 'The details are in the chat.' : ''
  return said.join(' ')
}

/** The one line said when work will take a while: her first sentence, if it is short. */
export function acknowledgement(passage: string): string {
  const first = sentences(condenseReply(passage))[0] ?? ''
  return first.length <= 140 && !first.endsWith('?') ? first : ''
}

/** How long to rest after a piece of speech. */
export type SpokenPause = 'none' | 'clause' | 'sentence' | 'item' | 'paragraph'
export interface SpokenPiece {
  text: string
  pause: SpokenPause
}

const LINKING =
  /\s(?=(?:and|but|or|so|because|which|while|when|where|although|though|since|unless|until|if|after|before|then)\s)/gi

/** Where a sentence that is too long can be cut with the least harm to its melody. */
function cutAt(sentence: string, limit: number, length: (text: string) => number): number {
  let end = 0
  for (const word of sentence.matchAll(/\S+/g)) {
    const at = word.index + word[0].length
    if (length(sentence.slice(0, at)) > limit) break
    end = at
  }
  if (!end) throw new Error('A spoken word is too long.')
  if (end === sentence.length) return end
  const best = (pattern: RegExp, offset: number): number => {
    // The cut nearest the middle, so neither half is left as a stub.
    const middle = Math.min(sentence.length / 2, end)
    let found = 0
    for (const match of sentence.matchAll(pattern)) {
      const at = match.index + (offset ? match[0].length : 0)
      if (at > end || at < Math.min(12, limit / 4)) continue
      if (!found || Math.abs(at - middle) < Math.abs(found - middle)) found = at
    }
    return found
  }
  return (
    best(/[;:—–](?=\s)/g, 1) ||
    best(
      /,(?=\s(?:and|but|or|so|because|which|while|when|where|although|though|if|then)\s)/gi,
      1,
    ) ||
    best(/,(?=\s)/g, 1) ||
    best(LINKING, 0) ||
    end
  )
}

/**
 * Splits text into the pieces a voice is asked for. A piece is whole
 * sentences: short neighbours stay together so the melody carries across
 * them, and a sentence is cut only when the voice cannot take it whole.
 * Paragraphs are parted by a blank line and list items by a line break, as
 * `readableReply` writes them.
 */
export function speechPieces(
  text: string,
  options: {
    limit?: number
    /** Neighbouring sentences are joined up to this many characters. */
    join?: number
    /** What the limit counts, when the voice is sent something longer than the text. */
    length?: (text: string) => number
  } = {},
): SpokenPiece[] {
  const { limit = 400, length = (value: string) => value.length } = options
  const join = Math.min(options.join ?? 220, limit)
  const pieces: SpokenPiece[] = []
  for (const paragraph of text.split(/\n\s*\n/)) {
    for (const line of paragraph.split('\n')) {
      let current = ''
      const flush = (pause: SpokenPause) => {
        if (current) pieces.push({ text: current, pause })
        current = ''
      }
      for (let sentence of sentences(line)) {
        const joined = current ? `${current} ${sentence}` : sentence
        // The opening sentence goes alone, so the voice can start on it at once.
        const opening = pieces.length === 0 && current.length >= 30
        if (current && (opening || length(joined) > join)) flush('sentence')
        else if (current) {
          current = joined
          continue
        }
        while (length(sentence) > limit) {
          const cut = cutAt(sentence, limit, length)
          pieces.push({ text: sentence.slice(0, cut).trim(), pause: 'clause' })
          sentence = sentence.slice(cut).trim()
        }
        current = sentence
      }
      flush('item')
    }
    const last = pieces.at(-1)
    if (last) last.pause = 'paragraph'
  }
  const last = pieces.at(-1)
  if (last) last.pause = 'none'
  return pieces
}
