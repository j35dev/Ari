import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Brain, ChevronRight } from 'lucide-react'
import { thoughtPreview } from './toolLabels'
import { useOpenOverride } from './transcript-requests'
import { useSmoothText } from './use-smooth-text'

/** "Thought for 6s"; a thought that never ran here has no measured length. */
function thoughtLabel(ms: number | null): string {
  if (ms === null) return 'Thought'
  const s = Math.max(1, Math.round(ms / 1000))
  return s < 60 ? `Thought for ${s}s` : `Thought for ${Math.floor(s / 60)}m ${s % 60}s`
}

/**
 * Reasoning. While the model is thinking it reads "Thinking" with the thought
 * itself flowing through a short window pinned to its newest line, so the
 * reader can follow along without the transcript growing. Once the turn moves
 * on it folds to one quiet line, "Thought for 6s" and a preview of its first
 * line, opening to the full thought as plain subtle text. `compact` is the
 * same line as a step inside an expanded activity burst, where it leads with
 * a glyph like its neighbours.
 */
export function ThinkingBlock({
  text,
  compact = false,
  expanded = false,
  live = false,
}: {
  text: string
  compact?: boolean
  expanded?: boolean
  /** The turn is on this thought right now. */
  live?: boolean
}) {
  const [openOverride, setOpenOverride, everyStep] = useOpenOverride()
  const open = openOverride ?? (expanded || everyStep)
  const startedRef = useRef<number | null>(live ? performance.now() : null)
  const [tookMs, setTookMs] = useState<number | null>(null)
  useEffect(() => {
    if (live) {
      startedRef.current ??= performance.now()
      return
    }
    if (startedRef.current !== null && tookMs === null)
      setTookMs(performance.now() - startedRef.current)
  }, [live, tookMs])

  if (live && !compact && !expanded) return <LiveThought text={text} />

  return (
    <div className={compact ? undefined : 'my-2'}>
      <button
        type="button"
        onClick={() => setOpenOverride(!open)}
        aria-expanded={open}
        aria-label="Reasoning"
        className={`group relative flex max-w-full items-center rounded-lg text-left transition-colors hover:bg-fg/[0.045] hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent-ring ${
          compact
            ? '-mx-2 h-7 w-[calc(100%+1rem)] gap-2 px-2 text-[13px] text-fg-muted'
            : '-mx-2 h-7 w-fit gap-2 px-2 text-[13px] text-fg-subtle'
        }`}
      >
        <Brain
          size={13.5}
          className="ari-step-glyph shrink-0 text-fg-subtle"
          data-live={live || undefined}
          aria-hidden="true"
        />
        <span
          className={compact && live ? 'ari-shimmer shrink-0 font-medium' : 'shrink-0 font-medium'}
        >
          {compact && live ? 'Thinking' : thoughtLabel(tookMs)}
        </span>
        <span
          className={`min-w-0 truncate text-[12.5px] ${
            compact
              ? 'text-fg-subtle/85 transition-colors group-hover:text-fg-muted'
              : 'text-fg-subtle/80'
          }`}
        >
          {open ? null : thoughtPreview(text)}
        </span>
        {compact ? null : (
          <ChevronRight
            size={14}
            aria-hidden="true"
            className={`shrink-0 text-fg-subtle transition-transform duration-150 motion-reduce:transition-none ${open ? 'rotate-90' : ''}`}
          />
        )}
      </button>
      <div
        className={`grid transition-[grid-template-rows] duration-[180ms] ease-out ${
          open ? 'grid-rows-[1fr]' : 'grid-rows-[0fr]'
        }`}
      >
        <div className="overflow-hidden">
          {open ? (
            <p
              className={`ari-enter-rise ari-step-indent max-w-[660px] whitespace-pre-wrap text-[13.5px] leading-[1.68] text-fg-muted ${
                compact ? 'pb-2 pt-1' : 'mt-1 py-1'
              }`}
            >
              {text}
            </p>
          ) : null}
        </div>
      </div>
    </div>
  )
}

/**
 * The thought being written: a shimmering "Thinking" over a window a few
 * lines tall that stays on the newest line, its older lines fading out at the
 * top. Its height is fixed once it fills, so the transcript below holds still.
 */
function LiveThought({ text }: { text: string }) {
  const paced = useSmoothText(text, true)
  const windowRef = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const node = windowRef.current
    if (!node) return
    node.scrollTop = node.scrollHeight
    if (node.scrollHeight > node.clientHeight + 1) node.dataset['overflow'] = ''
  }, [paced])
  return (
    <div className="my-1.5" role="status" aria-label="Thinking">
      <div className="relative -mx-2 flex h-7 items-center gap-2 px-2 text-[13px]">
        <Brain
          size={13.5}
          className="ari-step-glyph shrink-0 text-fg-subtle"
          data-live
          aria-hidden="true"
        />
        <span className="ari-shimmer font-medium">Thinking</span>
      </div>
      {paced.trim().length > 0 ? (
        <div
          ref={windowRef}
          className="ari-thought-window ari-step-indent mt-0.5 text-[13px] leading-[1.65] text-fg-subtle"
        >
          <p className="whitespace-pre-wrap py-0.5">{paced}</p>
        </div>
      ) : null}
    </div>
  )
}
