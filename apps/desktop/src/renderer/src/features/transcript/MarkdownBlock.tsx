import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef } from 'react'
import { freshInk, type FreshInk } from '@ari/ui/fresh-ink'
import { Visualization } from '@ari/ui/visualization'
import { splitVisualizations } from '@ari/ui/visualization-markdown'
import { SharedFiles } from '../shared-files/SharedFileCard'
import { createCodeStream, type CodeStream } from './code-stream'
import { highlightCode, highlightCodeSync, shikiInner } from './highlight'
import { createMarkdownStream, type MarkdownStream } from './markdown-stream'
import { morphNode } from './morph-dom'
import { useSmoothText } from './use-smooth-text'
import { closeOpenInline } from './close-inline'
import { MermaidDiagram } from './MermaidDiagram'
import { splitMermaid } from './mermaid-parts'

/**
 * Longest code block re-highlighted on every flush. Past this a flush would
 * spend longer tokenizing than the frame it has, so the block waits until the
 * text stops moving. Fences nested in lists or quotes take this path whole
 * each flush, so the cap stays small.
 */
const LIVE_HIGHLIGHT_MAX_CHARS = 4_000
const SETTLE_HIGHLIGHT_MS = 300

/**
 * A growing block (a long list, table or fence) is re-parsed from its start
 * on every flush. Past this many unsettled characters that is quadratic over
 * the reply, so it is re-parsed at most once per interval while it streams.
 */
const THROTTLE_UNSETTLED_CHARS = 2_000
const THROTTLED_RENDER_MS = 120

const settleTimers = new WeakMap<Element, ReturnType<typeof setTimeout>>()
const codeStreams = new WeakMap<Element, CodeStream>()

function codeElements(node: Node): HTMLElement[] {
  if (!(node instanceof Element)) return []
  return Array.from(node.querySelectorAll<HTMLElement>('pre code[class*="language-"]'))
}

function languageOf(code: Element): string | null {
  return /(?:^|\s)language-([\w#+.-]+)/.exec(code.className)?.[1] ?? null
}

function paint(code: HTMLElement, html: string): void {
  code.innerHTML = shikiInner(html)
  code.dataset['highlighted'] = ''
}

/** Colors what can be colored before the block reaches the document. */
function highlightNow(block: Node, compute: boolean): void {
  for (const code of codeElements(block)) {
    const lang = languageOf(code)
    const source = code.textContent ?? ''
    if (lang === null || source.length > LIVE_HIGHLIGHT_MAX_CHARS) continue
    const html = highlightCodeSync(source, lang, compute)
    if (html !== null) paint(code, html)
  }
}

/**
 * Colors the rest once the highlighter answers, unless the code moved on. An
 * oversized block that is still being written waits for the text to settle;
 * everything else asks at once, which also warms the language so the next
 * flush can be colored in its own frame.
 */
function highlightLater(block: Node, live: boolean): void {
  for (const code of codeElements(block)) {
    const lang = languageOf(code)
    if (lang === null || 'highlighted' in code.dataset) continue
    clearTimeout(settleTimers.get(code))
    const run = (): void => {
      const source = code.textContent ?? ''
      void highlightCode(source, lang).then((html) => {
        if (html === null || !code.isConnected || code.textContent !== source) return
        paint(code, html)
      })
    }
    const oversized = (code.textContent ?? '').length > LIVE_HIGHLIGHT_MAX_CHARS
    if (live && oversized) settleTimers.set(code, setTimeout(run, SETTLE_HIGHLIGHT_MS))
    else run()
  }
}

/** The `<code>` of a top-level fenced block — the shape long streamed code takes. */
function fencedCode(block: Node): HTMLElement | null {
  if (!(block instanceof HTMLPreElement)) return null
  const code = block.querySelector(':scope > code')
  return code instanceof HTMLElement ? code : null
}

/**
 * Adds a Claude-style top bar (language label + Copy button) to any fenced
 * `<pre><code>` block before it enters or updates the DOM.
 */
function decorateCodeBlocks(block: Node): void {
  if (!(block instanceof Element)) return
  const pres =
    block instanceof HTMLPreElement
      ? [block]
      : Array.from(block.querySelectorAll<HTMLPreElement>('pre'))
  for (const pre of pres) {
    const code = pre.querySelector(':scope > code')
    if (!(code instanceof HTMLElement)) continue
    if (pre.querySelector(':scope > .ari-code-header') !== null) continue
    const lang = languageOf(code) ?? 'code'
    const header = document.createElement('div')
    header.className = 'ari-code-header'
    const label = document.createElement('span')
    label.className = 'ari-code-lang'
    label.textContent = lang
    const button = document.createElement('button')
    button.type = 'button'
    button.className = 'ari-code-copy'
    button.dataset['ariCodeCopy'] = ''
    button.setAttribute('aria-label', `Copy ${lang} code`)
    button.textContent = 'Copy'
    header.append(label, button)
    pre.prepend(header)
  }
}

/**
 * Grows a fenced block that is being written by its new lines alone (see
 * `createCodeStream`), leaving every finished line's elements in place. False
 * when the block is not that shape or cannot be highlighted yet, and the
 * caller falls back to morphing it whole.
 */
function streamFence(current: Node, fresh: Node): boolean {
  const live = fencedCode(current)
  const next = fencedCode(fresh)
  if (live === null || next === null || live.className !== next.className) return false
  const lang = languageOf(next)
  if (lang === null) return false
  const stream = codeStreams.get(live) ?? createCodeStream(lang)
  const patch = stream.advance(next.textContent ?? '')
  if (patch === null) {
    codeStreams.delete(live)
    return false
  }
  codeStreams.set(live, stream)
  clearTimeout(settleTimers.get(live))
  while (live.childNodes.length > patch.keep * 2) live.lastChild?.remove()
  live.insertAdjacentHTML('beforeend', patch.html)
  live.dataset['highlighted'] = ''
  return true
}

/** The single node a block's HTML describes. A table arrives framed, with its copy button. */
function parseBlock(html: string): Node {
  const template = document.createElement('template')
  template.innerHTML = html
  const block = template.content.firstChild ?? document.createTextNode('')
  if (!(block instanceof HTMLTableElement)) return block
  const frame = document.createElement('div')
  frame.className = 'ari-table'
  const button = document.createElement('button')
  button.type = 'button'
  button.className = 'ari-code-copy ari-table-copy'
  button.dataset['ariTableCopy'] = ''
  button.setAttribute('aria-label', 'Copy table')
  button.textContent = 'Copy'
  frame.append(block, button)
  return frame
}

/** Puts a table on the clipboard as cells, for a sheet, and as a table, for a document. */
async function copyTable(table: HTMLTableElement): Promise<void> {
  const text = Array.from(table.rows, (line) =>
    Array.from(line.cells, (cell) => cell.innerText.replace(/\s+/g, ' ').trim()).join('\t'),
  ).join('\n')
  await navigator.clipboard.write([
    new ClipboardItem({
      'text/plain': new Blob([text], { type: 'text/plain' }),
      'text/html': new Blob([table.outerHTML], { type: 'text/html' }),
    }),
  ])
}

/** Says "Copied" on the button for a moment. */
function confirmCopy(button: HTMLButtonElement): void {
  button.textContent = 'Copied'
  button.dataset['copied'] = ''
  setTimeout(() => {
    if (!button.isConnected) return
    button.textContent = 'Copy'
    delete button.dataset['copied']
  }, 1400)
}

/**
 * Renders one markdown text block as a column of top-level elements that this
 * component, not React, keeps in step with `text`.
 *
 * A streaming reply re-renders this block on every flush. Setting its markup
 * wholesale rebuilt every paragraph and reset every highlighted code block to
 * plain text each time, which is what made a long reply flicker as it grew.
 * Here a flush re-parses only the block still being written (see
 * `createMarkdownStream`) and morphs that one element in place: finished
 * blocks are never touched, and code keeps its colors as lines are appended.
 *
 * `streaming` marks the reply a running turn is writing; blocks that arrive
 * while it is set fade in (transcript.css).
 *
 * Memoized on its props: every settled block above the live one skips the
 * pipeline entirely.
 */
const MarkdownText = memo(function MarkdownText({
  text,
  streaming = false,
  onContent,
}: {
  text: string
  streaming?: boolean
  onContent?: () => void
}) {
  const ref = useRef<HTMLDivElement>(null)
  const streamRef = useRef<MarkdownStream | null>(null)
  const shownRef = useRef<string[]>([])
  const textRef = useRef(text)
  textRef.current = text
  const renderedAtRef = useRef(0)
  const renderedTextRef = useRef<string | null>(null)
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const inkRef = useRef<FreshInk | null>(null)
  const streamingRef = useRef(streaming)
  streamingRef.current = streaming

  const sync = useCallback((): void => {
    const root = ref.current
    if (!root) return
    if (timerRef.current !== null) clearTimeout(timerRef.current)
    timerRef.current = null
    renderedAtRef.current = performance.now()
    renderedTextRef.current = textRef.current
    streamRef.current ??= createMarkdownStream()
    if (streamingRef.current) inkRef.current ??= freshInk(root)
    const next = streamRef.current.render(textRef.current)
    const shown = shownRef.current
    // The first paint of a block stays plain and colors afterwards, as opening
    // a long session must not tokenize every code block before it shows. Any
    // later change is a live edit and is colored in the same frame.
    const live = shown.length > 0

    next.forEach((html, index) => {
      const current = root.childNodes[index]
      if (current !== undefined && shown[index] === html) return
      const fresh = parseBlock(html)
      if (live && current !== undefined && streamFence(current, fresh)) return
      decorateCodeBlocks(fresh)
      highlightNow(fresh, live)
      if (current === undefined) root.appendChild(fresh)
      else if (!morphNode(current, fresh)) root.replaceChild(fresh, current)
      const placed = root.childNodes[index]
      if (placed !== undefined) highlightLater(placed, live)
    })
    while (root.childNodes.length > next.length) root.lastChild?.remove()
    shownRef.current = next
    inkRef.current?.grew()
    if (onContent && (root.textContent.trim() !== '' || root.querySelector('img, hr'))) {
      onContent()
    }
  }, [onContent])

  // A first paint and a settled block render before the browser paints, so
  // history never flashes empty and the final flush lands whole.
  useLayoutEffect(() => {
    if (!streaming || shownRef.current.length === 0) sync()
  }, [text, streaming, sync])

  // Streaming flushes render after paint, keeping the frame for input; a
  // large growing block is re-parsed at most once per interval.
  useEffect(() => {
    if (!streaming || renderedTextRef.current === text || timerRef.current !== null) return
    const unsettled = streamRef.current?.unsettledLength() ?? 0
    const wait =
      unsettled < THROTTLE_UNSETTLED_CHARS
        ? 0
        : THROTTLED_RENDER_MS - (performance.now() - renderedAtRef.current)
    if (wait <= 0) sync()
    else timerRef.current = setTimeout(sync, wait)
  }, [text, streaming, sync])

  useEffect(
    () => () => {
      if (timerRef.current !== null) clearTimeout(timerRef.current)
      inkRef.current?.stop()
      inkRef.current = null
    },
    [],
  )

  const handleClick = useCallback((event: React.MouseEvent<HTMLDivElement>): void => {
    const target = event.target
    if (!(target instanceof Element)) return
    const tableButton = target.closest<HTMLButtonElement>('[data-ari-table-copy]')
    const table = tableButton?.parentElement?.querySelector('table')
    if (tableButton && table) {
      void copyTable(table)
        .then(() => confirmCopy(tableButton))
        .catch(() => undefined)
      return
    }
    const button = target.closest<HTMLButtonElement>('[data-ari-code-copy]')
    if (!button) return
    const code = button.closest('pre')?.querySelector(':scope > code')?.textContent ?? ''
    if (!code) return
    void navigator.clipboard
      ?.writeText(code)
      .then(() => confirmCopy(button))
      .catch(() => undefined)
  }, [])

  return (
    <div
      ref={ref}
      onClick={handleClick}
      data-ari-part="assistant-message"
      className="ari-md"
      data-streaming={streaming ? '' : undefined}
    />
  )
})

/** Prose with its finished Mermaid fences drawn; the rest is one incremental text block. */
function ProseText({
  text,
  streaming,
  onContent,
}: {
  text: string
  streaming: boolean
  onContent?: () => void
}) {
  const parts = useMemo(() => splitMermaid(text), [text])
  const drawn = parts.some((part) => part.kind === 'mermaid')
  useLayoutEffect(() => {
    if (drawn) onContent?.()
  }, [drawn, onContent])
  if (!drawn) return <MarkdownText text={text} streaming={streaming} onContent={onContent} />
  return parts.map((part, i) =>
    part.kind === 'mermaid' ? (
      <MermaidDiagram
        key={i}
        source={part.text}
        fallback={<MarkdownText text={`~~~~~~mermaid\n${part.text}\n~~~~~~`} />}
      />
    ) : (
      <MarkdownText key={i} text={part.text} streaming={streaming} onContent={onContent} />
    ),
  )
}

/**
 * Visual fences are React-owned; ordinary Markdown retains its incremental DOM
 * renderer.
 *
 * A reply being written is paced (`useSmoothText`) so it flows in by words
 * instead of landing in whatever slabs the provider sent, and its half-written
 * last paragraph has its open markers balanced (`closeOpenInline`). Pacing is
 * for blocks born live in the transcript (`reveal`): one already on screen
 * when the view mounted is never re-typed.
 */
export const MarkdownBlock = memo(function MarkdownBlock({
  text,
  streaming = false,
  reveal = false,
  onContent,
}: {
  text: string
  streaming?: boolean
  reveal?: boolean
  /** Called when the block has rendered displayable content. */
  onContent?: () => void
}) {
  const paced = useSmoothText(text, streaming, reveal)
  // `reveal` off, `paced` is `text` and only the marker balancing applies.
  const live = streaming || paced !== text
  const shown = live ? closeOpenInline(paced) : text
  const parts = useMemo(() => splitVisualizations(shown), [shown])
  const hasVisualization = parts.some((part) => part.kind !== 'markdown')
  useLayoutEffect(() => {
    if (hasVisualization) onContent?.()
  }, [hasVisualization, onContent])

  if (parts.length === 1 && parts[0]?.kind === 'markdown')
    return <ProseText text={shown} streaming={live} onContent={onContent} />
  return (
    <div className="ari-visual-reply">
      {parts.map((part, i) =>
        part.kind === 'markdown' ? (
          // Only the last part is still being written.
          <ProseText
            key={i}
            text={part.text}
            streaming={live && i === parts.length - 1}
            onContent={onContent}
          />
        ) : part.kind === 'file' ? (
          <SharedFiles key={i} source={part.source} pending={live && !part.complete} />
        ) : (
          <Visualization key={i} source={part.source} pending={live && !part.complete} />
        ),
      )}
    </div>
  )
})
