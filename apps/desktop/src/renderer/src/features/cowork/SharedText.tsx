import { memo, useEffect, useMemo, useRef } from 'react'
import { highlightCode, shikiInner } from '../transcript/highlight'
import { renderSharedMarkdown } from '../transcript/markdown'

/**
 * Text written on someone else's machine. It reads like any reply, but nothing
 * in it can open a file here or load an image from elsewhere.
 */
export const SharedText = memo(function SharedText({ text }: { text: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const html = useMemo(() => ({ __html: renderSharedMarkdown(text) }), [text])
  useEffect(() => {
    let live = true
    for (const code of ref.current?.querySelectorAll<HTMLElement>('pre code[class*="language-"]') ??
      []) {
      const lang = /language-([\w#+.-]+)/.exec(code.className)?.[1]
      const source = code.textContent ?? ''
      if (!lang) continue
      void highlightCode(source, lang).then((painted) => {
        if (live && painted !== null && code.isConnected) code.innerHTML = shikiInner(painted)
      })
    }
    return () => {
      live = false
    }
  }, [html])
  // Sanitised by renderSharedMarkdown.
  return <div ref={ref} className="ari-md break-words" dangerouslySetInnerHTML={html} />
})
