import { useMemo, type ReactNode } from 'react'
import { renderMarkdown } from '../lib/markdown'
import { Visualization } from '@ari/ui/visualization'
import { parseSharedFiles, splitVisualizations } from '@ari/ui/visualization-markdown'
import { fileDisplayTitle, fileKindLabel, fileKindOf } from '@ari/ui/file-kinds'
import { FileText } from 'lucide-react'

/** Sanitized Markdown; external links leave the workbench in a separate tab. */
function MarkdownText({ text }: { text: string }): ReactNode {
  const html = useMemo(() => renderMarkdown(text), [text])
  return (
    <div
      className="markdown"
      onClick={(event) => {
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
      }}
      dangerouslySetInnerHTML={{ __html: html }}
    />
  )
}

export function Markdown({
  text,
  streaming = false,
}: {
  text: string
  streaming?: boolean
}): ReactNode {
  const parts = useMemo(() => splitVisualizations(text), [text])
  if (parts.length === 1 && parts[0]?.kind === 'markdown') return <MarkdownText text={text} />
  return (
    <div className="ari-visual-reply">
      {parts.map((part, i) =>
        part.kind === 'markdown' ? (
          <MarkdownText key={i} text={part.text} />
        ) : part.kind === 'file' ? (
          <SharedFiles key={i} source={part.source} />
        ) : (
          <Visualization key={i} source={part.source} pending={streaming && !part.complete} />
        ),
      )}
    </div>
  )
}

/** Files an agent shared, named; their bytes stay on the computer that ran the chat. */
function SharedFiles({ source }: { source: string }): ReactNode {
  const files = useMemo(() => parseSharedFiles(source), [source])
  return (
    <div className="shared-files">
      {files.map((file, i) => {
        const name = file.path.split(/[\\/]/).filter(Boolean).at(-1) ?? file.path
        const info = fileKindOf(name)
        return (
          <div key={i} className="shared-file" title={file.path}>
            <span className="shared-file-icon">
              <FileText size={18} aria-hidden />
            </span>
            <span className="shared-file-text">
              <span className="shared-file-title">{file.title ?? fileDisplayTitle(name)}</span>
              <span className="shared-file-caption">
                {fileKindLabel(info.kind)}
                {info.extension ? ` · ${info.extension.toUpperCase()}` : ''} · on your computer
              </span>
            </span>
          </div>
        )
      })}
    </div>
  )
}
