import {
  memo,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  type MouseEvent,
  type ReactNode,
} from 'react'
import { renderMarkdown } from '../lib/markdown'
import { markdownPieces, useSteadyText } from '../lib/steady'
import { freshInk, type FreshInk } from '@ari/ui/fresh-ink'
import { Visualization } from '@ari/ui/visualization'
import { splitVisualizations } from '@ari/ui/visualization-markdown'
import { SharedFiles } from '../features/media/SharedFiles'

/** Sanitized Markdown; external links leave the workbench in a separate tab. */
function MarkdownText({ text }: { text: string }): ReactNode {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div className="markdown" onClick={onPress} dangerouslySetInnerHTML={{ __html: html }} />
}

function onPress(event: MouseEvent): void {
  if (!(event.target instanceof Element)) return
  const copy = event.target.closest('[data-copy-code]')
  if (copy !== null) {
    const code = copy.closest('.code-block')?.querySelector('pre')?.textContent ?? ''
    void navigator.clipboard
      .writeText(code)
      .then(() => (copy.textContent = 'Copied'))
      .catch(() => (copy.textContent = 'Clipboard unavailable'))
    return
  }
  const anchor = event.target.closest('a')
  if (anchor !== null) {
    anchor.target = '_blank'
    anchor.rel = 'noopener noreferrer'
  }
}

/** A reply being written: what is finished stays as it is, and only its last piece is drawn again. */
function WritingMarkdown({ text }: { text: string }): ReactNode {
  const root = useRef<HTMLDivElement>(null)
  const ink = useRef<FreshInk | null>(null)
  useLayoutEffect(() => {
    if (root.current === null) return
    ink.current ??= freshInk(root.current)
    ink.current.grew()
  }, [text])
  useEffect(
    () => () => {
      ink.current?.stop()
      ink.current = null
    },
    [],
  )
  return (
    <div ref={root} className="markdown" onClick={onPress}>
      {markdownPieces(text).map((piece, index) => (
        <MarkdownPiece key={index} text={piece} />
      ))}
    </div>
  )
}
const MarkdownPiece = memo(function MarkdownPiece({ text }: { text: string }): ReactNode {
  const html = useMemo(() => renderMarkdown(text), [text])
  return <div className="markdown-piece" dangerouslySetInnerHTML={{ __html: html }} />
})

export function Markdown({
  text: arrived,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}): ReactNode {
  const text = useSteadyText(arrived, streaming)
  const parts = useMemo(() => splitVisualizations(text), [text])
  const Words = streaming ? WritingMarkdown : MarkdownText
  if (parts.length === 1 && parts[0]?.kind === 'markdown') return <Words text={text} />
  return (
    <div className="ari-visual-reply">
      {parts.map((part, i) =>
        part.kind === 'markdown' ? (
          <Words key={i} text={part.text} />
        ) : part.kind === 'file' ? (
          <SharedFiles key={i} source={part.source} />
        ) : (
          <Visualization key={i} source={part.source} pending={streaming && !part.complete} />
        ),
      )}
    </div>
  )
}
