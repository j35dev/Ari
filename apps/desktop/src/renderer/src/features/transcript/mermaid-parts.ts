/** One stretch of a reply: prose, or a finished Mermaid fence to draw. */
export type MermaidPart = { kind: 'markdown' | 'mermaid'; text: string }

/**
 * Splits closed, top-level ```mermaid fences out of a reply. One still being
 * written, or nested in a list or quote, stays a code block.
 */
export function splitMermaid(text: string): MermaidPart[] {
  // Keep the ordinary, high-frequency transcript path allocation-free.
  if (!/^(?:`{3,}|~{3,})mermaid\b/m.test(text)) return [{ kind: 'markdown', text }]
  const parts: MermaidPart[] = []
  let prose: string[] = []
  let fence: { marker: string; mermaid: boolean; opener: string; body: string[] } | null = null
  const flush = (): void => {
    if (prose.join('').trim().length > 0) parts.push({ kind: 'markdown', text: prose.join('\n') })
    prose = []
  }
  for (const line of text.split('\n')) {
    if (fence === null) {
      const opener = /^(`{3,}|~{3,})([^`]*)$/.exec(line)
      if (opener === null) prose.push(line)
      else
        fence = {
          marker: opener[1]!,
          mermaid: opener[2]!.trim().split(/\s/)[0] === 'mermaid',
          opener: line,
          body: [],
        }
      continue
    }
    const closer = /^ {0,3}(`{3,}|~{3,})\s*$/.exec(line)?.[1]
    if (closer?.[0] !== fence.marker[0] || (closer?.length ?? 0) < fence.marker.length) {
      fence.body.push(line)
      continue
    }
    if (fence.mermaid && fence.body.some((entry) => entry.trim().length > 0)) {
      flush()
      parts.push({ kind: 'mermaid', text: fence.body.join('\n') })
    } else prose.push(fence.opener, ...fence.body, line)
    fence = null
  }
  if (fence !== null) prose.push(fence.opener, ...fence.body)
  flush()
  return parts
}
