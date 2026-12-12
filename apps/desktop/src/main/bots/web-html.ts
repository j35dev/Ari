/**
 * Reads HTML without a DOM: the page's title, when it was published, and its
 * readable content as compact markdown-ish text, plus DuckDuckGo's result
 * list. Tolerant rather than exact; a malformed page loses some structure,
 * never the text.
 */

const NAMED_ENTITIES: Readonly<Record<string, string>> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  ndash: '–',
  mdash: '—',
  hellip: '…',
  lsquo: '‘',
  rsquo: '’',
  ldquo: '“',
  rdquo: '”',
  laquo: '«',
  raquo: '»',
  bull: '•',
  middot: '·',
  copy: '©',
  reg: '®',
  trade: '™',
  deg: '°',
  times: '×',
  euro: '€',
  pound: '£',
  zwj: '',
  zwnj: '',
}

export function decodeEntities(text: string): string {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);?/gi, (whole, body: string) => {
    if (body.startsWith('#')) {
      const hex = body[1] === 'x' || body[1] === 'X'
      const code = Number.parseInt(body.slice(hex ? 2 : 1), hex ? 16 : 10)
      return Number.isInteger(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : whole
    }
    return NAMED_ENTITIES[body.toLowerCase()] ?? whole
  })
}

function attributes(source: string): Map<string, string> {
  const found = new Map<string, string>()
  const pattern = /([^\s"'<>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g
  for (const match of source.matchAll(pattern)) {
    const name = match[1]?.toLowerCase()
    if (name === undefined || found.has(name)) continue
    found.set(name, decodeEntities(match[2] ?? match[3] ?? match[4] ?? ''))
  }
  return found
}

/** Tags whose content is raw text: never parsed as markup. */
const RAW_TEXT = new Set([
  'script',
  'style',
  'noscript',
  'textarea',
  'title',
  'xmp',
  'iframe',
  'noembed',
  'noframes',
  'template',
])
/** Chrome and furniture rather than content. `header` is kept inside an article. */
const SKIPPED = new Set([
  'svg',
  'math',
  'nav',
  'footer',
  'aside',
  'form',
  'select',
  'button',
  'canvas',
  'dialog',
])
const VOID = new Set([
  'area',
  'base',
  'br',
  'col',
  'embed',
  'hr',
  'img',
  'input',
  'link',
  'meta',
  'source',
  'track',
  'wbr',
])
const BLOCK = new Set([
  'address',
  'article',
  'blockquote',
  'dd',
  'details',
  'div',
  'dl',
  'dt',
  'figcaption',
  'figure',
  'main',
  'ol',
  'p',
  'section',
  'summary',
  'table',
  'ul',
  'header',
  'caption',
])

type Token =
  | { kind: 'open'; name: string; attrs: string; selfClosing: boolean }
  | { kind: 'close'; name: string }
  | { kind: 'text'; text: string }

/** Splits HTML into tags and text, stepping over comments and raw-text bodies. */
function* tokens(html: string): Generator<Token> {
  let at = 0
  const lower = html.toLowerCase()
  while (at < html.length) {
    const lt = html.indexOf('<', at)
    if (lt === -1) {
      yield { kind: 'text', text: html.slice(at) }
      return
    }
    if (lt > at) yield { kind: 'text', text: html.slice(at, lt) }
    if (html.startsWith('<!--', lt)) {
      const end = html.indexOf('-->', lt + 4)
      at = end === -1 ? html.length : end + 3
      continue
    }
    if (html[lt + 1] === '!' || html[lt + 1] === '?') {
      const end = html.indexOf('>', lt)
      at = end === -1 ? html.length : end + 1
      continue
    }
    const head = /^<(\/?)([a-zA-Z][a-zA-Z0-9:-]*)/.exec(html.slice(lt, lt + 128))
    if (head === null) {
      yield { kind: 'text', text: '<' }
      at = lt + 1
      continue
    }
    // Scan to the tag's end by hand: attribute values may hold '>' and run long.
    let end = lt + head[0].length
    let quote: string | null = null
    let previous = ''
    for (; end < html.length; end += 1) {
      const char = html[end] ?? ''
      if (quote !== null) {
        if (char === quote) quote = null
        continue
      }
      // A quote opens a value only straight after `=`; elsewhere it is a literal.
      if ((char === '"' || char === "'") && previous === '=') quote = char
      else if (char === '>') break
      if (!/\s/.test(char)) previous = char
    }
    const name = (head[2] ?? '').toLowerCase()
    const attrs = html.slice(lt + head[0].length, end)
    at = end + 1
    if (head[1] === '/') {
      yield { kind: 'close', name }
      continue
    }
    const selfClosing = attrs.trimEnd().endsWith('/')
    yield { kind: 'open', name, attrs, selfClosing }
    if (RAW_TEXT.has(name) && !selfClosing) {
      const end = lower.indexOf(`</${name}`, at)
      const body = html.slice(at, end === -1 ? html.length : end)
      if (body) yield { kind: 'text', text: body }
      if (end === -1) return
      const close = html.indexOf('>', end)
      at = close === -1 ? html.length : close + 1
      yield { kind: 'close', name }
    }
  }
}

/**
 * Builds the text of one scope (the whole body, `<main>`, or an article).
 * Text is kept as a list of parts: appending to one long string and reading
 * its last character flattens it every time, which is quadratic on a big page.
 */
class Writer {
  #parts: string[] = []
  #size = 0
  #pendingBreak: 0 | 1 | 2 = 0

  get size(): number {
    return this.#size
  }

  #push(value: string): void {
    if (!value) return
    this.#parts.push(value)
    this.#size += value.length
  }

  #last(): string | undefined {
    return this.#parts.at(-1)?.at(-1)
  }

  #trimTrailingSpaces(): void {
    for (let last = this.#parts.at(-1); last !== undefined; last = this.#parts.at(-1)) {
      const trimmed = last.replace(/ +$/, '')
      this.#size -= last.length - trimmed.length
      if (trimmed) {
        this.#parts[this.#parts.length - 1] = trimmed
        return
      }
      this.#parts.pop()
    }
  }

  text(value: string, pre: boolean): void {
    const chunk = pre ? value : value.replace(/\s+/g, ' ')
    if (!chunk) return
    if (this.#pendingBreak > 0) {
      const trimmed = pre ? chunk : chunk.replace(/^ /, '')
      if (trimmed) this.mark(trimmed)
      return
    }
    const last = this.#last()
    const leading = !pre && chunk.startsWith(' ') && (last === undefined || /[\s([]/.test(last))
    this.#push(leading ? chunk.slice(1) : chunk)
  }

  /** Markup the writer adds itself ("# ", "- ", " | "), after any pending break. */
  mark(value: string): void {
    if (this.#pendingBreak > 0) {
      this.#trimTrailingSpaces()
      if (this.#size > 0) this.#push(this.#pendingBreak === 2 ? '\n\n' : '\n')
      this.#pendingBreak = 0
    }
    this.#push(value)
  }

  block(gap: 1 | 2 = 1): void {
    if (gap > this.#pendingBreak) this.#pendingBreak = gap
  }

  /** Writes any pending break now and returns where the text that follows starts. */
  anchor(): number {
    this.mark('')
    return this.#parts.length
  }

  /** Turns everything written since `anchor` into `[text](href)`, when it is one short run of text. */
  link(anchor: number, href: string): void {
    if (anchor > this.#parts.length) return
    const raw = this.#parts.slice(anchor).join('')
    const label = raw.replace(/\s+/g, ' ').trim()
    if (!label || label === href || raw.includes('\n')) return
    const lead = /^\s/.test(raw) ? ' ' : ''
    const trail = /\s$/.test(raw) ? ' ' : ''
    this.#parts.length = anchor
    this.#size -= raw.length
    this.#push(`${lead}[${label.replace(/[[\]]/g, '')}](${href})${trail}`)
  }

  done(): string {
    return this.#parts
      .join('')
      .split('\n')
      .map((line) => line.trimEnd())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim()
  }
}

function absolute(href: string, base: string): string | null {
  try {
    const url = new URL(href, base)
    return url.protocol === 'http:' || url.protocol === 'https:' ? url.href : null
  } catch {
    return null
  }
}

/** Content shorter than this in `<main>` or a lone `<article>` falls back to the whole body. */
const MIN_SCOPED_CHARS = 200

/**
 * The readable content of a page as compact markdown-ish text: headings as
 * `#`, list items as `- `, links as `[text](absolute url)`, table rows as
 * `a | b`. Scripts, styles, navigation, footers, asides and forms are left
 * out. Prefers `<main>`, then a single `<article>`, when they hold enough text.
 */
export function htmlToText(html: string, baseUrl: string): string {
  const all = new Writer()
  const main = new Writer()
  const article = new Writer()
  let articles = 0
  let inMain = 0
  let inArticle = 0
  let skipping: string | null = null
  let skipDepth = 0
  let pre = 0
  let rawTag: string | null = null
  const links: { href: string | null; starts: [Writer, number][] }[] = []
  const cells: number[] = []
  let base = baseUrl
  const writers = (): Writer[] => {
    const active = [all]
    if (inMain > 0) active.push(main)
    if (inArticle > 0 && articles === 1) active.push(article)
    return active
  }
  const each = (fn: (writer: Writer) => void): void => {
    for (const writer of writers()) fn(writer)
  }
  for (const token of tokens(html)) {
    if (skipping !== null) {
      if (token.kind === 'open' && token.name === skipping && !token.selfClosing) skipDepth += 1
      if (token.kind === 'close' && token.name === skipping) {
        skipDepth -= 1
        if (skipDepth === 0) skipping = null
      }
      continue
    }
    if (rawTag !== null) {
      if (token.kind === 'close' && token.name === rawTag) rawTag = null
      continue
    }
    if (token.kind === 'text') {
      const text = decodeEntities(token.text)
      each((writer) => writer.text(text, pre > 0))
      continue
    }
    const name = token.name
    if (token.kind === 'open') {
      if (name === 'base') {
        const href = attributes(token.attrs).get('href')
        const resolved = href === undefined ? null : absolute(href, baseUrl)
        if (resolved !== null) base = resolved
        continue
      }
      if (RAW_TEXT.has(name)) {
        if (!token.selfClosing) rawTag = name
        continue
      }
      const insideContent = inMain > 0 || inArticle > 0
      if (SKIPPED.has(name) || (name === 'header' && !insideContent)) {
        if (!token.selfClosing && !VOID.has(name)) {
          skipping = name
          skipDepth = 1
        }
        continue
      }
      const attrs = attributes(token.attrs)
      if (
        attrs.has('hidden') ||
        attrs.get('aria-hidden') === 'true' ||
        /display\s*:\s*none/i.test(attrs.get('style') ?? '')
      ) {
        if (!token.selfClosing && !VOID.has(name)) {
          skipping = name
          skipDepth = 1
        }
        continue
      }
      if (name === 'main') inMain += 1
      if (name === 'article') {
        if (inArticle === 0) articles += 1
        inArticle += 1
      }
      if (/^h[1-6]$/.test(name)) {
        each((writer) => {
          writer.block(2)
          writer.mark(`${'#'.repeat(Number(name[1]))} `)
        })
      } else if (name === 'li') {
        each((writer) => {
          writer.block()
          writer.mark('- ')
        })
      } else if (name === 'br') {
        each((writer) => writer.block())
      } else if (name === 'hr') {
        each((writer) => writer.block(2))
      } else if (name === 'tr') {
        cells.push(0)
        each((writer) => writer.block())
      } else if (name === 'td' || name === 'th') {
        const index = cells.length - 1
        if (index >= 0) {
          if ((cells[index] ?? 0) > 0) each((writer) => writer.mark(' | '))
          cells[index] = (cells[index] ?? 0) + 1
        }
      } else if (name === 'pre') {
        pre += 1
        each((writer) => writer.block(2))
      } else if (name === 'a' && !token.selfClosing) {
        const href = attrs.get('href')
        const resolved = href === undefined || href.startsWith('#') ? null : absolute(href, base)
        links.push({ href: resolved, starts: writers().map((writer) => [writer, writer.anchor()]) })
      } else if (name === 'p' || name === 'blockquote' || name === 'table') {
        each((writer) => writer.block(2))
      } else if (BLOCK.has(name)) {
        each((writer) => writer.block())
      }
      continue
    }
    // Closing tags.
    if (/^h[1-6]$/.test(name) || name === 'p' || name === 'blockquote' || name === 'table') {
      each((writer) => writer.block(2))
    } else if (name === 'pre') {
      pre = Math.max(0, pre - 1)
      each((writer) => writer.block(2))
    } else if (name === 'tr') {
      cells.pop()
      each((writer) => writer.block())
    } else if (name === 'a') {
      const link = links.pop()
      const href = link?.href
      if (link && href) for (const [writer, start] of link.starts) writer.link(start, href)
    } else if (BLOCK.has(name) || name === 'li') {
      each((writer) => writer.block())
    }
    if (name === 'main') inMain = Math.max(0, inMain - 1)
    if (name === 'article') inArticle = Math.max(0, inArticle - 1)
  }
  const scoped = [main.done(), articles === 1 ? article.done() : '']
  return scoped.find((text) => text.length >= MIN_SCOPED_CHARS) ?? all.done()
}

/** Every `<meta>` tag's attributes, in page order. */
function metaTags(html: string): Map<string, string>[] {
  return [...html.matchAll(/<meta\b((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)].map((match) =>
    attributes(match[1] ?? ''),
  )
}

function metaContent(metas: Map<string, string>[], keys: readonly string[]): string | null {
  for (const key of keys) {
    for (const meta of metas) {
      const name = (meta.get('property') ?? meta.get('name') ?? meta.get('itemprop'))?.toLowerCase()
      const content = meta.get('content')?.trim()
      if (name === key && content) return content
    }
  }
  return null
}

export function pageTitle(html: string): string | null {
  const title = /<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(html)?.[1]
  const text = title === undefined ? '' : decodeEntities(title).replace(/\s+/g, ' ').trim()
  return text || metaContent(metaTags(html), ['og:title', 'twitter:title'])
}

/** When the page says it was published, from its metadata, JSON-LD, or first `<time>`. */
export function pagePublished(html: string): string | null {
  const metas = metaTags(html)
  const meta = metaContent(metas, ['article:published_time', 'og:published_time'])
  if (meta !== null) return meta
  const jsonLd = /"datePublished"\s*:\s*"([^"]+)"/.exec(html)?.[1]
  if (jsonLd !== undefined) return jsonLd
  const other = metaContent(metas, [
    'datepublished',
    'date',
    'pubdate',
    'publish-date',
    'parsely-pub-date',
    'dc.date.issued',
    'dc.date',
  ])
  if (other !== null) return other
  const time = /<time\b[^>]*\bdatetime\s*=\s*["']([^"']+)["']/i.exec(html)?.[1]
  return time === undefined ? null : decodeEntities(time)
}

export interface SearchResult {
  title: string
  url: string
  snippet: string
}

function plain(html: string): string {
  return decodeEntities(html.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ')
    .trim()
}

/** DuckDuckGo wraps results in a redirect; the real address is its `uddg` param. */
export function duckDuckGoTarget(href: string): string | null {
  const url = absolute(href.startsWith('//') ? `https:${href}` : href, 'https://duckduckgo.com/')
  if (url === null) return null
  const parsed = new URL(url)
  if (parsed.hostname.endsWith('duckduckgo.com')) {
    const target = parsed.searchParams.get('uddg')
    return target === null ? null : absolute(target, 'https://duckduckgo.com/')
  }
  return url
}

/** Results from DuckDuckGo's HTML page, ads left out. */
export function parseDuckDuckGo(html: string): SearchResult[] {
  const results: SearchResult[] = []
  const blocks = html.split(/<div[^>]*class="[^"]*\bresult\b[^"]*"[^>]*>/i).slice(1)
  for (const block of blocks) {
    if (/result--ad\b/.test(block.slice(0, 200))) continue
    const anchor = /<a\b([^>]*\bclass="[^"]*\bresult__a\b[^"]*"[^>]*)>([\s\S]*?)<\/a>/i.exec(block)
    if (!anchor) continue
    const href = attributes(anchor[1] ?? '').get('href')
    const url = href === undefined ? null : duckDuckGoTarget(href)
    if (url === null) continue
    const snippet =
      /<(?:a|div)\b[^>]*\bclass="[^"]*\bresult__snippet\b[^"]*"[^>]*>([\s\S]*?)<\/(?:a|div)>/i.exec(
        block,
      )
    results.push({ title: plain(anchor[2] ?? ''), url, snippet: plain(snippet?.[1] ?? '') })
  }
  return results
}
