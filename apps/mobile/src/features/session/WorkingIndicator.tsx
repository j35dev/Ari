import type { ReactNode } from 'react'
import { FoldMark } from '@ari/ui/fold-mark'
import { Elapsed } from '../../components/Elapsed'

/** The turn in progress, where its next words will appear: Ari's mark folding, and for how long. */
export function WorkingIndicator({ since }: { since?: number }): ReactNode {
  return (
    <div
      role="status"
      aria-label="Working"
      className="mt-4 flex h-6 items-center gap-2.5 text-[14px] text-fg-subtle"
    >
      <FoldMark width={20} />
      {since !== undefined && <Elapsed since={since} />}
    </div>
  )
}
