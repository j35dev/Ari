import { useLayoutEffect, useRef } from 'react'
import type { LiveText } from '../speech/live-transcript'
import { dictationInsertion } from '../../../../shared/dictation-format'

/**
 * The draft as it will read once the dictation lands, drawn over the field
 * while someone speaks. The draft itself is untouched until the recording is
 * transcribed in full, so stopping or cancelling has nothing to undo.
 */
export function DictationText({
  before,
  after,
  live,
  minHeight,
}: {
  before: string
  after: string
  live: LiveText
  minHeight: number
}) {
  const ref = useRef<HTMLDivElement>(null)
  const caret = useRef<HTMLSpanElement>(null)
  const { settled, fresh } = live
  const spoken = settled && fresh ? `${settled} ${fresh}` : settled || fresh
  const inserted = dictationInsertion(before, spoken, after)
  const at = fresh ? inserted.lastIndexOf(fresh) : inserted.length
  // The newest words stay in view once the text outgrows the field.
  useLayoutEffect(() => {
    const box = ref.current
    const mark = caret.current
    if (box && mark) box.scrollTop = mark.offsetTop + mark.offsetHeight - box.clientHeight + 8
  }, [spoken])
  return (
    <div
      ref={ref}
      data-dictation-live
      aria-hidden="true"
      style={{ minHeight }}
      className="ari-composer-mention-overlay relative max-h-[min(260px,45cqh)] overflow-hidden whitespace-pre-wrap break-words px-[18px] pb-1.5 pt-4 text-fg [scrollbar-gutter:stable]"
    >
      {before}
      {inserted.slice(0, at)}
      <span className="text-fg-subtle">{inserted.slice(at, at + fresh.length)}</span>
      <span ref={caret} className="ari-dictation-caret" />
      {inserted.slice(at + fresh.length)}
      {after}
    </div>
  )
}
