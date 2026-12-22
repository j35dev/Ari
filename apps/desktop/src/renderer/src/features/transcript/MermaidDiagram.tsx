import { useEffect, useId, useState, type ReactNode } from 'react'
import { createLogger } from '@ari/shared/logger'
import { cssHex, readToken } from '../../lib/css-color'

const log = createLogger('ui:mermaid')
/** Past this a diagram costs more to lay out than it is worth reading. */
const MAX_SOURCE_CHARS = 20_000

/** Mermaid's own palette, taken from the active theme. */
function themeVariables(): Record<string, string> {
  const token = (name: string, fallback: string): string =>
    cssHex(readToken(name, fallback), fallback)
  const background = token('--ari-bg', '#0b0b0e')
  const text = token('--ari-fg', '#e6e6ea')
  const line = token('--ari-fg-subtle', '#8a8a94')
  const surface = token('--ari-surface-2', '#222226')
  return {
    background,
    primaryColor: surface,
    primaryTextColor: text,
    primaryBorderColor: line,
    secondaryColor: token('--ari-surface-1', '#18181b'),
    tertiaryColor: background,
    lineColor: line,
    textColor: text,
    noteBkgColor: surface,
    noteTextColor: text,
    noteBorderColor: line,
    fontFamily: 'system-ui, sans-serif',
  }
}

interface Drawing {
  source: string
  url: string
  width: number | undefined
}

/**
 * Draws a Mermaid fence. The source comes from an agent, so the SVG is shown
 * through an `<img>`: there it cannot run scripts, follow links or load
 * anything. `fallback` (the plain code block) stands in until the drawing is
 * ready, and stays when the source does not parse.
 */
export function MermaidDiagram({ source, fallback }: { source: string; fallback: ReactNode }) {
  const id = `ari-mermaid-${useId().replace(/[^\w-]/g, '')}`
  const [drawing, setDrawing] = useState<Drawing | null>(null)
  const [themeRevision, setThemeRevision] = useState(0)

  useEffect(() => {
    const observer = new MutationObserver(() => setThemeRevision((count) => count + 1))
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-ari-theme', 'data-ari-custom-theme'],
    })
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    if (source.length > MAX_SOURCE_CHARS) return
    let live = true
    void import('mermaid')
      .then(async ({ createMermaid }) => {
        const mermaid = createMermaid()
        mermaid.initialize({
          startOnLoad: false,
          securityLevel: 'strict',
          theme: 'base',
          themeVariables: themeVariables(),
        })
        const { svg } = await mermaid.render(id, source)
        if (!live) return
        const viewBox = /viewBox="[-\d.]+[ ,]+[-\d.]+[ ,]+([\d.]+)/.exec(svg)?.[1]
        setDrawing({
          source,
          url: URL.createObjectURL(new Blob([svg], { type: 'image/svg+xml' })),
          width: viewBox === undefined ? undefined : Math.ceil(Number(viewBox)),
        })
      })
      .catch((error: unknown) => {
        log.debug('diagram was not drawn', { error: String(error) })
        if (live) setDrawing(null)
      })
    return () => {
      live = false
    }
  }, [id, source, themeRevision])

  useEffect(() => {
    if (drawing === null) return
    return () => URL.revokeObjectURL(drawing.url)
  }, [drawing])

  if (drawing === null || drawing.source !== source) return fallback
  return (
    <figure className="ari-mermaid">
      <img
        src={drawing.url}
        width={drawing.width}
        alt="Mermaid diagram"
        onError={() => setDrawing(null)}
      />
      <details>
        <summary>Source</summary>
        {fallback}
      </details>
    </figure>
  )
}
