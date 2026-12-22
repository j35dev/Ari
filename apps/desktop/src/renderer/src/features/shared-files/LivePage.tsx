import { useRef, useState, type ReactNode } from 'react'
import { Maximize2, RotateCw } from 'lucide-react'
import { LIVE_PAGE_HEIGHT_MAX } from '@ari/contracts/widgets'
import { Dialog } from '@ari/ui/dialog'
import { cx, rowAction } from '../../lib/recipes'
import { useFrameBridge } from '../widgets/use-frame-bridge'
import type { ResolvedSharedFile } from './shared-file-store'

function LiveFrame({ url, title, maxHeight }: { url: string; title: string; maxHeight: number }) {
  const frame = useRef<HTMLIFrameElement>(null)
  const { ready, contentHeight, scheme } = useFrameBridge(frame, maxHeight)
  return (
    <div className={cx('relative', !ready && 'min-h-40')}>
      {ready ? null : (
        <div aria-hidden className="absolute inset-0 animate-pulse rounded-lg bg-fg/[0.045]" />
      )}
      <iframe
        ref={frame}
        src={`${url}?live`}
        title={title}
        sandbox="allow-scripts"
        className="block w-full border-0 bg-transparent"
        style={{
          height: contentHeight,
          // A frame whose scheme differs from its page gets an opaque backdrop.
          colorScheme: scheme,
          visibility: ready ? 'visible' : 'hidden',
        }}
      />
    </div>
  )
}

/**
 * An HTML file running inside the reply: a small thing to try, in the theme of
 * the chat, for what a drawn chart cannot say. It has no network and no reach
 * into Ari (see `LIVE_PAGE_POLICY`).
 */
export function LivePage({
  file,
  title,
  actions,
}: {
  file: ResolvedSharedFile
  title: string
  actions: ReactNode
}) {
  const [runs, setRuns] = useState(0)
  const [large, setLarge] = useState(false)
  const key = `${file.url}:${file.modifiedAt}:${runs}`
  return (
    <Dialog open={large} onOpenChange={setLarge}>
      <figure
        role="listitem"
        data-shared-file="live"
        className="group m-0 w-full min-w-0 overflow-hidden rounded-[var(--ari-radius-lg)] border border-border bg-surface-0"
      >
        <figcaption className="flex h-11 items-center gap-2 pl-5 pr-3">
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-fg">{title}</span>
          <span className="flex items-center gap-0.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100">
            {actions}
            <button
              type="button"
              aria-label={`Start ${title} again`}
              title="Start again"
              onClick={() => setRuns((count) => count + 1)}
              className={rowAction}
            >
              <RotateCw size={13} strokeWidth={1.8} aria-hidden />
            </button>
            <button
              type="button"
              aria-label={`Open ${title} larger`}
              title="Open larger"
              onClick={() => setLarge(true)}
              className={rowAction}
            >
              <Maximize2 size={13} strokeWidth={1.8} aria-hidden />
            </button>
          </span>
        </figcaption>
        <div className="px-5 pb-5 pt-1">
          <LiveFrame key={key} url={file.url} title={title} maxHeight={LIVE_PAGE_HEIGHT_MAX} />
        </div>
      </figure>
      <Dialog.Content size="lg" className="ari-viz-modal h-auto!">
        <div className="ari-viz-modal-head">
          <Dialog.Title>{title}</Dialog.Title>
          <Dialog.Close className="ari-viz-action" aria-label="Close">
            Close
          </Dialog.Close>
        </div>
        <LiveFrame key={key} url={file.url} title={title} maxHeight={2_000} />
      </Dialog.Content>
    </Dialog>
  )
}
