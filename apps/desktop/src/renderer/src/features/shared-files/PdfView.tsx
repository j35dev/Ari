import { useEffect, useRef, useState } from 'react'

/** Pages past this are left out; the file opens in its own app for the rest. */
const MAX_PAGES = 150

/**
 * A PDF drawn page by page with pdf.js, which loads only when a PDF is opened.
 * Pages are drawn for the panel's width at the screen's density and scale with
 * it afterwards.
 */
export function PdfView({ url, title }: { url: string; title: string }) {
  const pagesRef = useRef<HTMLDivElement>(null)
  const [state, setState] = useState<{ pages: number; shown: number } | { error: string } | null>(
    null,
  )

  useEffect(() => {
    const container = pagesRef.current
    if (!container) return
    let cancelled = false
    let destroy: (() => void) | undefined
    container.replaceChildren()
    void (async () => {
      try {
        const [pdfjs, worker] = await Promise.all([
          import('pdfjs-dist'),
          import('pdfjs-dist/build/pdf.worker.min.mjs?url'),
        ])
        pdfjs.GlobalWorkerOptions.workerSrc = worker.default
        const response = await fetch(url)
        if (!response.ok) throw new Error('The file is no longer there.')
        const data = new Uint8Array(await response.arrayBuffer())
        if (cancelled) return
        const task = pdfjs.getDocument({ data })
        destroy = () => void task.destroy()
        const document = await task.promise
        const shown = Math.min(document.numPages, MAX_PAGES)
        if (cancelled) return
        setState({ pages: document.numPages, shown })
        const width = Math.max(320, container.clientWidth)
        const density = window.devicePixelRatio || 1
        for (let number = 1; number <= shown && !cancelled; number += 1) {
          const page = await document.getPage(number)
          const base = page.getViewport({ scale: 1 })
          const viewport = page.getViewport({ scale: (width / base.width) * density })
          const canvas = window.document.createElement('canvas')
          canvas.width = Math.floor(viewport.width)
          canvas.height = Math.floor(viewport.height)
          canvas.className = 'ari-pdf-page'
          canvas.setAttribute('aria-label', `${title}, page ${number}`)
          canvas.setAttribute('role', 'img')
          container.append(canvas)
          await page.render({ canvas, viewport }).promise
        }
      } catch (error) {
        if (!cancelled)
          setState({
            error:
              error instanceof Error && error.message
                ? `Ari could not read this PDF: ${error.message}`
                : 'Ari could not read this PDF.',
          })
      }
    })()
    return () => {
      cancelled = true
      destroy?.()
    }
  }, [url, title])

  return (
    <div className="absolute inset-0 overflow-auto bg-surface-0 px-4 py-4">
      {state === null ? (
        <p className="py-10 text-center text-sm text-fg-subtle">Loading…</p>
      ) : 'error' in state ? (
        <p className="py-10 text-center text-sm text-fg-subtle">{state.error}</p>
      ) : null}
      <div ref={pagesRef} className="flex flex-col items-center gap-4" />
      {state !== null && 'pages' in state && state.pages > state.shown ? (
        <p className="py-3 text-center text-xs text-fg-subtle">
          Showing the first {state.shown} of {state.pages} pages. Open the file to see the rest.
        </p>
      ) : null}
    </div>
  )
}
